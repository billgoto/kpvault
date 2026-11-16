/**
 * CSV 导入（v1.46）。
 *
 * 输入是**别的密码管理器导出的账号清单**，字段就四列：`url,username,password,name`，
 * 第一行必须是字段名。这里刻意不复用 `vault/index.ts` 的 `parseCsvLine`：
 * 那个是逐行切分的（够用于 `export -f csv` 的固定输出），而用户文件里
 * 引号字段可以包含逗号**和换行**，逐行切分会把一条记录劈成两半。
 *
 * 三条硬约束：
 *  1. 每写入一条就是一次 `keepassxc-cli add` = 一次独立解密（实测约 1 秒），
 *     所以**必须逐条 await、串行执行** —— 并发跑会各自"读到旧库再整库写回"，
 *     互相覆盖，最后只剩一条（KDBX 是整文件写的）。
 *  2. 密码原样写入，**不做 trim**：前后空格在某些系统里是密码的一部分。
 *  3. 重复标题不能覆盖已有条目（`add` 对已存在路径会失败），这里自动加 ` (2)` 后缀。
 */

import { addEntry, normalizeGroup } from './ops'
import { VaultError } from './index'
import type { CsvImportRowSample, NewEntry } from '../../shared/types'

/** 一次导入的上限：按每条约 1 秒算，2000 条已经是半小时，再多该拆分文件了 */
export const MAX_IMPORT_ROWS = 2000
/** 文件体积上限（密码清单正常远小于此值） */
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024
/** 预览里最多展示多少条样例 */
export const SAMPLE_LIMIT = 5
/** 预览 / 结果里最多回传多少条跳过与失败明细 */
export const DETAIL_LIMIT = 20
/** 条目名长度上限（`add` 之后会变成文件里的路径段，过长难管理） */
const TITLE_MAX = 60

export interface CsvRecord {
  /** 文件里的物理行号（1 起），用于错误定位 */
  line: number
  title: string
  username: string
  url: string
  password: string
  /** 文件里带的相对分组（`group` 列）；没这列就是 undefined */
  group?: string
}

export interface SkippedRow {
  line: number
  reason: string
}

export interface ParsedImport {
  records: CsvRecord[]
  skipped: SkippedRow[]
  /** 表头原始单元格（给用户看"识别到了哪些列"） */
  header: string[]
  /** 字段 → 命中列名；缺列时为空 */
  mapped: Partial<Record<ImportField, string>>
  /** 文件里是否有分组列（决定导入时是"统一进目标组"还是"保留文件里的层级"） */
  hasGroupColumn: boolean
}

export type ImportField = 'title' | 'username' | 'password' | 'url' | 'group'

/**
 * 表头别名。用户文件来自各家产品，列名五花八门，这里只做"归一化后精确匹配"，
 * 不做模糊包含 —— `username` 与 `username2` 同时出现时，模糊匹配会挑错列。
 */
const HEADER_ALIASES: Record<ImportField, string[]> = {
  title: ['name', 'title', 'entry', '标题', '名称', '条目', '条目名'],
  username: ['username', 'user', 'userid', 'login', 'account', '用户名', '账号', '帐号', '登录名'],
  password: ['password', 'pass', 'pwd', 'secret', '密码'],
  url: ['url', 'uri', 'website', 'site', 'link', '网址', '地址', '链接', '站点'],
  // 导出侧写的就是 group；其余是常见叫法
  group: ['group', 'folder', 'category', '分组', '群组', '文件夹', '分类'],
}

const normHeader = (s: string): string => s.trim().toLowerCase().replace(/[\s_\-]+/g, '')

/** 按 BOM / 严格 UTF-8 失败回退 GB18030 解码（Excel 导出的中文 CSV 默认是 GBK） */
export function decodeCsvBuffer(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8')
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2))
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const body = Buffer.from(buf.subarray(2))
    if (body.length % 2 === 0) body.swap16()
    return new TextDecoder('utf-16le').decode(body)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    try {
      // Electron 自带 full-icu，gb18030 可用；万一不可用再退回 utf-8（会把中文显示成乱码，但不丢数据）
      return new TextDecoder('gb18030').decode(buf)
    } catch {
      return buf.toString('utf8')
    }
  }
}

/** 分隔符探测：只看**第一个物理行**的引号外字符，取出现最多的那个（Excel 中文环境常导出分号） */
export function detectDelimiter(text: string): string {
  const counts: Record<string, number> = { ',': 0, '\t': 0, ';': 0 }
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]
    if (c === '"') {
      quoted = !quoted
      continue
    }
    if (!quoted && (c === '\n' || c === '\r')) break
    if (!quoted && c in counts) counts[c] += 1
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]
  return best && best[1] > 0 ? best[0] : ','
}

