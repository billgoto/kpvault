/**
 * IPC 通道名唯一来源。
 * 主进程注册与 preload 暴露都从这里取，避免"拼错通道名但类型检查通过"。
 */
export const CH = {
  cliStatus: 'cli:status',
  cliDetect: 'cli:detect',
  cliChoosePath: 'cli:choosePath',
  cliPickDirectory: 'cli:pickDirectory',
  cliPickExe: 'cli:pickExe',
  cliOpenDownload: 'cli:openDownloadPage',

  vaultUnlock: 'vault:unlock',
  vaultLock: 'vault:lock',
  vaultSession: 'vault:session',
  vaultList: 'vault:listEntries',
  vaultTarget: 'vault:target',
  vaultPickNewPath: 'vault:pickNewPath',
  vaultPickExisting: 'vault:pickExisting',
  vaultCreate: 'vault:create',
  vaultShow: 'vault:showEntry',
  vaultAdd: 'vault:addEntry',
  vaultEdit: 'vault:editEntry',
  vaultRemove: 'vault:removeEntry',
  vaultCopy: 'vault:copyPassword',
  vaultCreateGroup: 'vault:createGroup',
  vaultRemoveGroup: 'vault:removeGroup',
  vaultMoveEntry: 'vault:moveEntry',
  vaultSearch: 'vault:search',
  vaultRenameGroup: 'vault:renameGroup',
  /** CSV 导入：选文件并返回预览（密码留在主进程） */
  vaultImportPick: 'vault:importPick',
  /** CSV 导入：按已解析的内容写入（逐条 add，进度走 vault:progress） */
  vaultImportRun: 'vault:importRun',
  /** CSV 导出：弹保存对话框，把全库明文导出成 CSV */
  vaultExportCsv: 'vault:exportCsv',
  /** 在文件管理器中定位最近一次导出的文件（路径由主进程记住，不接受渲染层传路径） */
  vaultExportOpenFolder: 'vault:openExportFolder',
  /** 改主密码（db-edit -p）：成功后会话密钥同步换成新密码 */
  vaultChangeMasterPassword: 'vault:changeMasterPassword',

  syncListBackups: 'sync:listBackups',
  syncBackupNow: 'sync:backupNow',
  syncRestoreBackup: 'sync:restoreBackup',
  syncOpenBackupFolder: 'sync:openBackupFolder',
  syncCheckBackup: 'sync:checkBackup',
  syncState: 'sync:state',
  syncReloadExternal: 'sync:reloadExternal',
  syncMergeConflict: 'sync:mergeConflict',
  syncOpenVaultFolder: 'sync:openVaultFolder',

  updateCheck: 'update:check',
  updateState: 'update:status',
  updateOpenReleasePage: 'update:openReleasePage',

  browserState: 'browser:state',
  browserSetEnabled: 'browser:setEnabled',
  browserRegenerateToken: 'browser:regenerateToken',
  browserOpenExtFolder: 'browser:openExtFolder',

  webdavState: 'webdav:state',
  webdavPatch: 'webdav:patch',
  webdavTest: 'webdav:test',
  webdavSyncNow: 'webdav:syncNow',
  webdavDownloadVault: 'webdav:downloadVault',
  /** 主进程 → 渲染进程：同步状态变化（进行中/成功/冲突/失败） */
  pushWebdavState: 'webdav:stateChanged',

  appCopyText: 'app:copyText',
  settingsGet: 'settings:get',
  settingsPatch: 'settings:patch',
  /**
   * 启动时**同步**取一次界面语言（preload 里 sendSync）。
   * 为什么不用 invoke：首屏必须在 `mount()` 之前就知道语言，否则会先渲染一屏中文再跳变。
   */
  appLang: 'app:lang',

  /** 自绘标题栏（frame:false）的窗口控制：窗口不可最大化，只留最小化 / 关闭 */
  winMinimize: 'win:minimize',
  winClose: 'win:close',

  /** 主进程 → 渲染进程：已锁定，必须清空内存视图并遮罩 */
  pushLocked: 'vault:locked',
  /**
   * 主进程 → 渲染进程：已在别处解开（浏览器扩展里输入主密码）。
   * 渲染进程自己发起的解锁走请求返回值，不需要这条；否则主界面会停在解锁页。
   */
  pushUnlocked: 'vault:unlocked',
  /** 主进程 → 渲染进程：长任务进度（如重命名分组逐条搬运） */
  pushProgress: 'vault:progress',
  /**
   * 主进程 → 渲染进程：解锁后异步算出的 KDF 体检结果（仅当偏弱时推）。
   * 为什么不在解锁返回值里：`db-info` 本身就是一次完整 KDF，会白白拖慢解锁。
   */
  pushKdf: 'vault:kdf',
  /** 主进程 → 渲染进程：解锁后的备份抽检发现损坏（常驻红条） */
  pushAlarm: 'vault:backupAlarm',
  /** 主进程 → 渲染进程：索引已变（浏览器保存、托盘操作等非本窗口发起的写入） */
  pushEntries: 'vault:entriesChanged',
  /** 主进程 → 渲染进程：外部变更 / 冲突副本状态 */
  pushSyncState: 'sync:stateChanged',
  /** 主进程 → 渲染进程：更新检查状态变化 */
  pushUpdateState: 'update:stateChanged',
} as const

export type ChannelName = (typeof CH)[keyof typeof CH]
