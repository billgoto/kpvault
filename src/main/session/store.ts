import type { SessionState } from '../../shared/types'

export type LockReason = 'manual' | 'idle' | 'suspend' | 'lock-screen' | 'time-jump'

const DEFAULT_IDLE_MS = 5 * 60 * 1000
const TICK_MS = 5_000

/**
 * 会话：主密码以 Buffer 形式持有，锁定即零化（§3.2）。
 *
 * 注意：Node 无法保证彻底零化 —— 这里只做"能做的部分"，不宣称零残留。
 * 除 VaultService / CliRunner 外，任何模块都不得读取 secret。
 */
export class SessionStore {
  private secret: Buffer | null = null
  private vaultPath = ''
  private lastActivity = 0
  private idleMs = DEFAULT_IDLE_MS
  private ticker: NodeJS.Timeout | null = null
  private listeners = new Set<(reason: LockReason) => void>()

  onLock(cb: (reason: LockReason) => void): void {
    this.listeners.add(cb)
  }

  setIdleTimeout(ms: number): void {
    this.idleMs = Math.max(30_000, ms)
  }

  set(secret: Buffer, vaultPath: string): void {
    this.lock('manual') // 先清掉可能存在的旧会话
    this.secret = secret
    this.vaultPath = vaultPath
    this.touch()
    this.startTicker()
  }

  get(): Buffer | null {
    return this.secret
  }

  /**
   * 改主密码成功后替换会话密钥。
   *
   * 与 `set()` 的区别：**不广播锁定、不动 ticker**。库里内容没变、用户也没被踢出去，
   * 只是加密它的人换了 —— 走 `set()` 会先 `lock('manual')` 把界面弹回解锁页。
   * 旧 Buffer 必须零化：它已经解不开新库了，留着只是多一份明文。
   */
  replaceSecret(next: Buffer): boolean {
    if (!this.secret) return false
    this.secret.fill(0)
    this.secret = next
    this.touch()
    return true
  }

  getVaultPath(): string {
    return this.vaultPath
  }

  touch(): void {
    this.lastActivity = Date.now()
  }

  isUnlocked(): boolean {
    return this.secret !== null
  }

  state(): SessionState {
    if (!this.secret) return { unlocked: false, idleRemainingMs: 0 }
    const left = Math.max(0, this.idleMs - (Date.now() - this.lastActivity))
    return { unlocked: true, idleRemainingMs: left }
  }

  lock(reason: LockReason): void {
    if (this.secret) {
      this.secret.fill(0)
      this.secret = null
    }
    this.vaultPath = ''
    this.stopTicker()
    // 锁定是安全动作：通知 UI 失败（窗口已销毁、渲染进程退出）不能中断零化，
    // 更不能把异常抛回 Electron 事件回调变成未捕获异常弹窗、打断退出流程。
    for (const cb of this.listeners) {
      try {
        cb(reason)
      } catch (err) {
        console.warn('[session] onLock 回调异常：', err instanceof Error ? err.message : String(err))
      }
    }
  }

  private startTicker(): void {
    this.stopTicker()
    this.ticker = setInterval(() => {
      if (!this.secret) return
      if (Date.now() - this.lastActivity >= this.idleMs) this.lock('idle')
    }, TICK_MS)
    // 定时器不应阻止进程退出
    this.ticker.unref?.()
  }

  private stopTicker(): void {
    if (this.ticker) {
      clearInterval(this.ticker)
      this.ticker = null
    }
  }
}