export interface CsvRow {
  cells: string[]
  /** 该行开始的物理行号 */
  line: number
}

/**
 * RFC 4180 风格的解析：引号包裹、`""` 转义、字段内换行。
 * 不追求对畸形文件的容错——解析结果不对时宁可让用户看到"0 条可导入"，
 * 也不要猜测性地拼字段（猜错就是把密码写到别的账号上）。
 */
export function parseCsvTable(text: string, delimiter?: string): CsvRow[] {
  const src = text.replace(/^\uFEFF/, '')
  const d = delimiter ?? detectDelimiter(src)
  const rows: CsvRow[] = []

  let cells: string[] = []
  let cur = ''
  let quoted = false
  let line = 1
  let rowLine = 1
  let touched = false // 当前行是否出现过任何字符（区分空行与空字段行）

  const pushRow = (): void => {
    cells.push(cur)
    rows.push({ cells, line: rowLine })
    cells = []
    cur = ''
    touched = false
  }

  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cur += '"'
          i += 1
        } else {
          quoted = false
        }
      } else if (c === '\r') {
        /* 字段内的 CRLF：丢掉 CR，靠后面的 LF 计数 */
      } else {
        if (c === '\n') line += 1
        cur += c
      }
      touched = true
      continue
    }

    if (c === '"') {
      quoted = true
      touched = true
      continue
    }
    if (c === d) {
      cells.push(cur)
      cur = ''
      touched = true
      continue
    }
    if (c === '\r') continue
    if (c === '\n') {
      if (touched || cur !== '' || cells.length > 0) pushRow()
      line += 1
      rowLine = line
      continue
    }
    cur += c
    touched = true
  }
  if (touched || cur !== '' || cells.length > 0) pushRow()
  return rows
}

/** 标题清洗：去掉路径分隔符与控制字符（`/` 在 KeePass 里是层级分隔，必须换成空格） */
export function sanitizeTitle(raw: string): string {
  const t = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\\/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > TITLE_MAX ? t.slice(0, TITLE_MAX).trim() : t
}

/** 标题缺省时用域名兜底：`https://www.example.com/login` → `example.com` */
function hostOfUrl(url: string): string {
  const raw = url.trim()
  if (!raw) return ''
  try {
    return new URL(raw).host.replace(/^www\./i, '')
  } catch {
    /* 不是完整 URL，走下面的正则兜底 */
  }
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^/?#]+)/i.exec(raw)
  return (m?.[1] ?? '').replace(/^www\./i, '')
}

/**
 * 文件里的分组列 → 相对分组路径。
 * 刻意不抛错：来历不明的 CSV 里出现 `..`、空段是常事，静默丢弃这些段，
 * 只保留能落地的层级（比整批导入失败有用）。
 */
