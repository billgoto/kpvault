/**
 * 界面语言的类型与判定。
 *
 * 判定规则（需求明确为二分，不做第三语言）：
 * - `zh` 前缀（`zh-CN` / `zh-Hans` / `zh-TW` / `zh-HK`）→ 中文（**简体**，不做繁体）；
 * - 其它一律英文。
 *
 * 这条规则在两个地方各实现一次，不要合并：
 * 1. 应用侧：主进程读 `app.getLocale()`（系统语言）或用户设置；
 * 2. 扩展侧：读 `chrome.i18n.getUILanguage()`（浏览器界面语言）。
 * 扩展必须能独立工作（应用没运行时桥根本不通），所以它不能问主进程要语言。
 */
export type Lang = 'zh' | 'en'

/** 设置项：跟随系统 / 强制中文 / 强制英文 */
export type LanguageSetting = 'auto' | Lang

export const LANGS: readonly Lang[] = ['zh', 'en']

export const LANGUAGE_SETTINGS: readonly LanguageSetting[] = ['auto', 'zh', 'en']

export function isLang(value: unknown): value is Lang {
  return value === 'zh' || value === 'en'
}

export function isLanguageSetting(value: unknown): value is LanguageSetting {
  return value === 'auto' || isLang(value)
}

/** locale → 界面语言（`zh*` 一律中文，其余英文） */
export function resolveLang(locale: string | undefined | null): Lang {
  return String(locale ?? '').trim().toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

/** 设置项 + 系统语言 → 实际界面语言 */
export function resolveSetting(setting: LanguageSetting | undefined, systemLocale: string): Lang {
  return setting && setting !== 'auto' ? setting : resolveLang(systemLocale)
}
