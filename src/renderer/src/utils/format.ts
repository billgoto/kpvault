import type { BackupEntry } from '../../../shared/types'
import { t } from '../i18n'

/** 文件大小展示（备份/冲突副本列表用） */
export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

/** ISO 时间 → 本地「YYYY-MM-DD HH:mm:ss」。不用 toLocaleString：不同环境格式不统一 */
export function fmtTime(iso: string): string {
  const d = new Date(iso)
  const p = (x: number): string => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 毫秒时间戳 → 同上 */
export function fmtMs(ms: number): string {
  return fmtTime(new Date(ms).toISOString())
}

/** 备份来源标签 */
export function reasonLabel(r: BackupEntry['reason']): string {
  if (r === 'manual') return t('format.reasonManual')
  if (r === 'pre-restore') return t('format.reasonPreRestore')
  if (r === 'before-merge') return t('format.reasonBeforeMerge')
  return t('format.reasonAuto')
}
