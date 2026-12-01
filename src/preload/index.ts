/*
 * KPVault - KeePassXC 的 Windows 桌面界面层
 * Copyright (C) 2026 goo
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, version 3 of the License.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { contextBridge, ipcRenderer } from 'electron'
import { CH } from '../shared/channels'
import type { VaultApi } from '../shared/api'
import type { Lang } from '../shared/i18n/types'
import type {
  AppSettings, BackupCheckState, BackupList, BrowserBridgeState, ChangePasswordRequest, CliStatus, CsvExportResult,
  CsvImportPreview, CsvImportResult, MergeReport, SettingsPatch, SyncState, UpdateState, CreateRequest, EntryDetail,
  EntryPatch, EntrySummary, GroupRequest, LockedEvent, MoveRequest, NewEntry, ProgressEvent, RenameGroupRequest,
  SearchResult, SessionState, UnlockResult, VaultTarget, WebDavPatch, WebDavSettings, WriteResult,
} from '../shared/types'

/**
 * 注意：**不能在这里做 Proxy 展开**。
 * contextBridge 在把参数交给 preload 之前就执行了 structured clone，
 * 一旦渲染进程传了 Vue 的响应式 Proxy，这里连函数都进不来（直接
 * `An object could not be cloned.`）。所以展开必须在渲染进程侧完成
 * （见 `renderer/src/api/plain.ts` 与 §10.5.2 的坑 6）。
 */
const call = <R>(channel: string, ...args: unknown[]): Promise<R> =>
  ipcRenderer.invoke(channel, ...args)

/**
 * 首屏语言：**同步**取。挂载前就要知道语言，异步拿会先渲染一屏中文再跳变。
 * 主进程那边（`ipc/index.ts` 的 `CH.appLang`）必须在窗口加载前注册好监听，
 * 否则这里 sendSync 会一直等到超时。
 */
const initialLang: Lang = (() => {
  try {
    return ipcRenderer.sendSync(CH.appLang) === 'en' ? 'en' : 'zh'
  } catch {
    return 'zh'
  }
})()

/**
 * 渲染进程唯一入口。
 * 只暴露白名单方法，不透出 ipcRenderer（§4.6）。
 */
