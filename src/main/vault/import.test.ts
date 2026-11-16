import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  buildPreview, decodeCsvBuffer, detectDelimiter, importRecords, parseCsvTable, parseImportCsv, sanitizeGroup,
  sanitizeTitle, type CsvRecord,
} from './import'
import { createDatabase } from './create'
import { buildIndex } from './index'

const CLI = process.env['KEEPASSXC_CLI'] ?? 'D:/Portable/KeePassXC-2.8.0-x64/keepassxc-cli.exe'
const enabled = existsSync(CLI)

describe('parseCsvTable', () => {
  it('引号字段里的逗号与换行不被切开', () => {
    const rows = parseCsvTable('name,url,username,password\n"a,b","https://x",u,"p\nw"\n')
    expect(rows).toHaveLength(2)
    expect(rows[1].cells).toEqual(['a,b', 'https://x', 'u', 'p\nw'])
  })

  it('"" 转义成引号', () => {
    const rows = parseCsvTable('name,url\n"say ""hi""",https://x\n')
    expect(rows[1].cells[0]).toBe('say "hi"')
  })

  it('CRLF 与结尾 BOM 都处理掉', () => {
    const rows = parseCsvTable('\uFEFFname,url\r\nA,https://x\r\n')
    expect(rows[0].cells).toEqual(['name', 'url'])
    expect(rows[1].cells).toEqual(['A', 'https://x'])
  })

  it('记录行号（含字段内换行后的偏移）', () => {
    const rows = parseCsvTable('name,url\n"a\nb",u\nc,v\n')
    expect(rows[1].line).toBe(2)
    expect(rows[2].line).toBe(4)
  })
})

describe('detectDelimiter', () => {
  it('逗号 / 分号 / Tab', () => {
    expect(detectDelimiter('name,url,username,password')).toBe(',')
    expect(detectDelimiter('name;url;username;password')).toBe(';')
    expect(detectDelimiter('name\turl\tusername\tpassword')).toBe('\t')
  })
})

describe('decodeCsvBuffer', () => {
  it('UTF-8 BOM 前缀被去掉', () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('标题,url', 'utf8')])
    expect(decodeCsvBuffer(buf)).toBe('标题,url')
  })

  it('GBK（Excel 中文默认）能解出中文', () => {
    // 「用户名」的 GBK 编码
    const gbk = Buffer.from([0xd3, 0xc3, 0xbb, 0xa7, 0xc3, 0xfb])
    expect(decodeCsvBuffer(gbk)).toBe('用户名')
  })
})

describe('sanitizeTitle', () => {
  it('斜杠换成空格（/ 是 KeePass 的层级分隔）', () => {
    expect(sanitizeTitle('a/b\\c')).toBe('a b c')
  })

  it('超长标题被截断', () => {
    expect(sanitizeTitle('x'.repeat(200)).length).toBe(60)
  })
})

describe('sanitizeGroup', () => {
  it('反斜杠归一成斜杠，空段与 . / .. 丢掉', () => {
    expect(sanitizeGroup('a\\b//c')).toBe('a/b/c')
    expect(sanitizeGroup('../../etc')).toBe('etc')
    expect(sanitizeGroup('  a / b  ')).toBe('a/b')
    expect(sanitizeGroup('')).toBe('')
  })
})

