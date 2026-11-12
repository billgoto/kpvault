import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface AppConfig {
  vaultPath: string | null
  keyFilePath: string | null
  session: { idleTimeoutMs: number }
  cli: { path: string | null; expectedVersion: string; minVersion: string }
  update: { enabled: boolean; baseUrl: string; channel: string; checkIntervalMs: number }
  /** 关窗行为：默认最小化到托盘（§4.9），false 则直接退出 */
  window: { closeToTray: boolean }
  /** 全局快捷键默认关闭：与系统/输入法冲突是常态（§4.9） */
  shortcuts: { globalToggle: boolean; accelerator: string }
  /**
   * 浏览器填充桥（v1.13：本地 HTTP + 令牌）。
   * 默认开启：仅监听 127.0.0.1 + 扩展 Origin 校验 + 令牌，不开则扩展永远连不上。
   * token 用 safeStorage 加密后存这里（base64）；平台不支持加密时退化为明文并标记。
   */
  browser: { enabled: boolean; tokenEnc: string | null; tokenPlain: boolean; port: number }
}

const DEFAULTS: AppConfig = {
  vaultPath: null,
  keyFilePath: null,
  session: { idleTimeoutMs: 5 * 60 * 1000 },
  cli: { path: null, expectedVersion: '2.8.0', minVersion: '2.7.0' },
  update: { enabled: false, baseUrl: '', channel: 'latest', checkIntervalMs: 86_400_000 },
  window: { closeToTray: true },
  shortcuts: { globalToggle: false, accelerator: 'CommandOrControl+Shift+Space' },
  browser: { enabled: true, tokenEnc: null, tokenPlain: false, port: 47823 },
}

/**
 * 配置读写。刻意不 import electron：userData 目录由外部注入，方便单测。
 * 安全约束：本文件永远不出现密码字段（D4 回归断言）。
 */
export class ConfigStore {
  private readonly file: string
  private data: AppConfig

  constructor(userDataDir: string) {
    this.file = join(userDataDir, 'config.json')
    this.data = this.load()
  }

  private load(): AppConfig {
    try {
      if (!existsSync(this.file)) return structuredClone(DEFAULTS)
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<AppConfig>
      return {
        ...structuredClone(DEFAULTS),
        ...parsed,
        session: { ...DEFAULTS.session, ...parsed.session },
        cli: { ...DEFAULTS.cli, ...parsed.cli },
        update: { ...DEFAULTS.update, ...parsed.update },
        window: { ...DEFAULTS.window, ...parsed.window },
        shortcuts: { ...DEFAULTS.shortcuts, ...parsed.shortcuts },
        browser: { ...DEFAULTS.browser, ...parsed.browser },
      }
    } catch {
      return structuredClone(DEFAULTS)
    }
  }

  get(): AppConfig {
    return this.data
  }

  patch(next: Partial<AppConfig>): AppConfig {
    this.data = {
      ...this.data,
      ...next,
      session: { ...this.data.session, ...next.session },
      cli: { ...this.data.cli, ...next.cli },
      update: { ...this.data.update, ...next.update },
      window: { ...this.data.window, ...next.window },
      shortcuts: { ...this.data.shortcuts, ...next.shortcuts },
      browser: { ...this.data.browser, ...next.browser },
    }
    this.save()
    return this.data
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8')
  }
}
