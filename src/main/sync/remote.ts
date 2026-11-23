/**
 * WebDAV 双向同步的状态机（v1.36）。
 *
 * 只做一件事：拿「本地哈希 / 远端 ETag / 上次同步时的记录」三者比较，决定
 * 上传、下载、还是生成冲突副本。**不做任何自动合并** —— 合并交给现有的
 * `merge` 流程（用户点「合并」），因为主库是全量密码，猜错的代价太大。
 *
 * 冲突策略：两端都变过时，把**远端**版本存成本地目录里的
 * `<库名>(冲突副本 <时间>).kdbx`，然后停下来等用户处理。
 * 这个名字能被现有的 `classifyConflictName()` 识别，因此会出现在冲突面板里，
 * 用户点「合并」就走已有的 merge 链路 —— 不新增一套冲突 UI。
 */

import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { WebDavClient } from './webdav'
import { hashBuffer, remoteVaultPath } from './webdav'
import { t } from '../i18n'

/** 持久化的远端同步状态；配置或库变了就整体作废 */
export interface RemoteState {
  /** `${url}|${remotePath}|${vaultPath}` —— 任一项变化都说明这份记录不再适用 */
  remoteKey: string
  lastLocalHash: string
  lastRemoteEtag: string
  lastRemoteSize: number
  lastRemoteHash: string
  lastSyncAt: string
  /** 发现两端都改过、尚未解决；这期间不做任何自动同步 */
  pendingConflict: { at: string; file: string; remoteEtag: string } | null
}

export interface RemoteSyncDeps {
  getVaultPath: () => string | null
  /** 当前索引里的条目数（内存里就有，不需要再解密一次） */
  getLocalEntryCount: () => number
  /** 用 keepassxc-cli 试读候选文件，确认它真能被当前主密码打开 */
  verifyVault: (filePath: string) => Promise<boolean>
  /** 覆盖本地主库并重建索引（实现方要置位"自己写的"，避免被外部变更监视误报） */
  replaceLocal: (data: Buffer) => Promise<void>
  /** 写成功后刷新外部变更监视的已知哈希 */
  markSelfWrite: () => void
  stateFile: string
  now?: () => number
}

export type RemoteResult =
  | { ok: true; action: 'created' | 'uploaded' | 'downloaded' | 'noop'; message: string }
  | { ok: false; action: 'conflict' | 'error' | 'blocked' | 'skipped'; message: string }

function readState(file: string): RemoteState | null {
  try {
    if (!existsSync(file)) return null
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<RemoteState>
    if (!raw || typeof raw.remoteKey !== 'string') return null
    return {
      remoteKey: raw.remoteKey,
      lastLocalHash: String(raw.lastLocalHash ?? ''),
      lastRemoteEtag: String(raw.lastRemoteEtag ?? ''),
      lastRemoteSize: Number(raw.lastRemoteSize ?? 0),
      lastRemoteHash: String(raw.lastRemoteHash ?? ''),
      lastSyncAt: String(raw.lastSyncAt ?? ''),
      pendingConflict:
        raw.pendingConflict && typeof raw.pendingConflict === 'object'
          ? {
              at: String(raw.pendingConflict.at ?? ''),
              file: String(raw.pendingConflict.file ?? ''),
              remoteEtag: String(raw.pendingConflict.remoteEtag ?? ''),
            }
          : null,
    }
  } catch {
    return null
  }
}

function writeState(file: string, state: RemoteState): void {
  try {
    writeFileSync(file, JSON.stringify(state, null, 2), 'utf8')
  } catch {
    /* 写不了就退化为"下次当作首次"，不会覆盖任何数据 */
  }
}

/** 冲突副本名：括号里带「冲突副本」，才能被现有的冲突识别规则认出来 */
export function conflictFileName(vaultPath: string, stamp: string): string {
  const ext = extname(vaultPath)
  const base = basename(vaultPath, ext)
  return join(dirname(vaultPath), `${base}(冲突副本 ${stamp})${ext}`)
}

export interface RemoteSyncOptions {
  url: string
  remoteDir: string
  vaultPath: string
  /** 每次同步现取的凭据（密码是 safeStorage 解密出来的，不缓存） */
  username: string
  password: string
  /** 允许自签证书（家用 NAS）；由配置透传给 WebDavClient */
  allowSelfSigned?: boolean
}

export class RemoteSyncer {
  private running = false
  private lastError = ''
  private lastResult: RemoteResult['action'] | '' = ''
  private lastSyncAt = ''
  private pendingConflictFile = ''

  constructor(
    private readonly deps: RemoteSyncDeps,
    private readonly makeClient: (opts: RemoteSyncOptions) => WebDavClient,
  ) {}

