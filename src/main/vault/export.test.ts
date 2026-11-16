import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildExportCsv, csvCell, EXPORT_HEADER, exportVaultCsv } from './export'
import { parseCsvTable, parseImportCsv } from './import'
import { addEntry } from './ops'
import { createDatabase } from './create'

const CLI = process.env['KEEPASSXC_CLI'] ?? 'D:/Portable/KeePassXC-2.8.0-x64/keepassxc-cli.exe'
const enabled = existsSync(CLI)

/** 造一段 keepassxc-cli `export -f csv` 的输出（列序与实测一致） */
function cliCsv(body: string): string {
  return `Group,Title,Username,Password,URL,Notes,TOTP,Uuid,Icon,Last Modified,Created\n${body}`
}

describe('csvCell', () => {
  it('只在含逗号/引号/换行时才加引号', () => {
    expect(csvCell('plain')).toBe('plain')
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('a\nb')).toBe('"a\nb"')
  })
})

describe('buildExportCsv', () => {
  it('剥掉本地化根组名，输出自己的表头（含 group 列）', () => {
    const { csv, count, rootName } = buildExportCsv(
      cliCsv('密码/根,根,,r,,,\n密码/work,GitHub,me,p,https://github.com,hi,,'),
    )
    expect(rootName).toBe('密码')
    expect(count).toBe(2)

    const table = parseCsvTable(csv)
    expect(table[0].cells).toEqual([...EXPORT_HEADER])
    expect(table[1].cells).toEqual(['根', '', '', 'r', '根', ''])
    expect(table[2].cells).toEqual(['GitHub', 'https://github.com', 'me', 'p', 'work', 'hi'])
  })

  it('首条恰好在根组时也不能把根组名当成分组（历史上踩过的坑）', () => {
    const { csv } = buildExportCsv(cliCsv('密码,Top,,p,,,\n密码/work/Sub,Deep,,p,,,'))
    const table = parseCsvTable(csv)
    expect(table[1].cells[4]).toBe('') // 根组条目的 group 为空
    expect(table[2].cells[4]).toBe('work/Sub')
  })

  it('回收站里的条目不导出，但计数单独返回', () => {
    const { csv, count, skippedRecycle } = buildExportCsv(cliCsv('密码,Keep,,p,,,\n密码/回收站,Gone,,p,,,'))
    expect(count).toBe(1)
    expect(skippedRecycle).toBe(1)
    expect(csv).not.toContain('Gone')
  })

  it('备注里的逗号/换行/引号能原样往返', () => {
    const notes = 'first, with comma\nsecond "quoted" line'
    const exported = cliCsv(`密码,A,,p,,"${notes.replace(/"/g, '""')}",`)
    const { csv } = buildExportCsv(exported)
    const table = parseCsvTable(csv)
    expect(table[1].cells[5]).toBe(notes)
  })

  it('导出的文件能被导入侧直接读回，分组层级不丢', () => {
    const { csv } = buildExportCsv(cliCsv('密码,Top,,p,,,\n密码/work/Sub,Deep,,p,,,'))
    const parsed = parseImportCsv(csv)
    expect(parsed.hasGroupColumn).toBe(true)
    expect(parsed.records.map((r) => [r.title, r.group])).toEqual([
      ['Top', undefined],
      ['Deep', 'work/Sub'],
    ])
  })
})

describe.skipIf(!enabled)('exportVaultCsv（真实 CLI）', () => {
  const db = join(mkdtempSync(join(tmpdir(), 'kp-export-')), 'v.kdbx')
  const PW = 'export-test-master-2026'
  const secret = (): Buffer => Buffer.from(PW, 'utf8')

  beforeAll(async () => {
    const r = await createDatabase(CLI, db, PW)
    expect(r.ok).toBe(true)
    await addEntry(CLI, db, secret(), {
      group: 'work',
      title: 'GitHub',
      username: 'alice',
      password: 'p@ss,1',
      url: 'https://github.com',
      notes: '备注含逗号, 和换行\n第二行',
    })
    await addEntry(CLI, db, secret(), {
      group: '',
      title: 'Root',
      username: 'bob',
      password: 'r2',
      url: '',
      notes: '',
    })
  }, 120_000)

  it('一次解密导出全部条目，分组与密码都在', async () => {
    const data = await exportVaultCsv(CLI, db, secret())
    expect(data.count).toBe(2)
    expect(data.skippedRecycle).toBe(0)

    const table = parseCsvTable(data.csv)
    const byTitle = new Map(table.slice(1).map((r) => [r.cells[0], r.cells]))
    expect(byTitle.get('GitHub')).toEqual([
      'GitHub',
      'https://github.com',
      'alice',
      'p@ss,1',
      'work',
      '备注含逗号, 和换行\n第二行',
    ])
    expect(byTitle.get('Root')?.[4]).toBe('')
  }, 120_000)
})
