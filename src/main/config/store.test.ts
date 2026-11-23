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
