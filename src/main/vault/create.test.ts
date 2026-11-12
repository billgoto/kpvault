import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from './create'
import { buildIndex } from './index'
import { runCli } from '../cli/runner'

const CLI = process.env['KEEPASSXC_CLI'] ?? 'D:/Portable/KeePassXC-2.8.0-x64/keepassxc-cli.exe'
const PW = 'test-master-pw-2026'

const tmp = (): string => mkdtempSync(join(tmpdir(), 'kp-create-'))

describe.skipIf(!existsSync(CLI))('createDatabase（真实 CLI）', () => {
  it('建库成功、文件存在、能用该密码读出条目', async () => {
    const db = join(tmp(), 'new.kdbx')
    const r = await createDatabase(CLI, db, PW)
    expect(r.ok).toBe(true)
    expect(existsSync(db)).toBe(true)

    // 建完必须能立刻用于后续操作（否则"创建并解锁"会失败）
    const idx = await buildIndex(CLI, db, Buffer.from(PW, 'utf8'))
    expect(idx.entries).toEqual([])
  }, 90_000)

  it('目标已存在时拒绝，且不破坏原文件', async () => {
    const dir = tmp()
    const db = join(dir, 'exists.kdbx')
    writeFileSync(db, 'not-a-real-db')
    const before = readFileSync(db, 'utf8')

    const r = await createDatabase(CLI, db, PW)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('已存在')
    expect(readFileSync(db, 'utf8')).toBe(before)
  })

  it('建库后 KDF 应是 AES 且轮数明显高于默认 100 万（-t 1000 生效）', async () => {
    const db = join(tmp(), 'kdf.kdbx')
    expect((await createDatabase(CLI, db, PW)).ok).toBe(true)

    const info = await runCli(CLI, ['db-info', db], { stdin: [PW] })
    const line = info.stdout.split(/\r?\n/).find((l) => /KDF/i.test(l)) ?? ''
    expect(line).toMatch(/AES/i)

    const rounds = Number((/[（(]\s*([\d\s]+)\s*次/.exec(line)?.[1] ?? '0').replace(/\s/g, ''))
    expect(rounds).toBeGreaterThan(10_000_000)
  }, 90_000)
})
