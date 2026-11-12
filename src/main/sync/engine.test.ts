import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  archiveConflictCopy, classifyConflictName, hashFile, parseMergeOutput, readKnown, scanConflicts,
  SyncWatcher, writeKnown,
} from './engine'
import type { SyncState } from '../../shared/types'
import { mergeConflictCopy } from './merge'
import { createDatabase } from '../vault/create'
import { addEntry } from '../vault/ops'
import { buildIndex } from '../vault/index'
import { copyFileSync, utimesSync } from 'node:fs'

const CLI = process.env['KEEPASSXC_CLI'] ?? 'D:/Portable/KeePassXC-2.8.0-x64/keepassxc-cli.exe'
const PW = 'sync-test-master-2026'
const enabled = existsSync(CLI)

describe('classifyConflictName（命名模式）', () => {
  const HOST = 'MyPC'

  it('识别各同步工具的冲突副本命名', () => {
    expect(classifyConflictName('main (冲突副本 2026-11-12)', 'main', HOST)).toEqual({
      conflict: true,
      suspicious: false,
    })
    expect(classifyConflictName('main (conflicted copy 2026-11-12)', 'main', HOST).conflict).toBe(true)
    expect(classifyConflictName('main (冲突)', 'main', HOST).conflict).toBe(true)
    expect(classifyConflictName('main (Case Conflict)', 'main', HOST).conflict).toBe(true)
  })

  it('OneDrive 的 main-<本机名> 只在 hostname 匹配时算冲突', () => {
    expect(classifyConflictName('main-MyPC', 'main', HOST)).toEqual({ conflict: true, suspicious: false })
    // 关键：自建的 main-backup 不能被误判
    expect(classifyConflictName('main-backup', 'main', HOST).conflict).toBe(false)
    expect(classifyConflictName('main-OtherPC', 'main', HOST).conflict).toBe(false)
  })

  it('数字后缀标为疑似（无法与用户自建副本区分）', () => {
    expect(classifyConflictName('main (2)', 'main', HOST)).toEqual({ conflict: true, suspicious: true })
    expect(classifyConflictName('main (13)', 'main', HOST).suspicious).toBe(true)
  })

  it('非本库前缀 / 主库本身 / 无关后缀都不算冲突', () => {
    expect(classifyConflictName('main', 'main', HOST).conflict).toBe(false)
    expect(classifyConflictName('other (2)', 'main', HOST).conflict).toBe(false)
    expect(classifyConflictName('main copy', 'main', HOST).conflict).toBe(false)
    expect(classifyConflictName('main (随便什么)', 'main', HOST).conflict).toBe(false)
  })
})

describe('scanConflicts（真实目录）', () => {
  it('只列同目录同扩展名的疑似副本，并跳过主库与无关文件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-scan-'))
    const vault = join(dir, 'v.kdbx')
    writeFileSync(vault, 'main')
    writeFileSync(join(dir, 'v (2).kdbx'), 'copy2')
    writeFileSync(join(dir, 'v (冲突副本).kdbx'), 'copy3')
    writeFileSync(join(dir, 'v-backup.kdbx'), 'self-made')
    writeFileSync(join(dir, 'other.kdbx'), 'other')
    writeFileSync(join(dir, 'notes.txt'), 'nope')

    const list = scanConflicts(vault)
    const names = list.map((c) => c.name).sort()
    expect(names).toEqual(['v (2).kdbx', 'v (冲突副本).kdbx'])
    expect(list.find((c) => c.name === 'v (2).kdbx')?.suspicious).toBe(true)
  })

  it('库不存在时返回空数组', () => {
    expect(scanConflicts(join(tmpdir(), 'kp-no-such', 'v.kdbx'))).toEqual([])
  })
})

