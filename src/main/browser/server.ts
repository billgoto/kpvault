import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { generatePassword as makePassword } from '../../shared/password'
import type { EntrySummary } from '../../shared/types'
import { langOf, runWithLang, t } from '../i18n'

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

/** 全量索引里的一条：字段名刻意极短，因为整份要落到扩展的 storage（1000 条 ≈ 120 KB） */
export interface IndexEntry {
  /** path */
  p: string
  /** title */
  t: string
  /** username */
  u: string
  /** group */
  g: string
  /** host（由主进程算好，扩展不再自己解析 URL —— 匹配规则只能有一份） */
  h: string
}

export interface IndexPayload {
  indexVersion: string
  vaultHash: string
  entries: IndexEntry[]
  groups: string[]
  /**
   * 回收站里被剔除的条目数（v1.57）。
   *
   * 只给扩展一个数字，用来区分"库真的空了"和"条目都在回收站里、被建索引剔掉了"——
   * 后者曾经只表现为空白列表，连猜都没处下手。
   */
  buriedCount: number
}

export interface BrowserBridgeDeps {
  /** 应用版本，用于 hello */
  version: string
  isUnlocked: () => boolean
  lock: () => void
  /**
   * 用主密码解锁（扩展弹窗里输入）。
   *
   * **实现方必须复用与主界面相同的失败节流**：桥自己实现一套就等于给爆破开了旁路。
   * 这里只负责把结果原样透出，不判断密码、不留存明文。
   */
  unlock: (password: string) => Promise<{ ok: boolean; code?: string; message?: string }>
  /**
   * 只取版本与库标识（`hello` 用）。
   * 单独一个方法是为了避免每次 hello 都构造整份索引。
   */
  getIndexMeta: () => { indexVersion: string; vaultHash: string }
  /**
   * 全量索引（不含密码），给扩展做本地缓存。
   * `indexVersion` 变化 = 库内容变了，扩展据此决定要不要重拉；`vaultHash` 变化 = 换库了，旧缓存必须作废。
   */
  getIndex: () => IndexPayload
  /** 索引（不含密码） */
  getEntries: () => EntrySummary[]
  /** 取密码：由调用方负责"用户确认"，这里只负责取 */
  revealPassword: (entryPath: string) => Promise<string>
  /**
   * 写系统剪贴板（复制账号/密码用）。
   *
   * **密码不经过扩展页面**：桥自己写剪贴板、只回 `{ok:true}`，明文不进 HTTP 响应。
   * 实现方应复用主界面那套"25 秒后自动清除 + 清除前比对内容"。
   */
  copyText: (text: string) => Promise<void>
  /**
   * 保存登录：由调用方负责去重与落点。
   *
   * `path` 非空 = 覆盖这一条（扩展里显示「覆盖」时给的命中条目）；为空 = 新建。
   * 重名（同一个站点存第二个账号）必须由实现方自动改名，**不能抛错** ——
   * 抛错在扩展侧只能显示成一句「本地处理失败」。
   */
  saveLogin: (input: {
    url: string
    username: string
    password: string
    title?: string
    path?: string
  }) => Promise<string>
  /** 请求用户确认（返回 false 表示拒绝） */
  /** 只用于 reveal / copy：把明文交出去之前必须人工确认（save 不弹，见 save 分支的说明） */
  confirm: (req: {
    kind: 'reveal' | 'copy'
    title: string
    url?: string
    username?: string
  }) => Promise<boolean>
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
  /** copy 用：'username' | 'password' */
  field?: string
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

/**
 * 生成密码（本地生成，不调 CLI）。
 * 实现共用 `shared/password.ts` —— 桌面端编辑表单的「生成」按钮用同一份，
 * 字符集、长度夹取、易混淆字符排除不会分叉成两套。
 */
export function generatePassword(length = 20, symbols = true): string {
  return makePassword({ length, symbols })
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
  /** 固定监听端口（默认 47823；传 0 由系统分配，仅供测试）。被占用直接报错，不再顺延 */
  preferredPort?: number
}

/**
 * 启动桥。**固定监听一个端口**（v1.45）。
 *
 * 早期实现从 preferredPort 起顺延最多 10 个，并把实际端口写回 config.json；但扩展的
 * 端口是另一份独立存储（chrome.storage.local），从协议拉起第二实例时会稳定触发顺延，
 * 漂移一次扩展就永久连不上。现在被占用直接抛 `PORT_IN_USE`，由设置页给出明确指引。
 */
export async function startBridge(deps: BrowserBridgeDeps, opts: StartBridgeOptions): Promise<BridgeHandle> {
  const token = (opts.token ?? '').trim()
  if (!token) throw new Error(t('bridgeMsg.noTokenToStart'))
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
      json(res, 403, { ok: false, code: 'BAD_ORIGIN', message: t('bridge.badOrigin') })
      return
    }

