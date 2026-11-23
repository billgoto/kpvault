import { describe, expect, it } from 'vitest'
import { startBridge, type BrowserBridgeDeps } from './server'

const TOKEN = 'a'.repeat(64)

function deps(): BrowserBridgeDeps {
  return {
    version: 'test',
    isUnlocked: () => true,
    lock: () => {},
    unlock: async () => ({ ok: true }),
    getIndexMeta: () => ({ indexVersion: 'v1', vaultHash: 'h1' }),
    getIndex: () => ({ indexVersion: 'v1', vaultHash: 'h1', entries: [], groups: [], buriedCount: 0 }),
    getEntries: () => [],
    revealPassword: async () => '',
    copyText: async () => {},
    saveLogin: async () => '',
    confirm: async () => true,
    log: () => {},
  }
}

/**
 * v1.45 回归：端口必须固定，绝不能顺延。
 *
 * 旧实现从 preferredPort 起尝试 10 个端口并把实际端口写回 config.json，但扩展的端口
 * 存在 chrome.storage.local，两边一旦错开就永久连不上（从协议拉起第二实例时稳定复现）。
 */
describe('本地桥端口固定', () => {
  it('preferredPort: 0 仍由系统分配并返回真实端口（供其它测试复用）', async () => {
    const h = await startBridge(deps(), { token: TOKEN, preferredPort: 0 })
    try {
      expect(h.port).toBeGreaterThan(0)
    } finally {
      await h.close()
    }
  })

  it('端口被占用时抛 PORT_IN_USE，不再顺延到 +1', async () => {
    const first = await startBridge(deps(), { token: TOKEN, preferredPort: 0 })
    try {
      let err: unknown
      try {
        // 若还在顺延，这里会安静地绑到 first.port + 1 而不会抛错
        const second = await startBridge(deps(), { token: TOKEN, preferredPort: first.port })
        await second.close()
      } catch (e) {
        err = e
      }
      expect(err).toBeInstanceOf(Error)
      const e = err as Error & { code?: string }
      expect(e.code).toBe('PORT_IN_USE')
      expect(e.message).toContain(String(first.port))
      expect(e.message).toContain('占用')
    } finally {
      await first.close()
    }
  })

  it('令牌为空时直接拒绝，不会占端口', async () => {
    await expect(startBridge(deps(), { token: '', preferredPort: 0 })).rejects.toThrow(/令牌为空/)
  })
})
