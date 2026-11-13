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
  /** 主进程 → 渲染进程：索引已变（浏览器保存、托盘操作等非本窗口发起的写入） */
  pushEntries: 'vault:entriesChanged',
  /** 主进程 → 渲染进程：外部变更 / 冲突副本状态 */
  pushSyncState: 'sync:stateChanged',
  /** 主进程 → 渲染进程：更新检查状态变化 */
  pushUpdateState: 'update:stateChanged',
} as const

export type ChannelName = (typeof CH)[keyof typeof CH]
