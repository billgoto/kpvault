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
  it('长度正确且包含多类字符', () => {
    const p = generatePassword(24, true)
    expect(p).toHaveLength(24)
    expect(/[a-z]/.test(p)).toBe(true)
    expect(/[A-Z]/.test(p)).toBe(true)
    expect(/[0-9]/.test(p)).toBe(true)
  })

  it('两次生成不相同', () => {
    expect(generatePassword(20)).not.toBe(generatePassword(20))
  })
})

describe('本地桥（鉴权与协议）', () => {
  let handle: BridgeHandle | null = null
  let lastConfirm: { kind: string; title: string } | null = null
  let unlocked = true

  async function boot(confirmResult = true): Promise<string> {
    handle = await startBridge(
      {
        version: '0.1.0',
        isUnlocked: () => unlocked,
        lock: () => {
          unlocked = false
        },
        getEntries: entries,
        revealPassword: async (path) => `pw-for-${path}`,
        saveLogin: async (input) => `浏览器/${input.title}`,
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
    unlocked = true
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
})
