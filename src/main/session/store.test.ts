import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionStore } from './store'

/**
 * 回归：窗口销毁后推送 pushLocked 会抛 "Object has been destroyed"，
 * 曾导致退出时主进程未捕获异常弹窗、app.quit() 都执行不到。
 * lock() 必须把 listener 异常隔离掉，且零化 secret 不被打断。
 */
describe('SessionStore.lock', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('listener 抛异常不打断锁定，后续 listener 仍会执行', () => {
    const s = new SessionStore()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const seen: string[] = []

    s.onLock(() => {
      throw new Error('Object has been destroyed')
    })
    s.onLock((reason) => seen.push(reason))

    expect(() => s.lock('manual')).not.toThrow()
    expect(seen).toEqual(['manual'])
    expect(warn).toHaveBeenCalled()
    expect(s.isUnlocked()).toBe(false)
  })

  it('锁定会零化 secret 并清空库路径', () => {
    const s = new SessionStore()
    const secret = Buffer.from('super-secret')
    s.set(secret, '/tmp/main.kdbx')

    expect(s.isUnlocked()).toBe(true)
    s.lock('manual')

    expect(s.isUnlocked()).toBe(false)
    expect(s.getVaultPath()).toBe('')
    expect(secret.every((b) => b === 0)).toBe(true)
  })
})
