#!/usr/bin/env node
/**
 * 发布脚本：构建 → 体积门禁 → 生成 update.json → 上传到 Gitee latest Release → 发布后自检。
 *
 * 用法：
 *   GITEE_TOKEN=<令牌> node scripts/release.mjs [选项]
 *
 * 选项：
 *   --skip-build        跳过构建，直接用 dist/ 里已有的产物（本地验证上传链路时用）
 *   --dry-run           只生成清单并打印，不删旧附件、不上传
 *   --notes "文本"      更新说明（默认从 CHANGELOG.md 第一段取，取不到则留空）
 *   --repo owner/name   覆盖目标仓库（默认读 GITEE_RELEASE_REPO 或 goobill/kpvault-releases）
 *
 * 安全约束（§14.5）：
 * - 令牌只从环境变量读，不落盘、不打印；
 * - 体积门禁写死 100 MB，不提供 `--force` 绕过；
 * - 上传后必须能匿名拉到清单且版本号一致，才算发布成功。
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { execFileSync } from 'node:child_process'

const API = 'https://gitee.com/api/v5'
const MAX_BYTES = 100 * 1024 * 1024 // Gitee 单附件上限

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

function findInstaller() {
  const dist = join(process.cwd(), 'dist')
  if (!existsSync(dist)) return null
  const files = readdirSync(dist)
    .filter((f) => /\.(exe|AppImage)$/i.test(f))
    .map((f) => ({ name: f, path: join(dist, f), size: statSync(join(dist, f)).size }))
  if (files.length === 0) return null
  // 有多个时取最大的（主安装包）
  return files.sort((a, b) => b.size - a.size)[0] ?? null
}

async function main() {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  const version = pkg.version
  if (!version || version === '0.0.0') fail('package.json 里没有有效版本号')

  info(`版本：${version}｜目标仓库：${repo}`)

  if (!skipBuild) {
    info('构建中（electron-vite build）…')
    try {
      execFileSync('npm', ['run', 'build'], { stdio: 'inherit', shell: process.platform === 'win32' })
    } catch {
      fail('构建失败。若只想验证上传链路，可用 --skip-build，并先把产物放进 dist/')
    }
    info('提示：安装包需要 `electron-builder --publish never` 生成（当前未配置时请手工放入 dist/）')
  }

  const installer = findInstaller()
  if (!installer) {
    fail('dist/ 里没有找到安装包（.exe / .AppImage）。请先构建，或用 --skip-build 并手工放入产物')
  }
  info(`安装包：${installer.name}（${human(installer.size)}）`)

  // 体积门禁：写死阈值，不提供绕过开关
  if (installer.size > MAX_BYTES) {
    fail(
      `安装包 ${human(installer.size)} 超过 Gitee 100 MB 附件上限。\n` +
        '  按 §14.6 的顺序裁：只带 CLI 真正加载的 DLL → 删 platforms/imageformats/translations → 最大压缩 → 最后才考虑分卷。',
    )
  }

  const sha256 = createHash('sha256').update(readFileSync(installer.path)).digest('hex')
  const platformKey = `${process.platform}-${process.arch}`

  const manifest = {
    version,
    pubDate: new Date().toISOString(),
    minSupportedVersion: value('--min-supported') ?? version,
    notes: readNotes(),
    releasePage: `https://gitee.com/${repo}/releases/tag/latest`,
    platforms: {
      [platformKey]: {
        url: `https://gitee.com/${repo}/releases/download/latest/${installer.name}`,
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

  if (!token) fail('缺少 GITEE_TOKEN')

  // 取 latest Release
  const releases = await api(`/repos/${repo}/releases`)
  if (releases.status !== 200 || !Array.isArray(releases.body)) {
    fail(`读取 Release 失败（HTTP ${releases.status}）：${JSON.stringify(releases.body)}`)
  }
  const latest = releases.body.find((r) => r.tag_name === 'latest')
  if (!latest) fail('目标仓库没有 latest Release，请先运行 scripts/init-release-repo.mjs')

  // 清旧附件：只删本脚本会管理的两类，避免误删别的东西。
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

  // 上传新附件
  for (const file of [
    { name: 'update.json', path: manifestPath },
    { name: installer.name, path: installer.path },
  ]) {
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
  console.log(`\n✓ 发布完成：${url}`)
}

main().catch((err) => {
  console.error('发布异常：', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