const api: VaultApi = {
  uiLang: initialLang,
  cli: {
    status: (): Promise<CliStatus> => call(CH.cliStatus),
    detect: (): Promise<CliStatus> => call(CH.cliDetect),
    choosePath: (path: string): Promise<CliStatus | { ok: false; reason: string }> =>
      call(CH.cliChoosePath, path),
    pickDirectory: (): Promise<CliStatus> => call(CH.cliPickDirectory),
    pickExe: (): Promise<CliStatus> => call(CH.cliPickExe),
    openDownloadPage: (): Promise<{ ok: boolean }> => call(CH.cliOpenDownload),
  },
  win: {
    minimize: (): Promise<void> => call(CH.winMinimize),
    close: (): Promise<void> => call(CH.winClose),
  },
  vault: {
    unlock: (password: string): Promise<UnlockResult> => call(CH.vaultUnlock, password),
    lock: (): Promise<{ ok: boolean }> => call(CH.vaultLock),
    state: (): Promise<SessionState> => call(CH.vaultSession),
    list: (): Promise<{ ok: boolean; entries?: EntrySummary[]; code?: string }> => call(CH.vaultList),
    target: (): Promise<VaultTarget> => call(CH.vaultTarget),
    pickNewPath: (useDefault?: boolean): Promise<{ ok: true; path: string } | { ok: false; reason: string }> =>
      call(CH.vaultPickNewPath, useDefault),
    pickExisting: (): Promise<{ ok: true; path: string } | { ok: false; reason: string }> =>
      call(CH.vaultPickExisting),
    create: (req: CreateRequest): Promise<UnlockResult> => call(CH.vaultCreate, req),
    show: (path: string, withPassword?: boolean): Promise<{ ok: boolean; detail?: EntryDetail; code?: string; message?: string }> =>
      call(CH.vaultShow, { path, withPassword }),
    add: (entry: NewEntry): Promise<WriteResult> => call(CH.vaultAdd, entry),
    edit: (path: string, patch: EntryPatch): Promise<WriteResult> => call(CH.vaultEdit, { path, patch }),
    remove: (path: string): Promise<WriteResult> => call(CH.vaultRemove, path),
    copyPassword: (path: string): Promise<{ ok: boolean; code?: string; message?: string }> =>
      call(CH.vaultCopy, path),
    createGroup: (req: GroupRequest): Promise<WriteResult> => call(CH.vaultCreateGroup, req),
    removeGroup: (req: GroupRequest): Promise<WriteResult> => call(CH.vaultRemoveGroup, req),
    moveEntry: (req: MoveRequest): Promise<WriteResult> => call(CH.vaultMoveEntry, req),
    search: (term: string): Promise<SearchResult> => call(CH.vaultSearch, term),
    renameGroup: (req: RenameGroupRequest): Promise<WriteResult> => call(CH.vaultRenameGroup, req),
    importCsvPick: (): Promise<{ ok: boolean; canceled?: boolean; preview?: CsvImportPreview; code?: string; message?: string }> =>
      call(CH.vaultImportPick),
    importCsvRun: (targetGroup: string): Promise<CsvImportResult> => call(CH.vaultImportRun, targetGroup),
    exportCsv: (): Promise<CsvExportResult> => call(CH.vaultExportCsv),
    openExportFolder: (): Promise<{ ok: boolean }> => call(CH.vaultExportOpenFolder),
    changeMasterPassword: (req: ChangePasswordRequest): Promise<WriteResult> => call(CH.vaultChangeMasterPassword, req),
    onEntries: (cb: (payload: { entries: EntrySummary[]; emptyGroups?: string[] }) => void): (() => void) => {
      const handler = (_ev: unknown, payload: { entries: EntrySummary[]; emptyGroups?: string[] }): void =>
        cb(payload)
      ipcRenderer.on(CH.pushEntries, handler)
      return () => ipcRenderer.removeListener(CH.pushEntries, handler)
    },
    onProgress: (cb: (e: ProgressEvent) => void): (() => void) => {
      const handler = (_ev: unknown, payload: ProgressEvent): void => cb(payload)
      ipcRenderer.on(CH.pushProgress, handler)
      return () => ipcRenderer.removeListener(CH.pushProgress, handler)
    },
    listBackups: (): Promise<BackupList> => call(CH.syncListBackups),
    backupNow: (): Promise<{ ok: boolean; id?: string; code?: string; message?: string }> =>
      call(CH.syncBackupNow),
    restoreBackup: (id: string): Promise<WriteResult> => call(CH.syncRestoreBackup, id),
    openBackupFolder: (): Promise<{ ok: boolean }> => call(CH.syncOpenBackupFolder),
    checkBackup: (): Promise<{ ok: boolean; state?: BackupCheckState | null; code?: string; message?: string }> =>
      call(CH.syncCheckBackup),
    syncState: (): Promise<SyncState> => call(CH.syncState),
    reloadExternal: (): Promise<WriteResult> => call(CH.syncReloadExternal),
    mergeConflict: (copyPath: string): Promise<MergeReport> => call(CH.syncMergeConflict, copyPath),
    openVaultFolder: (): Promise<{ ok: boolean }> => call(CH.syncOpenVaultFolder),
    updateState: (): Promise<UpdateState> => call(CH.updateState),
    checkUpdate: (manual?: boolean): Promise<UpdateState> => call(CH.updateCheck, { manual: Boolean(manual) }),
    openReleasePage: (url: string): Promise<{ ok: boolean; message?: string }> =>
      call(CH.updateOpenReleasePage, url),
    browserState: (): Promise<BrowserBridgeState> => call(CH.browserState),
    setBrowserEnabled: (enabled: boolean): Promise<BrowserBridgeState> =>
      call(CH.browserSetEnabled, Boolean(enabled)),
    regenerateBrowserToken: (): Promise<BrowserBridgeState> => call(CH.browserRegenerateToken),
    openExtensionFolder: (): Promise<{ ok: boolean }> => call(CH.browserOpenExtFolder),
    copyText: (text: string): Promise<{ ok: boolean; message?: string }> =>
      call(CH.appCopyText, text),
    webdavState: () => call(CH.webdavState),
    patchWebdav: (patch: WebDavPatch) => call(CH.webdavPatch, patch),
    testWebdav: (patch?: WebDavPatch) => call(CH.webdavTest, patch),
    syncWebdavNow: () => call(CH.webdavSyncNow),
    downloadVaultFromWebdav: () => call(CH.webdavDownloadVault),
    onWebdavState: (cb: (s: WebDavSettings) => void): (() => void) => {
      const handler = (_ev: unknown, payload: WebDavSettings): void => cb(payload)
      ipcRenderer.on(CH.pushWebdavState, handler)
      return () => ipcRenderer.removeListener(CH.pushWebdavState, handler)
    },
    getSettings: (): Promise<AppSettings> => call(CH.settingsGet),
    patchSettings: (patch: SettingsPatch): Promise<AppSettings> => call(CH.settingsPatch, patch),
    onUpdateState: (cb: (s: UpdateState) => void): (() => void) => {
      const handler = (_ev: unknown, payload: UpdateState): void => cb(payload)
      ipcRenderer.on(CH.pushUpdateState, handler)
      return () => ipcRenderer.removeListener(CH.pushUpdateState, handler)
    },
    onSyncState: (cb: (s: SyncState) => void): (() => void) => {
      const handler = (_ev: unknown, payload: SyncState): void => cb(payload)
      ipcRenderer.on(CH.pushSyncState, handler)
      return () => ipcRenderer.removeListener(CH.pushSyncState, handler)
    },
    onLocked: (cb: (e: LockedEvent) => void): (() => void) => {
      const handler = (_ev: unknown, payload: LockedEvent): void => cb(payload)
      ipcRenderer.on(CH.pushLocked, handler)
      return () => ipcRenderer.removeListener(CH.pushLocked, handler)
    },
    onUnlocked: (cb: (r: UnlockResult) => void): (() => void) => {
      const handler = (_ev: unknown, payload: UnlockResult): void => cb(payload)
      ipcRenderer.on(CH.pushUnlocked, handler)
      return () => ipcRenderer.removeListener(CH.pushUnlocked, handler)
    },
    onKdf: (cb: (kdf: { raw: string; weak: boolean }) => void): (() => void) => {
      const handler = (_ev: unknown, payload: { raw: string; weak: boolean }): void => cb(payload)
      ipcRenderer.on(CH.pushKdf, handler)
      return () => ipcRenderer.removeListener(CH.pushKdf, handler)
    },
    onBackupAlarm: (cb: (state: BackupCheckState) => void): (() => void) => {
      const handler = (_ev: unknown, payload: BackupCheckState): void => cb(payload)
      ipcRenderer.on(CH.pushAlarm, handler)
      return () => ipcRenderer.removeListener(CH.pushAlarm, handler)
    },
  },
}

contextBridge.exposeInMainWorld('api', api)
