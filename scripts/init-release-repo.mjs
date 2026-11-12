#!/usr/bin/env node
/**
 * 初始化 Gitee releases 仓库（幂等）：
 *   1. 空仓库 → 建一个 README 产生首个提交（Gitee 空仓库不允许建 Release）
 *   2. 确保存在 `latest` 标签的 Release（generic provider 依赖固定标签 + 固定路径）
 *
 * 用法：GITEE_TOKEN=<令牌> node scripts/init-release-repo.mjs [owner/repo]
 */

const API = 'https://gitee.com/api/v5'
const token = process.env['GITEE_TOKEN']?.trim()
const slug = (process.argv[2] ?? 'goobill/kpvault-releases').trim()

if (!token) {
  console.error('缺少 GITEE_TOKEN 环境变量')
  process.exit(1)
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

const README = `# KPVault 发布仓库

本仓库只存放 **KPVault** 的安装包与更新清单，源码不在公开仓库里。

- 所有当前版本的资产都放在标签 \`latest\` 的 Release 下（generic provider 依赖固定路径）。
- 发版时先删旧附件再上传，路径恒定。
- 客户端默认只做「检查更新 + 打开下载页」（L1），不会自动执行安装包。
`

async function main() {
  const repo = await api(`/repos/${slug}`)
  if (repo.status !== 200 || !repo.body?.full_name) {
    console.error(`读不到仓库（HTTP ${repo.status}）`)
    process.exit(2)
  }
  const owner = repo.body.namespace?.path ?? slug.split('/')[0]
  const name = repo.body.name
  console.log(`仓库：${repo.body.full_name}｜私有：${repo.body.private}｜空：${repo.body.empty_repo}`)

  if (repo.body.private) {
    console.error('⚠️ 该仓库是私有的，客户端无法匿名下载附件 —— 请到仓库设置里改为公开')
  }

  // Gitee 没有 empty_repo 字段，用"能否读到 README"判断是否已有提交
  const readme = await api(`/repos/${slug}/contents/README.md`)
  let isEmpty = readme.status !== 200
  if (isEmpty) {
    const created = await api(`/repos/${slug}/contents/README.md`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: Buffer.from(README, 'utf8').toString('base64'),
        message: 'init: 说明本仓库用途',
      }),
    })
    if (created.status !== 201 && created.status !== 200) {
      console.error(`创建首个提交失败（HTTP ${created.status}）：${JSON.stringify(created.body)}`)
      process.exit(3)
    }
    isEmpty = false
    console.log('已创建首个提交（README.md）')
  }

  const releases = await api(`/repos/${slug}/releases`)
  if (releases.status !== 200 || !Array.isArray(releases.body)) {
    console.error(`读取 Release 失败（HTTP ${releases.status}）`)
    process.exit(4)
  }
  const existing = releases.body.find((r) => r.tag_name === 'latest')
  if (existing) {
    console.log(`latest Release 已存在：${existing.html_url ?? existing.url}`)
  } else {
    const branch = repo.body.default_branch ?? 'master'
    const created = await api(`/repos/${slug}/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag_name: 'latest',
        name: 'latest',
        body: '固定标签：每次发版覆盖此处的附件（latest.yml / update.json / 安装包）。',
        target_commitish: branch,
      }),
    })
    if (created.status !== 201 && created.status !== 200) {
      console.error(`创建 latest Release 失败（HTTP ${created.status}）：${JSON.stringify(created.body)}`)
      process.exit(5)
    }
    console.log(`已创建 latest Release：${created.body.html_url ?? created.body.url}`)
  }

  console.log('')
  console.log('客户端应配置：')
  console.log(`  baseUrl = https://gitee.com/${owner}/${name}/releases/download/latest/`)
}

main().catch((err) => {
  console.error('请求异常：', err instanceof Error ? err.message : String(err))
  process.exit(6)
})