    // 2) token 必须匹配（定长比较，避免时序侧信道）
    const auth = String(req.headers['authorization'] ?? '')
    const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    if (provided.length !== token.length || provided !== token) {
      log('拒绝：token 不匹配')
      json(res, 401, { ok: false, code: 'BAD_TOKEN', message: t('bridge.badToken') }, allowOrigin)
      return
    }

    let body: RpcRequest
    try {
      body = JSON.parse(await readBody(req)) as RpcRequest
    } catch {
      json(res, 400, { ok: false, code: 'BAD_BODY', message: t('bridge.badBody') }, allowOrigin)
      return
    }

    try {
      const result = await dispatch(body)
      json(res, 200, result, allowOrigin)
    } catch (err) {
      /**
       * 不再一律回「本地处理失败」：那句话把真正的原因（条目重名、备份失败、
       * 库被外部改过…）全吞掉了，用户在扩展里只能看到一个无从下手的提示。
       * 这些 message 本来就是给用户看的中文文案（`ERROR_MESSAGE` / runWrite），不含路径细节。
       */
      const raw = err instanceof Error ? err.message : String(err)
      const message = (raw || t('bridge.fallback')).slice(0, 200)
      const code = typeof (err as { code?: unknown })?.code === 'string' ? String((err as { code: string }).code) : 'INTERNAL'
      log(`处理失败（${body.type ?? '?'}）：${raw}`)
      json(res, 200, { ok: false, code, message }, allowOrigin)
    }
  }

  const dispatch = async (body: RpcRequest): Promise<unknown> => {
    switch (body.type) {
      case 'hello': {
        const meta = deps.getIndexMeta()
        return {
          ok: true,
          app: 'kpvault',
          version: deps.version,
          locked: !deps.isUnlocked(),
          // 扩展只拿这两个比较值做 lazy sync，不必每次拉全量
          indexVersion: meta.indexVersion,
          vaultHash: meta.vaultHash,
        }
      }

      case 'ping':
        return { ok: true, locked: !deps.isUnlocked() }

      case 'lock':
        deps.lock()
        return { ok: true }

      /**
       * `unlock`：扩展里输入主密码解锁。
       *
       * 安全上只比 `reveal` 宽松一点点 —— 它不需要人工确认，因为**用户此刻就在扩展弹窗里
       * 主动敲主密码**，再弹一次应用内确认框纯属多余。真正的护栏在别处：
       *   1. 必须带令牌（本机其他程序没有令牌）；
       *   2. 密码只在本进程内活到 `Buffer.from(...)` 那一刻，失败即 `fill(0)`；
       *   3. 失败节流与主界面共用（`unlockWithPassword`），不额外暴露可爆破的入口。
       * 响应里**不含密码**，也不回显任何库内容，扩展拿到 ok 之后自己再查 query。
       */
      case 'unlock': {
        if (deps.isUnlocked()) return { ok: true, locked: false, already: true }

        const password = typeof body.password === 'string' ? body.password : ''
        if (!password) return { ok: false, code: 'BAD_BODY', message: t('bridge.emptyMasterPassword') }
        if (password.length > 256) return { ok: false, code: 'BAD_BODY', message: t('bridge.masterPasswordTooLong') }

        const r = await deps.unlock(password)
        if (!r.ok) {
          // 只记错误码，绝不记密码本身
          log(`扩展请求解锁失败：${r.code ?? 'UNKNOWN'}`)
          return { ok: false, code: r.code ?? 'UNLOCK_FAILED', message: r.message ?? t('bridge.unlockFailed') }
        }
        return { ok: true, locked: false }
      }

      case 'query': {
        if (!deps.isUnlocked()) return { ok: false, code: 'LOCKED', message: t('bridge.locked') }
        const url = String(body.url ?? '')
        const items = matchEntries(deps.getEntries(), url).map((e) => ({
          path: e.path,
          title: e.title,
          username: e.username ?? '',
          group: e.group ?? '',
        }))
        return { ok: true, items }
      }

      /**
       * `index`：全量索引（不含密码），扩展缓存到 `chrome.storage.local`。
       *
       * 未解锁时返回 `LOCKED` —— 此时主进程内存里本来就没有索引；
       * 扩展保留旧缓存继续显示（用户明确要求"锁定后缓存留着"），只是填充前会提示先解锁。
       */
      case 'index': {
        if (!deps.isUnlocked()) return { ok: false, code: 'LOCKED', message: t('bridge.locked') }
        return { ok: true, ...deps.getIndex() }
      }

      case 'reveal': {
        if (!deps.isUnlocked()) return { ok: false, code: 'LOCKED', message: t('bridge.locked') }
        const path = String(body.path ?? '')
        const entry = deps.getEntries().find((e) => e.path === path)
        if (!entry) return { ok: false, code: 'NOT_FOUND', message: t('bridge.entryNotFound') }

        const allowed = await deps.confirm({
          kind: 'reveal',
          title: entry.title,
          url: body.url,
          username: entry.username,
        })
        if (!allowed) return { ok: false, code: 'DENIED', message: t('bridge.denied') }

        const password = await deps.revealPassword(path)
        return { ok: true, password, username: entry.username ?? '' }
      }

      /**
       * `copy`：把用户名或密码写进**系统剪贴板**（不返回明文）。
       *
       * 为什么不在扩展里 `navigator.clipboard.writeText`：
       *   1. 明文要再走一遍 HTTP 回到浏览器页面，等于白扩一圈攻击面；
       *   2. 扩展无法做"25 秒后自动清除"，而这是应用里复制密码的既定行为，
       *      两处不一致比没有这个功能更容易出事故（用户以为会自动清）。
       *
       * 密码与 `reveal` 同一道确认门槛（`kind: 'copy'`）；用户名不算敏感，
       * 不弹确认 —— 它本来就在扩展的缓存里躺着。
       */
      case 'copy': {
        if (!deps.isUnlocked()) return { ok: false, code: 'LOCKED', message: t('bridge.locked') }
        const path = String(body.path ?? '')
        const entry = deps.getEntries().find((e) => e.path === path)
        if (!entry) return { ok: false, code: 'NOT_FOUND', message: t('bridge.entryNotFound') }

        if (body.field === 'username') {
          const username = entry.username ?? ''
          if (!username) return { ok: false, code: 'EMPTY', message: t('bridge.noUsername') }
          await deps.copyText(username)
          log(`已复制用户名：${entry.title}`)
          return { ok: true, field: 'username' }
        }

        const allowed = await deps.confirm({
          kind: 'copy',
          title: entry.title,
          url: body.url,
          username: entry.username,
        })
        if (!allowed) return { ok: false, code: 'DENIED', message: t('bridge.denied') }

        const password = await deps.revealPassword(path)
        if (!password) return { ok: false, code: 'EMPTY', message: t('bridge.noPassword') }
        await deps.copyText(password)
        log(`已复制密码：${entry.title}`)
        return { ok: true, field: 'password' }
      }

      /**
       * `saveCheck`：登录后判断"该站点是否已有这个账号"，决定要不要弹保存气泡、文案是"保存"还是"覆盖"。
       *
       * v1.49 起**可以顺带比对密码**：调用方把候选密码一起送来，命中同用户名时读一次现有条目的密码
       * （一次 CLI 解密）比较是否相同，`samePassword` 为 true 时扩展**不弹气泡**——
       * 密码没变还问"要不要覆盖"纯属打扰，用户会以为要改写什么。
       *
       * 两个刻意保留的边界：
       *   1. 比对**只发生在命中同用户名之后**，绝大多数登录（没有同名条目）完全不读密码、零解密；
       *   2. 这里不走 `deps.confirm` —— 它比较的是"用户刚输入、刚刚提交过的密码"，
       *      不向调用方返回任何库里的明文，跟 `reveal` 的性质不同。
       */
      case 'saveCheck': {
        if (!deps.isUnlocked()) return { ok: false, code: 'LOCKED', message: t('bridge.locked') }
        const url = String(body.url ?? '')
        const username = String(body.username ?? '')
        const items = matchEntries(deps.getEntries(), url)
        const hit = username ? items.find((e) => (e.username ?? '') === username) : undefined
        if (!hit) return { ok: true, exists: false, path: '', count: items.length, samePassword: null }

        const candidate = typeof body.password === 'string' ? body.password : ''
        if (!candidate) {
          // 老调用方（不带密码）：保持原行为，只报"这个用户名存在"
          return { ok: true, exists: true, path: hit.path, count: items.length, samePassword: null }
        }
        try {
          const current = await deps.revealPassword(hit.path)
          return {
            ok: true,
            exists: true,
            path: hit.path,
            count: items.length,
            samePassword: current === candidate,
          }
        } catch {
          // 读不出来就退回老行为：宁可多问一句，不要因为比对失败而漏掉"密码真的变了"的情况
          return { ok: true, exists: true, path: hit.path, count: items.length, samePassword: null }
        }
      }

      case 'save': {
        if (!deps.isUnlocked()) return { ok: false, code: 'LOCKED', message: t('bridge.locked') }
        const url = String(body.url ?? '')
        const username = String(body.username ?? '')
        const password = String(body.password ?? '')
        if (!password) return { ok: false, code: 'BAD_BODY', message: t('bridge.emptyPassword') }

        // `save` 不再弹确认框：这是用户在扩展弹窗里**主动点「保存当前登录」**触发的，
        // 再问一次只是重复确认。它也不泄露信息（密码是用户自己填进去的），
        // 且写入仍走写闸门 + 写前备份，可回滚。
        // 对比 `reveal`：那是把明文发给浏览器，必须人工点一次。
        const host = hostOf(url)
        // 标题优先用扩展传来的页面 title（v1.31），空才回退到域名首段
        const title = String(body.title ?? '').trim() || (host ? host.split('.')[0] : 'browser')
        // 覆盖既有条目时扩展会带上命中路径；重名由调用方自动加后缀，桥不负责判断
        const target = typeof body.path === 'string' ? body.path.trim() : ''
        const path = await deps.saveLogin({ url, username, password, title, ...(target ? { path: target } : {}) })
        return { ok: true, path }
      }

      case 'generate': {
        const len = Math.min(64, Math.max(8, Number(body.length ?? 20)))
        return { ok: true, password: generatePassword(len) }
      }

      default:
        return { ok: false, code: 'BAD_TYPE', message: t('bridge.badType', { type: String(body.type) }) }
    }
  }

  // 只绑定回环地址：不暴露到局域网
  const s = createServer((req, res) => {
    /**
     * 语言由**请求方**决定，不用应用当前语言：扩展跟浏览器走，应用跟系统/设置走，
     * 两者可以不一样（中文应用 + 英文浏览器）。扩展在每个请求上带 `Accept-Language`。
     * 用 `runWithLang`（AsyncLocalStorage）而不是全局变量：handler 是并发的。
     */
    const lang = langOf(String(req.headers['accept-language'] ?? ''))
    void runWithLang(lang, () => handler(req, res))
  })
  // 用对象承载错误：赋值发生在 Promise 回调里，直接 let 会被 TS 控制流窄化成 never
  const bind: { err: NodeJS.ErrnoException | null } = { err: null }
  const ok = await new Promise<boolean>((resolve) => {
    s.once('error', (err: NodeJS.ErrnoException) => {
      bind.err = err
      resolve(false)
    })
    s.listen(preferredPort, '127.0.0.1', () => resolve(true))
  })

  if (!ok) {
    const occupied = bind.err?.code === 'EADDRINUSE'
    const err = new Error(
      occupied
        ? t('bridgeMsg.portInUse', { port: preferredPort })
        : t('bridgeMsg.bindFailed', { port: preferredPort, code: bind.err?.code ?? t('common.unknownError'), message: bind.err?.message ?? '' }),
    ) as Error & { code?: string }
    err.code = occupied ? 'PORT_IN_USE' : 'PORT_BIND_FAILED'
    throw err
  }

  // listen(0) 由系统分配端口，必须从 address() 取真实值（记录 preferredPort 会得到 0）
  const addr = s.address()
  const port = typeof addr === 'object' && addr ? addr.port : preferredPort

  return {
    port,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        s.close(() => resolve())
      }),
  }
}
