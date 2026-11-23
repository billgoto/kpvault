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

/**
 * 改主密码后换密钥：不能走 set() —— v1.58 起 set() 虽不再广播锁定，但它会重置 ticker、
 * 重新 touch，语义是"重新登录"；这里只是"同一会话换密钥"。旧 Buffer 也必须零化。
 */
describe('SessionStore.replaceSecret', () => {
  it('换密钥不触发锁定广播，旧 Buffer 被零化，仍保持解锁', () => {
    const s = new SessionStore()
    const oldSecret = Buffer.from('old-master')
    s.set(oldSecret, '/tmp/main.kdbx')

    let locked = 0
    s.onLock(() => {
      locked += 1
    })

    const next = Buffer.from('new-master')
    expect(s.replaceSecret(next)).toBe(true)

    expect(locked).toBe(0)
    expect(s.isUnlocked()).toBe(true)
    expect(s.get()).toBe(next)
    expect(oldSecret.every((b) => b === 0)).toBe(true)
    expect(s.getVaultPath()).toBe('/tmp/main.kdbx')

    s.lock('manual') // 清掉 ticker，避免测试进程挂着
  })

  it('会话已锁定时返回 false，不写入新密钥', () => {
    const s = new SessionStore()
    expect(s.replaceSecret(Buffer.from('x'))).toBe(false)
    expect(s.isUnlocked()).toBe(false)
  })
})
