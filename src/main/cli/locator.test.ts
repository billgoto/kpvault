import { existsSync, mkdtempSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findCliInDir, probeCli } from './locator'

const CLI = process.env['KEEPASSXC_CLI'] ?? 'D:/Portable/KeePassXC-2.8.0-x64/keepassxc-cli.exe'
const PORTABLE_ROOT = 'D:/Portable'

describe.skipIf(!existsSync(CLI))('probeCli', () => {
  it('真实 CLI：能跑出版本号', async () => {
    const r = await probeCli(CLI)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.version).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('只拷 exe（缺 Qt DLL）：识别为目录不完整，而不是报无法执行', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-solo-'))
    const solo = join(dir, 'keepassxc-cli.exe')
    copyFileSync(CLI, solo)
    const r = await probeCli(solo)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('missing-dll')
  })

  it('路径不存在：直接判 not-found', async () => {
    const r = await probeCli(join(tmpdir(), 'definitely-not-here', 'keepassxc-cli.exe'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('not-found')
  })
})

describe.skipIf(!existsSync(PORTABLE_ROOT))('findCliInDir（Portable 场景）', () => {
  it('选到上层的 Portable 目录也能找到（下探一层）', () => {
    const found = findCliInDir(PORTABLE_ROOT, 2)
    expect(found).toBeTruthy()
    expect(found?.toLowerCase()).toContain('keepassxc')
    expect(existsSync(found!)).toBe(true)
  })

  it('直接选到具体版本目录也能找到', () => {
    const found = findCliInDir('D:/Portable/KeePassXC-2.8.0-x64', 2)
    expect(found).toBeTruthy()
  })

  it('空目录返回 null', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-empty-'))
    expect(findCliInDir(dir, 2)).toBeNull()
  })
})