describe('parseMergeOutput（实测输出格式）', () => {
  it('解析动作行并剥掉本地化根组名', () => {
    const out = [
      "\t已添加: '/密码'/'only-in-copy' [{47ff0fb2-8c4a-4925-b4bf-2c677cf684c2}]",
      "\t已更新: '/密码'/'工作'/'e1' [{11111111-1111-1111-1111-111111111111}]",
      '成功将 copy.kdbx 合并入 main.kdbx。',
    ].join('\n')

    const actions = parseMergeOutput(out, '密码')
    expect(actions).toHaveLength(2)
    expect(actions[0]).toEqual({ action: '添加', path: 'only-in-copy', raw: expect.any(String) })
    expect(actions[1].path).toBe('工作/e1')
    expect(actions[1].action).toBe('更新')
  })

  it('没有动作行时返回空数组（dry-run 的末句不算动作）', () => {
    expect(parseMergeOutput('合并操作未修改数据库。', '密码')).toEqual([])
  })

  it('不传 rootName 时保留完整路径', () => {
    const actions = parseMergeOutput("\t已添加: '/密码'/'x' [{}]")
    expect(actions[0].path).toBe('密码/x')
  })
})

describe('known 状态读写', () => {
  it('写入后可读回；损坏文件视为无记录', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-known-'))
    const file = join(dir, 'sync-state.json')

    writeKnown(file, { vaultPath: 'C:/v.kdbx', hash: 'abc', mtimeMs: 1, size: 2, savedAt: '2026-11-12T00:00:00Z' })
    expect(readKnown(file)?.hash).toBe('abc')
    expect(readKnown(file)?.vaultPath).toBe('C:/v.kdbx')

    writeFileSync(file, '{not json')
    expect(readKnown(file)).toBeNull()
  })

  it('hashFile 对相同内容稳定、不同内容不同', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-hash-'))
    const a = join(dir, 'a.bin')
    const b = join(dir, 'b.bin')
    writeFileSync(a, 'same')
    writeFileSync(b, 'same')
    expect(hashFile(a)).toBe(hashFile(b))
    writeFileSync(b, 'diff')
    expect(hashFile(a)).not.toBe(hashFile(b))
  })
})

describe.skipIf(!enabled)('合并（真实 CLI）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kp-merge-'))
  const main = join(dir, 'v.kdbx')
  const secret = (): Buffer => Buffer.from(PW, 'utf8')

  beforeAll(async () => {
    const r = await createDatabase(CLI, main, PW)
    expect(r.ok).toBe(true)
    await addEntry(CLI, main, secret(), {
      group: '',
      title: 'only-main',
      username: 'u',
      password: 'p1',
      url: '',
      notes: '',
    })
  }, 120_000)

  it('合并副本：报告动作、归档副本，主库获得新条目', async () => {
    // 造一个"冲突副本"：从主库复制后加一条不同条目
    const copy = join(dir, 'v (冲突副本).kdbx')
    copyFileSync(main, copy)
    await addEntry(CLI, copy, secret(), {
      group: '',
      title: 'only-copy',
      username: 'u',
      password: 'p2',
      url: '',
      notes: '',
    })

    const outcome = await mergeConflictCopy(CLI, main, secret(), copy, { rootName: '密码' })
    expect(outcome.merged).toBe(true)
    expect(outcome.actions.some((a) => a.path === 'only-copy')).toBe(true)
    expect(outcome.archivedAs).toBeTruthy()
    expect(existsSync(copy)).toBe(false) // 原副本已改名归档
    expect(existsSync(outcome.archivedAs!)).toBe(true)

    const titles = (await buildIndex(CLI, main, secret())).entries.map((e) => e.title)
    expect(titles).toContain('only-main')
    expect(titles).toContain('only-copy')
  }, 180_000)

  it('内容相同（无变更）：不合并，只归档', async () => {
    const copy = join(dir, 'v (2).kdbx')
    copyFileSync(main, copy)

    const outcome = await mergeConflictCopy(CLI, main, secret(), copy, { rootName: '密码' })
    expect(outcome.merged).toBe(false)
    expect(outcome.actions).toEqual([])
    expect(existsSync(outcome.archivedAs!)).toBe(true)
    expect(readFileSync(outcome.archivedAs!).length).toBeGreaterThan(0)
  }, 120_000)
})

