#!/usr/bin/env node
/**
 * 发布脚本（v0.3.1 起只有一条链路）：体积门禁 → 生成 update.json →
 * 把「安装包 + 附加文件 + update.json」发到 GitHub Releases → 发布后自检。
 *
 * 源码主库在 GitHub（billgoto/kpvault），Gitee 为国内镜像，不参与发布；
 * 坚果云 WebDAV 分发已移除。
 * 客户端读的清单地址固定为 `https://github.com/<repo>/releases/latest/download/update.json`，
 * 与 `releases/latest/download/<asset>` 一样是永久链接（tag 名无关，取最新非预发布 release）。
 *
 * 用法：
 *   node scripts/release.mjs [选项]                      # 凭据从 .env 读（见 .env.example）
 *   node scripts/release.mjs --skip-build --dry-run      # 只生成清单看看内容
 *
 * 选项：
 *   --skip-build        跳过构建，直接用 dist/ 里已有的产物（本地验证上传链路时用）
 *   --dry-run           只生成清单并打印，不上传
 *   --notes "文本"      更新说明（默认从 CHANGELOG.md 第一段取，取不到则留空）
 *   --github owner/repo 覆盖 GITHUB_REPO
 *   --skip-asset-upload 跳过安装包/附加文件上传（清单仍会更新，用于手工放了安装包的场景）
 *   --min-supported X   写入 minSupportedVersion（默认不写，即不阻断任何旧版本升级）
 *
 * 安全约束（§14.5 / §14.7）：
 * - 令牌只从环境变量或 .env 读，不落盘（除本地 .env）、不打印；
 * - .env 已被 .gitignore 排除，禁止提交；命令行 / CI 注入的值优先于 .env；
 * - 体积门禁不提供绕过开关；
 * - 上传后必须能匿名拉到清单且版本号一致，才算发布成功。
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/**
 * 载入项目根目录的 .env（自己解析，不引入 dotenv）。
 * 只写 process.env 里尚不存在的键 —— 命令行 / CI 注入的值始终优先。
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

const GH_API = 'https://api.github.com'
const GH_UPLOAD = 'https://uploads.github.com'
const GH_MAX_BYTES = 2 * 1024 * 1024 * 1024 // GitHub Release 单附件上限
const MANIFEST_NAME = 'update.json'
const RELEASE_TAG = 'latest'

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const value = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

const ghRepo = (value('--github') ?? process.env['GITHUB_REPO'] ?? '').trim()
const ghToken = (process.env['GITHUB_TOKEN'] ?? process.env['GH_TOKEN'] ?? '').trim()
/** 安装包的固定附件名：配合 releases/latest/download/<名字> 形成永久链接 */
const ghAssetName = (process.env['GH_ASSET_NAME'] ?? 'KPVault-Setup.exe').trim()
/** 随安装包一起发的附加文件（如 portable KeePassXC 的 zip），原文件名上传 */
const extraAssets = (process.env['EXTRA_ASSETS'] ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter((s) => s.length > 0)
  .filter((s) => (existsSync(s) ? true : (console.warn(`• 跳过不存在的附加文件：${s}`), false)))

const skipBuild = flag('--skip-build')
const dryRun = flag('--dry-run')
const skipAssetUpload = flag('--skip-asset-upload')

const manifestUrl = `https://github.com/${ghRepo}/releases/latest/download/${MANIFEST_NAME}`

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
  /**
   * 上限 1600 字（原来 800）：一个版本里可能同时有界面语言、WebDAV、扩展右键菜单
   * 这几摊面向用户的改动，800 字会把后面的段落整段切掉 —— 0.4.0 就出现过
   * "更新说明里只字未提这次最想让人知道的扩展改动"。更新面板没有高度限制，会长。
   */
  return first ? first.split('\n').slice(1).join('\n').trim().slice(0, 1600) : ''
}

/**
 * GitHub REST 调用：非 2xx 直接抛，调用方要么等它失败、要么自己 catch。
 * 抛出的 Error 带 `status`，调用方据此区分「资源不存在(404)」与「查询本身失败」。
 */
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
    const err = new Error(`GitHub API ${res.status} ${path}：${(text || '').slice(0, 200)}`)
    err.status = res.status
    throw err
  }
  return body
}

/** 上传一个文件到指定 Release，`assetName` 决定下载地址里显示的文件名 */
async function ghUploadAsset(releaseId, filePath, assetName) {
  const buf = readFileSync(filePath)
  const url = `${GH_UPLOAD}/repos/${ghRepo}/releases/${releaseId}/assets?name=${encodeURIComponent(assetName)}`
  info(`上传 ${assetName}（${human(buf.length)}）…（链路慢时可能要几分钟，最长等 15 分钟）`)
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
    fail(`上传 ${assetName} 失败（HTTP ${res.status}）：${text.slice(0, 200)}`)
  }
  info(`已上传 ${assetName}`)
}

/**
 * 选出本次要发的安装包。
 *
 * **必须按 package.json 的版本号匹配文件名**，不能按「体积最大」挑：dist 里通常还留着
 * 上一版的 exe，相邻版本往往只差几十 KB —— 按体积挑几乎必然发错包。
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

/**
 * 找（或创建）固定 tag 的 Release —— 复用同一个 release，附件名固定，链接因此永久有效。
 *
 * **只有 404 才走「创建」分支**：早先这里用裸 try/catch 兜住一切错误，于是网络超时、
 * 401 令牌失效、403 限流都会被当成「Release 不存在」去 POST 建一个新的，
 * 撞上同名 tag 拿到 422，报错还长得像「创建失败」——真正的原因（查询失败）被彻底掩盖。
 * 现在 404 → 建；其它 → 原样抛出，并说明是「查询」这一步出的问题。
 */
