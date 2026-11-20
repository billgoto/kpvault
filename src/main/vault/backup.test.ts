import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  BACKUP_CHECK_INTERVAL_MS, BACKUP_ID_RE, backupNow, checkOneBackup, isCheckDue, listBackups,
  pickBackupToCheck, readCheckState, restoreFromBackup, writeCheckState,
} from './backup'
import type { BackupEntry } from '../../shared/types'
import { addEntry } from './ops'
import { buildIndex } from './index'
import { createDatabase } from './create'
import { runCli } from '../cli/runner'

const CLI = process.env['KEEPASSXC_CLI'] ?? 'D:/Portable/KeePassXC-2.8.0-x64/keepassxc-cli.exe'
const PW = 'backup-test-master-2026'
const enabled = existsSync(CLI)

describe('listBackups（纯文件操作，不需要库）', () => {
  it('目录不存在时返回空数组', () => {
    expect(listBackups(join(tmpdir(), 'kp-no-such-dir-9f3a'))).toEqual([])
  })

  it('只列 .kdbx，按时倒序，并识别 reason', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-bk-list-'))
    writeFileSync(join(dir, 'auto-20260101-000000-aaaa.kdbx'), 'x')
    writeFileSync(join(dir, 'manual-20260102-000000-bbbb.kdbx'), 'xx')
    writeFileSync(join(dir, 'pre-restore-20260103-000000-cccc.kdbx'), 'xxx')
    writeFileSync(join(dir, 'notes.txt'), 'should be ignored')

    const list = listBackups(dir)
    expect(list).toHaveLength(3)
    expect(list.every((b) => b.size > 0)).toBe(true)
    expect(new Set(list.map((b) => b.reason))).toEqual(new Set(['auto', 'manual', 'pre-restore']))
  })

  it('备份 id 只允许安全字符（防目录穿越）', () => {
    expect(BACKUP_ID_RE.test('auto-20260101-000000-aaaa')).toBe(true)
    expect(BACKUP_ID_RE.test('../evil')).toBe(false)
    expect(BACKUP_ID_RE.test('a/b')).toBe(false)
  })
})

describe('restoreFromBackup（不依赖 CLI 的部分）', () => {
  it('校验失败时绝不改动当前库', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-bk-fail-'))
    const db = join(dir, 'v.kdbx')
    const bak = join(dir, 'auto-x.kdbx')
    writeFileSync(db, 'CURRENT')
    writeFileSync(bak, 'BROKEN')

    await expect(
      restoreFromBackup(db, dir, bak, async () => false),
    ).rejects.toThrow(/BACKUP_UNREADABLE/)

    expect(readFileSync(db, 'utf8')).toBe('CURRENT')
  })

  it('校验通过时覆盖，并留下 pre-restore 快照', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-bk-ok-'))
    const db = join(dir, 'v.kdbx')
    const bak = join(dir, 'manual-old.kdbx')
    writeFileSync(db, 'NEW')
    writeFileSync(bak, 'OLD')

    const r = await restoreFromBackup(db, dir, bak, async () => true)
    expect(readFileSync(db, 'utf8')).toBe('OLD')

    const prePath = join(dir, `${r.preRestoreId}.kdbx`)
    expect(existsSync(prePath)).toBe(true)
    expect(readFileSync(prePath, 'utf8')).toBe('NEW') // 快照保存的是"覆盖前"的内容
  })
})

describe.skipIf(!enabled)('备份与恢复（真实 CLI）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kp-bk-e2e-'))
  const db = join(dir, 'v.kdbx')
  const backupDir = join(dir, 'backups')
  const secret = (): Buffer => Buffer.from(PW, 'utf8')

  beforeAll(async () => {
    const r = await createDatabase(CLI, db, PW)
    expect(r.ok).toBe(true)
    await addEntry(CLI, db, secret(), {
      group: '',
      title: 'before-backup',
      username: 'u1',
      password: 'p1',
      url: '',
      notes: '',
    })
  }, 120_000)

  it('手动备份后能在列表里看到，且恢复会回到备份时的内容', async () => {
    const ref = backupNow(db, backupDir)
    expect(existsSync(ref.path)).toBe(true)

    const list = listBackups(backupDir)
    expect(list.some((b) => b.id === ref.id && b.reason === 'manual')).toBe(true)

    // 备份之后再写一条：恢复后它应该消失
    await addEntry(CLI, db, secret(), {
      group: '',
      title: 'after-backup',
      username: 'u2',
      password: 'p2',
      url: '',
      notes: '',
    })
    let titles = (await buildIndex(CLI, db, secret())).entries.map((e) => e.title)
    expect(titles).toContain('after-backup')

    await restoreFromBackup(db, backupDir, ref.path, async (p) => {
      const r = await runCli(CLI, ['ls', p], { stdin: [secret()], timeoutMs: 20_000 })
      return r.code === 0
    })

    titles = (await buildIndex(CLI, db, secret())).entries.map((e) => e.title)
    expect(titles).toContain('before-backup')
    expect(titles).not.toContain('after-backup')
  }, 180_000)
})

