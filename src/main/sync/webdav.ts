/**
 * 最小 WebDAV 客户端。只覆盖同步主库需要的五个动作：
 * `PROPFIND`（看远端是否存在/是否变了）、`GET`（下载）、`PUT`（上传）、
 * `MOVE`（原子替换）、`MKCOL`（建目录）。
 *
 * 为什么不用 `fetch`：`PROPFIND` / `MOVE` 这类非标准方法在部分实现里会被 method 校验拦掉，
 * 而 `node:http(s).request` 对任意方法、流式上传、超时都完全可控 —— 这一层不能有"看运气"的部分。
 *
 * 不 import electron：可以脱离应用单测（测试里起一个本地 http server 扮演 WebDAV）。
 */

import { createHash } from 'node:crypto'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest, type RequestOptions } from 'node:https'
import { basename } from 'node:path'
import { URL } from 'node:url'
import { t } from '../i18n'

export interface DavAuth {
  username: string
  password: string
}

/** 远端文件信息；`etag` 可能是空串（部分服务器不给） */
export interface DavEntry {
  exists: boolean
  etag: string
  size: number
  lastModified: string
}

export interface DavOptions extends DavAuth {
  /** 服务器根地址，如 https://dav.jianguoyun.com/dav */
  baseUrl: string
  timeoutMs?: number
  /** 允许自签 / 不受信任的证书（家用 NAS 常见）。默认 false */
  allowSelfSigned?: boolean
}

/**
 * 证书类错误的 code。这些错误对用户来说只有一个动作可做：确认是自己人 → 打开
 * 「允许自签证书」；甩一个 `DEPTH_ZERO_SELF_SIGNED_CERT` 出去等于没说。
 */
const CERT_ERRORS = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
])

function basicAuth(auth: DavAuth): string {
  return `Basic ${Buffer.from(`${auth.username}:${auth.password}`, 'utf8').toString('base64')}`
}

/** 把 baseUrl 与相对路径拼成绝对 URL（保留 baseUrl 里已有的路径前缀） */
export function joinUrl(baseUrl: string, relative: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  const rel = relative.replace(/^\/+/, '')
  return rel ? `${base}/${rel}` : base
}

interface RawResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  /** 保留原始字节：下载是二进制，任何提前的字符串转换都会损坏文件 */
  body: Buffer
}

/** 发一个请求；`body` 为 Buffer 时按流写出 */
function send(
  method: string,
  url: string,
  auth: DavAuth,
  opts: {
    body?: Buffer | string
    headers?: Record<string, string>
    timeoutMs?: number
    allowSelfSigned?: boolean
  } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const isHttps = u.protocol === 'https:'
    const fn = isHttps ? httpsRequest : httpRequest
    const options: RequestOptions = {
      method,
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      headers: {
        Authorization: basicAuth(auth),
        ...(opts.headers ?? {}),
      },
      timeout: opts.timeoutMs ?? 20_000,
      // 家用 NAS 基本是自签证书；只在这一层放开，不影响应用其它 HTTPS 请求
      ...(isHttps && opts.allowSelfSigned ? { rejectUnauthorized: false } : {}),
    }
    const req = fn(options, (res: IncomingMessage) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        )
      },
    )
    req.on('timeout', () => req.destroy(new Error(t('davMsg.timeout'))))
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (isHttps && !opts.allowSelfSigned && err.code && CERT_ERRORS.has(err.code)) {
        reject(new Error(t('davMsg.certUntrusted')))
        return
      }
      reject(err)
    })
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })
}

function headerOf(res: RawResponse, name: string): string {
  const v = res.headers[name.toLowerCase()]
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '')
}

