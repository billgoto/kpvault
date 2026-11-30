/**
 * 主进程 / 渲染进程共用的类型。
 * 只放"过 IPC 的结构"，不放实现，避免两侧定义漂移。
 */
import type { Lang, LanguageSetting } from './i18n/types'

/** CLI 探测结果 */
export interface CliStatus {
  ok: boolean
  /** 可执行文件的绝对路径 */
  path?: string
  /** 形如 2.8.0 */
  version?: string
  /** 命中来源：配置 / 常见目录 / PATH / 用户手选 */
  source?: 'config' | 'common' | 'path' | 'manual'
  /** ok=false 时的原因，直接给用户看 */
  reason?: string
  /** 用户取消了路径选择对话框：不是失败，调用方应静默跳过、保持原状态 */
  canceled?: boolean
}

/** 会话状态 */
export interface SessionState {
  unlocked: boolean
  /** 距自动锁定还剩多少毫秒；未解锁为 0 */
  idleRemainingMs: number
}

/**
 * 条目摘要。
 * 注意：path 是**相对根组**的路径（已剥离 export 的根组名前缀），
 * 可直接喂给 show / add / edit / rm / mv。
 */
export interface EntrySummary {
  path: string
  group: string
  title: string
  username?: string
  url?: string
}

/** 当前指向的数据库文件 */
export interface VaultTarget {
  path: string | null
  exists: boolean
}

export interface CreateRequest {
  path: string
  password: string
}

export interface UnlockRequest {
  password: string
}

export interface UnlockResult {
  ok: boolean
  /** 失败时的领域错误码，见 main/cli/errors.ts */
  code?: string
  message?: string
  /** 解锁成功后顺带带回来的条目，省一次往返 */
  entries?: EntrySummary[]
  /** KDF 体检结果（v1.1 设计的加固之一）。解锁时**不再同步返回**（那要多跑一次 KDF），改走 `vault:kdf` 推送；建库仍直接返回 */
  kdf?: { raw: string; weak: boolean }
  /** 备份抽检发现的问题（存在即说明某个备份解不开）。解锁时改走 `vault:backupAlarm` 推送 */
  backupAlarm?: BackupCheckState
}

/** 单条详情；password 只在显式请求时存在 */
export interface EntryDetail {
  path: string
  title: string
  username: string
  password?: string
  url: string
  notes: string
  totp?: string
}

export interface NewEntry {
  group: string
  title: string
  username: string
  password: string
  url: string
  notes: string
}

/**
 * 改主密码。
 * 旧密码要用户在表单里**重新输一次**，不拿会话里的密钥当代替 —— 改密码是不可逆操作，
 * 多敲一遍能挡住"手滑点进来"和"有人趁你没锁屏"两类事故。
 */
export interface ChangePasswordRequest {
  oldPassword: string
  newPassword: string
}

export interface EntryPatch {
  title?: string
  username?: string
  password?: string
  url?: string
  notes?: string
}

/** 写操作统一返回：成功时带回最新索引，省一次往返 */
export interface WriteResult {
  ok: boolean
  entries?: EntrySummary[]
  code?: string
  message?: string
  /**
   * 库里**没有任何条目**的分组（已存在的空组）。
   *
   * `export -f csv` 只导出有内容的行，空组压根不出现，所以索引里天生看不到它们；
   * 不把这份"空组名单"带给渲染层，用户建完分组就会以为没建成（实际库里有，只是没条目）。
   */
  emptyGroups?: string[]
}

/** 分组操作（新建 / 删除） */
export interface GroupRequest {
  groupPath: string
}

/** 移动条目到目标分组；targetGroup 为空串表示根组 */
export interface MoveRequest {
  entryPath: string
  targetGroup: string
}

/** 备份条目（只读展示；恢复时用 id 定位） */
export interface BackupEntry {
  id: string
  /** ISO 时间 */
  at: string
  size: number
  reason: 'auto' | 'manual' | 'before-merge' | 'pre-restore'
}

/** 设置页读取的可配置项（不含任何密文） */
export interface AppSettings {
  idleTimeoutMs: number
  closeToTray: boolean
  globalShortcut: boolean
  globalAccelerator: string
  updateEnabled: boolean
  updateBaseUrl: string
  /** 界面语言设置项：auto = 跟随系统 */
  language: LanguageSetting
  /** 按当前设置与系统语言算出的实际语言（渲染层只认这个，不自己再算一遍） */
  resolvedLanguage: Lang
  /** 填充前是否在应用内弹确认框（默认 false：直接放行，见 §4.8 v1.22） */
  browserConfirmReveal: boolean
  /** WebDAV 同步主库（v1.36） */
  webdav: WebDavSettings
  cliPath: string | null
  vaultPath: string | null
  appVersion: string
}

export interface SettingsPatch {
  idleTimeoutMs?: number
  closeToTray?: boolean
  globalShortcut?: boolean
  updateEnabled?: boolean
  updateBaseUrl?: string
  language?: LanguageSetting
  browserConfirmReveal?: boolean
  webdav?: WebDavPatch
}

/** WebDAV 同步的可配置项（`password` 只在 patch 里出现，读取时不返回） */
export interface WebDavPatch {
  enabled?: boolean
  url?: string
  username?: string
  password?: string
  remoteDir?: string
  autoUpload?: boolean
  intervalMs?: number
  /** 允许自签 / 不受信任的证书（家用 NAS 常见）。默认 false */
  allowSelfSigned?: boolean
}

/** 一次 WebDAV 同步的结果（渲染层只需 message 与 action） */
export interface RemoteSyncResult {
  ok: boolean
  action: 'created' | 'uploaded' | 'downloaded' | 'noop' | 'conflict' | 'error' | 'blocked' | 'skipped'
  message: string
}

