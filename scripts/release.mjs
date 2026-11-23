#!/usr/bin/env node
/**
 * 发布脚本：体积门禁 → 生成 update.json → 上传安装包/清单 → 发布后自检。
 *
 * 双源分发（§14.5）：
 * - update.json  固定放 Gitee latest Release（匿名、URL 恒定；客户端 check.ts 只认这里）；
 * - 安装包 exe   三选一，按下面的优先级决定：
 *     1) 配了 GITHUB_REPO（或 --github owner/repo）→ 用 GitHub Releases 托管，
 *        固定 tag `latest` + 固定附件名，清单 url 推导为
 *        `https://github.com/<repo>/releases/latest/download/<附件名>`；
 *     2) 配了 ASSET_URL 但没配 GITHUB_REPO → 用 WebDAV PUT 覆盖坚果云同名文件，
 *        清单 url 指向分享页（当前生产用法，同目录还放 KeePassXC 的 zip）；
 *     3) 都没配 → 回退旧链路（exe 一起传 Gitee 附件，受 100 MB 上限约束）。
 *
 * 用法：
 *   node scripts/release.mjs [选项]                      # 凭据从 .env 读（见 .env.example）
 *   GITEE_TOKEN=<令牌> node scripts/release.mjs [选项]  # 或命令行注入
 *
 * 选项：
 *   --skip-build        跳过构建，直接用 dist/ 里已有的产物（本地验证上传链路时用）
 *   --dry-run           只生成清单并打印，不删旧附件、不上传
 *   --notes "文本"      更新说明（默认从 CHANGELOG.md 第一段取，取不到则留空）
 *   --repo owner/name   覆盖目标仓库（默认读 GITEE_RELEASE_REPO 或 goobill/kpvault-releases）
 *   --github owner/repo 用 GitHub Releases 托管安装包（覆盖 GITHUB_REPO），见上
 *   --asset-url URL     覆盖 .env 的 ASSET_URL（安装包所在的分享页，可为文件夹分享）
 *   --min-supported X   最低支持版本；默认不写入清单（即不阻断任何旧版本升级）。
 *                       仅在确有破坏性变更、需要分段升级时才手动指定
 *   --skip-asset-upload 跳过坚果云 WebDAV 上传，假定安装包已由同步客户端覆盖到同名文件；
 *                       仍会生成清单并发布到 Gitee（供手动同步后使用）
 *
 * 安全约束（§14.5 / §14.7）：
 * - 令牌只从环境变量或 .env 读，不落盘（除本地 .env）、不打印；
 * - .env 已被 .gitignore 排除，禁止提交；命令行 / CI 注入的值优先于 .env；
 * - 体积门禁不提供 `--force` 绕过；
 * - 上传后必须能匿名拉到清单且版本号一致，才算发布成功；
 * - 清单里的 url 只来自本地配置，客户端白名单在 ipc/index.ts 里写死，不动态信任清单。
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { putFile } from './dav-put.mjs'

/**
 * 载入项目根目录的 .env（自己解析，不引入 dotenv、也不依赖 Node 的 --env-file 版本）。
 * 只写 process.env 里尚不存在的键 —— 命令行 / CI 注入的值始终优先。
 * 支持 # 注释、KEY=VALUE、单双引号；全程不打印任何值。
 */
function loadEnv() {
  const file = join(process.cwd(), '.env')
  if (!existsSync(file)) return
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const text = line.trim()
    if (!text || text.startsWith('#')) continue
    const m = /^([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(text)
    if (!m) continue
    const key = m[1]
    let val = m[2].trim()
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1)
    }
    if (process.env[key] === undefined) process.env[key] = val
  }
}

loadEnv()

const API = 'https://gitee.com/api/v5'
const GH_API = 'https://api.github.com'
const GH_UPLOAD = 'https://uploads.github.com'
const GH_MAX_BYTES = 2 * 1024 * 1024 * 1024 // GitHub Release 单附件上限
const GITEE_MAX_BYTES = 100 * 1024 * 1024 // 旧链路：Gitee 单附件上限
const DAV_MAX_BYTES = 500 * 1024 * 1024 // 双源链路：坚果云 WebDAV 单文件上限

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const value = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

const token = process.env['GITEE_TOKEN']?.trim()
const repo = (value('--repo') ?? process.env['GITEE_RELEASE_REPO'] ?? 'goobill/kpvault-releases').trim()
const skipBuild = flag('--skip-build')
const dryRun = flag('--dry-run')
const skipAssetUpload = flag('--skip-asset-upload')