describe('archiveConflictCopy', () => {
  it('改名为 .merged-时间戳，不删除文件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-arch-'))
    const copy = join(dir, 'v (2).kdbx')
    writeFileSync(copy, 'data')

    const target = archiveConflictCopy(copy)
    expect(existsSync(copy)).toBe(false)
    expect(existsSync(target)).toBe(true)
    expect(target).toMatch(/\.merged-\d{8}-\d{6}\.kdbx$/)
  })
})

describe('SyncWatcher（真实文件，不用定时器）', () => {
  function makeVault(content: string): { vault: string; knownFile: string } {
    const dir = mkdtempSync(join(tmpdir(), 'kp-watch-'))
    const vault = join(dir, 'v.kdbx')
    writeFileSync(vault, content)
    return { vault, knownFile: join(dir, 'sync-state.json') }
  }

  function watcher(
    vault: string,
    knownFile: string,
    opts: { selfWriting?: () => boolean; onState?: (s: SyncState) => void } = {},
  ): SyncWatcher {
    return new SyncWatcher({
      getVaultPath: () => vault,
      isSelfWriting: opts.selfWriting ?? (() => false),
      knownFile,
      onState: opts.onState ?? (() => {}),
    })
  }

  it('首轮记录 known，不误报变更', () => {
    const { vault, knownFile } = makeVault('A')
    const w = watcher(vault, knownFile)
    w.poll(true)
    expect(w.getState().pendingExternalChange).toBe(false)
    expect(readKnown(knownFile)?.hash).toBeTruthy()
  })

  it('内容被改 → 报外部变更', () => {
    const { vault, knownFile } = makeVault('A')
    const w = watcher(vault, knownFile)
    w.poll(true)

    writeFileSync(vault, 'CHANGED')
    w.poll()
    expect(w.getState().pendingExternalChange).toBe(true)
  })

  it('只改 mtime、内容相同 → 只更新 stat，不报变更', () => {
    const { vault, knownFile } = makeVault('A')
    const w = watcher(vault, knownFile)
    w.poll(true)

    const future = new Date(Date.now() + 60_000)
    utimesSync(vault, future, future) // 模拟同步工具 touch
    w.poll()
    expect(w.getState().pendingExternalChange).toBe(false)
    expect(readKnown(knownFile)?.mtimeMs).toBeGreaterThan(0)
  })

  it('markSelfWrite：自己写完不被当成外部变更', () => {
    const { vault, knownFile } = makeVault('A')
    const w = watcher(vault, knownFile)
    w.poll(true)

    writeFileSync(vault, 'SELF-WRITTEN')
    w.markSelfWrite()
    w.poll()
    expect(w.getState().pendingExternalChange).toBe(false)
  })

  it('isSelfWriting 期间的改动被忽略（写操作进行中）', () => {
    const { vault, knownFile } = makeVault('A')
    let writing = false
    const w = watcher(vault, knownFile, { selfWriting: () => writing })
    w.poll(true)

    writing = true
    writeFileSync(vault, 'IN-PROGRESS')
    w.poll()
    expect(w.getState().pendingExternalChange).toBe(false)
  })

  it('换库后旧 known 作废，不对新库误报', () => {
    const { vault, knownFile } = makeVault('A')
    const w = watcher(vault, knownFile)
    w.poll(true)

    const other = join(mkdtempSync(join(tmpdir(), 'kp-watch2-')), 'other.kdbx')
    writeFileSync(other, 'DIFFERENT')
    const w2 = new SyncWatcher({
      getVaultPath: () => other,
      isSelfWriting: () => false,
      knownFile,
      onState: () => {},
    })
    w2.poll(true)
    expect(w2.getState().pendingExternalChange).toBe(false)
  })

  it('发现冲突副本时出现在 state 里', () => {
    const { vault, knownFile } = makeVault('A')
    writeFileSync(join(join(vault, '..'), 'v (2).kdbx'), 'copy')
    const w = watcher(vault, knownFile)
    w.poll(true)
    expect(w.getState().conflicts.map((c) => c.name)).toContain('v (2).kdbx')
  })
})