async function ensureRelease(version, notes) {
  let existing
  try {
    existing = await ghApi(`/repos/${ghRepo}/releases/tags/${RELEASE_TAG}`)
  } catch (err) {
    if (err?.status !== 404) {
      fail(`查询 GitHub Release（tag=${RELEASE_TAG}）失败，未做任何修改：${err?.message ?? err}`)
    }
    existing = null
  }

  if (existing) {
    const updated = await ghApi(`/repos/${ghRepo}/releases/${existing.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `Latest (${version})`, body: notes }),
    })
    info(`已更新 GitHub Release（id=${updated.id}）`)
    return updated
  }

  const created = await ghApi(`/repos/${ghRepo}/releases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tag_name: RELEASE_TAG,
      name: `Latest (${version})`,
      body: notes,
      draft: false,
      prerelease: false,
    }),
  })
  info(`已创建 GitHub Release：${ghRepo} tag=${RELEASE_TAG}`)
  return created
}

async function main() {
  if (!ghRepo) {
    fail('缺少 GITHUB_REPO（在 .env 里填 owner/repo，例如 billgoto/kpvault-releases）')
  }

  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  const version = pkg.version
  if (!version || version === '0.0.0') fail('package.json 里没有有效版本号')

  info(`版本：${version}｜发布仓库：${ghRepo}｜清单：${manifestUrl}`)

  if (!skipBuild) {
    info('构建中（electron-vite build）…')
    const { execFileSync } = await import('node:child_process')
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

  if (installer.size > GH_MAX_BYTES) {
    fail(`安装包 ${human(installer.size)} 超过 GitHub 单附件 2 GB 上限。`)
  }

  const sha256 = createHash('sha256').update(readFileSync(installer.path)).digest('hex')
  const platformKey = `${process.platform}-${process.arch}`
  const minSupported = value('--min-supported')?.trim()
  const manifest = {
    version,
    pubDate: new Date().toISOString(),
    ...(minSupported ? { minSupportedVersion: minSupported } : {}),
    notes: readNotes(),
    releasePage: `https://github.com/${ghRepo}/releases/tag/${RELEASE_TAG}`,
    platforms: {
      [platformKey]: {
        url: `https://github.com/${ghRepo}/releases/latest/download/${ghAssetName}`,
        size: installer.size,
        sha256,
      },
    },
  }

  const manifestPath = join(process.cwd(), 'dist', MANIFEST_NAME)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  info(`清单已生成：dist/${MANIFEST_NAME}（sha256 ${sha256.slice(0, 12)}…）`)

  if (dryRun) {
    console.log('\n[dry-run] 不执行上传。清单内容：')
    console.log(JSON.stringify(manifest, null, 2))
    return
  }

  if (!ghToken) fail('缺少 GITHUB_TOKEN / GH_TOKEN（fine-grained PAT，目标仓库 Contents: read & write）')

  const release = await ensureRelease(version, manifest.notes)

  // 同名附件必须先删：GitHub 上传接口遇到重名返回 422，不像某些网盘会覆盖
  const wanted = new Set([ghAssetName, MANIFEST_NAME, ...extraAssets.map((p) => basename(p))])
  for (const a of Array.isArray(release.assets) ? release.assets : []) {
    if (!wanted.has(a.name)) continue
    await ghApi(`/repos/${ghRepo}/releases/assets/${a.id}`, { method: 'DELETE' }).catch(() => null)
    info(`已删除旧附件 ${a.name}`)
  }

  if (skipAssetUpload) {
    info('已跳过安装包上传：请确认 Release 里已有本次版本的安装包')
  } else {
    await ghUploadAsset(release.id, installer.path, ghAssetName)
    for (const p of extraAssets) await ghUploadAsset(release.id, p, basename(p))
  }

  // 清单最后传：安装包没传成功就不该让客户端看到新版本
  await ghUploadAsset(release.id, manifestPath, MANIFEST_NAME)

  // 发布后自检：匿名拉清单，校验版本一致
  info('自检：匿名拉取 update.json…')
  const check = await fetch(`${manifestUrl}?t=${Date.now()}`, {
    headers: { Accept: 'application/json' },
    redirect: 'follow',
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null)
  const body = await check?.json().catch(() => null)
  if (!body || body.version !== version) {
    fail(`自检失败：拉到的清单版本是 ${body?.version ?? '(无法解析)'}，期望 ${version}`)
  }
  info(`自检通过：匿名可拉到 v${body.version}`)

  // 安装包直链探测：附件被删或替换只有用户点击时才会发现，这里做一次非致命检查
  const assetProbe = manifest.platforms[platformKey].url
  let hit = await fetch(assetProbe, {
    method: 'HEAD',
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null)
  if (!hit || hit.status >= 400) {
    void hit?.body?.cancel()
    hit = await fetch(assetProbe, {
      redirect: 'follow',
      headers: { Range: 'bytes=0-0' },
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null)
  }
  if (!hit || hit.status >= 400) {
    console.warn(`\n⚠ 安装包直链探测失败（HTTP ${hit?.status ?? '无响应'}）：${assetProbe}`)
  } else {
    info(`安装包直链可访问（HTTP ${hit.status}）`)
  }

  console.log(`\n✓ 发布完成：${manifestUrl}\n`)
}

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err))
})