  getStatus(): { running: boolean; lastResult: string; lastError: string; lastSyncAt: string; pendingConflictFile: string } {
    return {
      running: this.running,
      lastResult: this.lastResult,
      lastError: this.lastError,
      lastSyncAt: this.lastSyncAt,
      pendingConflictFile: this.pendingConflictFile,
    }
  }

  /**
   * 新设备"从远端恢复"之后调用：把刚下载的库直接登记为已同步。
   *
   * 不登记的话，第一次同步会因为"本地没有记录 + 远端已有文件"再判一次冲突，
   * 凭空给用户造出一份冲突副本。
   */
  async adoptRemote(
    url: string,
    remoteDir: string,
    vaultPath: string,
    data: Buffer,
    etag: string,
    size: number,
  ): Promise<void> {
    const remotePath = remoteVaultPath(remoteDir, vaultPath)
    const hash = hashBuffer(data)
    writeState(this.deps.stateFile, {
      remoteKey: `${url}|${remotePath}|${vaultPath}`,
      lastLocalHash: hash,
      lastRemoteEtag: etag,
      lastRemoteSize: size,
      lastRemoteHash: hash,
      lastSyncAt: new Date().toISOString(),
      pendingConflict: null,
    })
  }

  /** 用户处理完冲突（合并成功）后调用，解除阻塞 */
  clearConflict(): void {
    const file = this.deps.stateFile
    const st = readState(file)
    if (!st) return
    writeState(file, { ...st, pendingConflict: null })
    this.pendingConflictFile = ''
  }

  /**
   * 跑一轮同步。
   * @param mode `auto` 定时、`push` 写库后、`manual` 用户点的（manual 会无视冲突阻塞）
   */
  async syncOnce(mode: 'auto' | 'push' | 'manual', opts: RemoteSyncOptions): Promise<RemoteResult> {
    if (this.running) return { ok: false, action: 'skipped', message: t('syncMsg.running') }

    const vaultPath = this.deps.getVaultPath()
    if (!vaultPath || !existsSync(vaultPath)) {
      return { ok: false, action: 'skipped', message: t('syncMsg.noVault') }
    }

    this.running = true
    try {
      const result = await this.run(mode, opts, vaultPath)
      this.lastResult = result.action
      this.lastError = result.ok ? '' : result.message
      if (result.ok) this.lastSyncAt = new Date().toISOString()
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.lastResult = 'error'
      this.lastError = message
      return { ok: false, action: 'error', message }
    } finally {
      this.running = false
    }
  }

  private async run(
    mode: 'auto' | 'push' | 'manual',
    opts: RemoteSyncOptions,
    vaultPath: string,
  ): Promise<RemoteResult> {
    const client = this.makeClient(opts)
    const remotePath = remoteVaultPath(opts.remoteDir, vaultPath)
    const remoteKey = `${opts.url}|${remotePath}|${vaultPath}`
    const stateFile = this.deps.stateFile

    const localBuf = readFileSync(vaultPath)
    const localHash = hashBuffer(localBuf)

    // 换了服务器/路径/库 → 旧记录作废（否则会拿别的库的哈希来比对）
    const prev = readState(stateFile)
    const st = prev && prev.remoteKey === remoteKey ? prev : null

    if (st?.pendingConflict && mode !== 'manual') {
      this.pendingConflictFile = st.pendingConflict.file
      return {
        ok: false,
        action: 'blocked',
        message: t('syncMsg.pendingConflict', { file: basename(st.pendingConflict.file) }),
      }
    }

    const remote = await client.stat(remotePath)

    const commit = (patch: Partial<RemoteState>): void => {
      writeState(stateFile, {
        remoteKey,
        lastLocalHash: localHash,
        lastRemoteEtag: remote.etag,
        lastRemoteSize: remote.size,
        lastRemoteHash: '',
        lastSyncAt: new Date().toISOString(),
        pendingConflict: null,
        ...patch,
      })
    }

    // 远端还没有 → 首次上传。
    // 但**本地是空库时不要自动上传**：另一台电脑可能只是还没推上来，
    // 空库顶掉远端之后，那台机器下一次同步就会把自己的数据换成一个空库。
    if (!remote.exists) {
      if (this.deps.getLocalEntryCount() === 0 && mode !== 'manual') {
        return {
          ok: false,
          action: 'skipped',
          message: t('syncMsg.emptyLocalSkipped'),
        }
      }
      await client.uploadAtomic(remotePath, localBuf)
      const after = await client.stat(remotePath)
      commit({ lastRemoteEtag: after.etag, lastRemoteSize: after.size, lastRemoteHash: localHash })
      this.deps.markSelfWrite()
      this.lastSyncAt = new Date().toISOString()
      return { ok: true, action: 'created', message: t('syncMsg.created') }
    }

    // 首次启用（或配置刚变）：远端已有文件，只能按内容比对
    if (!st) {
      const remoteBuf = await client.download(remotePath)
      const remoteHash = hashBuffer(remoteBuf)
      if (remoteHash === localHash) {
        commit({ lastRemoteHash: remoteHash })
        return { ok: true, action: 'noop', message: t('syncMsg.sameBoth') }
      }
      return this.makeConflict(vaultPath, remoteBuf, remote, localHash, commit)
    }

    const localChanged = localHash !== st.lastLocalHash
    // ETag 优先；服务器不给 ETag 时退化为比大小
    const remoteChanged = remote.etag
      ? remote.etag !== st.lastRemoteEtag
      : remote.size !== st.lastRemoteSize

    if (!localChanged && !remoteChanged) {
      return { ok: true, action: 'noop', message: t('syncMsg.noChanges') }
    }

    if (localChanged && !remoteChanged) {
      // 上传前再确认一次远端没被抢先改（缩小竞态窗口）
      const again = await client.stat(remotePath)
      if (again.etag && remote.etag && again.etag !== remote.etag) {
        const remoteBuf = await client.download(remotePath)
        return this.makeConflict(vaultPath, remoteBuf, again, localHash, commit)
      }
      await client.uploadAtomic(remotePath, localBuf)
      const after = await client.stat(remotePath)
      commit({ lastRemoteEtag: after.etag, lastRemoteSize: after.size, lastRemoteHash: localHash })
      this.deps.markSelfWrite()
      this.lastSyncAt = new Date().toISOString()
      return { ok: true, action: 'uploaded', message: t('syncMsg.uploaded') }
    }

    if (!localChanged && remoteChanged) {
      const remoteBuf = await client.download(remotePath)
      return this.pull(vaultPath, remoteBuf, remote, commit, localHash)
    }

    // 两端都变 → 冲突
    const remoteBuf = await client.download(remotePath)
    return this.makeConflict(vaultPath, remoteBuf, remote, localHash, commit)
  }

