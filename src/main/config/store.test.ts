import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ConfigStore } from './store'

/** 内置的更新清单地址（v0.3.1 起：GitHub Releases 固定 latest 目录） */
const BUILT_IN = 'https://github.com/billgoto/kpvault-releases/releases/latest/download/'
/** v0.3.0 及更早的默认地址，用于迁移用例 */
const LEGACY_GITEE = 'https://gitee.com/goobill/kpvault-releases/releases/download/latest/'

const makeDir = (): string => mkdtempSync(join(tmpdir(), 'kp-config-'))

const writeConfig = (dir: string, update: Record<string, unknown>): void => {
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ vaultPath: null, update }, null, 2), 'utf8')
}

describe('ConfigStore：更新清单地址内置', () => {
  it('全新安装（没有 config.json）：默认开启检查更新，且指向分发仓库地址', () => {
    const store = new ConfigStore(makeDir())
    expect(store.get().update.baseUrl).toBe(BUILT_IN)
    expect(store.get().update.enabled).toBe(true)
  })

  it('已有配置里显式关闭 → 保持关闭，新默认值不覆盖用户选择', () => {
    const dir = makeDir()
    writeConfig(dir, { enabled: false, baseUrl: BUILT_IN, channel: 'latest', checkIntervalMs: 86_400_000 })
    expect(new ConfigStore(dir).get().update.enabled).toBe(false)
  })

  it('老配置 baseUrl 为空串 → 回落内置地址（否则永远停在 UPDATE_DISABLED）', () => {
    const dir = makeDir()
    writeConfig(dir, { enabled: false, baseUrl: '', channel: 'latest', checkIntervalMs: 86_400_000 })
    expect(new ConfigStore(dir).get().update.baseUrl).toBe(BUILT_IN)
  })

  it('纯空白的 baseUrl 同样回落（trim 后为空即视为未配置）', () => {
    const dir = makeDir()
    writeConfig(dir, { baseUrl: '   ' })
    expect(new ConfigStore(dir).get().update.baseUrl).toBe(BUILT_IN)
  })

  it('用户手填的自定义地址原样保留，不被默认值覆盖', () => {
    const dir = makeDir()
    const custom = 'https://example.com/releases/download/latest/'
    writeConfig(dir, { enabled: true, baseUrl: custom })
    const cfg = new ConfigStore(dir).get()
    expect(cfg.update.baseUrl).toBe(custom)
    expect(cfg.update.enabled).toBe(true)
  })

  it('旧默认地址（Gitee 分发仓库）自动迁移到 GitHub，并回写配置', () => {
    const dir = makeDir()
    writeConfig(dir, { enabled: true, baseUrl: LEGACY_GITEE })
    const cfg = new ConfigStore(dir).get()
    expect(cfg.update.baseUrl).toBe(BUILT_IN)
    // 迁移结果必须落盘，否则每次启动都重复迁移
    const onDisk = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      update: { baseUrl: string }
    }
    expect(onDisk.update.baseUrl).toBe(BUILT_IN)
  })

  it('patch 后落盘：地址与开关都能读回', () => {
    const dir = makeDir()
    const store = new ConfigStore(dir)
    store.patch({ update: { ...store.get().update, enabled: true } })

    const onDisk = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      update: { enabled: boolean; baseUrl: string }
    }
    expect(onDisk.update.enabled).toBe(true)
    expect(onDisk.update.baseUrl).toBe(BUILT_IN)

    // 重新载入（模拟下次启动）仍是同一个地址，不会被迁移逻辑改写
    expect(new ConfigStore(dir).get().update.baseUrl).toBe(BUILT_IN)
  })
})

/**
 * `browser.confirmReveal` 的默认值在 v0.4.3 从 false 翻成 true（填充前先确认）。
 * 难点是区分两种「值是 false」：用户主动关掉的 vs 当年字段还不存在。
 * 判据是磁盘上真实出现过的字段（AppConfig.meta.seenKeys）。
 */
describe('ConfigStore：confirmReveal 默认开启与老配置迁移', () => {
  const writeBrowser = (dir: string, browser: Record<string, unknown>): void => {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ browser }, null, 2), 'utf8')
  }

  it('全新安装：默认开启确认（不再是直接放行）', () => {
    expect(new ConfigStore(makeDir()).get().browser.confirmReveal).toBe(true)
  })

  it('老配置里没有 browser 段 → 用新默认值', () => {
    const dir = makeDir()
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ ui: { language: 'auto' } }), 'utf8')
    expect(new ConfigStore(dir).get().browser.confirmReveal).toBe(true)
  })

  it('老配置有 browser 段但缺 confirmReveal → 迁移为 true，且结果落盘', () => {
    const dir = makeDir()
    writeBrowser(dir, { enabled: true, tokenEnc: null, tokenPlain: false, port: 47823 })
    const cfg = new ConfigStore(dir).get()
    expect(cfg.browser.confirmReveal).toBe(true)
    // 迁移要回写，否则每次启动都重新迁移一遍
    const onDisk = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as {
      browser: { confirmReveal: boolean }
    }
    expect(onDisk.browser.confirmReveal).toBe(true)
  })

  it('用户显式关掉（写盘 false）→ 尊重用户，迁移不得改回 true', () => {
    const dir = makeDir()
    writeBrowser(dir, { enabled: true, port: 47823, confirmReveal: false })
    expect(new ConfigStore(dir).get().browser.confirmReveal).toBe(false)
  })

  it('seenKeys 只记磁盘真实存在的字段，供迁移判据使用', () => {
    const dir = makeDir()
    writeBrowser(dir, { port: 47823 })
    const seen = new ConfigStore(dir).get().meta.seenKeys
    expect(seen).toContain('browser.port')
    expect(seen).not.toContain('browser.confirmReveal')
  })

  it('patch 不能写入 meta（由 load 推导的内部状态）', () => {
    const dir = makeDir()
    const store = new ConfigStore(dir)
    store.patch({ meta: { seenKeys: ['伪造'] } })
    expect(store.get().meta.seenKeys).not.toEqual(['伪造'])
  })
})