describe('parseImportCsv', () => {
  // 第一行是字段名：name(标题) / url / username / password
  const csv = (body: string): string => `name,url,username,password\n${body}`

  it('列顺序无关，字段名不区分大小写', () => {
    const parsed = parseImportCsv('Name,URL,USERNAME,Password\nGitHub,https://github.com,me,pw')
    expect(parsed.records).toHaveLength(1)
    expect(parsed.records[0]).toMatchObject({ title: 'GitHub', url: 'https://github.com', username: 'me', password: 'pw' })
  })

  it('中文表头也能识别', () => {
    const parsed = parseImportCsv('标题,网址,用户名,密码\n淘宝,https://taobao.com,tb,pw')
    expect(parsed.records[0]).toMatchObject({ title: '淘宝', url: 'https://taobao.com', username: 'tb' })
  })

  it('密码不 trim（前后空格可能是密码的一部分）', () => {
    const parsed = parseImportCsv(csv('A,https://a,u,  pw  '))
    expect(parsed.records[0].password).toBe('  pw  ')
  })

  it('标题为空时用域名兜底', () => {
    const parsed = parseImportCsv(csv(',https://www.example.com/login,,pw'))
    expect(parsed.records[0].title).toBe('example.com')
  })

  it('空行静默忽略，无内容行记账跳过', () => {
    const parsed = parseImportCsv(csv('A,https://a,u,pw\n\n,,,\nB,,,pw'))
    expect(parsed.records).toHaveLength(2)
    expect(parsed.skipped).toHaveLength(0)
  })

  it('没有标题列时抛出可读错误', () => {
    expect(() => parseImportCsv('url,username,password\nhttps://a,u,pw')).toThrow(/标题列/)
  })

  it('缺少 url/username/password 列时按空处理，不报错', () => {
    const parsed = parseImportCsv('name\n只有标题')
    expect(parsed.records[0]).toMatchObject({ title: '只有标题', url: '', username: '', password: '' })
  })

  it('分号分隔的文件也能导入', () => {
    const parsed = parseImportCsv('name;url;username;password\nA;https://a;u;pw')
    expect(parsed.records[0]).toMatchObject({ title: 'A', url: 'https://a', username: 'u', password: 'pw' })
  })

  it('带 group 列时保留每条自己的分组（导出→导入闭环）', () => {
    const parsed = parseImportCsv('name,url,username,password,group\nA,https://a,u,pw,work/sub\nB,,,pw,')
    expect(parsed.hasGroupColumn).toBe(true)
    expect(parsed.records[0].group).toBe('work/sub')
    expect(parsed.records[1].group).toBeUndefined()
  })

  it('没有 group 列时 hasGroupColumn 为 false', () => {
    expect(parseImportCsv('name,url\nA,https://a').hasGroupColumn).toBe(false)
  })
})

describe('buildPreview', () => {
  it('预览里不含密码，只说明有没有', () => {
    const parsed = parseImportCsv('name,url,username,password\nA,https://a,u,pw\nB,https://b,,')
    const preview = buildPreview('a.csv', parsed)
    expect(preview.total).toBe(2)
    expect(preview.withPassword).toBe(1)
    expect(JSON.stringify(preview)).not.toContain('pw')
    expect(preview.sample[0]).toEqual({ title: 'A', username: 'u', url: 'https://a', hasPassword: true })
  })
})

describe.skipIf(!enabled)('importRecords（真实 CLI）', () => {
  const db = join(mkdtempSync(join(tmpdir(), 'kp-import-')), 'v.kdbx')
  const secret = (): Buffer => Buffer.from('import-test-master-2026', 'utf8')

  beforeAll(async () => {
    const r = await createDatabase(CLI, db, 'import-test-master-2026')
    expect(r.ok).toBe(true)
  }, 60_000)

  it('逐条写入并按索引重建，重名自动加后缀', async () => {
    const records: CsvRecord[] = [
      { line: 2, title: 'Chrome', username: 'alice', url: 'https://a.example', password: 'p1' },
      { line: 3, title: 'Chrome', username: 'bob', url: 'https://b.example', password: 'p2' },
      { line: 4, title: 'NoPass', username: '', url: '', password: '' },
      { line: 5, title: 'Sub', username: 'u', url: '', password: 'p3', group: '子组' },
    ]
    const progress: number[] = []
    const outcome = await importRecords(CLI, db, secret(), records, {
      group: '导入/浏览器',
      existingPaths: new Set(),
      knownGroups: new Set(),
      onProgress: (done) => progress.push(done),
    })

    expect(outcome.imported).toBe(4)
    expect(outcome.failed).toBe(0)
    expect(outcome.renamed).toBe(1) // 第二条 Chrome → "Chrome (2)"
    expect(progress).toEqual([1, 2, 3, 4])

    const idx = await buildIndex(CLI, db, secret())
    const paths = idx.entries.map((e) => e.path).sort()
    expect(paths).toEqual([
      '导入/浏览器/Chrome',
      '导入/浏览器/Chrome (2)',
      '导入/浏览器/NoPass',
      '导入/浏览器/子组/Sub',
    ])
    expect(idx.entries.find((e) => e.path === '导入/浏览器/Chrome')?.username).toBe('alice')
  }, 120_000)
})
