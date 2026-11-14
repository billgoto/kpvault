/**
 * 发布脚本用的最小 WebDAV 客户端：把安装包覆盖上传到坚果云固定路径。
 *
 * 与 src/main/sync/webdav.ts 的关键区别：
 * - 直接 PUT 到目标路径，**不用「临时名 + MOVE」** —— 替换节点可能让已生成的分享链接失效；
 * - 只做 MKCOL / PUT，不做同步状态机；纯 .mjs，release.mjs 可直接 import；
 * - 凭据由调用方从 .env 传入，全程不打印（错误信息也不含凭据）。
 */
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { URL } from 'node:url'

/** 拼 WebDAV 绝对路径：每段单独编码，目录建议全英文 */
export function buildDavUrl(baseUrl, remoteDir, name) {
  const base = baseUrl.replace(/\/+$/, '')
  const parts = remoteDir.split('/').filter(Boolean).map(encodeURIComponent)
  if (name) parts.push(encodeURIComponent(name))
  return [base, ...parts].join('/')
}

function send(method, url, username, password, { body, headers = {}, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const isHttps = u.protocol === 'https:'
    const fn = isHttps ? httpsRequest : httpRequest
    const req = fn(
      {
        method,
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (isHttps ? 443 : 80),
        path: `${u.pathname}${u.search}`,
        headers: {
          Authorization: `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`,
          ...headers,
        },
        timeout: timeoutMs,
      },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      },
    )
    req.on('timeout', () => req.destroy(new Error('WebDAV 请求超时')))
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/** 逐级建目录（MKCOL 一次只能建一层）；已存在 405 视为成功 */
async function ensureDir(baseUrl, remoteDir, username, password) {
  const parts = remoteDir.split('/').filter(Boolean)
  let acc = ''
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part
    const status = await send('MKCOL', buildDavUrl(baseUrl, acc, ''), username, password, {
      timeoutMs: 20_000,
    })
    if (status !== 200 && status !== 201 && status !== 405) {
      throw new Error(`建目录 /${acc} 失败：HTTP ${status}`)
    }
  }
}

/**
 * 覆盖上传。文件名必须与创建分享链接时的文件名完全一致，
 * 否则链接仍指向旧文件，用户会下载到上一个版本。
 */
export async function putFile({ baseUrl, remoteDir, name, username, password, data }) {
  if (!baseUrl || !username || !password || !name) throw new Error('WebDAV 配置不完整')
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error('DAV_URL 必须是 http(s) 地址')
  await ensureDir(baseUrl, remoteDir, username, password)
  const url = buildDavUrl(baseUrl, remoteDir, name)
  const status = await send('PUT', url, username, password, {
    body: data,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(data.length),
      Overwrite: 'T',
    },
    timeoutMs: 120_000,
  })
  if (status !== 200 && status !== 201 && status !== 204) {
    const hint = status === 403 ? '（检查微信二次验证是否关闭、应用密码是否正确）' : ''
    throw new Error(`PUT 失败：HTTP ${status}${hint}`)
  }
  return url
}
