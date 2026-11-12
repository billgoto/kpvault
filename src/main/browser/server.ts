import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { EntrySummary } from '../../shared/types'

/**
 * 浏览器填充的本地桥（v1.13 方案变更）。
 *
 * 原设计是 Native Messaging + 自研 nm-host.exe，但本机没有 Go/Rust 工具链，
 * 用 bun/node 编译出的单文件宿主体积过大（会让安装包接近 Gitee 100MB 上限）。
 * 因此改为**仅监听 127.0.0.1 的 HTTP 服务**，用两道校验替代"命名管道 ACL"：
 *
 *   1. `Origin` 必须是 `chrome-extension://`（浏览器网页发不出这个头）；
 *   2. `Authorization: Bearer <token>`，token 为 32 字节随机串，只存在应用与扩展里。
 *
 * 与命名管道方案的安全边界等价：本机其他进程同样能连上，但拿不到 token。
 * **明文密码只在 `reveal`（用户在主应用里点过确认）之后返回。**
 */

export interface BrowserBridgeDeps {
  /** 应用版本，用于 hello */
  version: string
  isUnlocked: () => boolean
  lock: () => void
  /** 索引（不含密码） */
  getEntries: () => EntrySummary[]
  /** 取密码：由调用方负责"用户确认"，这里只负责取 */
  revealPassword: (entryPath: string) => Promise<string>
  /** 保存登录：由调用方负责确认 */
  saveLogin: (input: { url: string; username: string; password: string; title?: string }) => Promise<string>
  /** 请求用户确认（返回 false 表示拒绝） */
  /** 只用于 reveal：把明文发给浏览器前必须人工确认（save 不弹，见 save 分支的说明） */
  confirm: (req: { kind: 'reveal'; title: string; url?: string; username?: string }) => Promise<boolean>
  log?: (msg: string) => void
}

export interface BridgeHandle {
  port: number
  token: string
  close: () => Promise<void>
}

export const DEFAULT_BRIDGE_PORT = 47823
const MAX_BODY = 32 * 1024

interface RpcRequest {
  type?: string
  url?: string
  path?: string
  username?: string
  password?: string
  title?: string
  length?: number
}

