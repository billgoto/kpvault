import { afterEach, describe, expect, it } from 'vitest'
import { generatePassword, hostOf, matchEntries, startBridge, type BridgeHandle } from './server'
import type { EntrySummary } from '../../shared/types'

const EXT_ORIGIN = 'chrome-extension://hcddmabpjgkbegdkmhafeimkflocedhd'
/** 固定测试令牌：用来证明"桥接受的是调用方传入的令牌"，而不是自己另生成一个 */
const TEST_TOKEN = 'a'.repeat(64)

function entries(): EntrySummary[] {
  return [
    { path: 'work/github', group: 'work', title: 'GitHub', username: 'alice', url: 'https://github.com/login' },
    { path: 'mail', group: '', title: '邮箱', username: 'bob', url: 'https://mail.example.com' },
    { path: 'no-url', group: '', title: '没有网址', username: '' },
  ]
}

describe('hostOf / matchEntries', () => {
  it('按 host 匹配，忽略协议/路径/www', () => {
    expect(hostOf('https://www.github.com/login')).toBe('github.com')
    expect(hostOf('github.com')).toBe('github.com')
    const m = matchEntries(entries(), 'https://github.com/session')
    expect(m.map((e) => e.title)).toEqual(['GitHub'])
  })

  it('支持子域互相匹配', () => {
    const m = matchEntries(entries(), 'https://gist.github.com/x')
    expect(m.length).toBe(1)
  })

  it('没有 url 的条目不参与匹配', () => {
    const m = matchEntries(entries(), 'https://anything.com')
    expect(m.find((e) => e.title === '没有网址')).toBeUndefined()
  })

  it('无法解析的 URL 返回空', () => {
    expect(matchEntries(entries(), 'not a url at all')).toEqual([])
  })
})

