import { spawn } from 'node:child_process'

export interface RunResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
  /** 实际耗时，用于性能观察 */
  ms: number
}

export interface RunOptions {
  /**
   * 按顺序写入 stdin 的行。
   * 注意：调用方传入的 Buffer **不会被修改**（内部会拷贝），
   * 拷贝副本在子进程结束后零化。这样同一个会话密钥可以连续用于多次调用。
   */
  stdin?: Array<string | Buffer>
  timeoutMs?: number
  maxOutputBytes?: number
}

const DEFAULT_TIMEOUT = 15_000
const DEFAULT_MAX_OUTPUT = 20 * 1024 * 1024
/** 行间隔：CLI 的提示是逐条读的，一次性灌入容易被吞 */
const LINE_GAP = 120

/**
 * 调用 keepassxc-cli。
 * 约定（来自实测）：
 *  - 密码只走 stdin，绝不进 argv；
 *  - 退出码 0 表示成功，非 0 时由 errors.ts 映射；
 *  - 输出为 UTF-8（中文路径/条目实测正常）。
 */
export function runCli(cliPath: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const { stdin = [], timeoutMs = DEFAULT_TIMEOUT, maxOutputBytes = DEFAULT_MAX_OUTPUT } = opts

  return new Promise<RunResult>((resolve) => {
    const t0 = Date.now()
    let child
    try {
      child = spawn(cliPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err), timedOut: false, ms: 0 })
      return
    }

    const out: Buffer[] = []
    const err: Buffer[] = []
    let outBytes = 0
    let timedOut = false
    let settled = false

    const finish = (code: number): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        timedOut,
        ms: Date.now() - t0,
      })
    }

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill()
      } catch {
        /* 进程可能已退出 */
      }
    }, timeoutMs)

    child.stdout?.on('data', (d: Buffer) => {
      outBytes += d.length
      if (outBytes > maxOutputBytes) {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        return
      }
      out.push(d)
    })
    child.stderr?.on('data', (d: Buffer) => err.push(d))
    // 进程提前退出时 stdin 会 EPIPE，忽略即可
    child.stdin?.on('error', () => undefined)

    // 已写入的拷贝副本，进程结束后统一零化（不在写入瞬间做，避免流还没冲刷就被清空）
    const sent: Buffer[] = []

    let i = 0
    const feed = (): void => {
      if (i < stdin.length) {
        const item = stdin[i]
        i += 1
        if (typeof item === 'string') {
          try {
            child.stdin?.write(`${item}\n`)
          } catch {
            /* ignore */
          }
        } else {
          const copy = Buffer.concat([item, Buffer.from('\n')])
          sent.push(copy)
          try {
            child.stdin?.write(copy)
          } catch {
            /* ignore */
          }
        }
        setTimeout(feed, LINE_GAP)
      } else {
        setTimeout(() => {
          try {
            child.stdin?.end()
          } catch {
            /* ignore */
          }
        }, LINE_GAP)
      }
    }
    feed()

    child.on('close', (code) => {
      for (const b of sent) b.fill(0)
      finish(code ?? -1)
    })
    child.on('error', (e) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve({ code: -1, stdout: '', stderr: String(e), timedOut: false, ms: Date.now() - t0 })
      }
    })
  })
}
