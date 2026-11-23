/**
 * 导出 CSV（v1.46）。
 *
 * 走 CLI `export -f csv`：**一次解密**拿到全库（含密码/备注），
 * 比逐条 `show -s` 快一个数量级（后者 N 次解密，1000 条要十几分钟）。
 *
 * CLI 输出的 Group 列带**本地化根组名**（中文环境是「密码」），而导入侧只认相对根组的路径，
 * 所以这里剥掉首段再用自己的表头重新序列化：
 * 导出的文件因此能**直接再导入**（表头就是 `name,url,username,password,group,notes`）。
 *
 * 明确不导出的东西（避免"看起来备份了其实没备份"）：
 * TOTP、附件、自定义字段、图标、时间戳。完整备份仍应使用 .kdbx。
 */

import { runCli } from '../cli/runner'
import { mapCliError } from '../cli/errors'
import { inferRootGroupName, VaultError } from './index'
import { parseCsvTable } from './import'
import { isRecycleGroup } from '../../shared/recycle'
import { t } from '../i18n'

/** 导出表头：前四列与导入识别的字段名一致，`group` 让分组能来回带 */
export const EXPORT_HEADER = ['name', 'url', 'username', 'password', 'group', 'notes'] as const

export interface ExportCsvData {
  csv: string
  /** 实际导出的条目数（已剔除回收站里的） */
  count: number
  /** 被剔除的回收站条目数（有值就在界面上说明一句） */
  skippedRecycle: number
  rootName: string
}

/** RFC 4180 单字段转义；含逗号/引号/换行才加引号，其余保持原样（可读性） */
export function csvCell(value: string): string {
  const s = value ?? ''
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function pickIndex(header: string[], names: string[], fallback: number): number {
  for (const n of names) {
    const i = header.indexOf(n)
    if (i >= 0) return i
  }
  return fallback
}

/**
 * CLI 的 export 输出 → 我们自己的 CSV 文本。
 * 纯函数：不碰文件、不碰 CLI，方便单测（含"引号/换行/根组名剥离"这些易错点）。
 */
export function buildExportCsv(exported: string): ExportCsvData {
  const table = parseCsvTable(exported)
  if (table.length === 0) throw new VaultError('INVALID_ARGUMENT', t('exportMsg.emptyTable'))

  const header = table[0].cells.map((c) => c.trim().toLowerCase())
  // 列位置兜底：KeePassXC 的导出列序是 Group,Title,Username,Password,URL,Notes,...
  const iGroup = pickIndex(header, ['group'], 0)
  const iTitle = pickIndex(header, ['title', 'name'], 1)
  const iUser = pickIndex(header, ['username', 'user'], 2)
  const iPass = pickIndex(header, ['password'], 3)
  const iUrl = pickIndex(header, ['url'], 4)
  const iNotes = pickIndex(header, ['notes'], 5)

  const rows = table.slice(1).filter((r) => r.cells.some((c) => c.trim() !== ''))
  if (iTitle < 0) throw new VaultError('INVALID_ARGUMENT', t('exportMsg.noTitleColumn'))

  const rootName = inferRootGroupName(rows.map((r) => r.cells[iGroup] ?? ''))

  const rel = (group: string): string => {
    if (!group) return ''
    const parts = group.split('/')
    return rootName && parts[0] === rootName ? parts.slice(1).join('/') : group
  }

  const lines: string[] = [EXPORT_HEADER.join(',')]
  let count = 0
  let skippedRecycle = 0

  for (const row of rows) {
    const title = (row.cells[iTitle] ?? '').trim()
    if (!title) continue
    const group = rel(row.cells[iGroup] ?? '')
    // 回收站里的条目对用户而言已经"删掉了"，导出的语义是"导出你看到的库"
    if (isRecycleGroup(group)) {
      skippedRecycle += 1
      continue
    }
    const cells = [
      title,
      row.cells[iUrl] ?? '',
      row.cells[iUser] ?? '',
      row.cells[iPass] ?? '',
      group,
      row.cells[iNotes] ?? '',
    ]
    lines.push(cells.map(csvCell).join(','))
    count += 1
  }

  return { csv: `${lines.join('\r\n')}\r\n`, count, skippedRecycle, rootName }
}

/** 一次解密拿全库明文，再重排成我们自己的 CSV（不落盘，落盘由 ipc 层负责） */
export async function exportVaultCsv(cliPath: string, dbPath: string, secret: Buffer): Promise<ExportCsvData> {
  const r = await runCli(cliPath, ['export', '-f', 'csv', dbPath], {
    stdin: [secret],
    timeoutMs: 120_000,
    // 导出的是整个人库（含备注），给足上限，避免被当"输出溢出"截断成半个文件
    maxOutputBytes: 128 * 1024 * 1024,
  })
  if (r.code !== 0) {
    throw new VaultError(mapCliError({ code: r.code, stderr: r.stderr, timedOut: r.timedOut, fileExists: true }))
  }
  return buildExportCsv(r.stdout)
}
