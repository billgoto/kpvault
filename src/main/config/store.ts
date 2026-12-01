import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { LanguageSetting } from '../../shared/i18n'

export interface AppConfig {
  vaultPath: string | null
  keyFilePath: string | null
  /**
   * 最近一次改主密码的时间（ms，0 = 从没改过）。
   *
   * 只有一个用途：备份抽检时**跳过改密码之前生成的备份** —— 那些备份仍用旧密码加密，
   * 拿当前会话密钥去 `ls` 必然失败，会把可读性抽检误报成「备份可能已损坏」。
   * 是时间戳、不是凭据（D4 断言仍然成立）。
   */
  vaultPasswordChangedAt: number
  session: { idleTimeoutMs: number }
  cli: { path: string | null; expectedVersion: string; minVersion: string }
  update: { enabled: boolean; baseUrl: string; channel: string; checkIntervalMs: number }
  /** 关窗行为：默认最小化到托盘（§4.9），false 则直接退出 */
  window: { closeToTray: boolean }
  /**
   * 界面语言（v0.4）。
   * `auto` = 跟随系统（`app.getLocale()`，`zh*` 显示中文，其余英文）；
   * 扩展不走这里，它跟浏览器界面语言（见 browser-extension/i18n.js）。
   */
  ui: { language: LanguageSetting }
  /** 全局快捷键默认关闭：与系统/输入法冲突是常态（§4.9） */
  shortcuts: { globalToggle: boolean; accelerator: string }
  /**
   * 浏览器填充桥（v1.13：本地 HTTP + 令牌）。
   * 默认开启：仅监听 127.0.0.1 + 扩展 Origin 校验 + 令牌，不开则扩展永远连不上。
   * token 用 safeStorage 加密后存这里（base64）；平台不支持加密时退化为明文并标记。
   *
   * `confirmReveal`（v1.22）：填充前是否在应用内弹确认框。
   * **v0.4.3 起默认 true**：曾经默认 false（直接放行），把"人确认"这道闸改成可选项，
   * 代价是任何拿到令牌的本机程序都能直接取明文（见 §4.8）。密码工具的默认值应当是
   * 「最小惊讶」——嫌烦的用户自己去设置里关，而不是让不知情的人默认裸奔。
   */
  browser: {
    enabled: boolean
    tokenEnc: string | null
    tokenPlain: boolean
    port: number
    confirmReveal: boolean
  }

  /**
   * 配置里出现过哪些字段（v0.4.3）。
   *
   * 用途只有一个：判断某个默认值该不该「迁移」。`browser` 是整体合并的，
   * 老配置里没有 `confirmReveal` 时合并后也是 false —— 光看合并结果无法区分
   * 「用户主动关掉了」和「这个字段当年还不存在」。所以 load() 把磁盘上真实
   * 存在过的字段路径记在这里（不落盘），迁移逻辑据此决定受影响的键。
   */
  meta: { seenKeys: string[] }

  /**
   * WebDAV 同步主库（v1.36）。
   *
   * 只做三件事：写库后上传、定时比对远端、冲突时把远端存成冲突副本让用户合并。
   * 密码同样用 safeStorage 加密（base64）；`passwordPlain` 标记降级情况。
   */
  webdav: {
    enabled: boolean
    /** 服务器根地址，如 https://dav.jianguoyun.com/dav */
    url: string
    username: string
    passwordEnc: string | null
    passwordPlain: boolean
    /** 远端目录（相对 url），如 /kpvault */
    remoteDir: string
    /** 写库成功后自动上传 */
    autoUpload: boolean
    /**
     * 允许自签 / 不受信任的 HTTPS 证书（v0.4.1）。
     * 家用 NAS（群晖 5006、飞牛 5006、自建 Nextcloud）默认就是自签证书，
     * 不开这一项连不上；开了等于放弃对中间人的校验，所以默认 false 且要在界面上明示。
     */
    allowSelfSigned: boolean
    /** 定时检查远端的间隔 */
    intervalMs: number
  }
}

/**
 * 更新清单地址：GitHub Releases 的固定 latest 下载目录。
 *
 * `check.ts` 会拼成 `${base}update.json`，而 GitHub 的
 * `releases/latest/download/<asset>` 是永久链接（tag 名无关，取最新非预发布 release），
 * 所以版本升级不会让地址失效 —— 这也是当初 Gitee 那条链路要固定 tag 目录的原因。
 * 界面上不暴露这个字段，高级场景直接编辑 config.json 的 update.baseUrl。
 */
const DEFAULT_UPDATE_BASE_URL = 'https://github.com/billgoto/kpvault-releases/releases/latest/download/'