/** WebDAV 同步的展示状态 */
export interface WebDavSettings {  enabled: boolean
  configured: boolean
  url: string
  username: string
  remoteDir: string
  autoUpload: boolean
  intervalMs: number
  allowSelfSigned: boolean
  hasPassword: boolean
  passwordPlain: boolean
  running: boolean
  lastResult: string
  lastError: string
  lastSyncAt: string
  pendingConflictFile: string
}

/** 浏览器填充桥状态 */
export interface BrowserBridgeState {
  enabled: boolean
  /** 固定监听端口（v1.45 起不再顺延；桥未运行时也是配置值，供复制粘贴到扩展） */
  port: number
  /** 配对令牌（设置页展示，供粘贴到扩展） */
  token: string
  /** token 是否以明文存放（平台不支持 safeStorage 时为 true） */
  tokenPlain: boolean
  /** 本地桥是否真的在跑 */
  running: boolean
  message?: string
}

/** 更新检查结果（L1：只提示 + 打开下载页） */
export interface UpdateState {
  /** 是否配置了可用更新源 */
  enabled: boolean
  currentVersion: string
  status: 'disabled' | 'idle' | 'checking' | 'up-to-date' | 'available' | 'too-old' | 'error'
  latest?: string
  notes?: string
  releasePage?: string
  downloadUrl?: string
  size?: number
  minSupportedVersion?: string
  message?: string
  /** 上次检查时间（ISO） */
  checkedAt?: string
}

/** 冲突副本（同步工具复制出来的那一份） */
export interface ConflictCopy {
  path: string
  name: string
  size: number
  mtimeMs: number
  /** 数字后缀（(2)/(3)）无法与用户自建副本区分，需人工确认 */
  suspicious: boolean
}

/** 外部变更 / 冲突副本的监视状态 */
export interface SyncState {
  watching: boolean
  /** 磁盘上的库与上次已知内容不一致，等待用户决定是否载入 */
  pendingExternalChange: boolean
  conflicts: ConflictCopy[]
  /** 有未传播的本地改动又遇到外部覆盖 → 提示应升级为"可能已丢失" */
  localWritesSinceKnown: boolean
  hasVault: boolean
}

/** 合并报告 */
export interface MergeReport {
  ok: boolean
  /** false 表示预检发现没有实际变更，副本已直接归档 */
  merged: boolean
  actions?: Array<{ action: string; path: string }>
  archivedAs?: string
  code?: string
  message?: string
}

/** 备份抽检结果（7 天一次；失败会常驻提示） */
export interface BackupCheckState {
  /** 检查发生的时间（ISO） */
  at: string
  ok: boolean
  backupId?: string
  error?: string
}

export interface BackupList {
  ok: boolean
  entries?: BackupEntry[]
  /** 备份目录（展示给用户，便于手动复制） */
  dir?: string
  code?: string
  message?: string
}

/** 重命名分组（CLI 没有 rename，实现为：建新组 + 逐条 mv + 删旧组） */
export interface RenameGroupRequest {
  fromGroup: string
  toGroup: string
}

/** 长任务进度（主进程推送）。目前只有重命名分组会用。 */
export interface ProgressEvent {
  label: string
  done: number
  total: number
  /** 正在处理的条目路径（仅用于诊断，不展示给用户） */
  current?: string
}

/** 备注搜索（走 CLI search，会解密一次） */
export interface SearchResult {
  ok: boolean
  /** 命中条目的相对路径（已去掉 CLI 输出的前导斜杠） */
  paths?: string[]
  /** 被 SEARCH_LIMIT 截断，提示用户缩小关键词 */
  truncated?: boolean
  code?: string
  message?: string
}

/** CSV 导入：预览里的样例行（**绝不含密码**，只说有没有） */
export interface CsvImportRowSample {
  title: string
  username: string
  url: string
  hasPassword: boolean
  /** 文件里带的分组（没有 group 列时为 undefined） */
  group?: string
}

/**
 * CSV 导入预览。
 * 密码全程留在主进程，**不进这个结构** —— 渲染层只负责确认"要导入哪些"。
 */
export interface CsvImportPreview {
  fileName: string
  /** 可导入的条数 */
  total: number
  /** 其中有密码的条数 */
  withPassword: number
  /** 识别到的表头（原样） */
  columns: string[]
  sample: CsvImportRowSample[]
  /** 被跳过的行（行号 + 原因），最多 20 条 */
  skipped: Array<{ line: number; reason: string }>
  /** 文件里是否有分组列：有则按文件里的层级写入（目标分组作为前缀） */
  hasGroupColumn: boolean
}

/** CSV 导入结果 */
export interface CsvImportResult {
  ok: boolean
  imported?: number
  failed?: number
  /** 因重名自动加后缀的条数 */
  renamed?: number
  /** 失败明细，最多 20 条 */
  errors?: Array<{ title: string; message: string }>
  /** 写入成功后的最新索引 */
  entries?: EntrySummary[]
  code?: string
  message?: string
}

/** CSV 导出结果（导出的是**明文**，路径要原样回显，让用户确认落到哪） */
export interface CsvExportResult {
  ok: boolean
  /** 用户在保存对话框里取消：不是失败 */
  canceled?: boolean
  path?: string
  count?: number
  bytes?: number
  /** 被剔除的回收站条目数（有值就在界面上说明一句） */
  skippedRecycle?: number
  code?: string
  message?: string
}

/** 主进程 → 渲染进程的推送 */
export interface LockedEvent {
  reason: 'manual' | 'idle' | 'suspend' | 'lock-screen' | 'time-jump'
}
