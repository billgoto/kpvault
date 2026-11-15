import { dirname, join, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fixedVaultPath, resolveVaultSource, vaultKeepDir } from './paths'

const USER_DATA = 'C:\\Users\\me\\AppData\\Roaming\\KPVault'
const DEV_USER_DATA = 'C:\\Users\\me\\AppData\\Roaming\\KPVault-dev'
const OLD_INSTALL = 'C:\\Users\\me\\AppData\\Local\\Programs\\KPVault\\data\\main.kdbx'

describe('fixedVaultPath：主库落在 userData（v1.44 数据丢失修复）', () => {
  it('固定为 {userData}/data/main.kdbx', () => {
    expect(fixedVaultPath(USER_DATA)).toBe(join(USER_DATA, 'data', 'main.kdbx'))
  })

  it('不再位于安装目录（升级时会被 RMDir /r $INSTDIR 删掉）', () => {
    expect(fixedVaultPath(USER_DATA)).not.toContain('Programs')
    expect(fixedVaultPath(USER_DATA).startsWith(USER_DATA)).toBe(true)
  })

  it('开发态与打包态各自隔离（userData 目录不同）', () => {
    expect(fixedVaultPath(DEV_USER_DATA)).not.toBe(fixedVaultPath(USER_DATA))
    expect(vaultKeepDir(DEV_USER_DATA)).not.toBe(vaultKeepDir(USER_DATA))
  })
})

describe('vaultKeepDir：卸载保护暂存', () => {
  it('与 userData 同级，卸载器 RMDir /r "$APPDATA\\${APP_FILENAME}" 删不到', () => {
    const keep = vaultKeepDir(USER_DATA)
    expect(keep).toBe(join(dirname(USER_DATA), 'KPVault-vault-keep'))
    // 不是 userData 的子目录，删除 userData 时不会连带删掉
    expect(keep.startsWith(USER_DATA + sep)).toBe(false)
  })
})

describe('resolveVaultSource：迁移来源优先级', () => {
  const fixed = fixedVaultPath(USER_DATA)
  const keep = join(vaultKeepDir(USER_DATA), 'main.kdbx')
  const has = (...paths: string[]) => (p: string): boolean => paths.includes(p)

  it('固定位置已有库（安装期预迁移已落位）→ 不复制', () => {
    expect(resolveVaultSource(fixed, OLD_INSTALL, vaultKeepDir(USER_DATA), has(fixed, OLD_INSTALL, keep))).toBeNull()
  })

  it('配置里的旧安装目录库还在 → 优先复制它', () => {
    expect(resolveVaultSource(fixed, OLD_INSTALL, vaultKeepDir(USER_DATA), has(OLD_INSTALL))).toBe(OLD_INSTALL)
  })

  it('旧路径已被卸载器删除、卸载保护暂存还在 → 从暂存回捞', () => {
    expect(resolveVaultSource(fixed, OLD_INSTALL, vaultKeepDir(USER_DATA), has(keep))).toBe(keep)
  })

  it('旧路径与暂存都在 → 旧路径优先（内容更可能最新）', () => {
    expect(resolveVaultSource(fixed, OLD_INSTALL, vaultKeepDir(USER_DATA), has(OLD_INSTALL, keep))).toBe(OLD_INSTALL)
  })

  it('没有任何来源 → 返回 null，配置仍钉到 fixed（恢复入口写的是同一位置）', () => {
    expect(resolveVaultSource(fixed, OLD_INSTALL, vaultKeepDir(USER_DATA), has())).toBeNull()
  })

  it('全新安装（vaultPath 为 null）、暂存有库 → 也能回捞', () => {
    expect(resolveVaultSource(fixed, null, vaultKeepDir(USER_DATA), has(keep))).toBe(keep)
  })
})