const DEFAULTS: AppConfig = {
  vaultPath: null,
  keyFilePath: null,
  vaultPasswordChangedAt: 0,
  session: { idleTimeoutMs: 5 * 60 * 1000 },
  cli: { path: null, expectedVersion: '2.8.0', minVersion: '2.7.0' },
  // 检查更新默认开启：分发仓库已就绪（§14.1），启动 30s 起静默检查、之后每 24h 一次。
  // config.json 里已有的值一律以用户为准（load 中 parsed.update 覆盖 DEFAULTS）。
  update: { enabled: true, baseUrl: DEFAULT_UPDATE_BASE_URL, channel: 'latest', checkIntervalMs: 86_400_000 },
  window: { closeToTray: true },
  // 默认跟随系统：中文系统开箱即中文，英文系统开箱即英文，不需要用户先改设置
  ui: { language: 'auto' },
  shortcuts: { globalToggle: false, accelerator: 'CommandOrControl+Shift+Space' },
  browser: { enabled: true, tokenEnc: null, tokenPlain: false, port: 47823, confirmReveal: true },
  webdav: {
    enabled: false,
    url: '',
    username: '',
    passwordEnc: null,
    passwordPlain: false,
    remoteDir: '/kpvault',
    autoUpload: true,
    allowSelfSigned: false,
    intervalMs: 60_000,
  },
  meta: { seenKeys: [] },
}

/**
 * 配置读写。刻意不 import electron：userData 目录由外部注入，方便单测。
 * 安全约束：本文件永远不出现密码字段（D4 回归断言）。
 */
export class ConfigStore {
  private readonly file: string
  private data: AppConfig
  /** load() 里做过迁移就需要回写，否则每次启动都重复迁移（无害但脏） */
  private migrated = false
  /** 磁盘上真实出现过的字段路径（见 AppConfig.meta 的说明），只在内存里 */
  private seenKeys: string[] = []

  constructor(userDataDir: string) {
    this.file = join(userDataDir, 'config.json')
    this.data = this.load()
    if (this.migrated) {
      try {
        this.save()
      } catch {
        /* 目录只读等场景不阻断启动，下次再来 */
      }
    }
  }

  /**
   * 把磁盘上出现过的字段路径记进 `seenKeys`（只记一层键，够用且无歧义）。
   * `nested` 里的分组会把 `组名.子键` 也记一遍，「这个字段当年存不存在」才判得准。
   */
  private rememberKeys(parsed: Partial<AppConfig>): void {
    const keys: string[] = []
    for (const [k, v] of Object.entries(parsed)) {
      if (k === 'meta' || v === undefined || v === null) continue
      keys.push(k)
      if (typeof v === 'object' && !Array.isArray(v)) {
        for (const sub of Object.keys(v as Record<string, unknown>)) keys.push(`${k}.${sub}`)
      }
    }
    this.seenKeys = keys
  }

  private load(): AppConfig {
    try {
      if (!existsSync(this.file)) return structuredClone(DEFAULTS)
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<AppConfig>
      const update = { ...DEFAULTS.update, ...parsed.update }
      // 迁移：老配置里 baseUrl 是空串（当年"仓库未就绪"时期的默认值）→ 回落到内置地址，
      // 否则升级上来的用户永远拿到 UPDATE_DISABLED。用户手填的地址一律保留。
      if (!update.baseUrl || !update.baseUrl.trim()) {
        update.baseUrl = DEFAULT_UPDATE_BASE_URL
        this.migrated = true
      }
      // v0.3.1 迁移：清单从 Gitee 分发仓库搬到 GitHub Releases（Gitee 只留源码）。
      // 只精确命中"旧的默认分发地址"，用户手改过的其它地址一律保留。
      if (/^https?:\/\/gitee\.com\/goobill\/kpvault-releases\//i.test(update.baseUrl)) {
        update.baseUrl = DEFAULT_UPDATE_BASE_URL
        this.migrated = true
      }
      this.rememberKeys(parsed)
      /**
       * v0.4.3 迁移：`confirmReveal` 默认从 false 改成 true（填充前先确认）。
       * **只升级「当年没有这个字段」的老配置**——盘上写了 false 的，那是用户
       * 主动关掉的，必须尊重（否则等于偷偷改用户设置）。
       * 判据是 seenKeys：合并后的值区分不出这两种情况。
       */
      const needsConfirmRevealMigration =
        !!parsed.browser && !this.seenKeys.includes('browser.confirmReveal')
      if (needsConfirmRevealMigration) this.migrated = true
      return {
        ...structuredClone(DEFAULTS),
        ...parsed,
        session: { ...DEFAULTS.session, ...parsed.session },
        cli: { ...DEFAULTS.cli, ...parsed.cli },
        update,
        window: { ...DEFAULTS.window, ...parsed.window },
        ui: { ...DEFAULTS.ui, ...parsed.ui },
        shortcuts: { ...DEFAULTS.shortcuts, ...parsed.shortcuts },
        browser: {
          ...DEFAULTS.browser,
          ...parsed.browser,
          // 缺字段时用新默认值 true；写了 false 的保留 false
          confirmReveal: needsConfirmRevealMigration ? true : (parsed.browser?.confirmReveal ?? true),
        },
        meta: { seenKeys: this.seenKeys },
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
      ui: { ...this.data.ui, ...next.ui },
      shortcuts: { ...this.data.shortcuts, ...next.shortcuts },
      browser: { ...this.data.browser, ...next.browser },
      // meta 是 load() 推导出来的内部状态，不接受外部写入
      meta: this.data.meta,
    }
    this.save()
    return this.data
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8')
  }
}