  /** 远端更新 → 校验后覆盖本地（覆盖前先备份当前本地库） */
  private async pull(
    vaultPath: string,
    remoteBuf: Buffer,
    remote: { etag: string; size: number },
    commit: (patch: Partial<RemoteState>) => void,
    localHash: string,
  ): Promise<RemoteResult> {
    const remoteHash = hashBuffer(remoteBuf)
    if (remoteHash === localHash) {
      commit({ lastRemoteHash: remoteHash, lastRemoteEtag: remote.etag, lastRemoteSize: remote.size })
      return { ok: true, action: 'noop', message: t('syncMsg.remoteSame') }
    }

    // 先落到同目录的临时文件，用 CLI 试读 —— 打不开就一个字节都不动本地库
    const tmp = join(dirname(vaultPath), `.kpvault-pull-${Date.now().toString(36)}.kdbx`)
    writeFileSync(tmp, remoteBuf)
    let ok = false
    try {
      ok = await this.deps.verifyVault(tmp)
    } finally {
      // 校验完立刻删掉临时文件（数据已经在内存里）
      try {
        unlinkSync(tmp)
      } catch {
        /* 忽略 */
      }
    }
    if (!ok) {
      return { ok: false, action: 'error', message: t('syncMsg.remoteUnreadable') }
    }

    await this.deps.replaceLocal(remoteBuf)
    commit({
      lastLocalHash: remoteHash,
      lastRemoteHash: remoteHash,
      lastRemoteEtag: remote.etag,
      lastRemoteSize: remote.size,
    })
    this.lastSyncAt = new Date().toISOString()
    return { ok: true, action: 'downloaded', message: t('syncMsg.downloaded') }
  }

  /** 两端都改过：把远端存成冲突副本，不动本地库，并进入阻塞态 */
  private makeConflict(
    vaultPath: string,
    remoteBuf: Buffer,
    remote: { etag: string; size: number },
    localHash: string,
    commit: (patch: Partial<RemoteState>) => void,
  ): RemoteResult {
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16)
    const file = conflictFileName(vaultPath, stamp)
    writeFileSync(file, remoteBuf)

    commit({
      lastRemoteEtag: remote.etag,
      lastRemoteSize: remote.size,
      lastRemoteHash: hashBuffer(remoteBuf),
      // 本地哈希保持原样：本地改动仍未同步
      lastLocalHash: localHash,
      pendingConflict: { at: new Date().toISOString(), file, remoteEtag: remote.etag },
    })
    this.pendingConflictFile = file
    return {
      ok: false,
      action: 'conflict',
      // 这个提示要同时覆盖两种场景：① 两端都改过（要合并）；
      // ② 新设备首次绑定已有远端（要的其实是远端那份）。
      message: t('syncMsg.conflictSaved', { file: basename(file) }),
    }
  }
}