const assetUrlRaw = (value('--asset-url') ?? process.env['ASSET_URL'] ?? '').trim()
const davUser = (process.env['DAV_USER'] ?? '').trim()
const davPassword = (process.env['DAV_APP_PASSWORD'] ?? '').trim()
const davUrl = (process.env['DAV_URL'] ?? 'https://dav.jianguoyun.com/dav').trim()
const davDir = (process.env['DAV_RELEASE_DIR'] ?? '/kpvault/releases').trim()
const davAssetName = (process.env['DAV_ASSET_NAME'] ?? 'KPVault-Setup.exe').trim()

/**
 * GitHub 托管（优先级最高）：只认 GITHUB_REPO / --github，token 走 GITHUB_TOKEN 或 GH_TOKEN。
 * 附件名固定（GitHub 上传接口支持 `?name=`，不必改本地文件名），tag 固定 `latest` 反复复用，
 * 这样 `releases/latest/download/<名字>` 是永久链接，不用每次发版改 .env。
 */
const ghRepo = (value('--github') ?? process.env['GITHUB_REPO'] ?? '').trim()
const ghToken = (process.env['GITHUB_TOKEN'] ?? process.env['GH_TOKEN'] ?? '').trim()
const ghAssetName = (process.env['GH_ASSET_NAME'] ?? 'KPVault-Setup.exe').trim()
/** 随安装包一起发到同一 Release 的附加文件（如 portable KeePassXC 的 zip），原文件名上传 */
const extraAssets = (process.env['EXTRA_ASSETS'] ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter((s) => s.length > 0)
  .filter((s) => (existsSync(s) ? true : (console.warn(`• 跳过不存在的附加文件：${s}`), false)))
const githubMode = ghRepo.length > 0

const assetUrl = githubMode
  ? `https://github.com/${ghRepo}/releases/latest/download/${ghAssetName}`
  : assetUrlRaw
/** 坚果云 WebDAV 模式：配了 ASSET_URL 但没走 GitHub */
const davMode = !githubMode && assetUrl.length > 0

function fail(msg) {
  console.error(`\n✗ ${msg}`)
  process.exit(1)
}

function info(msg) {
  console.log(`• ${msg}`)
}

function human(bytes) {
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`
}

function readNotes() {
  const fromArg = value('--notes')
  if (fromArg) return fromArg.trim()
  const changelog = join(process.cwd(), 'CHANGELOG.md')
  if (!existsSync(changelog)) return ''
  const text = readFileSync(changelog, 'utf8')
  const first = text.split(/\n##\s+/)[1]
  return first ? first.split('\n').slice(1).join('\n').trim().slice(0, 800) : ''
}

async function api(path, init = {}) {
  const sep = path.includes('?') ? '&' : '?'
  const res = await fetch(`${API}${path}${sep}access_token=${encodeURIComponent(token)}`, init)
  const text = await res.text()
  let body
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  return { status: res.status, body }
}

/** GitHub REST 调用：非 2xx 直接抛，调用方要么等它失败、要么自己 catch */
async function ghApi(path, init = {}) {
  const res = await fetch(`${GH_API}${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${ghToken}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'kpvault-release',
      ...(init.headers ?? {}),
    },
  })
  const text = await res.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = null
  }
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status} ${path}：${(text || '').slice(0, 200)}`)
  }
  return body
}

/** 上传一个文件到指定 Release，`assetName` 决定下载地址里显示的文件名 */
async function ghUploadAsset(releaseId, filePath, assetName) {
  const buf = readFileSync(filePath)
  const url = `${GH_UPLOAD}/repos/${ghRepo}/releases/${releaseId}/assets?name=${encodeURIComponent(assetName)}`
  info(`上传 ${assetName}（${human(buf.length)}）到 GitHub…（链路慢时可能要几分钟，最长等 15 分钟）`)
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${ghToken}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'kpvault-release',
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(buf.length),
    },
    body: buf,
    signal: AbortSignal.timeout(15 * 60 * 1000),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    fail(`GitHub 上传 ${assetName} 失败（HTTP ${res.status}）：${text.slice(0, 200)}`)
  }
  info(`已上传 ${assetName}`)
}

/**
 * 把安装包（以及 EXTRA_ASSETS 里的附加文件）发到 GitHub Releases。
 *
 * 固定 tag `latest` + 固定附件名 → `releases/latest/download/<名字>` 是永久链接。
 * 同名附件必须先删：GitHub 上传接口遇到重名会 422，不像坚果云那样覆盖。
 * 附加文件沿用原文件名（例如随包的 `KeePassXC-2.8.0-x64.zip`），README 里"下载页有两个文件"才成立。
 */
async function publishToGithub(filePath, body, version, extras = []) {
  const tag = 'latest'
  let release = null
  try {
    release = await ghApi(`/repos/${ghRepo}/releases/tags/${tag}`)
  } catch {
    release = null // 404 = 还没有这个 tag 的 release
  }

  if (!release) {
    release = await ghApi(`/repos/${ghRepo}/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: tag, name: `Latest (${version})`, body, draft: false, prerelease: false }),
    })
    info(`已创建 GitHub Release：${ghRepo} tag=${tag}`)
  } else {
    release = await ghApi(`/repos/${ghRepo}/releases/${release.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `Latest (${version})`, body }),
    })
    info(`已更新 GitHub Release（id=${release.id}）`)
  }

  const wanted = new Set([ghAssetName, ...extras.map((p) => basename(p))])
  for (const a of Array.isArray(release.assets) ? release.assets : []) {
    if (!wanted.has(a.name)) continue
    await ghApi(`/repos/${ghRepo}/releases/assets/${a.id}`, { method: 'DELETE' }).catch(() => null)
    info(`已删除旧附件 ${a.name}`)
  }

  await ghUploadAsset(release.id, filePath, ghAssetName)
  for (const p of extras) await ghUploadAsset(release.id, p, basename(p))
}

/**
 * 选出本次要发的安装包。
 *
 * **必须按 package.json 的版本号匹配文件名**，不能按「体积最大」挑：dist 里通常还留着
 * 上一版的 exe，而相邻版本往往只差几十 KB —— 2026-11 发 0.2.3 时 dist 里的
 * `KPVault-0.2.0-setup.exe` 只比新包小 10 KB，按体积挑几乎必然发错包。
 * 找不到匹配版本时**报错而不是退让**：宁可不发，也不能把旧版本当新版推给用户。
 */
function findInstaller(version) {
  const dist = join(process.cwd(), 'dist')
  if (!existsSync(dist)) return { installer: null, stale: [] }
  const files = readdirSync(dist)
    .filter((f) => /\.(exe|AppImage)$/i.test(f))
    // electron-builder 的中间产物（卸载器）也是 .exe，名字同样带版本号，必须排除
    .filter((f) => !/\.__uninstaller\./i.test(f))
    .map((f) => ({ name: f, path: join(dist, f), size: statSync(join(dist, f)).size }))
  const hit = files.filter((f) => f.name.includes(version))
  const stale = files.filter((f) => !f.name.includes(version)).map((f) => f.name)
  return { installer: hit.sort((a, b) => b.size - a.size)[0] ?? null, stale }
}

async function main() {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  const version = pkg.version
  if (!version || version === '0.0.0') fail('package.json 里没有有效版本号')

  info(
    `版本：${version}｜清单仓库：${repo}｜安装包分发：${
      githubMode ? `GitHub（${ghRepo}）` : davMode ? '坚果云分享页' : 'Gitee 附件'
    }`,
  )

  if (!skipBuild) {
    info('构建中（electron-vite build）…')
    try {
      execFileSync('npm', ['run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' })
    } catch {
      fail('构建失败。若只想验证上传链路，可用 --skip-build，并先把产物放进 dist/')
    }
    info('提示：安装包需要 `npm run pack:win` 生成（electron-builder --publish never）')
  }

  const { installer, stale } = findInstaller(version)
  if (!installer) {
    const seen = stale.length ? `dist/ 里只有：${stale.join('、')}` : 'dist/ 里没有任何 .exe / .AppImage'
    fail(
      `没找到 v${version} 的安装包 —— ${seen}。\n` +
        '  请先 npm run pack:win。版本号不匹配的产物一律不会被发出去（防止发错包）',
    )
  }
  info(`安装包：${installer.name}（${human(installer.size)}）`)
  if (stale.length) info(`已忽略非 v${version} 的旧产物：${stale.join('、')}`)

  // 体积门禁：三条链路阈值不同，都不提供绕过开关
  const maxBytes = githubMode ? GH_MAX_BYTES : davMode ? DAV_MAX_BYTES : GITEE_MAX_BYTES
  const maxLabel = githubMode ? 'GitHub 2 GB' : davMode ? '坚果云 500 MB' : 'Gitee 100 MB'
  if (installer.size > maxBytes) {
    fail(
      `安装包 ${human(installer.size)} 超过 ${maxLabel} 上限。\n` +
        '  按 §14.6 的顺序裁：只带 CLI 真正加载的 DLL → 删 platforms/imageformats/translations → 最大压缩 → 最后才考虑分卷。',
    )
  }

  if (davMode) {
    if (!/^https:\/\//i.test(assetUrl)) fail('ASSET_URL 必须是 https 链接')
    // 分享页是文件夹分享：目录里同时提供安装包和 KeePassXC 压缩包。
    // PUT 仍固定用同名文件覆盖，避免目录里残留多个版本的 exe 让用户下错。
    info(`安装包将覆盖上传到 ${davDir}/${davAssetName}（固定文件名，分享链接不变）`)
  }
  if (githubMode) {
    info(`安装包将发布到 GitHub：${ghRepo}（tag=latest，附件名固定 ${ghAssetName}）`)
  }

  const sha256 = createHash('sha256').update(readFileSync(installer.path)).digest('hex')
  const platformKey = `${process.platform}-${process.arch}`
  const giteeReleasePage = `https://gitee.com/${repo}/releases/tag/latest`
  const giteeAssetUrl = `https://gitee.com/${repo}/releases/download/latest/${installer.name}`

  // 默认不设 minSupportedVersion：若误设成当前版本，所有旧客户端都会被判为
  // too-old 而看不到「打开下载页」主按钮。仅确有破坏性变更时才手动传入。
  const minSupported = value('--min-supported')?.trim()
  const manifest = {
    version,
    pubDate: new Date().toISOString(),
    ...(minSupported ? { minSupportedVersion: minSupported } : {}),
    notes: readNotes(),
    releasePage: githubMode
      ? `https://github.com/${ghRepo}/releases/tag/latest`
      : davMode
        ? assetUrl
        : giteeReleasePage,
    platforms: {
      [platformKey]: {
        url: davMode || githubMode ? assetUrl : giteeAssetUrl,
        size: installer.size,
        sha256,
      },
    },
  }

  const manifestPath = join(process.cwd(), 'dist', 'update.json')
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  info(`清单已生成：dist/update.json（sha256 ${sha256.slice(0, 12)}…）`)

  if (dryRun) {
    console.log('\n[dry-run] 不执行上传。清单内容：')
    console.log(JSON.stringify(manifest, null, 2))
    return
  }

  // 所有凭据先校验完再动远端，避免「安装包传上去了、清单没发」
  if (davMode && !skipAssetUpload && (!davUser || !davPassword)) {
    fail('已配置 ASSET_URL，但 DAV_USER / DAV_APP_PASSWORD 未填：无法上传安装包到坚果云')
  }
  if (githubMode && !skipAssetUpload && !ghToken) {
    fail('已配置 GITHUB_REPO，但 GITHUB_TOKEN / GH_TOKEN 未填：无法上传安装包到 GitHub')
  }
  if (!token) fail('缺少 GITEE_TOKEN（清单仍需上传到 Gitee latest Release）')

  if (davMode && skipAssetUpload) {
    info('已跳过坚果云上传：请确认安装包已由同步客户端覆盖到分享链接对应的同名文件')
  }
  if (githubMode && skipAssetUpload) {
    info('已跳过 GitHub 上传：请确认安装包已手动传到对应的 Release 附件')
  }

  if (githubMode && !skipAssetUpload) {
    try {
      await publishToGithub(installer.path, manifest.notes, version, extraAssets)
    } catch (err) {
      fail(`GitHub 发布失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  if (davMode && !skipAssetUpload) {
    info(`上传安装包到坚果云 ${davDir}/${davAssetName}…（2026-11 实测约 240 MB/min，本包约 30~50 秒；被限速时会明显变慢，每 30s 报一次进度）`)
    try {
      await putFile({
        baseUrl: davUrl,
        remoteDir: davDir,
        name: davAssetName,
        username: davUser,
        password: davPassword,
        data: readFileSync(installer.path),
        onProgress: (sent, total) => {
          info(`  上传进度 ${((sent / total) * 100).toFixed(0)}%（${human(sent)} / ${human(total)}）`)
        },
      })
    } catch (err) {
      fail(`坚果云上传失败：${err instanceof Error ? err.message : String(err)}`)
    }
    info('安装包已覆盖上传（同名覆盖，分享链接不变）')
  }

  // 取 latest Release
  const releases = await api(`/repos/${repo}/releases`)
  if (releases.status !== 200 || !Array.isArray(releases.body)) {
    fail(`读取 Release 失败（HTTP ${releases.status}）：${JSON.stringify(releases.body)}`)
  }
  const latest = releases.body.find((r) => r.tag_name === 'latest')
  if (!latest) fail('目标仓库没有 latest Release，请先运行 scripts/init-release-repo.mjs')

  // 清旧附件：仍清 exe，把双源切换前留在 Gitee 的历史大文件一并清掉。
  // 注意：`releases` 返回的 `assets` 只有 {name, browser_download_url}，**没有 id**，
  // 必须用 attach_files 专用接口才能拿到 id（实测；用 assets.name 当 id 会 404）。
  const assetList = await api(`/repos/${repo}/releases/${latest.id}/attach_files`)
  if (assetList.status !== 200 || !Array.isArray(assetList.body)) {
    fail(`读取附件列表失败（HTTP ${assetList.status}）：${JSON.stringify(assetList.body)}`)
  }
  const managed = assetList.body.filter(
    (a) => a.name === 'update.json' || /\.(exe|AppImage)$/i.test(a.name),
  )
  for (const a of managed) {
    const del = await api(`/repos/${repo}/releases/${latest.id}/attach_files/${a.id}`, { method: 'DELETE' })
    info(`删除旧附件 ${a.name} → HTTP ${del.status}`)
  }

  // 上传新附件：双源模式下 Gitee 只留清单
  const uploads = davMode || githubMode
    ? [{ name: 'update.json', path: manifestPath }]
    : [{ name: 'update.json', path: manifestPath }, { name: installer.name, path: installer.path }]
  for (const file of uploads) {
    const form = new FormData()
    form.append('access_token', token)
    form.append('file', new Blob([readFileSync(file.path)]), file.name)
    const up = await fetch(`${API}/repos/${repo}/releases/${latest.id}/attach_files`, {
      method: 'POST',
      body: form,
    })
    const text = await up.text()
    if (up.status !== 201 && up.status !== 200) {
      fail(`上传 ${file.name} 失败（HTTP ${up.status}）：${text.slice(0, 300)}`)
    }
    info(`已上传 ${file.name}`)
  }

  // 发布后自检：匿名拉清单，校验版本一致
  info('自检：匿名拉取 update.json…')
  const url = `https://gitee.com/${repo}/releases/download/latest/update.json`
  const check = await fetch(url, { headers: { Accept: 'application/json' } })
  const body = await check.json().catch(() => null)
  if (!body || body.version !== version) {
    fail(`自检失败：拉到的清单版本是 ${body?.version ?? '(无法解析)'}，期望 ${version}`)
  }
  info(`自检通过：匿名可拉到 v${body.version}`)

  if (davMode || githubMode) {
    // 安装包地址失效（撤销分享/附件被删）只有用户点击时才会发现，这里做一次非致命探测。
    // 用 HEAD 避免把 90 MB 安装包拉下来；部分分享页不支持 HEAD，故失败只告警不阻断。
    let hit = await fetch(assetUrl, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null)
    // 坚果云分享页对 HEAD 返回 501（不支持该方法），但 GET 是正常 200；
    // GET + Range 兜底，避免每次发版都误报「分享链接失效」。
    if (!hit || hit.status >= 400) {
      void hit?.body?.cancel()
      hit = await fetch(assetUrl, {
        redirect: 'follow',
        headers: { Range: 'bytes=0-0' },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null)
      void hit?.body?.cancel()
    }
    if (!hit || hit.status >= 400) {
      console.warn(`⚠ 分享链接自检未通过（HTTP ${hit?.status ?? '网络错误'}）：确认分享未撤销、文件未被重命名`)
    } else {
      info(`分享链接可访问（HTTP ${hit.status}）`)
    }
  }
  console.log(`\n✓ 发布完成：${url}`)
}

main().catch((err) => {
  console.error('发布异常：', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
