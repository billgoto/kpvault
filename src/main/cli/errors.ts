/**
 * CLI 结果 → 领域错误码。
 *
 * 两条铁律（来自实测 A-9 / A-9b）：
 *  1. 错误文本**跟随系统语言**，`LANG`/`LC_ALL` 强制英文无效 —— 所以先看与语言无关的信号
 *     （退出码、文件是否存在、是否给了密钥文件），再看中英双词表兜底。
 *  2. 新增语言只加词表，不改判定顺序。
 */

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

/** 用户可见文案；不要把 stderr 原文直接抛给用户（可能含路径与内部信息） */
export const ERROR_MESSAGE: Record<CliErrorCode, string> = {
  CLI_NOT_FOUND: '未检测到 KeePassXC，请先安装或手动指定位置',
  CLI_PATH_INVALID: '该目录缺少运行库，请选择完整的 KeePassXC 安装目录',
  CLI_TIMEOUT: '操作超时，请重试',
  CLI_OUTPUT_OVERFLOW: '输出异常过大，操作已中止',
  VAULT_NOT_FOUND: '找不到数据库文件，请重新选择',
  DB_CORRUPT: '数据库文件已损坏，请从备份恢复',
  KEY_FILE_ERROR: '密钥文件无效或缺失',
  INVALID_PASSWORD: '主密码错误',
  DB_LOCKED: '数据库正被其他程序使用',
  INVALID_ARGUMENT: '参数不合法',
  UNKNOWN_CLI_ERROR: '操作失败，请查看日志',
}
