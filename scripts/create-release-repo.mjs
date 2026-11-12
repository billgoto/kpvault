#!/usr/bin/env node
/**
 * 创建 Gitee 公开的 releases 仓库（幂等）。
 *
 * 用法：
 *   GITEE_TOKEN=<私人令牌> node scripts/create-release-repo.mjs [仓库名]
 *
 * 为什么需要单独的 releases 仓库：客户端用 electron-updater 的 generic provider
 * 直接 GET 附件，要求仓库**公开**且资产放在固定标签下（§14.1）。
 *
 * 令牌只需要 `projects` 权限。脚本不打印令牌。
 */

const API = 'https://gitee.com/api/v5'
const token = process.env['GITEE_TOKEN']?.trim()
const name = (process.argv[2] ?? 'kpvault-releases').trim()

if (!token) {
  console.error('缺少 GITEE_TOKEN 环境变量。')
  console.error('生成地址：https://gitee.com/profile/personal_access_tokens （勾选 projects 权限）')
  process.exit(1)
}

async function api(path, init = {}) {
  const sep = path.includes('?') ? '&' : '?'
  const url = path.startsWith('http') ? path : `${API}${path}${sep}access_token=${encodeURIComponent(token)}`
  const res = await fetch(url, init)
  const text = await res.text()
  let body
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  return { status: res.status, body }
}

async function main() {
  // 1) 确认令牌有效，拿到登录名
  const me = await api('/user')
  if (me.status !== 200 || !me.body?.login) {
    console.error(`令牌无效（HTTP ${me.status}）：${typeof me.body === 'string' ? me.body : me.body?.message ?? ''}`)
    process.exit(2)
  }
  const owner = me.body.login
  console.log(`令牌有效：${owner}（${me.body.name ?? ''}）`)

  // 2) 已存在就直接返回（幂等）
  const exists = await api(`/repos/${owner}/${name}`)
  if (exists.status === 200) {
    console.log(`仓库已存在，跳过创建：${exists.body.html_url}`)
    console.log(`私有：${exists.body.private}（客户端匿名下载要求 public）`)
    return
  }

  // 3) 创建公开仓库
  const created = await api('/user/repos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      description: 'KPVault 发布产物（安装包 + 更新清单），仅供客户端更新检查使用',
      private: false,
      has_issues: false,
      has_wiki: false,
      auto_init: true,
    }),
  })

  if (created.status === 201 || created.status === 200) {
    console.log(`已创建：${created.body.html_url}`)
    console.log(`私有：${created.body.private}`)
    console.log(`默认分支：${created.body.default_branch ?? 'master'}`)
    console.log('')
    console.log('下一步（§14.1）：')
    console.log('  1. 在这个仓库里建一个名为 latest 的 Release（标签 latest）')
    console.log('  2. 把安装包、latest.yml、update.json 上传到该 Release')
    console.log('  3. 客户端 config.update.baseUrl 填：')
    console.log(`     https://gitee.com/${owner}/${name}/releases/download/latest/`)
  } else {
    console.error(`创建失败（HTTP ${created.status}）：`)
    console.error(typeof created.body === 'string' ? created.body : JSON.stringify(created.body, null, 2))
    process.exit(3)
  }
}

main().catch((err) => {
  console.error('请求异常：', err instanceof Error ? err.message : String(err))
  process.exit(4)
})
