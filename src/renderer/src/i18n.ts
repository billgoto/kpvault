/**
 * 渲染层的文案求值。
 *
 * `t()` 内部读 `lang` 这个 ref，所以**模板里直接写 `t('key')` 就是响应式的** ——
 * 切换语言时用到它的组件会自己重渲染，不需要 store 里再存一份文案副本。
 *
 * 反过来说：**不要**把 `t(...)` 的结果在 setup 里算一次就存进 `ref()`，
 * 那样切语言不会更新（真要多语言就存 key，渲染时再 t）。
 */
import { ref, type Ref } from 'vue'
import { resolveSetting, translate, type Lang, type MessageKey, type MessageParams } from '../../shared/i18n'
import type { DavProvider } from '../../shared/dav'

const lang = ref<Lang>('zh')

/** 当前语言（只读引用，需要按语言分支时用） */
export const currentLang: Ref<Lang> = lang

export function getLang(): Lang {
  return lang.value
}

export function setLang(next: Lang): void {
  lang.value = next
  applyHtmlLang(next)
}

/** a11y 与断词规则跟着语言走（`lang="zh-CN"` 时浏览器不会按英文断词） */
function applyHtmlLang(next: Lang): void {
  try {
    document.documentElement.lang = next === 'zh' ? 'zh-CN' : 'en'
  } catch {
    /* 非浏览器环境（单测）忽略 */
  }
}

/** 启动时调用：设置项 + 系统语言 → 实际语言 */
export function initLang(setting: string | undefined, systemLocale: string): Lang {
  const next = resolveSetting(setting as never, systemLocale)
  lang.value = next
  applyHtmlLang(next)
  return next
}

export function t(key: MessageKey, params?: MessageParams): string {
  return translate(lang.value, key, params)
}

/**
 * 带数量的句子。中文两种写法一样，英文必须分开（`1 entry` / `2 entries`）——
 * 所以每个计数文案配一对 key，别指望在英文里套一个 `{n} entries` 通吃。
 */
export function tCount(n: number, oneKey: MessageKey, manyKey: MessageKey, params?: MessageParams): string {
  return translate(lang.value, n === 1 ? oneKey : manyKey, { ...params, n })
}

/** WebDAV 服务商名称：中文用品牌中文名，英文用英文名（品牌不强翻，但要能读） */
export function providerLabel(p: DavProvider): string {
  return lang.value === 'zh' ? p.label : p.labelEn
}
