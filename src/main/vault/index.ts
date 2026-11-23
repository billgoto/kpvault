import { existsSync } from 'node:fs'
import { runCli } from '../cli/runner'
import { ERROR_MESSAGE, mapCliError, type CliErrorCode } from '../cli/errors'
import { isRecycleGroup } from '../../shared/recycle'
import type { EntrySummary } from '../../shared/types'

/** 带领域错误码的异常，ipc 层统一转成 { ok:false, code, message } */
export class VaultError extends Error {
  constructor(
    public readonly code: CliErrorCode,
    message?: string,
  ) {
    super(message ?? ERROR_MESSAGE[code])
    this.name = 'VaultError'
  }
}

export interface IndexResult {
  entries: EntrySummary[]
  /** export 里带的根组名（zh-CN 实测为「密码」），仅用于诊断展示 */
  rootName: string
  /**
   * 回收站里的条目路径（已从 `entries` 剔掉）。
   *
   * 单独留一份是为了删除动作：库启用回收站时 `rm` 只是把条目移进去，
   * 要彻底删掉就得知道副本在哪，而副本不该出现在任何列表里（v1.34）。
   */
  buried: string[]
  /**
   * 导出那一趟的原始统计（v1.58 诊断用）。
   *
   * **只记长度/行数/退出码，绝不记 CSV 内容** —— 那段里全是明文密码。
   * 用途：区分"库里真没有条目"（stdout 为空）、"导出被 CLI 跳过了某些条目"
   * 与"导出正常但解析剔除光了"这三种情况，否则只能盯着一片空白猜。
   */
  debug?: {
    code: number
    ms: number
    timedOut: boolean
    stdoutBytes: number
    lineCount: number
    stderrHead: string
  }
}

/** 极简 CSV 解析：支持双引号包裹与 "" 转义（实测 notes 含逗号/换行/引号时转义正常） */
export function parseCsvLine(line: string): string[] {
  const cells: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"'
        i += 1
      } else if (c === '"') {
        quoted = false
      } else {
        cur += c
      }
    } else if (c === '"') {
      quoted = true
    } else if (c === ',') {
      cells.push(cur)
      cur = ''
    } else {
      cur += c
    }
  }
  cells.push(cur)
  return cells
}

function columnIndex(header: string[], name: string, fallback: number): number {
  const i = header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase())
  return i >= 0 ? i : fallback
}

/**
 * 从一组「带本地化根组名的完整分组路径」里推断根组名：取所有首段的**众数**。
 *
 * 不能只看第一行：若首条恰好在根组，它的 Group 列就是「密码」本身（不含 "/"），
 * 用 `firstGroup.includes('/')` 判定会得到空 rootName，
 * 结果是整库路径都不剥离前缀（根组条目 group 变成「密码」）——已由测试暴露。
 *
 * v1.46 起导出 CSV 也要剥同一个前缀，所以抽出来共用，避免两处各猜一套。
 */
