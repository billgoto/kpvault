/**
 * CLI 结果 → 领域错误码。
 *
 * 两条铁律（来自实测 A-9 / A-9b）：
 *  1. 错误文本**跟随系统语言**，`LANG`/`LC_ALL` 强制英文无效 —— 所以先看与语言无关的信号
 *     （退出码、文件是否存在、是否给了密钥文件），再看中英双词表兜底。
 *  2. 新增语言只加词表，不改判定顺序。
 */
import { t } from '../i18n'

export type CliErrorCode =
  | 'CLI_NOT_FOUND'
  | 'CLI_PATH_INVALID'
  | 'CLI_TIMEOUT'
  | 'CLI_OUTPUT_OVERFLOW'
  | 'VAULT_NOT_FOUND'
  | 'DB_CORRUPT'
  | 'KEY_FILE_ERROR'
  | 'INVALID_PASSWORD'
  | 'DB_LOCKED'
  | 'INVALID_ARGUMENT'
  | 'UNKNOWN_CLI_ERROR'

/** Windows: STATUS_DLL_NOT_FOUND，实测缺 Qt DLL 时立即返回此码（A-28） */
const STATUS_DLL_NOT_FOUND = 3221225781

interface Patterns {
  code: CliErrorCode
  test: RegExp
}

/** 中英双词表；顺序即优先级 */
const TEXT_PATTERNS: Patterns[] = [
  { code: 'DB_CORRUPT', test: /不是一个\s*KeePass|not a KeePass|invalid database|header\s+is\s+invalid/i },
  { code: 'KEY_FILE_ERROR', test: /无法加载密钥文件|key file|keyfile/i },
  { code: 'INVALID_PASSWORD', test: /凭据无效|invalid credentials|incorrect (password|key)|no password/i },
  { code: 'VAULT_NOT_FOUND', test: /文件未找到|file not found|no such file/i },
  { code: 'DB_LOCKED', test: /正在被|in use|locked by|access is denied|拒绝访问/i },
]

export interface MapInput {
  code: number | null
  stderr: string
  timedOut: boolean
  /** 调用前已知的文件是否存在 */
  fileExists?: boolean
  /** 本次调用是否带了密钥文件 */
  usedKeyFile?: boolean
}

export function mapCliError(input: MapInput): CliErrorCode {
  if (input.timedOut) return 'CLI_TIMEOUT'
  if (input.code === STATUS_DLL_NOT_FOUND) return 'CLI_PATH_INVALID'
  if (input.code === -1) return 'CLI_NOT_FOUND'

  // 与语言无关的判定优先
  if (input.fileExists === false) return 'VAULT_NOT_FOUND'

  for (const p of TEXT_PATTERNS) {
    if (p.test.test(input.stderr)) return p.code
  }
  return 'UNKNOWN_CLI_ERROR'
}

/**
 * 用户可见文案；不要把 stderr 原文直接抛给用户（可能含路径与内部信息）。
 *
 * 从常量表改成函数（v0.4 双语）：`VaultError` 在**抛出时**求值，
 * 所以切语言之后新产生的错误自然是新语言；已经显示过的错误文案不会被重译（预期行为）。
 */
export function errorMessage(code: CliErrorCode): string {
  return t(`cliError.${code}`)
}