describe('generatePassword', () => {
  it('长度正确，且只由字母数字符号组成', () => {
    const p = generatePassword(24, true)
    expect(p).toHaveLength(24)
    expect(p).toMatch(/^[A-Za-z0-9!@#$%^&*\-_=+]+$/)
    // 刻意不断言"一次生成里四类字符齐全"：它是**均匀抽取**，24 位里没有数字的概率约 3%，
    // 单次断言等于给测试装了个随机炸弹（本仓库已因此偶发红过两次）。
    // 想验证字符集真的用到了，看多次采样的覆盖面。
    const many = Array.from({ length: 50 }, () => generatePassword(24, true)).join('')
    expect(many).toMatch(/[0-9]/)
    expect(many).toMatch(/[!@#$%^&*\-_=+]/)
  })

  it('两次生成不相同', () => {
    expect(generatePassword(20)).not.toBe(generatePassword(20))
  })
})

describe('本地桥（鉴权与协议）', () => {
  let handle: BridgeHandle | null = null
  let lastConfirm: { kind: string; title: string } | null = null
  /** copyText 收到的明文（断言"写进剪贴板的是什么"） */
  let copied: string[] = []
  let unlocked = true
  let unlockCalls = 0
  let lastPassword = ''
  /** 让测试决定 unlock 的结果：桥只负责透传，不解密也不判断密码 */
  let unlockResult: { ok: boolean; code?: string; message?: string } = { ok: true }
  /** 索引版本：测试里手动 bump，模拟"库变了" */
  let indexRev = 0
  let rev = 'rev1'
  /** saveLogin 收到的入参：断言"覆盖时有没有把命中路径转给主进程" */
  let lastSaveLogin: { url: string; username: string; password: string; title?: string; path?: string } | null = null
  /** 让测试模拟 saveLogin 抛错（条目重名、备份失败…） */
  let saveLoginError = ''

  async function boot(confirmResult = true): Promise<string> {
    handle = await startBridge(
      {
        version: '0.1.0',
        isUnlocked: () => unlocked,
        lock: () => {
          unlocked = false
        },
        unlock: async (password) => {
          unlockCalls += 1
          lastPassword = password
          if (unlockResult.ok) unlocked = true
          return unlockResult
        },
        getIndexMeta: () => ({ indexVersion: `${rev}-${indexRev}`, vaultHash: 'hash1' }),
        getIndex: () => ({
          indexVersion: `${rev}-${indexRev}`,
          vaultHash: 'hash1',
          buriedCount: 0,
          entries: entries().map((e) => ({
            p: e.path,
            t: e.title,
            u: e.username ?? '',
            g: e.group ?? '',
            h: e.url ? new URL(e.url).hostname : '',
          })),
          groups: ['work'],
        }),
        getEntries: entries,
        revealPassword: async (path) => `pw-for-${path}`,
        copyText: async (text) => {
          copied.push(text)
        },
        saveLogin: async (input) => {
          lastSaveLogin = input
          if (saveLoginError) throw new Error(saveLoginError)
          return input.path ? input.path : `浏览器/${input.title}`
        },
        confirm: async (req) => {
          lastConfirm = { kind: req.kind, title: req.title }
          return confirmResult
        },
        log: () => {},
      },
      { token: TEST_TOKEN, preferredPort: 0 }, // 端口 0 = 系统分配，避免与真实应用抢占
    )
    return `http://127.0.0.1:${handle.port}/rpc`
  }

  afterEach(async () => {
    await handle?.close()
    handle = null
    lastConfirm = null
    copied = []
    unlocked = true
    unlockCalls = 0
    lastPassword = ''
    unlockResult = { ok: true }
    lastSaveLogin = null
    saveLoginError = ''
  })

  function call(url: string, body: unknown, opts: { origin?: string; token?: string } = {}) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (opts.origin !== undefined) headers['Origin'] = opts.origin
    if (opts.token !== undefined) headers['Authorization'] = `Bearer ${opts.token}`
    return fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
  }

  it('没有 Origin → 403（网页发不出扩展 Origin，这道拦住普通页面）', async () => {
    const url = await boot()
    const res = await call(url, { type: 'ping' })
    expect(res.status).toBe(403)
  })

  it('普通网页 Origin → 403', async () => {
    const url = await boot()
    const res = await call(url, { type: 'ping' }, { origin: 'https://evil.example.com' })
    expect(res.status).toBe(403)
  })

  it('扩展 Origin 但令牌错误 → 401', async () => {
    const url = await boot()
    const res = await call(url, { type: 'ping' }, { origin: EXT_ORIGIN, token: 'deadbeef' })
    expect(res.status).toBe(401)
  })

  it('桥使用的是调用方传入的令牌（回归：曾自己 makeToken 导致设置页令牌永远不匹配）', async () => {
    await boot()
    expect(handle!.token).toBe(TEST_TOKEN)
  })

  it('扩展 Origin + 正确令牌 → hello/ping 正常', async () => {
    const url = await boot()
    const token = TEST_TOKEN
    const hello = await call(url, { type: 'hello' }, { origin: EXT_ORIGIN, token })
    expect(hello.status).toBe(200)
    const body = (await hello.json()) as { ok: boolean; app: string; locked: boolean }
    expect(body.ok).toBe(true)
    expect(body.app).toBe('kpvault')
    expect(body.locked).toBe(false)
  })

  it('query 返回匹配条目的候选（不含密码）', async () => {
    const url = await boot()
    const res = await call(
      url,
      { type: 'query', url: 'https://github.com/session' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; items: Array<Record<string, unknown>> }
    expect(body.ok).toBe(true)
    expect(body.items).toHaveLength(1)
    expect(body.items[0]!['title']).toBe('GitHub')
    expect(body.items[0]!['password']).toBeUndefined()
  })

  it('未锁定时 reveal 需要确认；拒绝则不返回密码', async () => {
    const url = await boot(false)
    const res = await call(
      url,
      { type: 'reveal', path: 'work/github', url: 'https://github.com' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; code: string; password?: string }
    expect(body.ok).toBe(false)
    expect(body.code).toBe('DENIED')
    expect(body.password).toBeUndefined()
    expect(lastConfirm?.kind).toBe('reveal')
  })

  it('确认后 reveal 返回密码', async () => {
    const url = await boot(true)
    const res = await call(
      url,
      { type: 'reveal', path: 'work/github', url: 'https://github.com' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; password: string; username: string }
    expect(body.ok).toBe(true)
    expect(body.password).toBe('pw-for-work/github')
    expect(body.username).toBe('alice')
  })

  it('copy 密码：走确认、写剪贴板，响应里不含明文', async () => {
    const url = await boot(true)
    const res = await call(
      url,
      { type: 'copy', path: 'work/github', field: 'password', url: 'https://github.com' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; field: string; password?: string }
    expect(body.ok).toBe(true)
    expect(body.field).toBe('password')
    // 关键：明文只进剪贴板，不回传给扩展
    expect(body.password).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('pw-for')
    expect(copied).toEqual(['pw-for-work/github'])
    expect(lastConfirm?.kind).toBe('copy')
  })

  it('copy 密码被拒绝时一个字都不写剪贴板', async () => {
    const url = await boot(false)
    const res = await call(
      url,
      { type: 'copy', path: 'work/github', field: 'password' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; code: string }
    expect(body.ok).toBe(false)
    expect(body.code).toBe('DENIED')
    expect(copied).toEqual([])
  })

  it('copy 用户名不弹确认（它本来就在扩展缓存里）', async () => {
    const url = await boot(false) // 即使确认框会拒绝
    const res = await call(
      url,
      { type: 'copy', path: 'work/github', field: 'username' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; field: string }
    expect(body.ok).toBe(true)
    expect(body.field).toBe('username')
    expect(copied).toEqual(['alice'])
    expect(lastConfirm).toBeNull()
  })

  it('锁定后 copy 直接拒绝（不弹确认、不写剪贴板）', async () => {
    const url = await boot(true)
    unlocked = false
    const res = await call(
      url,
      { type: 'copy', path: 'work/github', field: 'password' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; code: string }
    expect(body.code).toBe('LOCKED')
    expect(copied).toEqual([])
    expect(lastConfirm).toBeNull()
  })

  it('copy 不存在的条目 → NOT_FOUND', async () => {
    const url = await boot(true)
    const res = await call(
      url,
      { type: 'copy', path: 'work/nope', field: 'username' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; code: string }
    expect(body.code).toBe('NOT_FOUND')
    expect(copied).toEqual([])
  })

  it('锁定状态下 query / reveal 直接拒绝（连确认都不弹）', async () => {
    const url = await boot()
    unlocked = false
    const res = await call(
      url,
      { type: 'query', url: 'https://github.com' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; code: string }
    expect(body.ok).toBe(false)
    expect(body.code).toBe('LOCKED')
    expect(lastConfirm).toBeNull()
  })

  it('save 不弹确认（用户在扩展里主动点的），直接写入', async () => {
    const url = await boot(false) // 即使 confirm 一律拒绝，也不应影响 save
    const res = await call(
      url,
      { type: 'save', url: 'https://x.com', username: 'u', password: 'p' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; path: string }
    expect(body.ok).toBe(true)
    expect(lastConfirm).toBeNull()
  })

  it('save 密码为空时拒绝', async () => {
    const url = await boot()
    const res = await call(
      url,
      { type: 'save', url: 'https://x.com', username: 'u', password: '' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; code: string }
    expect(body.ok).toBe(false)
    expect(body.code).toBe('BAD_BODY')
  })

  it('save 用页面标题当条目名；没传才回退到域名首段（v1.31）', async () => {
    const url = await boot()

    const withTitle = await call(
      url,
      { type: 'save', url: 'https://github.com/login', username: 'u', password: 'p', title: '登录 - GitHub' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    expect(((await withTitle.json()) as { path: string }).path).toBe('浏览器/登录 - GitHub')

    const noTitle = await call(
      url,
      { type: 'save', url: 'https://github.com/login', username: 'u', password: 'p' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    expect(((await noTitle.json()) as { path: string }).path).toBe('浏览器/github')
  })

  it('save 带上命中路径时原样转给主进程（扩展点「覆盖」走的是改写，不是新建）', async () => {
    const url = await boot()
    const res = await call(
      url,
      {
        type: 'save',
        url: 'https://github.com/login',
        username: 'alice',
        password: 'p2',
        title: '登录 - GitHub',
        path: 'work/github',
      },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; path: string }
    expect(body.ok).toBe(true)
    expect(body.path).toBe('work/github')
    expect(lastSaveLogin?.path).toBe('work/github')
  })

  it('save 不带 path 时不传 path 字段（新建）', async () => {
    const url = await boot()
    await call(
      url,
      { type: 'save', url: 'https://github.com/login', username: 'alice', password: 'p2', title: '登录 - GitHub' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    expect(lastSaveLogin?.path).toBeUndefined()
  })

  it('处理失败时回真实原因，不再一律「本地处理失败」（回归：重名/备份失败全都看不到）', async () => {
    const url = await boot()
    saveLoginError = '操作失败，请查看日志'
    const res = await call(
      url,
      { type: 'save', url: 'https://github.com/login', username: 'alice', password: 'p2', title: 'GitHub' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; code: string; message: string }
    expect(body.ok).toBe(false)
    expect(body.code).toBe('INTERNAL')
    expect(body.message).toBe('操作失败，请查看日志')
    expect(body.message).not.toBe('本地处理失败')
  })

  it('未知 type → BAD_TYPE，不崩', async () => {
    const url = await boot()
    const res = await call(url, { type: 'rm -rf' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    const body = (await res.json()) as { ok: boolean; code: string }
    expect(body.ok).toBe(false)
    expect(body.code).toBe('BAD_TYPE')
  })

  it('generate 限制长度在 8..64', async () => {
    const url = await boot()
    const res = await call(url, { type: 'generate', length: 999 }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    const body = (await res.json()) as { ok: boolean; password: string }
    expect(body.ok).toBe(true)
    expect(body.password.length).toBe(64)
  })

  it('OPTIONS 预检在合法 Origin 下放行', async () => {
    const url = await boot()
    const res = await fetch(url, { method: 'OPTIONS', headers: { Origin: EXT_ORIGIN } })
    expect([200, 204]).toContain(res.status)
  })

  // ---- 扩展内解锁（v1.20） ----

  it('锁定 + 正确主密码 → unlock 成功，随后 query 可用', async () => {
    const url = await boot()
    unlocked = false
    const res = await call(url, { type: 'unlock', password: 'master-pw' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    const body = (await res.json()) as { ok: boolean; locked: boolean; password?: unknown }
    expect(body.ok).toBe(true)
    expect(body.locked).toBe(false)
    expect(body.password).toBeUndefined() // 响应里绝不带密码
    expect(lastPassword).toBe('master-pw')

    const q = await call(url, { type: 'query', url: 'https://github.com' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    const qb = (await q.json()) as { ok: boolean; items: unknown[] }
    expect(qb.ok).toBe(true)
    expect(qb.items).toHaveLength(1)
  })

  it('主密码错误：把实现的错误码原样透出，且保持锁定', async () => {
    const url = await boot()
    unlocked = false
    unlockResult = { ok: false, code: 'INVALID_PASSWORD', message: '密码错误' }
    const res = await call(url, { type: 'unlock', password: 'wrong' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    const body = (await res.json()) as { ok: boolean; code: string }
    expect(body.ok).toBe(false)
    expect(body.code).toBe('INVALID_PASSWORD')
    expect(unlocked).toBe(false)
  })

  it('节流中：UNLOCK_THROTTLED 原样返回（桥不自己发明一条旁路）', async () => {
    const url = await boot()
    unlocked = false
    unlockResult = { ok: false, code: 'UNLOCK_THROTTLED', message: '尝试过于频繁，请 4 秒后再试' }
    const res = await call(url, { type: 'unlock', password: 'x' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    const body = (await res.json()) as { ok: boolean; code: string; message: string }
    expect(body.code).toBe('UNLOCK_THROTTLED')
    expect(body.message).toContain('4 秒')
  })

  it('空密码 → BAD_BODY，且根本不调用实现（省一次 KDF）', async () => {
    const url = await boot()
    unlocked = false
    const res = await call(url, { type: 'unlock', password: '' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    const body = (await res.json()) as { ok: boolean; code: string }
    expect(body.code).toBe('BAD_BODY')
    expect(unlockCalls).toBe(0)
  })

  it('已解锁时 unlock 直接返回，不重复解密', async () => {
    const url = await boot()
    const res = await call(url, { type: 'unlock', password: 'whatever' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    const body = (await res.json()) as { ok: boolean; already?: boolean }
    expect(body.ok).toBe(true)
    expect(body.already).toBe(true)
    expect(unlockCalls).toBe(0)
  })

  it('unlock 也要求令牌：没有令牌连解锁都不给', async () => {
    const url = await boot()
    unlocked = false
    const res = await call(url, { type: 'unlock', password: 'master-pw' }, { origin: EXT_ORIGIN })
    expect(res.status).toBe(401)
    expect(unlockCalls).toBe(0)
  })

  // ---- 扩展缓存（v1.21：index + hello 版本） ----

  it('hello 带 indexVersion / vaultHash，扩展靠它做 lazy sync', async () => {
    const url = await boot()
    const res = await call(url, { type: 'hello' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    const body = (await res.json()) as {
      ok: boolean
      version: string
      indexVersion: string
      vaultHash: string
      locked: boolean
    }
    expect(body.ok).toBe(true)
    expect(body.version).toBe('0.1.0') // app 版本，不能和索引版本混用
    expect(body.indexVersion).toBe('rev1-0')
    expect(body.vaultHash).toBe('hash1')
    expect(body.locked).toBe(false)
  })

  it('index 返回不含密码的全量索引（含主进程算好的 host）', async () => {
    const url = await boot()
    const res = await call(url, { type: 'index' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    const body = (await res.json()) as {
      ok: boolean
      indexVersion: string
      vaultHash: string
      entries: Array<Record<string, unknown>>
      groups: string[]
    }
    expect(body.ok).toBe(true)
    expect(body.entries).toHaveLength(3)
    expect(body.groups).toEqual(['work'])
    const github = body.entries.find((e) => e['p'] === 'work/github')!
    expect(github).toEqual({ p: 'work/github', t: 'GitHub', u: 'alice', g: 'work', h: 'github.com' })
    // 整份索引里不许出现任何密码字段
    expect(JSON.stringify(body)).not.toContain('password')
  })

  it('未解锁时 index 返回 LOCKED（扩展保留旧缓存）', async () => {
    const url = await boot()
    unlocked = false
    const res = await call(url, { type: 'index' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    const body = (await res.json()) as { ok: boolean; code: string }
    expect(body.ok).toBe(false)
    expect(body.code).toBe('LOCKED')
  })

  it('库变化后 indexVersion 跟着变（缓存据此重拉）', async () => {
    const url = await boot()
    const before = (await (
      await call(url, { type: 'hello' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    ).json()) as { indexVersion: string }

    indexRev += 1
    const after = (await (
      await call(url, { type: 'hello' }, { origin: EXT_ORIGIN, token: TEST_TOKEN })
    ).json()) as { indexVersion: string }

    expect(after.indexVersion).not.toBe(before.indexVersion)
  })

  // ---- 保存气泡（v1.21：saveCheck） ----

  it('saveCheck：同站点同用户名 → exists=true 并给出 path', async () => {
    const url = await boot()
    const res = await call(
      url,
      { type: 'saveCheck', url: 'https://github.com/login', username: 'alice' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; exists: boolean; path: string }
    expect(body.ok).toBe(true)
    expect(body.exists).toBe(true)
    expect(body.path).toBe('work/github')
  })

  it('saveCheck：新用户名 → exists=false（气泡显示"保存新账号"）', async () => {
    const url = await boot()
    const res = await call(
      url,
      { type: 'saveCheck', url: 'https://github.com/login', username: 'bob' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; exists: boolean }
    expect(body.ok).toBe(true)
    expect(body.exists).toBe(false)
  })

  it('saveCheck：不带密码时保持老行为（samePassword=null，不弹确认框）', async () => {
    const url = await boot()
    const res = await call(
      url,
      { type: 'saveCheck', url: 'https://github.com/login', username: 'alice' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { exists: boolean; samePassword: boolean | null }
    expect(body.exists).toBe(true)
    expect(body.samePassword).toBeNull()
    expect(lastConfirm).toBeNull()
  })

  it('saveCheck：带上的密码与库里一致 → samePassword=true（扩展据此不打扰）', async () => {
    const url = await boot(true)
    const res = await call(
      url,
      { type: 'saveCheck', url: 'https://github.com/login', username: 'alice', password: 'pw-for-work/github' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; exists: boolean; samePassword: boolean }
    expect(body.ok).toBe(true)
    expect(body.exists).toBe(true)
    expect(body.samePassword).toBe(true)
    // 比对不该触发"是否允许取密码"的人工确认：它不向调用方交出任何明文
    expect(lastConfirm).toBeNull()
  })

  it('saveCheck：密码变了 → samePassword=false（气泡显示"覆盖"）', async () => {
    const url = await boot(true)
    const res = await call(
      url,
      { type: 'saveCheck', url: 'https://github.com/login', username: 'alice', password: 'brand-new' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { samePassword: boolean }
    expect(body.samePassword).toBe(false)
  })

  it('saveCheck：没有同名条目时不读密码（samePassword=null）', async () => {
    const url = await boot(true)
    const res = await call(
      url,
      { type: 'saveCheck', url: 'https://github.com/login', username: 'bob', password: 'x' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { exists: boolean; samePassword: boolean | null }
    expect(body.exists).toBe(false)
    expect(body.samePassword).toBeNull()
  })

  it('saveCheck：锁定态直接拒绝', async () => {
    const url = await boot()
    unlocked = false
    const res = await call(
      url,
      { type: 'saveCheck', url: 'https://github.com', username: 'alice' },
      { origin: EXT_ORIGIN, token: TEST_TOKEN },
    )
    const body = (await res.json()) as { ok: boolean; code: string }
    expect(body.code).toBe('LOCKED')
  })
})
