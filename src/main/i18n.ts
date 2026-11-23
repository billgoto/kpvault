/**
 * 主进程的文案求值。
 *
 * 两个入口，差别只在**语言从哪来**：
 * - `t()`：用进程当前语言（托盘、原生对话框、IPC 返回值）；
 * - `tAs(lang, …)` / `runWithLang()`：显式指定。浏览器填充桥必须走这条 ——
 *   请求方是扩展，语言由**浏览器**决定，和本窗口的界面语言无关。
 *
 * ⚠️ `runWithLang` 用 `AsyncLocalStorage` 而不是模块级变量：HTTP handler 是并发的，
 * 用 `let current` 会在两个交错请求之间串语言（表现：偶尔蹦出一句另一种语言）。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { resolveSetting, translate, type Lang, type LanguageSetting, type MessageKey, type MessageParams } from '../shared/i18n'

export { resolveSetting }

const scope = new AsyncLocalStorage<Lang>()

let current: Lang = 'zh'

export function getLang(): Lang {
  return current
}

export function setLang(lang: Lang): void {
  current = lang
}

/** 启动时调用一次：把配置项 + 系统语言折成实际语言 */
export function initLang(setting: LanguageSetting | undefined, systemLocale: string): Lang {
  current = resolveSetting(setting, systemLocale)
  return current
}

export function t(key: MessageKey, params?: MessageParams): string {
  return translate(scope.getStore() ?? current, key, params)
}

/** 指定语言求值（不改变进程语言） */
export function tAs(lang: Lang, key: MessageKey, params?: MessageParams): string {
  return translate(lang, key, params)
}

export function runWithLang<T>(lang: Lang, fn: () => T): T {
  return scope.run(lang, fn)
}

export function langOf(locale: string | undefined | null): Lang {
  return resolveSetting('auto', String(locale ?? ''))
}