/** 从 Multi-Status 里取一个属性；正则解析够用（正规 XML 库为这点需求不值得） */
function prop(xml: string, tag: string): string {
  const m = new RegExp(`<(?:[\\w-]+:)?${tag}[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, 'i').exec(xml)
  return m ? m[1].trim() : ''
}

export class WebDavClient {
  constructor(private readonly opts: DavOptions) {}

  /** 所有请求都从这里走：把 allowSelfSigned 与超时统一注入，避免某个方法漏传 */
  private call(
    method: string,
    url: string,
    opts: { body?: Buffer | string; headers?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<RawResponse> {
    return send(method, url, this.opts, { ...opts, allowSelfSigned: this.opts.allowSelfSigned })
  }

  /** 远端是否存在、以及版本标识 */
  async stat(relativePath: string): Promise<DavEntry> {
    const url = joinUrl(this.opts.baseUrl, relativePath)
    const body =
      '<?xml version="1.0" encoding="utf-8"?>' +
      '<d:propfind xmlns:d="DAV:"><d:prop>' +
      '<d:getetag/><d:getcontentlength/><d:getlastmodified/>' +
      '</d:prop></d:propfind>'

    const res = await this.call('PROPFIND', url, {
      body,
      headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
      timeoutMs: this.opts.timeoutMs,
    })

    if (res.status === 404) return { exists: false, etag: '', size: 0, lastModified: '' }
    const xml = res.body.toString('utf8')
    if (res.status !== 207 && res.status !== 200) {
      throw new Error(t('davMsg.propfindFailed', { status: res.status }) + (xml ? ` ${xml.slice(0, 120)}` : ''))
    }

    const etag = prop(xml, 'getetag').replace(/^W\//, '').replace(/^"|"$/g, '')
    const size = Number(prop(xml, 'getcontentlength') || headerOf(res, 'content-length') || 0)
    return {
      exists: true,
      etag,
      size: Number.isFinite(size) ? size : 0,
      lastModified: prop(xml, 'getlastmodified'),
    }
  }

  /** 建目录；已存在（405）视为成功 */
  async mkcol(relativePath: string): Promise<void> {
    const res = await this.call('MKCOL', joinUrl(this.opts.baseUrl, relativePath), {
      timeoutMs: this.opts.timeoutMs,
    })
    if (res.status === 201 || res.status === 200 || res.status === 405) return
    throw new Error(t('davMsg.mkcolFailed', { status: res.status }))
  }

  /**
   * 逐级建目录（WebDAV 的 MKCOL 一次只能建一层，和 CLI 的 mkdir 一个脾气）。
   * 返回**最后一次失败的原因**：NAS 的根是「共享文件夹列表」，在根上建目录会被拒，
   * 这时候如果只报「上传失败：HTTP 409」用户根本不知道该改哪个字段。
   */
  async ensureDir(relativeDir: string): Promise<string> {
    const parts = relativeDir.split('/').filter(Boolean)
    let acc = ''
    let lastError = ''
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part
      lastError = await this.mkcol(acc).then(
        () => '',
        (err: unknown) => (err instanceof Error ? err.message : String(err)),
      )
    }
    return lastError
  }

  async download(relativePath: string): Promise<Buffer> {
    const res = await this.call('GET', joinUrl(this.opts.baseUrl, relativePath), {
      timeoutMs: this.opts.timeoutMs,
    })
    if (res.status !== 200) throw new Error(t('davMsg.downloadHttp', { status: res.status }))
    return res.body
  }

  /**
   * 原子上传：先 PUT 到临时名，再 MOVE 覆盖目标。
   *
   * 直接 PUT 覆盖的窗口里若断网，远端会只剩半个文件 —— 而那正是"主库"。
   * 临时名带进程内唯一后缀，避免并发时互相踩。
   */
  async uploadAtomic(relativePath: string, data: Buffer): Promise<string> {
    const tmp = `${relativePath}.uploading-${Date.now().toString(36)}`
    const dir = relativePath.includes('/') ? relativePath.slice(0, relativePath.lastIndexOf('/')) : ''
    const dirError = dir ? await this.ensureDir(dir) : ''

    const put = await this.call('PUT', joinUrl(this.opts.baseUrl, tmp), {
      body: data,
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(data.length) },
      timeoutMs: Math.max(this.opts.timeoutMs ?? 20_000, 60_000),
    })
    if (put.status !== 201 && put.status !== 200 && put.status !== 204) {
      const hint = dirError && (put.status === 403 || put.status === 409) ? ` ${t('davMsg.dirHint')}` : ''
      throw new Error(t('davMsg.uploadHttp', { status: put.status }) + hint)
    }

    const move = await this.call('MOVE', joinUrl(this.opts.baseUrl, tmp), {
      headers: {
        Destination: joinUrl(this.opts.baseUrl, relativePath),
        Overwrite: 'T',
      },
      timeoutMs: this.opts.timeoutMs,
    })
    if (move.status === 201 || move.status === 204 || move.status === 200) return tmp

    // 服务器不支持 MOVE（少见）：退化为直接 PUT，并如实告知调用方
    const overwrite = await this.call('PUT', joinUrl(this.opts.baseUrl, relativePath), {
      body: data,
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(data.length) },
      timeoutMs: Math.max(this.opts.timeoutMs ?? 20_000, 60_000),
    })
    if (overwrite.status !== 201 && overwrite.status !== 200 && overwrite.status !== 204) {
      const hint = dirError && (overwrite.status === 403 || overwrite.status === 409) ? ` ${t('davMsg.dirHint')}` : ''
      throw new Error(
        t('davMsg.moveFailed', { move: move.status, overwrite: overwrite.status }) + hint,
      )
    }
    return relativePath
  }

  /** 测试连接：能 PROPFIND 到根就算通 */
  async test(): Promise<{ ok: boolean; message: string }> {
    try {
      await this.stat('')
      return { ok: true, message: t('davMsg.testOk') }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) }
    }
  }
}

/**
 * 粗判一个字节序列是不是 KDBX。
 *
 * 新设备"从远端恢复"时**还没有主密码**，没法用 `keepassxc-cli` 试读，
 * 所以只能校验文件头：sig1 固定 `0x9AA2D903`，sig2 小端为 `0xB54BFB66`（KDBX3）
 * 或 `0xB54BFB67`（KDBX4）。够挡住"下回来一个 HTML 错误页"这类事故。
 */
export function looksLikeKdbx(buf: Buffer): boolean {
  if (buf.length < 12) return false
  if (buf[0] !== 0x03 || buf[1] !== 0xd9 || buf[2] !== 0xa2 || buf[3] !== 0x9a) return false
  return buf[4] === 0x66 || buf[4] === 0x67
}

export function hashBuffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

/** 远端文件相对路径：`<remoteDir>/<库文件名>` */
export function remoteVaultPath(remoteDir: string, vaultPath: string): string {
  const dir = remoteDir.replace(/^\/+|\/+$/g, '')
  const name = basename(vaultPath) || 'main.kdbx'
  return dir ? `${dir}/${name}` : name
}
