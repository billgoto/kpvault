import { describe, expect, it } from 'vitest'
import { runWithLang, setLang, t, tAs } from './i18n'

/**
 * 双语字典与语言判定的回归测试。
 *
 * 三件事必须成立，任何一条破了都是线上问题：
 *  1. `zh*` 一律中文（含繁体地区），其余一律英文；
 *  2. 两份字典 key 完全一致（英文缺 key 在类型层就报错，这里防 `as any` 绕过）；
 *  3. 桥的按请求语言（AsyncLocalStorage）不会被并发请求串台。
 */
describe('resolveLang', () => {
  it('zh 前缀（含 zh-TW / zh-HK）都算中文', async () => {
    const { resolveLang } = await import('../shared/i18n')
    expect(resolveLang('zh-CN')).toBe('zh')
    expect(resolveLang('zh-Hans')).toBe('zh')
    expect(resolveLang('zh-TW')).toBe('zh')
    expect(resolveLang('zh-HK')).toBe('zh')
    expect(resolveLang('ZH-cn')).toBe('zh')
  })

  it('其它语言与空值一律英文', async () => {
    const { resolveLang } = await import('../shared/i18n')
    expect(resolveLang('en-US')).toBe('en')
    expect(resolveLang('ja-JP')).toBe('en')
    expect(resolveLang('de')).toBe('en')
    expect(resolveLang('')).toBe('en')
    expect(resolveLang(undefined)).toBe('en')
  })

  it('设置项优先于系统语言，auto 才看系统', async () => {
    const { resolveSetting } = await import('../shared/i18n')
    expect(resolveSetting('zh', 'en-US')).toBe('zh')
    expect(resolveSetting('en', 'zh-CN')).toBe('en')
    expect(resolveSetting('auto', 'zh-CN')).toBe('zh')
    expect(resolveSetting(undefined, 'en-US')).toBe('en')
  })
})

describe('字典', () => {
  it('中英 key 一一对应', async () => {
    const { zh } = await import('../shared/i18n/zh')
    const { en } = await import('../shared/i18n/en')
    const zhKeys = Object.keys(zh).sort()
    const enKeys = Object.keys(en).sort()
    expect(enKeys).toEqual(zhKeys)
  })

  it('没有空文案', async () => {
    const { zh } = await import('../shared/i18n/zh')
    const { en } = await import('../shared/i18n/en')
    for (const [k, v] of Object.entries(zh)) expect(v, k).not.toBe('')
    for (const [k, v] of Object.entries(en)) expect(v, k).not.toBe('')
  })

  it('占位符两边一致（少写一个 {n} 会让句子读不通）', async () => {
    const { zh } = await import('../shared/i18n/zh')
    const { en } = await import('../shared/i18n/en')
    const names = (s: string): string[] => (s.match(/\{(\w+)\}/g) ?? []).sort()
    for (const key of Object.keys(zh) as Array<keyof typeof zh>) {
      expect(names(en[key]), key).toEqual(names(zh[key]))
    }
  })
})

describe('t()', () => {
  it('跟随进程语言', () => {
    setLang('en')
    expect(t('common.locked')).toBe('Unlock the vault first')
    setLang('zh')
    expect(t('common.locked')).toBe('请先解锁')
  })

  it('插值替换，缺参数时原样保留占位符', () => {
    setLang('zh')
    expect(t('vaultMsg.throttled', { seconds: 12 })).toContain('12')
    expect(t('vaultMsg.throttled')).toContain('{seconds}')
  })

  it('缺 key 回退成 key 本身，不抛异常', () => {
    setLang('zh')
    // @ts-expect-error 故意传不存在的 key
    expect(t('no.such.key')).toBe('no.such.key')
  })
})

describe('runWithLang（浏览器填充桥）', () => {
  it('按请求语言求值，不改变进程语言', () => {
    setLang('zh')
    const en = runWithLang('en', () => t('bridge.entryNotFound'))
    expect(en).toBe('Entry not found')
    expect(t('bridge.entryNotFound')).toBe('条目不存在')
  })

  it('并发请求不会串语言', async () => {
    setLang('zh')
    const job = (lang: 'zh' | 'en', delay: number): Promise<string> =>
      runWithLang(lang, async () => {
        await new Promise((r) => setTimeout(r, delay))
        return t('bridge.locked')
      })
    const [en, zh] = await Promise.all([job('en', 30), job('zh', 5)])
    expect(en).toBe('KPVault is locked')
    expect(zh).toBe('KPVault 已锁定')
  })

  it('tAs 只影响这一次求值', () => {
    setLang('zh')
    expect(tAs('en', 'common.unknownError')).toBe('unknown error')
    expect(t('common.unknownError')).toBe('未知错误')
  })
})
