import type { Lang } from './i18n/types'
import type {
  AppSettings, BackupCheckState, BackupList, BrowserBridgeState, ChangePasswordRequest, CliStatus, CsvExportResult,
  CsvImportPreview, CsvImportResult, MergeReport, SettingsPatch, SyncState, UpdateState, CreateRequest, EntryDetail,
  EntryPatch, EntrySummary, GroupRequest, LockedEvent, MoveRequest, NewEntry, ProgressEvent, RemoteSyncResult,
  RenameGroupRequest, SearchResult, SessionState, UnlockResult, VaultTarget, WebDavPatch, WebDavSettings,
  WriteResult,
} from './types'

/**
 * preload 暴露给渲染进程的接口契约。
 * 主/渲染两侧都只依赖这个接口，避免互相 import 实现文件。
 */
export interface VaultApi {
  /**
   * 启动时的界面语言（preload 里同步取好，挂载前就能读到）。
   * 后续变更以 `getSettings().resolvedLanguage` 为准。
   */
  readonly uiLang: Lang
  cli: {
    status(): Promise<CliStatus>
    detect(): Promise<CliStatus>
    choosePath(path: string): Promise<CliStatus | { ok: false; reason: string }>
    /** 打开目录选择框；会自动在目录（及下一层）里找 keepassxc-cli.exe。
     *  用户取消时返回 canceled:true，调用方不应报错 */
    pickDirectory(): Promise<CliStatus>
    /** 兜底：直接选 keepassxc-cli.exe 文件；取消同上 */
    pickExe(): Promise<CliStatus>
    openDownloadPage(): Promise<{ ok: boolean }>
  }
  /** 自绘标题栏的窗口控制（frame:false 后没有系统按钮）；窗口不可最大化 */
  win: {
    minimize(): Promise<void>
    close(): Promise<void>
  }
  vault: {
    unlock(password: string): Promise<UnlockResult>
    lock(): Promise<{ ok: boolean }>
    state(): Promise<SessionState>
    list(): Promise<{ ok: boolean; entries?: EntrySummary[]; code?: string }>
    onLocked(cb: (e: LockedEvent) => void): () => void
    /**
     * 订阅"已在别处解开"：浏览器扩展里输入主密码解锁后，主界面必须跟着切成条目视图，
     * 否则应用看起来还锁着（用户会再解一次，白跑一次 KDF）。
     */
    onUnlocked(cb: (r: UnlockResult) => void): () => void
    /**
     * 解锁**之后**异步算出来的 KDF 体检（只在偏弱时推）。
     * 放在解锁返回值里会让 `db-info` 挡在关键路径上 —— 那是一次完整的 KDF。
     */
    onKdf(cb: (kdf: { raw: string; weak: boolean }) => void): () => void
    /** 解锁后备份抽检发现损坏时推一次（界面显示常驻红条） */
    onBackupAlarm(cb: (state: BackupCheckState) => void): () => void
    /** 备份列表（只读目录，不需要解锁） */
    listBackups(): Promise<BackupList>
    /** 立即备份（manual，不参与自动轮转） */
    backupNow(): Promise<{ ok: boolean; id?: string; code?: string; message?: string }>
    /** 从备份恢复：先校验可读 → 另存当前库 → 覆盖 → 重建索引 */
    restoreBackup(id: string): Promise<WriteResult>
    /** 在文件管理器中打开备份目录 */
    openBackupFolder(): Promise<{ ok: boolean }>
    /** 立即做一次备份可读性抽检（忽略 7 天间隔）；没有备份时 state 为 null */
    checkBackup(): Promise<{ ok: boolean; state?: BackupCheckState | null; code?: string; message?: string }>
    /** 当前外部变更 / 冲突副本状态 */
    syncState(): Promise<SyncState>
    /** 用户确认载入外部变更：重建索引并刷新已知哈希 */
    reloadExternal(): Promise<WriteResult>
    /** 把冲突副本合并进主库（合并前自动备份，合并后归档副本） */
    mergeConflict(copyPath: string): Promise<MergeReport>
    /** 在文件管理器中打开库所在目录 */
    openVaultFolder(): Promise<{ ok: boolean }>
    /** 订阅同步状态推送 */
    onSyncState(cb: (s: SyncState) => void): () => void
    /** 当前更新状态（含当前版本、是否启用更新源） */
    updateState(): Promise<UpdateState>
    /** 检查更新；manual=true 时失败会给出原因，自动检查静默 */
    checkUpdate(manual?: boolean): Promise<UpdateState>
    /** 用系统浏览器打开发布页（只允许白名单域名） */
    openReleasePage(url: string): Promise<{ ok: boolean; message?: string }>
    /** 订阅更新状态推送 */
    onUpdateState(cb: (s: UpdateState) => void): () => void
    /** 浏览器填充桥状态 */
    browserState(): Promise<BrowserBridgeState>
    /** 开启/关闭浏览器填充桥 */
    setBrowserEnabled(enabled: boolean): Promise<BrowserBridgeState>
    /** 重新生成配对令牌（旧令牌立即失效） */
    regenerateBrowserToken(): Promise<BrowserBridgeState>
    /** 在文件管理器中打开扩展目录 */
    openExtensionFolder(): Promise<{ ok: boolean }>
    /** 复制文本到剪贴板（主进程实现，避免渲染层权限差异） */
    copyText(text: string): Promise<{ ok: boolean; message?: string }>

    /** WebDAV 同步主库：当前状态（不含密码） */
    webdavState(): Promise<{ ok: boolean; state: WebDavSettings }>
    /** 改 WebDAV 配置（密码为空串表示清除） */
    patchWebdav(patch: WebDavPatch): Promise<{ ok: boolean; state: WebDavSettings }>
    /**
     * 试连一次。可传草稿覆盖配置里未保存的值（设置页点「测试连接」时）：
     * 不传 = 用已保存的配置；传了 = 只影响这一次测试，**不落盘**。
     */
    testWebdav(patch?: WebDavPatch): Promise<{ ok: boolean; message: string }>
    /** 立即同步（无视冲突阻塞） */
    syncWebdavNow(): Promise<RemoteSyncResult>
    /** 新设备：把远端主库下载到固定位置（本地已有库时拒绝，绝不覆盖） */
    downloadVaultFromWebdav(): Promise<{ ok: boolean; path?: string; size?: number; message?: string }>
    /** 订阅同步状态变化（进行中/成功/冲突/失败） */
    onWebdavState(cb: (s: WebDavSettings) => void): () => void
    /** 读取设置 */
    getSettings(): Promise<AppSettings>
    /** 修改设置（改动立即生效） */
    patchSettings(patch: SettingsPatch): Promise<AppSettings>
    /** 当前指向哪个库文件（未配置时为 null） */
    target(): Promise<VaultTarget>
    /**
     * 新建库路径：useDefault=true 直接返回默认路径（安装目录/data/kpvault.kdbx）并建好目录；
     * 否则弹"另存为"（默认定位到同一路径）。已存在一律拒绝，绝不覆盖。
     */
    /** 取建库路径：参数已无意义，主进程一律返回固定位置（v1.37） */
    pickNewPath(useDefault?: boolean): Promise<{ ok: true; path: string } | { ok: false; reason: string }>
    /**
     * 已废弃（v1.37；v1.44 起位置改为 `{userData}/data/main.kdbx`）：库位置固定，主进程一律返回拒绝原因。
     * 保留通道只为兼容旧前端，新代码不该调用。
     */
    pickExisting(): Promise<{ ok: true; path: string } | { ok: false; reason: string }>
    create(req: CreateRequest): Promise<UnlockResult>
    show(path: string, withPassword?: boolean): Promise<{ ok: boolean; detail?: EntryDetail; code?: string; message?: string }>
    add(entry: NewEntry): Promise<WriteResult>
    edit(path: string, patch: EntryPatch): Promise<WriteResult>
    remove(path: string): Promise<WriteResult>
    /** 复制密码到剪贴板，主进程负责自动清除 */
    copyPassword(path: string): Promise<{ ok: boolean; code?: string; message?: string }>
    /** 新建分组（已存在视为成功） */
    createGroup(req: GroupRequest): Promise<WriteResult>
    /** 删除分组：整组连同条目进回收站 */
    removeGroup(req: GroupRequest): Promise<WriteResult>
    /** 移动条目；targetGroup 为空串表示根组 */
    moveEntry(req: MoveRequest): Promise<WriteResult>
    /** 搜备注（走 CLI search，一次解密） */
    search(term: string): Promise<SearchResult>
    /** 重命名分组：内部逐条 mv，条目多时较慢，期间会推送 vault:progress */
    renameGroup(req: RenameGroupRequest): Promise<WriteResult>
    /**
     * CSV 导入第一步：弹文件选择框并解析。
     * 返回的预览**不含密码**（密码只在主进程内存里），用户确认后再调 `importCsvRun`。
     * 用户取消时返回 `canceled:true`，调用方不应报错。
     */
    importCsvPick(): Promise<{ ok: boolean; canceled?: boolean; preview?: CsvImportPreview; code?: string; message?: string }>
    /** CSV 导入第二步：把已解析的内容逐条写入 `targetGroup`（空串 = 根组）；进度走 onProgress */
    importCsvRun(targetGroup: string): Promise<CsvImportResult>
    /**
     * 导出 CSV（**明文**，含分组列）。主进程弹保存对话框 → 一次 `export -f csv` → 重排表头后落盘。
     * 取消返回 `canceled:true`。
     */
    exportCsv(): Promise<CsvExportResult>
    /** 在文件管理器中定位最近一次导出的文件 */
    openExportFolder(): Promise<{ ok: boolean }>
    /**
     * 改主密码（`db-edit -p`）。这是整库重加密：写前自动备份，成功后主进程把会话密钥换成新密码，
     * 界面不会掉回解锁页；旧密码立即失效（其它设备需要重新输入）。
     */
    changeMasterPassword(req: ChangePasswordRequest): Promise<WriteResult>
    /** 订阅长任务进度；返回取消订阅函数 */
    onProgress(cb: (e: ProgressEvent) => void): () => void
    /**
     * 订阅"索引已变"（浏览器保存、托盘操作等本窗口之外的写入）。
     * `emptyGroups` 是库里没有条目的分组（`export -f csv` 导不出它们，只能单独带）。
     */
    onEntries(cb: (payload: { entries: EntrySummary[]; emptyGroups?: string[] }) => void): () => void
  }
}