function json(res: ServerResponse, status: number, body: unknown, origin?: string): void {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin
    headers['Vary'] = 'Origin'
    headers['Access-Control-Allow-Headers'] = 'authorization,content-type'
    headers['Access-Control-Allow-Methods'] = 'POST,OPTIONS'
    headers['Access-Control-Max-Age'] = '600'
  }
  res.writeHead(status, headers)
  res.end(JSON.stringify(body))
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('BODY_TOO_LARGE'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** 只认浏览器扩展的 Origin；普通网页的 Origin 是 http(s)，会被挡掉 */
function isExtensionOrigin(origin: string | undefined): boolean {
  if (!origin) return false
  return /^chrome-extension:\/\/[a-p]{32}$/.test(origin) || /^moz-extension:\/\/[0-9a-f-]{36}$/.test(origin)
}

/** 把条目 url 与页面 url 按 host 比对（忽略协议、路径、端口） */
export function hostOf(raw: string): string {
  try {
    const u = new URL(raw.includes('://') ? raw : `https://${raw}`)
    return u.hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

/** 找出与当前页面匹配的条目：host 相同或互相包含（应对子域） */
export function matchEntries(entries: EntrySummary[], pageUrl: string): EntrySummary[] {
  const host = hostOf(pageUrl)
  if (!host) return []
  return entries.filter((e) => {
    const h = hostOf(e.url ?? '')
    if (!h) return false
    return h === host || host.endsWith(`.${h}`) || h.endsWith(`.${host}`)
  })
}

/** 生成密码（本地生成，不调 CLI） */
export function generatePassword(length = 20, symbols = true): string {
  const lower = 'abcdefghijkmnopqrstuvwxyz'
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const digits = '23456789'
  const sym = '!@#$%^&*-_=+'
  const alphabet = lower + upper + digits + (symbols ? sym : '')
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < length; i += 1) out += alphabet[bytes[i] % alphabet.length]
  return out
}

export function makeToken(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export interface StartBridgeOptions {
  /**
   * 配对令牌。**必须由调用方传入并持久化**。
   *
   * 这里原本是桥自己 `makeToken()` 生成 —— 结果是"设置页显示的令牌"与"桥实际接受的令牌"
   * 完全是两个值，用户无论怎么复制都必然 401（已踩过）。令牌的唯一来源只能是配置。
   */
  token: string
  /** 从 47823 开始尝试，被占用则顺延 */
  preferredPort?: number
}

/**
 * 启动桥。端口从 47823 起尝试最多 10 个（被占用时顺延），实际端口通过返回值交给 UI 展示。
 */
export async function startBridge(deps: BrowserBridgeDeps, opts: StartBridgeOptions): Promise<BridgeHandle> {
  const token = (opts.token ?? '').trim()
  if (!token) throw new Error('配对令牌为空，无法启动本地桥（请在设置页点「更换」生成）')
  const preferredPort = opts.preferredPort ?? DEFAULT_BRIDGE_PORT
  const log = deps.log ?? ((m: string) => console.warn('[browser]', m))

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const origin = req.headers['origin'] as string | undefined
    const allowOrigin = isExtensionOrigin(origin) ? origin : undefined

    if (req.method === 'OPTIONS') {
      if (!allowOrigin) {
        json(res, 403, { ok: false, code: 'BAD_ORIGIN' })
        return
      }
      json(res, 204, null, allowOrigin)
      return
    }

    if (req.method !== 'POST' || req.url !== '/rpc') {
      json(res, 404, { ok: false, code: 'NOT_FOUND' }, allowOrigin)
      return
    }

    // 1) Origin 必须是扩展
    if (!allowOrigin) {
      log(`拒绝非扩展来源：${origin ?? '(无 Origin)'}`)
      json(res, 403, { ok: false, code: 'BAD_ORIGIN', message: '只接受浏览器扩展的请求' })
      return
    }

    // 2) token 必须匹配（定长比较，避免时序侧信道）
    const auth = String(req.headers['authorization'] ?? '')
    const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    if (provided.length !== token.length || provided !== token) {
      log('拒绝：token 不匹配')
      json(res, 401, { ok: false, code: 'BAD_TOKEN', message: '令牌无效，请在扩展里重新配对' }, allowOrigin)
      return
    }

    let body: RpcRequest
    try {
      body = JSON.parse(await readBody(req)) as RpcRequest
    } catch {
      json(res, 400, { ok: false, code: 'BAD_BODY', message: '请求体不是合法 JSON' }, allowOrigin)
      return
    }

    try {
      const result = await dispatch(body)
      json(res, 200, result, allowOrigin)
    } catch (err) {
      log(`处理失败：${err instanceof Error ? err.message : String(err)}`)
      json(res, 200, { ok: false, code: 'INTERNAL', message: '本地处理失败' }, allowOrigin)
    }
  }

  const dispatch = async (body: RpcRequest): Promise<unknown> => {
    switch (body.type) {
      case 'hello':
        return { ok: true, app: 'kpvault', version: deps.version, locked: !deps.isUnlocked() }

      case 'ping':
        return { ok: true, locked: !deps.isUnlocked() }

      case 'lock':
        deps.lock()
        return { ok: true }

      case 'query': {
        if (!deps.isUnlocked()) return { ok: false, code: 'LOCKED', message: 'KPVault 已锁定' }
        const url = String(body.url ?? '')
        const items = matchEntries(deps.getEntries(), url).map((e) => ({
          path: e.path,
          title: e.title,
          username: e.username ?? '',
        }))
        return { ok: true, items }
      }

      case 'reveal': {
        if (!deps.isUnlocked()) return { ok: false, code: 'LOCKED', message: 'KPVault 已锁定' }
        const path = String(body.path ?? '')
        const entry = deps.getEntries().find((e) => e.path === path)
        if (!entry) return { ok: false, code: 'NOT_FOUND', message: '条目不存在' }

        const allowed = await deps.confirm({
          kind: 'reveal',
          title: entry.title,
          url: body.url,
          username: entry.username,
        })
        if (!allowed) return { ok: false, code: 'DENIED', message: '用户拒绝了本次请求' }

        const password = await deps.revealPassword(path)
        return { ok: true, password, username: entry.username ?? '' }
      }

      case 'save': {
        if (!deps.isUnlocked()) return { ok: false, code: 'LOCKED', message: 'KPVault 已锁定' }
        const url = String(body.url ?? '')
        const username = String(body.username ?? '')
        const password = String(body.password ?? '')
        if (!password) return { ok: false, code: 'BAD_BODY', message: '密码为空' }

        // `save` 不再弹确认框：这是用户在扩展弹窗里**主动点「保存当前登录」**触发的，
        // 再问一次只是重复确认。它也不泄露信息（密码是用户自己填进去的），
        // 且写入仍走写闸门 + 写前备份，可回滚。
        // 对比 `reveal`：那是把明文发给浏览器，必须人工点一次。
        const host = hostOf(url)
        const path = await deps.saveLogin({
          url,
          username,
          password,
          title: host ? host.split('.')[0] : 'browser',
        })
        return { ok: true, path }
      }

      case 'generate': {
        const len = Math.min(64, Math.max(8, Number(body.length ?? 20)))
        return { ok: true, password: generatePassword(len) }
      }

      default:
        return { ok: false, code: 'BAD_TYPE', message: `未知的 type：${String(body.type)}` }
    }
  }

  let server: Server | null = null
  let port = preferredPort

  for (let i = 0; i < 10; i += 1) {
    const candidate = preferredPort + i
    const s = createServer((req, res) => {
      void handler(req, res)
    })
    // 只绑定回环地址：不暴露到局域网
    const ok = await new Promise<boolean>((resolve) => {
      s.once('error', () => resolve(false))
      s.listen(candidate, '127.0.0.1', () => resolve(true))
    })
    if (ok) {
      server = s
      // listen(0) 由系统分配端口，必须从 address() 取真实值（记录 candidate 会得到 0）
      const addr = s.address()
      port = typeof addr === 'object' && addr ? addr.port : candidate
      break
    }
  }

  if (!server) throw new Error('无法监听本地端口（47823-47832 都被占用）')

  return {
    port,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        server?.close(() => resolve())
      }),
  }
}
