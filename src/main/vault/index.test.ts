import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildIndex, parseCsvLine } from './index'
import { runCli } from '../cli/runner'

const CLI = process.env['KEEPASSXC_CLI'] ?? 'D:/Portable/KeePassXC-2.8.0-x64/keepassxc-cli.exe'
const PW = 'probe-test-master'

/** CSV 解析：引号、逗号、"" 转义 */
describe('parseCsvLine', () => {
  it('拆普通行', () => {
    expect(parseCsvLine('a,b,c')).toEqual(['a', 'b', 'c'])
  })

  it('处理引号内的逗号与转义引号', () => {
    expect(parseCsvLine('"x,1","he said ""hi""",z')).toEqual(['x,1', 'he said "hi"', 'z'])
  })
})

/** 集成：真实 CLI + 真实库，验证索引的路径语义（根组名前缀必须被剥掉） */
describe.skipIf(!existsSync(CLI))('buildIndex（真实 CLI）', () => {
  it('剥掉根组名前缀，path 可直接用于 show', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kpvault-test-'))
    const db = join(dir, 'v.kdbx')

    // 建库（实测需两次密码）→ 建组 → 加条目
    const created = await runCli(CLI, ['db-create', '-p', '--set-password', db], { stdin: [PW, PW] })
    if (created.code !== 0) {
      // 兼容不同版本：老版本可能只要一次
      const retry = await runCli(CLI, ['db-create', '-p', db], { stdin: [PW] })
      expect(retry.code).toBe(0)
    }
    expect((await runCli(CLI, ['mkdir', db, 'g1'], { stdin: [PW] })).code).toBe(0)
    expect((await runCli(CLI, ['add', '-u', 'u1', '-p', db, 'g1/e1'], { stdin: [PW, 'entry-pw'] })).code).toBe(0)

    const secret = Buffer.from(PW, 'utf8')
    const { entries, rootName } = await buildIndex(CLI, db, secret)

    expect(entries).toHaveLength(1)
    expect(entries[0].group).toBe('g1')
    expect(entries[0].path).toBe('g1/e1')
    // 根组名是本地化的，只断言"存在且不是 g1"，避免绑死语言
    expect(rootName).not.toBe('')
    expect(rootName).not.toBe('g1')

    // 用索引里的 path 直接 show，必须命中（这是 A-6 的回归断言）
    const shown = await runCli(CLI, ['show', '-s', db, entries[0].path], { stdin: [PW] })
    expect(shown.code).toBe(0)
    expect(shown.stdout).toContain('u1')

    // 反向断言：带根组名的路径必须失败
    const wrong = await runCli(CLI, ['show', '-s', db, `${rootName}/${entries[0].path}`], { stdin: [PW] })
    expect(wrong.code).not.toBe(0)
  }, 60_000)
})

/** 索引不得携带密码（D4 同级断言） */
describe('索引内容', () => {
  it('EntrySummary 不含 password 字段', async () => {
    if (!existsSync(CLI)) return
    const src = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    expect(src).not.toMatch(/password\s*:/i)
  })

  it('首条就在根组时，仍能正确剥离根组名（回归：曾因只看第一行而整库不剥离）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kpvault-root-'))
    const db = join(dir, 'root-first.kdbx')

    const created = await runCli(CLI, ['db-create', '-p', db], { stdin: [PW, PW] })
    expect(created.code).toBe(0)

    // 故意让**第一条**落在根组：它的 Group 列只有根组名，不含 "/"
    expect((await runCli(CLI, ['add', '-u', 'rootuser', '-p', db, 'root-entry'], {
      stdin: [PW, 'pw1'],
    })).code).toBe(0)
    expect((await runCli(CLI, ['mkdir', db, 'work'], { stdin: [PW] })).code).toBe(0)
    expect((await runCli(CLI, ['add', '-u', 'u2', '-p', db, 'work/inner'], {
      stdin: [PW, 'pw2'],
    })).code).toBe(0)

    const secret = Buffer.from(PW, 'utf8')
    const { entries, rootName } = await buildIndex(CLI, db, secret)

    expect(rootName).not.toBe('')
    const rootEntry = entries.find((e) => e.title === 'root-entry')
    expect(rootEntry?.group).toBe('') // 不能是根组名
    expect(rootEntry?.path).toBe('root-entry')
    expect(entries.find((e) => e.title === 'inner')?.group).toBe('work')
  }, 120_000)
})