describe('抽检调度（纯逻辑）', () => {
  const DAY = 24 * 60 * 60 * 1000

  it('isCheckDue：无记录 / 未到期 / 已到期 / 坏时间', () => {
    const now = Date.parse('2026-11-12T00:00:00Z')
    expect(isCheckDue(null, now)).toBe(true)
    expect(isCheckDue({ at: new Date(now - 6 * DAY).toISOString(), ok: true }, now)).toBe(false)
    expect(isCheckDue({ at: new Date(now - 8 * DAY).toISOString(), ok: true }, now)).toBe(true)
    expect(isCheckDue({ at: 'not-a-date', ok: true }, now)).toBe(true)
    // 边界：正好 7 天算到期
    expect(isCheckDue({ at: new Date(now - BACKUP_CHECK_INTERVAL_MS).toISOString(), ok: true }, now)).toBe(true)
  })

  it('pickBackupToCheck：空数组返回 null', () => {
    expect(pickBackupToCheck([])).toBeNull()
  })

  it('pickBackupToCheck：改主密码之后只抽新备份，旧密码时期的备份不进抽样池', () => {
    const entries: BackupEntry[] = [
      { id: 'auto-old', at: '2026-11-01T00:00:00Z', size: 10, reason: 'auto' },
      { id: 'auto-new', at: '2026-11-20T00:00:00Z', size: 10, reason: 'auto' },
    ]
    const since = Date.parse('2026-11-10T00:00:00Z')

    for (let i = 0; i < 20; i += 1) {
      expect(pickBackupToCheck(entries, undefined, since)?.id).toBe('auto-new')
    }
    // 全都比改密码时间更早 → 没有可抽的（返回 null = 不报失败，等下次写库产生新备份）
    expect(pickBackupToCheck([entries[0]], undefined, since)).toBeNull()
    // sinceMs=0（从没改过密码）时行为不变
    expect(pickBackupToCheck([entries[0]], undefined, 0)?.id).toBe('auto-old')
  })

  it('pickBackupToCheck：优先 auto，且尽量避开上次检查过的', () => {
    const entries: BackupEntry[] = [
      { id: 'manual-1', at: '2026-11-01T00:00:00Z', size: 10, reason: 'manual' },
      { id: 'auto-1', at: '2026-11-02T00:00:00Z', size: 10, reason: 'auto' },
      { id: 'auto-2', at: '2026-11-03T00:00:00Z', size: 10, reason: 'auto' },
    ]
    for (let i = 0; i < 20; i += 1) {
      const picked = pickBackupToCheck(entries, 'auto-1')
      expect(picked?.reason).toBe('auto')
      expect(picked?.id).not.toBe('auto-1')
    }
  })
})

describe('checkOneBackup（注入 verify，不依赖 CLI）', () => {
  function setup(): { dir: string; stateFile: string } {
    const dir = mkdtempSync(join(tmpdir(), 'kp-bk-check-'))
    writeFileSync(join(dir, 'auto-20260101-000000-aaaa.kdbx'), 'x')
    return { dir, stateFile: join(dir, 'backup-check.json') }
  }

  it('未到期且非 force：不执行、不写状态', async () => {
    const { dir, stateFile } = setup()
    const now = Date.now()
    writeCheckState(stateFile, { at: new Date(now - 1000).toISOString(), ok: true })

    let called = false
    const r = await checkOneBackup({
      backupDir: dir,
      stateFile,
      verify: async () => {
        called = true
        return true
      },
      now,
    })
    expect(r).toBeNull()
    expect(called).toBe(false)
  })

  it('force：即使未到期也执行，并写回状态', async () => {
    const { dir, stateFile } = setup()
    const now = Date.now()
    writeCheckState(stateFile, { at: new Date(now - 1000).toISOString(), ok: true })

    const r = await checkOneBackup({ backupDir: dir, stateFile, verify: async () => true, force: true, now })
    expect(r?.ok).toBe(true)
    expect(readCheckState(stateFile)?.ok).toBe(true)
  })

  it('校验失败：ok=false 且带错误说明（下次启动会继续提示）', async () => {
    const { dir, stateFile } = setup()
    const r = await checkOneBackup({ backupDir: dir, stateFile, verify: async () => false, force: true })
    expect(r?.ok).toBe(false)
    expect(r?.error).toBeTruthy()
    expect(readCheckState(stateFile)?.ok).toBe(false)
  })

  it('没有任何备份：返回 null，不当成失败', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-bk-empty-'))
    const r = await checkOneBackup({
      backupDir: dir,
      stateFile: join(dir, 's.json'),
      verify: async () => true,
      force: true,
    })
    expect(r).toBeNull()
  })
})

describe.skipIf(!enabled)('抽检（真实 CLI）', () => {
  it('正常备份通过，损坏备份被识别为不可读', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-bk-real-'))
    const db = join(dir, 'v.kdbx')
    const backupDir = join(dir, 'backups')
    const stateFile = join(dir, 'check.json')
    const secret = (): Buffer => Buffer.from(PW, 'utf8')

    const created = await createDatabase(CLI, db, PW)
    expect(created.ok).toBe(true)
    const good = backupNow(db, backupDir)

    const verify = async (p: string): Promise<boolean> =>
      (await runCli(CLI, ['ls', p], { stdin: [secret()], timeoutMs: 20_000 })).code === 0

    const okState = await checkOneBackup({ backupDir, stateFile, verify, force: true })
    expect(okState?.ok).toBe(true)
    expect(okState?.backupId).toBe(good.id)

    // 造一个损坏的"备份"：全 0 内容，CLI 一定解不开
    writeFileSync(join(backupDir, 'auto-20260101-000000-broken.kdbx'), Buffer.alloc(64))
    const badState = await checkOneBackup({
      backupDir,
      stateFile,
      verify,
      force: true,
      // 随机挑可能挑到好的，这里多跑几次直到覆盖坏的那份（或直接断言"至少有一次失败"）
    })
    // 至少不会崩；再多跑 10 次，必然有一次挑到损坏文件
    let sawFailure = badState?.ok === false
    for (let i = 0; i < 10 && !sawFailure; i += 1) {
      const s2 = await checkOneBackup({ backupDir, stateFile, verify, force: true })
      sawFailure = s2?.ok === false
    }
    expect(sawFailure).toBe(true)
  }, 180_000)
})
