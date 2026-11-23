/**
 * 三端共用的文案求值（主进程 / 渲染层直接用；扩展是无构建的纯 JS，自带一份）。
 *
 * 类型安全的关键在 `en: Record<MessageKey, string>`：
 * 新增 key 只改 `zh/`，英文漏翻会**编译期报错**，不靠人眼对照两张表。
 */
import { zh } from './zh'
import { en } from './en'
import type { Lang } from './types'

export * from './types'

export type MessageKey = keyof typeof zh

/** 占位符值：`已导入 {n} 条` + `{ n: 12 }` */
export type MessageParams = Record<string, string | number>

const TABLES: Record<Lang, Record<MessageKey, string>> = { zh, en }

/**
 * 取文案。key 缺失时**回退到 key 本身**（并打一条 warn）：
 * 宁可界面上出现 `topbar.settings` 这种丑字，也不要抛异常把整个面板打白。
 */
export function translate(lang: Lang, key: MessageKey, params?: MessageParams): string {
  const table = TABLES[lang] ?? TABLES.zh
  const raw = table[key]
  if (raw === undefined) {
    console.warn('[i18n] 缺少文案：', key)
    return key
  }
  if (!params) return raw
  return raw.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole,
  )
}

/**
 * 英文单复数。中文没有这个问题，所以只给英文用：
 * `plural(n, '{n} entry', '{n} entries')` —— 两条都要自带 `{n}`，拼法保持直观。
 */
export function plural(n: number, one: string, many: string): string {
  return (n === 1 ? one : many).replace(/\{n\}/g, String(n))
}