export function inferRootGroupName(groups: string[]): string {
  const segCount = new Map<string, number>()
  for (const g of groups) {
    const seg = g.split('/')[0]
    if (seg) segCount.set(seg, (segCount.get(seg) ?? 0) + 1)
  }
  return [...segCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
}

/**
 * 把 `export -f csv` 的输出解析成索引。抽成纯函数是为了能脱离真实 CLI 单测，
 * 也为了让"哪些列被读、哪些列被刻意忽略"集中在一处。
 *
 * KeePassXC 的 CSV 列序：Group,Title,Username,Password,URL,Notes,TOTP,...
 * 实测（A-6）Group 列是 `<根组名>/<相对路径>`，而 show/add/edit/rm/mv 只接受相对根组的路径，
 * 所以必须剥掉首段；根组名随系统语言变化，绝对不能硬编码。
 *
 * **密码列（3）只跳过、不取值**；URL 列（4）必须取 —— 浏览器填充的域名匹配全靠它，
 * 漏掉这一列会让"已匹配"永远是 0（v1.24 修的就是这个）。
 */
export function parseExportCsv(stdout: string): IndexResult {
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim() !== '')
  if (lines.length === 0) return { entries: [], rootName: '', buried: [] }

  const header = parseCsvLine(lines[0])
  const iGroup = columnIndex(header, 'Group', 0)
  const iTitle = columnIndex(header, 'Title', 1)
  const iUser = columnIndex(header, 'Username', 2)
  const iUrl = columnIndex(header, 'URL', 4)
  // 密码列（index 3）刻意不取值：索引只保留非敏感字段

  const rows = lines.slice(1).map(parseCsvLine)

  const rootName = inferRootGroupName(rows.map((cells) => cells[iGroup] ?? ''))

  const rel = (group: string): string => {
    if (!group) return ''
    const parts = group.split('/')
    return rootName && parts[0] === rootName ? parts.slice(1).join('/') : group
  }

  const entries: EntrySummary[] = []
  const buried: string[] = []

  for (const cells of rows) {
    const group = rel(cells[iGroup] ?? '')
    const title = cells[iTitle] ?? ''
    const path = group ? `${group}/${title}` : title

    // 回收站里的条目：不进 entries（应用与扩展都不该看到），但要记住路径供删除使用
    if (isRecycleGroup(group)) {
      buried.push(path)
      continue
    }

    const url = (cells[iUrl] ?? '').trim()
    entries.push({
      group,
      title,
      path,
      username: cells[iUser] || undefined,
      // 空 URL 留 undefined 而不是空串：扩展侧 `hostOf('')` 也是空，语义一致
      url: url || undefined,
    })
  }

  return { entries, rootName, buried }
}

/** 用一次 `export -f csv` 建索引（一次解密拿全库，不逐条 `show`） */
export async function buildIndex(cliPath: string, dbPath: string, secret: Buffer): Promise<IndexResult> {
  if (!existsSync(dbPath)) throw new VaultError('VAULT_NOT_FOUND')

  const r = await runCli(cliPath, ['export', '-f', 'csv', dbPath], { stdin: [secret], timeoutMs: 30_000 })
  if (r.code !== 0) {
    throw new VaultError(mapCliError({ code: r.code, stderr: r.stderr, timedOut: r.timedOut, fileExists: true }))
  }

  const parsed = parseExportCsv(r.stdout)
  // 诊断统计：只有长度与行数，不含任何条目内容
  parsed.debug = {
    code: r.code,
    ms: r.ms,
    timedOut: r.timedOut,
    stdoutBytes: Buffer.byteLength(r.stdout, 'utf8'),
    lineCount: r.stdout.split(/\r?\n/).filter((l) => l.trim() !== '').length,
    stderrHead: r.stderr.replace(/\s+/g, ' ').trim().slice(0, 200),
  }
  return parsed
}/** KDF 体检（§8.6 加固 1）：只读一行，用来判断是否需要提示用户提升强度 */
export async function checkKdf(
  cliPath: string,
  dbPath: string,
  secret: Buffer,
): Promise<{ raw: string; weak: boolean } | undefined> {
  const r = await runCli(cliPath, ['db-info', dbPath], { stdin: [secret], timeoutMs: 20_000 })
  if (r.code !== 0) return undefined

  // 标签是本地化的，这里按"含 KDF 的那一行"整体取值，不认标签名
  const line = r.stdout.split(/\r?\n/).find((l) => /KDF/i.test(l))?.trim()
  if (!line) return undefined

  const raw = line.replace(/^[^:：]*[:：]\s*/, '')
  const isAes = /AES/i.test(raw)
  const rounds = Number((/[（(]\s*([\d\s]+)\s*次/.exec(raw)?.[1] ?? '0').replace(/\s/g, ''))
  // AES-KDF 1000 万轮以下视为偏弱；Argon2 无法从这行拿到内存参数，暂不判弱
  const weak = isAes && rounds > 0 && rounds < 10_000_000
  return { raw, weak }
}