export function sanitizeGroup(raw: string): string {
  return String(raw ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.replace(/[\r\n\t]+/g, ' ').trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..')
    .join('/')
}

/**
 * 文本 → 可导入记录。**任何拿不准的行都跳过并记账**，不猜。
 * 只有"认不出标题列"这种结构性错误才抛异常（继续下去会整批写错）。
 */
export function parseImportCsv(text: string): ParsedImport {
  const rows = parseCsvTable(text)
  const headerRow = rows.find((r) => r.cells.some((c) => c.trim() !== ''))
  if (!headerRow) throw new VaultError('INVALID_ARGUMENT', '文件是空的')

  const header = headerRow.cells.map((c) => c.trim())
  const normalized = header.map(normHeader)
  const mapped: ParsedImport['mapped'] = {}
  for (const [field, aliases] of Object.entries(HEADER_ALIASES) as Array<[ImportField, string[]]>) {
    const idx = normalized.findIndex((h) => h !== '' && aliases.some((a) => normHeader(a) === h))
    if (idx >= 0) mapped[field] = header[idx]
  }

  if (mapped.title === undefined) {
    throw new VaultError(
      'INVALID_ARGUMENT',
      `没有找到标题列。第一行必须是字段名，且至少包含 name（标题）列；当前第一行是：${header.join(', ') || '（空）'}`,
    )
  }

  const idxOf = (f: ImportField): number => {
    const name = mapped[f]
    if (!name) return -1
    return header.findIndex((h) => h === name)
  }
  const iTitle = idxOf('title')
  const iUser = idxOf('username')
  const iPass = idxOf('password')
  const iUrl = idxOf('url')
  const iGroup = idxOf('group')
  const at = (cells: string[], i: number): string => (i >= 0 ? (cells[i] ?? '') : '')

  const records: CsvRecord[] = []
  const skipped: SkippedRow[] = []

  for (const row of rows) {
    if (row === headerRow) continue
    const cells = row.cells
    if (cells.every((c) => c.trim() === '')) continue // 空行：静默忽略

    const url = at(cells, iUrl).trim()
    const username = at(cells, iUser).trim()
    const password = at(cells, iPass) // 密码不 trim
    let title = sanitizeTitle(at(cells, iTitle))
    if (!title) title = sanitizeTitle(hostOfUrl(url))

    if (!title) {
      skipped.push({ line: row.line, reason: '标题为空，且没有 URL 可以兜底' })
      continue
    }

    const relGroup = sanitizeGroup(at(cells, iGroup))
    records.push({ line: row.line, title, username, url, password, group: relGroup || undefined })
    if (records.length > MAX_IMPORT_ROWS) {
      throw new VaultError('INVALID_ARGUMENT', `一次最多导入 ${MAX_IMPORT_ROWS} 条，请拆分文件后再试`)
    }
  }

  return { records, skipped, header, mapped, hasGroupColumn: iGroup >= 0 }
}

/** 预览数据（**不含密码**，只说明有没有密码） */
export function buildPreview(
  fileName: string,
  parsed: ParsedImport,
): {
  fileName: string
  total: number
  withPassword: number
  columns: string[]
  sample: CsvImportRowSample[]
  skipped: SkippedRow[]
  hasGroupColumn: boolean
} {
  return {
    fileName,
    total: parsed.records.length,
    withPassword: parsed.records.filter((r) => r.password !== '').length,
    columns: parsed.header,
    sample: parsed.records.slice(0, SAMPLE_LIMIT).map((r) => ({
      title: r.title,
      username: r.username,
      url: r.url,
      hasPassword: r.password !== '',
      group: r.group,
    })),
    skipped: parsed.skipped.slice(0, DETAIL_LIMIT),
    hasGroupColumn: parsed.hasGroupColumn,
  }
}

export interface ImportOutcome {
  imported: number
  failed: number
  errors: Array<{ title: string; message: string }>
  /** 因重名自动加后缀的条数 */
  renamed: number
}

/**
 * 逐条写入。`existingPaths` 会被就地更新（导入过程中新写入的路径也参与查重），
 * 所以调用方传入的必须是**可写**的集合，且已包含库中现有条目的相对路径。
 */
export async function importRecords(
  cliPath: string,
  dbPath: string,
  secret: Buffer,
  records: CsvRecord[],
  opts: {
    group: string
    knownGroups?: Set<string>
    existingPaths: Set<string>
    onProgress?: (done: number, total: number, title: string) => void
  },
): Promise<ImportOutcome> {
  const baseGroup = normalizeGroup(opts.group ?? '')
  const taken = opts.existingPaths

  /**
   * 最终分组：目标分组（可选前缀）+ 文件里的相对分组。
   * 文件带 `group` 列时保留层级（导出→导入闭环靠这个），不带就全部落在目标组。
   */
  const fullGroup = (rel?: string): string => {
    const r = (rel ?? '').trim()
    if (!r) return baseGroup
    return baseGroup ? `${baseGroup}/${r}` : r
  }
  const pathOf = (group: string, title: string): string => (group ? `${group}/${title}` : title)

  let imported = 0
  let failed = 0
  let renamed = 0
  const errors: ImportOutcome['errors'] = []
  const total = records.length

  const uniqueTitle = (base: string, group: string): string => {
    if (!taken.has(pathOf(group, base))) return base
    for (let n = 2; n < 10_000; n += 1) {
      const suffix = ` (${n})`
      const room = TITLE_MAX - suffix.length
      const cand = `${base.length > room ? base.slice(0, room).trim() : base}${suffix}`
      if (!taken.has(pathOf(group, cand))) return cand
    }
    return `${base.slice(0, 20).trim()} ${Date.now()}`
  }

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i]
    const group = fullGroup(rec.group)
    const title = uniqueTitle(rec.title, group)
    if (title !== rec.title) renamed += 1

    const entry: NewEntry = {
      group,
      title,
      username: rec.username,
      password: rec.password,
      url: rec.url,
      notes: '',
    }

    try {
      // 串行：并发写同一个 kdbx 会互相覆盖（整文件保存）
      const created = await addEntry(cliPath, dbPath, secret, entry, opts.knownGroups)
      taken.add(created)
      imported += 1
    } catch (err) {
      failed += 1
      if (errors.length < DETAIL_LIMIT) {
        errors.push({ title, message: err instanceof Error ? err.message : '写入失败' })
      }
    }

    opts.onProgress?.(i + 1, total, title)
  }

  return { imported, failed, errors, renamed }
}
