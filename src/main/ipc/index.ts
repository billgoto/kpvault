import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell, type WebContents } from 'electron'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { CH } from '../../shared/channels'
import type {
  AppSettings, BrowserBridgeState, ChangePasswordRequest, CliStatus, CsvExportResult, CsvImportPreview,
  CsvImportResult, CreateRequest, EntrySummary, GroupRequest, MoveRequest, NewEntry, EntryPatch, MergeReport,
  ProgressEvent, RenameGroupRequest, SearchResult, SessionState, SettingsPatch, SyncState, UnlockResult, UpdateState,
  VaultTarget, WebDavPatch, WebDavSettings, WriteResult,
} from '../../shared/types'
import type { ConfigStore } from '../config/store'
import { fixedVaultPath as resolveFixedVaultPath, resolveVaultSource, vaultKeepDir } from '../config/paths'
import type { SessionStore } from '../session/store'
import { detectCli, findCliInDir, probeCli } from '../cli/locator'
import { buildIndex, checkKdf, VaultError, type IndexResult } from '../vault'
import { createDatabase } from '../vault/create'
import {
  addEntry, changeMasterPassword, createGroup, editEntry, moveEntry, normalizeGroup, readPassword, removeEntry,
  removeGroup, renameGroup, sanitizeTitle, searchEntries, showEntry, uniqueTitle,
} from '../vault/ops'
import {
  buildPreview, decodeCsvBuffer, importRecords, MAX_IMPORT_BYTES, parseImportCsv, type CsvRecord,
} from '../vault/import'
import { exportVaultCsv } from '../vault/export'
import {
  BACKUP_ID_RE, backupBeforeMerge, backupBeforeWrite, backupNow, checkOneBackup, fingerprint,
  listBackups, readCheckState, restoreFromBackup,
} from '../vault/backup'
import { mergeConflictCopy, type MergeOutcome } from '../sync/merge'
import { checkForUpdate } from '../updater/check'
import { makeToken, hostOf, startBridge, type BridgeHandle, type IndexPayload } from '../browser/server'
import { createHash } from 'node:crypto'
import { runCli } from '../cli/runner'
import { RemoteSyncer, type RemoteResult } from '../sync/remote'
import { looksLikeKdbx, remoteVaultPath, WebDavClient } from '../sync/webdav'
import { errorMessage } from '../cli/errors'
import { getLang, initLang, resolveSetting, t, tAs } from '../i18n'
import type { LockReason } from '../session/store'

export interface IpcContext {
  config: ConfigStore
  session: SessionStore
  getWebContents: () => WebContents | null
  getCli: () => CliStatus
  setCli: (s: CliStatus) => void
  getEntries: () => EntrySummary[]
  setEntries: (e: EntrySummary[]) => void
  throttle: { failures: number; until: number }
  /**
   * 回收站里的条目路径（已从索引里剔掉，v1.34）。
   * 删除动作要靠它把回收站副本也删掉 —— 库启用回收站时第一次 `rm` 只是"移进去"。
   */
  buried: { list: string[] }
  /**
   * 库里**没有条目**的分组（相对根组的路径，如 `Work/邮箱`）。
   *
   * 索引靠 `export -f csv` 建，空组不在导出里，所以只能单独记一份：
   * 新建分组 / 移动条目（目标组可能还是空的）/ 重命名分组 都往里加，
   * 每次重建索引时与该索引里的分组求差集（有内容的组自动从名单里消失）。
   * 只在本次会话内有效 —— 重启后空组回到"不可见"，与 KeePassXC GUI 之外的
   * 其它工具看到的现象一致，不会因为这份名单凭空造出用户删掉的分组。
   */
  emptyGroups: { list: Set<string> }
  /** 备份目录（userData/backups） */
  backupDir: string
  /** 抽检状态文件（userData/backup-check.json） */
  backupCheckFile: string
  /** 写操作是否进行中（同步监视据此忽略自己造成的文件变化） */
  writeState: { active: boolean }
  /** 同步监视状态（由主进程创建的 watcher 提供） */
  sync?: {
    getState: () => SyncState
    markSelfWrite: () => void
    markReloaded: () => void
  }
  /** 库的本地化根组名（用于把 merge 输出里的路径剥成相对路径） */
  getRootName: () => string
  setRootName: (name: string) => void
  /** 重新注册全局快捷键（设置页改动后需要立即生效） */
  setGlobalShortcut?: (on: boolean) => boolean
  /** 上次已知的库文件指纹，用于写闸门（§4.3.6） */
  getFp: () => { mtimeMs: number; size: number } | null
  setFp: (fp: { mtimeMs: number; size: number } | null) => void
  /** 剪贴板自动清除的计时器句柄 */
  clipboardTimer: { id: NodeJS.Timeout | null }
}

const CLIPBOARD_TTL = 25_000

/**
 * 统一的 handler 注册。
 *
 * `ipcMain.handle` 里抛出的异常会 reject 渲染进程的 Promise；如果调用方没写 catch，
 * 就变成"点了按钮完全没反应"。这里把异常转成统一的 `{ ok:false }` 结构，保证
 * 任何失败都能在 UI 上显示出来。
 */
const handle = (
  channel: string,
  fn: (event: Electron.IpcMainInvokeEvent, ...args: never[]) => unknown,
): void => {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(event, ...(args as never[]))
    } catch (err) {
      console.error(`[ipc] ${channel} failed:`, err)
      return {
        ok: false,
        code: 'INTERNAL',
        message: err instanceof Error ? err.message : t('ipc.internalError'),
      }
    }
  })
}

export function registerIpc(ctx: IpcContext): void {
  /**
   * 主进程 → 渲染进程的推送统一走这里。
   * 退出/刷新时窗口可能已销毁：访问 webContents.isDestroyed() 或 send() 都可能抛
   * "Object has been destroyed"（实测退出时 pushLocked 会触发）。通知丢了无副作用，
   * 但不能把异常抛回 Electron 事件循环、打断退出流程。
   */
  const safeSend = (channel: (typeof CH)[keyof typeof CH], payload: unknown): void => {
    try {
      const wc = ctx.getWebContents()
      if (wc && !wc.isDestroyed()) wc.send(channel, payload)
    } catch {
      /* 窗口已销毁 / 正在退出：静默跳过 */
    }
  }

  const parentWindow = (): BrowserWindow | null => {
    const wc = ctx.getWebContents()
    return wc ? BrowserWindow.fromWebContents(wc) : null
  }

  // ---------- 自绘标题栏（frame:false）的窗口控制：无最大化 ----------
  handle(CH.winMinimize, () => {
    parentWindow()?.minimize()
  })
  handle(CH.winClose, () => {
    // 用 win.close() 而非 app.quit()，让「关闭时最小化到托盘」的判断继续生效
    parentWindow()?.close()
  })

  // ---------- 写闸门（§4.3.6） ----------

  /** 读操作 / 写操作成功后刷新指纹 */
  /**
   * 索引版本号：扩展用它判断"要不要重拉全量"。
   *
   * 必须带一个**进程启动随机串**：光靠自增计数，重启应用后计数从 0 重来，
   * 可能恰好撞上扩展缓存里的旧值（比如都是 5）→ 永远不重拉，列表停在旧数据上。
   */
  const revSalt = Math.random().toString(36).slice(2, 8)
  let indexRev = 0

  const markFresh = (): void => {
    ctx.setFp(fingerprint(ctx.config.get().vaultPath ?? ''))
    indexRev += 1
  }

  /**
   * 重建索引并落到上下文。**所有重建点都必须走这里** ——
   * 漏设一次 `buried`，删除时就找不到回收站副本，条目会残留（v1.34）。
   */
  const applyIndex = async (cliPath: string, dbPath: string, secret: Buffer): Promise<IndexResult> => {
    const idx = await buildIndex(cliPath, dbPath, secret)
    ctx.setEntries(idx.entries)
    ctx.setRootName(idx.rootName)
    ctx.buried.list = idx.buried
    // 已经出现条目的分组、或已经不存在的（被别处删掉的）分组，都要从空组名单里退休。
    // 判"还在"用写操作前就拿到的 knownGroups 不合适 —— 那里只看索引；这里只留差集更稳：
    // 名单里的组不会因为我们无法枚举库内空组而误删，但显式删除时会走 deleteEmptyGroups。
    for (const g of [...ctx.emptyGroups.list]) {
      if (idx.entries.some((e) => e.group === g || e.group.startsWith(`${g}/`))) ctx.emptyGroups.list.delete(g)
    }
    markFresh()
    // 诊断（v1.58）：打包版没有控制台，落盘一份才能远程排查"索引为什么是空的"。
    // 只记统计与退出码，**不记 CSV 内容**（那是明文密码）。
    try {
      const d = idx.debug
      const line =
        `${new Date().toISOString()} entries=${idx.entries.length} buried=${idx.buried.length}` +
        ` code=${d?.code} ms=${d?.ms} outBytes=${d?.stdoutBytes} lines=${d?.lineCount}` +
        ` secretLen=${secret.length} secretNonZero=${secret.some((b) => b !== 0)}` +
        ` root=${JSON.stringify(idx.rootName)} err=${JSON.stringify(d?.stderrHead ?? '')}`
      console.warn('[vault] index: ' + line)
      const p = join(app.getPath('userData'), 'diagnose.log')
      appendFileSync(p, line + '\n')
      if (statSync(p).size > 64 * 1024) writeFileSync(p, '')
    } catch {
      /* 诊断失败绝不能影响解锁 */
    }
    return idx
  }

  /** 换库（vaultPath 变了）就要让扩展作废旧缓存，所以 hash 只取路径、不含内容 */
  const vaultHash = (): string => {
    const p = ctx.config.get().vaultPath ?? ''
    return p ? createHash('sha256').update(p).digest('hex').slice(0, 8) : 'none'
  }

  /**
   * 只取「版本 + 库标识」。`hello` 用这个 —— 它被 popup 打开、tab 变化、浮层请求反复调用，
   * 每次都构造整份索引（上千条 map + URL 解析）纯属浪费。
   */
  const indexMeta = (): { indexVersion: string; vaultHash: string } => ({
    indexVersion: `${revSalt}.${indexRev}`,
    vaultHash: vaultHash(),
  })

  /**
   * 扩展缓存用的全量索引（**不含密码**）。
   *
   * `h`（host）由这里算：匹配规则（去 www、子域互含）只能有一份，
   * 让扩展自己解析 URL 迟早会和主进程的 `matchEntries` 走偏，表现为角标 2 条、列表只显示 1 条。
   */
  const buildIndexPayload = (): IndexPayload => {
    const entries = ctx.getEntries().map((e) => ({
      p: e.path,
      t: e.title,
      u: e.username ?? '',
      g: e.group ?? '',
      h: hostOf(e.url ?? ''),
    }))
    const groups = [...new Set(entries.map((e) => e.g).filter(Boolean))].sort()
    return { ...indexMeta(), entries, groups, buriedCount: ctx.buried.list.length }
  }

  /**
   * 所有写操作都走这里：
   *   1) 指纹必须与上次一致，否则说明文件被外部改过 → STALE_BEFORE_WRITE
   *   2) 写前备份，备份失败则不写（§4.3.5 承重墙）
   *   3) 执行 → 重建索引 → 刷新指纹
   */
  const runWriteInner = async (
    secret: Buffer,
    action: () => Promise<unknown>,
  ): Promise<{ ok: true; entries: EntrySummary[] } | { ok: false; code: string; message: string }> => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    if (!dbPath || !existsSync(dbPath)) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    const now = fingerprint(dbPath)
    const known = ctx.getFp()
    if (known && now && (known.mtimeMs !== now.mtimeMs || known.size !== now.size)) {
      return { ok: false, code: 'STALE_BEFORE_WRITE', message: t('ipc.staleBeforeWrite') }
    }

    try {
      backupBeforeWrite(dbPath, ctx.backupDir, 20)
    } catch {
      return { ok: false, code: 'BACKUP_FAILED', message: t('ipc.backupFailedAbort') }
    }

    /**
     * **只执行一次**（v1.57）。
     *
     * 早期版本这里连着 `await action()` 了两次：第一次在 try 里只为拿错误码，
     * 第二次又执行一遍再重建索引。结果每个写操作真正跑两遍 ——
     * 删分组时第二次必然「找不到路径」，于是返回「写入后校验失败」，而调用方的
     * 「再 rmdir 一次回收站副本」压根没执行，条目安静地留在回收站里（v1.56 那个
     * "插件里一条也没有"就是这么来的）。新建/移动/重命名同样会第二次失败。
     */
    let out: unknown
    try {
      out = await action()
    } catch (err) {
      // 保留领域错误码（如改主密码时旧密码错 = INVALID_PASSWORD）：一律压成 UNKNOWN 会让调用方
      // 和日志都看不出"到底是凭据错还是 CLI 崩了"
      const code = err instanceof VaultError ? err.code : 'UNKNOWN_CLI_ERROR'
      return { ok: false, code, message: err instanceof Error ? err.message : t('common.operationFailed') }
    }

    try {
      // action 可以返回一个 Buffer 表示"写完之后密钥换了"（改主密码）：随后的重建索引要用新密钥，
      // 否则 applyIndex 会拿旧密码去解密刚改过的库，报 DB_UNREADABLE_AFTER_WRITE。
      const secretAfter = Buffer.isBuffer(out) ? out : secret
      const idx = await applyIndex(cli.path, dbPath, secretAfter)
      return { ok: true, entries: idx.entries }
    } catch {
      return { ok: false, code: 'DB_UNREADABLE_AFTER_WRITE', message: t('ipc.writeVerifyFailed') }
    }
  }

  /**
   * 所有写操作的统一入口。
   * 除了原来的三道闸，这里还负责：写期间置位 writeState（让同步监视忽略自己的文件变化）、
   * 写成功后刷新 known 哈希、把「库内空分组」一并回给调用方。
   *
   * `emptyGroups` 必须在 `applyIndex` 之后算 —— 那里刚把"已经有条目的组"从名单里剔除。
   */
  const runWrite = async (
    secret: Buffer,
    action: () => Promise<unknown>,
  ): Promise<WriteResult> => {
    ctx.writeState.active = true
    try {
      const r = await runWriteInner(secret, action)
      if (r.ok) {
        ctx.sync?.markSelfWrite()
        const emptyGroups = [...ctx.emptyGroups.list].sort()
        // 推给渲染进程：浏览器扩展/托盘等"本窗口之外"的写入，界面不会自动知道
        safeSend(CH.pushEntries, { entries: r.entries, emptyGroups })

        // 写库成功后把主库推到 WebDAV。**不 await**：网盘慢或挂掉都不能拖住写操作，
        // 失败只体现在同步状态里，本地写入已经完成且有写前备份。
        const w = ctx.config.get().webdav
        if (w.enabled && w.autoUpload) void runDavSync('push')
        return { ...r, emptyGroups }
      }
      return r
    } finally {
      ctx.writeState.active = false
    }
  }

  /** 剪贴板：25 秒后清除；清除前比对内容，避免误清用户新复制的东西（§4.7） */
  const copyWithAutoClear = async (text: string): Promise<void> => {
    // Electron 45 起 clipboard 是 Promise API（readText/writeText 均 async）
    await clipboard.writeText(text)
    if (ctx.clipboardTimer.id) clearTimeout(ctx.clipboardTimer.id)
    ctx.clipboardTimer.id = setTimeout(() => {
      void (async () => {
        try {
          if ((await clipboard.readText()) === text) clipboard.clear()
        } catch {
          /* 忽略 */
        }
        ctx.clipboardTimer.id = null
      })()
    }, CLIPBOARD_TTL)
  }

  // ---------- CLI 定位 ----------

  handle(CH.cliStatus, () => ctx.getCli())

  handle(CH.cliDetect, async () => {
    const cfg = ctx.config.get()
    const status = await detectCli({ configuredPath: cfg.cli.path ?? undefined, minVersion: cfg.cli.minVersion })
    if (status.ok && status.path) ctx.config.patch({ cli: { ...cfg.cli, path: status.path } })
    ctx.setCli(status)
    return status
  })

  /** 统一处理"用户选定某个路径后的注册"：探测通过才写配置 */
  const adopt = async (candidate: string): Promise<unknown> => {
    const r = await probeCli(candidate)
    if (!r.ok) {
      return {
        ok: false,
        reason:
          r.reason === 'missing-dll'
            ? t('cliMsg.missingDll')
            : r.reason === 'not-keepassxc-cli'
              ? t('cliMsg.notCli')
              : r.reason === 'not-found'
                ? t('cliMsg.pathMissing')
                : t('cliMsg.cannotRun', { reason: r.reason }),
      }
    }
    const cfg = ctx.config.get()
    ctx.config.patch({ cli: { ...cfg.cli, path: candidate } })
    const status: CliStatus = { ok: true, path: candidate, version: r.version, source: 'manual' }
    ctx.setCli(status)
    return status
  }

  // Portable 版最可能的入口：用户只记得解压到哪
  handle(CH.cliPickDirectory, async () => {
    const win = parentWindow()
    const opts: Electron.OpenDialogOptions = {
      title: t('cliMsg.chooseDirTitle'),
      properties: ['openDirectory'],
    }
    const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true }

    const found = findCliInDir(picked.filePaths[0], 2)
    if (!found) {
      return { ok: false, reason: t('cliMsg.dirMissingCli') }
    }
    return adopt(found)
  })

  handle(CH.cliPickExe, async () => {
    const win = parentWindow()
    const opts: Electron.OpenDialogOptions = {
      title: t('cliMsg.chooseExeTitle'),
      properties: ['openFile'],
      filters:
        process.platform === 'win32'
          ? [{ name: 'keepassxc-cli', extensions: ['exe'] }]
          : [{ name: t('importMsg.filterAll'), extensions: ['*'] }],
    }
    const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true }
    return adopt(picked.filePaths[0])
  })

  handle(CH.cliChoosePath, async (_e, candidate: string) => adopt(candidate))

  handle(CH.cliOpenDownload, async () => {
    await shell.openExternal('https://keepassxc.org/download/')
    return { ok: true }
  })

  // ---------- 库文件定位 ----------

  /**
   * 主库位置**固定**为 `{userData}/data/main.kdbx`（v1.44）。
   *
   * 为什么不再让用户自己选：库要是落在同步盘里，本应用的 WebDAV 同步会和那个同步工具
   * 各写一份、互相覆盖；而主库是全量密码，一次覆盖就可能丢数据。
   * 固定一个位置之后，"同步"这件事只有一条链路。
   *
   * v1.37 ~ v0.2.2 曾固定在 `<安装目录>/data/main.kdbx`，但 NSIS 升级会先跑旧卸载器
   * `RMDir /r $INSTDIR`，把安装目录连库一起删掉（详见 config/paths.ts）。v1.44 起移到
   * userData；开发态 userData 已在 main/index.ts 隔离到 `KPVault-dev`，无需在这里分支。
   */
  const fixedVaultPath = (): string => resolveFixedVaultPath(app.getPath('userData'))

  /**
   * 启动时把配置钉到固定路径，并尽力把旧库搬过来（v1.44）。
   *
   * 来源优先级见 `resolveVaultSource()`：固定位置已有（安装期预迁移已落位）→ 不动；
   * 否则优先复制配置里记的旧路径（v0.2.2 的安装目录 data/main.kdbx），其次回捞卸载
   * 保护暂存（`--delete-app-data` 场景）。
   *
   * 与 v1.37 的差别：**没有可搬的旧库时也要把配置钉到 fixed**。因为 vaultCreate /
   * restoreBackup / webdavDownloadVault 全部写 `fixedVaultPath()`，配置若留在已失效的
   * 旧安装目录上，会出现「恢复完了却还是读不到」。只有「有来源但复制失败」才保持原配置，
   * 宁可这次不生效，也不能让用户以为库丢了。
   */
  const ensureVaultPath = (): void => {
    const fixed = fixedVaultPath()
    const cur = ctx.config.get().vaultPath
    if (cur === fixed) return

    try {
      mkdirSync(dirname(fixed), { recursive: true })
    } catch (err) {
      console.warn('[vault] 无法创建数据目录 %s：%s', dirname(fixed), err instanceof Error ? err.message : err)
      return
    }

    const src = resolveVaultSource(fixed, cur, vaultKeepDir(app.getPath('userData')), existsSync)
    if (src) {
      try {
        copyFileSync(src, fixed)
        console.log('[vault] 旧库已迁移到固定位置：%s → %s', src, fixed)
      } catch (err) {
        console.warn('[vault] 迁移旧库失败，保持原配置：%s', err instanceof Error ? err.message : err)
        return
      }
    }

    ctx.config.patch({ vaultPath: fixed })
    console.log('[vault] 库位置固定为 %s', fixed)
  }

  ensureVaultPath()

  handle(CH.vaultTarget, (): VaultTarget => {
    const p = fixedVaultPath()
    return { path: p, exists: existsSync(p) }
  })

  /** 建库路径固定，不再弹"另存为"；参数保留只为兼容旧前端调用 */
  handle(CH.vaultPickNewPath, async () => {
    const fixed = fixedVaultPath()
    const dir = dirname(fixed)
    try {
      mkdirSync(dir, { recursive: true })
    } catch {
      return { ok: false, reason: t('vaultMsg.createDirFailed', { dir }) }
    }
    if (existsSync(fixed)) {
      return { ok: false, reason: t('vaultMsg.exists', { path: fixed }) }
    }
    return { ok: true, path: fixed }
  })

  /** 换库入口已关闭：主库位置固定，避免同步与自定义路径互相覆盖 */
  handle(CH.vaultPickExisting, async () => ({
    ok: false,
    reason: t('vaultMsg.pathFixed', { path: fixedVaultPath() }),
  }))

  // ---------- 建库 ----------

  handle(CH.vaultCreate, async (_e, req: CreateRequest) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }

    // 忽略前端传来的路径：固定位置是唯一真相源（见 fixedVaultPath）
    const target = fixedVaultPath()
    const created = await createDatabase(cli.path, target, req.password)
    if (!created.ok) {
      return { ok: false, code: 'DB_CREATE_FAILED', message: t('vaultMsg.createFailed', { error: created.error ?? t('common.unknownError') }) }
    }

    ctx.config.patch({ vaultPath: target })

    // 建完立刻解锁，省一次输密码
    const secret = Buffer.from(req.password, 'utf8')
    try {
      // 与 unlockWithPassword 同一顺序：先建索引、再标记已解锁（见那里的说明）
      const idx = await applyIndex(cli.path, target, secret)
      ctx.session.set(secret, target)
      /**
       * 建库时**必须**同步查一次 KDF：CLI 只能建 AES-KDF 库，强度一定偏弱，
       * 这条提示是新库唯一的"以后记得换 Argon2id"告知，不能丢。
       * 代价可接受 —— 建库本身已经跑了 2–3 秒的 db-create。
       */
      const kdf = await checkKdf(cli.path, target, secret).catch(() => undefined)
      return { ok: true, entries: idx.entries, kdf }
    } catch {
      secret.fill(0)
      return { ok: false, code: 'UNKNOWN_CLI_ERROR', message: t('vaultMsg.createdButLocked') }
    }
  })

  // ---------- 解锁 / 锁定 ----------

  /**
   * 解锁的**唯一实现**（IPC 与浏览器桥共用）。
   *
   * 抽成函数不是为了少写几行：**失败节流必须唯一**。桥如果自己写一套解锁，
   * 就等于给爆破开了一条旁路（令牌只在扩展里，但扩展页能被本机其他程序加载/调试）。
   *
   * `notifyRenderer`：浏览器桥触发时为 true —— 渲染进程不知道自己被解开了，
   * 必须推一条 `vault:unlocked`，否则主界面还停在解锁页。
   */
  const unlockWithPassword = async (password: string, notifyRenderer = false): Promise<UnlockResult> => {
    const now = Date.now()
    if (now < ctx.throttle.until) {
      const wait = Math.max(1, Math.ceil((ctx.throttle.until - now) / 1000))
      return { ok: false, code: 'UNLOCK_THROTTLED', message: t('vaultMsg.throttled', { seconds: wait }) }
    }

    const cli = ctx.getCli()
    const cfg = ctx.config.get()
    if (!cli.ok || !cli.path) {
      return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    }
    if (!cfg.vaultPath || !existsSync(cfg.vaultPath)) {
      return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }
    }

    const secret = Buffer.from(password, 'utf8')
    try {
      /**
       * 顺序很重要（v1.55）：**先重建索引，再标记会话已解锁**。
       *
       * `session.set()` 一执行，`isUnlocked()` 立刻为 true，而建索引还要跑一次 CLI
       * （百毫秒到几秒）。浏览器扩展的 `waitForUnlock` 每 500ms 轮询 `hello`，
       * 看到 `locked:false` 就立刻 `reveal` —— 那一刻 `getEntries()` 还是空的，
       * 于是回「条目不存在」。症状正是"刚输完主密码，扩展说条目不存在"。
       *
       * 顺带修掉一个隐患：建索引抛错时下面的 `secret.fill(0)` 不会再把已经登记进
       * 会话的密钥抹成 0（那会留下"显示已解锁、密钥却是全零"的僵尸会话）。
       */
      const idx = await applyIndex(cli.path, cfg.vaultPath, secret)
      ctx.session.set(secret, cfg.vaultPath)
      const entries = idx.entries
      ctx.throttle.failures = 0
      ctx.throttle.until = 0

      const result: UnlockResult = { ok: true, entries }
      // 只在"别人替我解开"时才推：渲染进程自己发起的解锁已经从返回值拿到了同样的东西
      if (notifyRenderer) safeSend(CH.pushUnlocked, result)

      /**
       * **解锁之后**才做这两件"不影响能不能用"的事（v0.4.2 加速）。
       *
       * 以前它们是 `await` 在解锁路径里的，各跑一次 CLI：
       *   - `db-info`（`checkKdf`）只是为了显示"KDF 偏弱"提示；
       *   - 备份抽检平均 7 天才有一次机会真的去解密（`isCheckDue` 不过就 return null）。
       * 每次 CLI 都是一次完整的 KDF，实测这条路径 +1.2s 左右，占解锁耗时的三分之一。
       *
       * 现在顺序调成：先把结果交给界面（`runAction` 结束、解锁页收起），
       * 再用**同样那段密钥**（`session.set` 之后就归会话所有，必须等两件事跑完再零化）
       * 补做检查，KDF 结论通过 `pushKdf` 追一条提示到界面。
       */
      const dbPath = cfg.vaultPath
      const cliPath = cli.path
      void (async () => {
        const kdf = await checkKdf(cliPath, dbPath, secret).catch(() => undefined)
        if (kdf?.weak) safeSend(CH.pushKdf, kdf)

        // 备份抽检：7 天一次（§8.6 加固 3）。代价是一次解密，因此必须先判到期。
        // 失败不阻断解锁 —— 但要带回去让 UI 常驻提示。
        await checkOneBackup({
          backupDir: ctx.backupDir,
          stateFile: ctx.backupCheckFile,
          verify: (p) => verifyBackupFile(cliPath, secret, p),
          // 改过主密码就别再验旧密码时期生成的备份，否则误报「备份已损坏」
          sinceMs: cfg.vaultPasswordChangedAt,
        }).catch(() => null)
        const checkState = readCheckState(ctx.backupCheckFile)
        if (checkState && !checkState.ok) safeSend(CH.pushAlarm, checkState)
      })()

      return result
    } catch (err) {
      secret.fill(0)
      const code = err instanceof VaultError ? err.code : 'UNKNOWN_CLI_ERROR'
      if (code === 'INVALID_PASSWORD') {
        ctx.throttle.failures += 1
        const delay = Math.min(8000, 1000 * 2 ** (ctx.throttle.failures - 1))
        ctx.throttle.until = Date.now() + delay
      }
      return { ok: false, code, message: err instanceof VaultError ? err.message : errorMessage('UNKNOWN_CLI_ERROR') }
    }
  }

  handle(CH.vaultUnlock, async (_e, password: string) => unlockWithPassword(password))

  handle(CH.vaultLock, () => {
    ctx.session.lock('manual')
    return { ok: true }
  })

  handle(CH.vaultSession, (): SessionState => ctx.session.state())

  handle(CH.vaultList, () => {
    if (!ctx.session.isUnlocked()) return { ok: false, code: 'SESSION_LOCKED' }
    ctx.session.touch()
    return { ok: true, entries: ctx.getEntries() }
  })

  // ---------- 条目操作 ----------

  /** 取会话密钥；未解锁时返回标记，避免每个 handler 重复判断 */
  const withSecret = async <T>(fn: (secret: Buffer) => Promise<T>): Promise<T | { __locked: true }> => {
    const secret = ctx.session.get()
    if (!secret) return { __locked: true }
    ctx.session.touch()
    return fn(secret)
  }

  /** 索引里已知的分组（含各级前缀），供 ensureGroup 跳过重复 mkdir */
  const knownGroups = (): Set<string> => {
    const set = new Set<string>()
    for (const e of ctx.getEntries()) {
      let acc = ''
      for (const part of e.group.split('/').filter(Boolean)) {
        acc = acc ? `${acc}/${part}` : part
        set.add(acc)
      }
    }
    return set
  }

  const isLocked = (r: unknown): r is { __locked: true } =>
    typeof r === 'object' && r !== null && '__locked' in r

  handle(CH.vaultShow, async (_e, req: { path: string; withPassword?: boolean }) => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    if (!cli.ok || !cli.path || !dbPath) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }

    const r = await withSecret((secret) => showEntry(cli.path!, dbPath, secret, req.path, { withPassword: req.withPassword }))
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return { ok: true, detail: r }
  })

  handle(CH.vaultAdd, async (_e, entry: NewEntry) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    const r = await withSecret((secret) => runWrite(secret, () => addEntry(cli.path!, dbPath, secret, entry, knownGroups())))
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return r
  })

  handle(CH.vaultEdit, async (_e, req: { path: string; patch: EntryPatch }) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    const r = await withSecret((secret) => runWrite(secret, () => editEntry(cli.path!, dbPath, secret, req.path, req.patch)))
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return r
  })

  handle(CH.vaultRemove, async (_e, entryPath: string) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    const first = await withSecret((secret) => runWrite(secret, () => removeEntry(cli.path!, dbPath, secret, entryPath)))
    if (isLocked(first)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    if (!first.ok) return first

    // 库启用回收站时，第一次 rm 只是把条目移进「回收站/原路径」（v1.32 起不再提供回收站，直接删干净）。
    // 那些副本不会被放进索引（v1.34 起建索引就剔掉），但路径留在 ctx.buried 里，正好用来补删。
    const buriedPath = ctx.buried.list.find((p) => p !== entryPath && p.endsWith(`/${entryPath}`))
    if (!buriedPath) return first

    const second = await withSecret((secret) =>
      runWrite(secret, () => removeEntry(cli.path!, dbPath, secret, buriedPath)),
    )
    if (isLocked(second)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return second
  })

  handle(CH.vaultCopy, async (_e, entryPath: string) => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    if (!cli.ok || !cli.path || !dbPath) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }

    const r = await withSecret(async (secret) => {
      const pw = await readPassword(cli.path!, dbPath, secret, entryPath)
      await copyWithAutoClear(pw)
      return pw.length
    })
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return { ok: true }
  })

  // ---------- 分组 ----------

  ipcMain.handle(CH.vaultCreateGroup, async (_e, req: GroupRequest) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    /**
     * `createGroup` 会把 `X/Y` 的每一级都建出来（`ensureGroup`），所以这里把每一级都登记成空组。
     * 其中"本来就有条目"的那几级会在 `applyIndex` 里被差集剔除，剩下来的才是真正的空组。
     */
    const r = await withSecret((secret) =>
      runWrite(secret, async () => {
        const g = await createGroup(cli.path!, dbPath, secret, req.groupPath, knownGroups())
        let acc = ''
        for (const part of g.split('/').filter(Boolean)) {
          acc = acc ? `${acc}/${part}` : part
          ctx.emptyGroups.list.add(acc)
        }
      }),
    )
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return r
  })

  /**
   * 整组被移进「回收站/原组路径」后，再 `rmdir` 一次彻底删掉（含子组）。
   *
   * `rmdir` 对非空组**不报错**：整组连同条目一起进回收站（A-20b）。删分组、重命名分组的
   * 旧组都会留下这种副本，所以两处都得补这一刀。命中不了 `buried` 就原样返回 ——
   * 那是"旧组本来就是空的/已彻底删掉"的正常情况，不该报错。
   */
  const purgeBuriedGroup = async (
    cliPath: string,
    dbPath: string,
    groupPath: string,
    fallback: WriteResult,
  ): Promise<WriteResult> => {
    const prefix = `/${groupPath}/`
    const hit = ctx.buried.list.find((p) => p.includes(prefix))
    if (!hit) return fallback

    const at = hit.indexOf(prefix)
    const buriedGroup = hit.slice(0, at + 1 + groupPath.length)
    const second = await withSecret((secret) =>
      runWrite(secret, () => removeGroup(cliPath, dbPath, secret, buriedGroup)),
    )
    if (isLocked(second)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return second
  }

  ipcMain.handle(CH.vaultRemoveGroup, async (_e, req: GroupRequest) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    const first = await withSecret((secret) =>
      runWrite(secret, () => removeGroup(cli.path!, dbPath, secret, req.groupPath)),
    )
    if (isLocked(first)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    if (!first.ok) return first

    // 删掉的组（含子组）要从空组名单里退休，否则界面上会留一个已经不存在、点开还是空的分组
    const gone = req.groupPath.replace(/^\/+|\/+$/g, '')
    for (const g of [...ctx.emptyGroups.list]) {
      if (g === gone || g.startsWith(`${gone}/`)) ctx.emptyGroups.list.delete(g)
    }

    // 整组被移进「回收站/原组路径」：从 buried 里找出它，用 rmdir 一次性删掉（含子组）。
    return purgeBuriedGroup(cli.path, dbPath, req.groupPath, first)
  })

  ipcMain.handle(CH.vaultMoveEntry, async (_e, req: MoveRequest) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    // 目标组可能还不存在（moveEntry 会先 ensureGroup），登记成候选空组：
    // 移过去之后它有内容了，applyIndex 会把它从名单里剔除；目标组是根组时不用登记
    const r = await withSecret((secret) =>
      runWrite(secret, async () => {
        const to = await moveEntry(cli.path!, dbPath, secret, req.entryPath, req.targetGroup, knownGroups())
        const g = to.split('/').slice(0, -1).join('/')
        let acc = ''
        for (const part of g.split('/').filter(Boolean)) {
          acc = acc ? `${acc}/${part}` : part
          ctx.emptyGroups.list.add(acc)
        }
      }),
    )
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return r
  })

  ipcMain.handle(CH.vaultRenameGroup, async (_e, req: RenameGroupRequest) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    // 逐条 mv 每条都是一次解密，条目多时会很慢 → 必须把进度推给界面
    const push = (done: number, total: number, current: string): void => {
      const payload: ProgressEvent = { label: t('ipc.renameProgress'), done, total, current }
      safeSend(CH.pushProgress, payload)
    }

    const r = await withSecret((secret) =>
      runWrite(secret, () => {
        // 旧组的空组登记整体退休，新组若本来就是空的由 renameGroup 的结果补登记
        const gone = req.fromGroup.replace(/^\/+|\/+$/g, '')
        for (const g of [...ctx.emptyGroups.list]) {
          if (g === gone || g.startsWith(`${gone}/`)) ctx.emptyGroups.list.delete(g)
        }
        return renameGroup(cli.path!, dbPath, secret, req.fromGroup, req.toGroup, ctx.getEntries(), knownGroups(), push).then(
          (result) => {
            for (const g of result.emptyGroups) ctx.emptyGroups.list.add(g)
            return result
          },
        )
      }),
    )
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    if (!r.ok) return r

    // 重命名 = 建新组 + 逐条 mv + rmdir 旧组。`ops.renameGroup` 里那句 rmdir 的注释写着
    // "若仍有残留会整组进回收站（不会报错）" —— 所以这里跟删分组一样补一刀彻底清理。
    return purgeBuriedGroup(cli.path, dbPath, req.fromGroup, r)
  })

  // ---------- 改主密码 ----------

  /**
   * 改主密码（A15）。
   *
   * 顺序不能变：**先**改库（旧密码 → 新密码）→ **立刻**换会话密钥 → 再用新密钥重建索引。
   * 少第二步会怎样：库已经改好了，但 `applyIndex` 拿旧密码去解新库 → 报「写入后校验失败」，
   * 用户以为失败、其实密码已经变了 —— 最难排查的一种状态。
   *
   * 走 `runWrite` 是为了复用三道闸：指纹校验（别覆盖别人刚写的内容）、写前备份
   * （**旧密码仍然能打开这份备份**，这是改密码唯一的退路）、写后刷新 known 哈希并推送 WebDAV。
   */
  ipcMain.handle(CH.vaultChangeMasterPassword, async (_e, req: ChangePasswordRequest) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath || !existsSync(dbPath)) {
      return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }
    }

    const oldPassword = typeof req?.oldPassword === 'string' ? req.oldPassword : ''
    const newPassword = typeof req?.newPassword === 'string' ? req.newPassword : ''
    if (!oldPassword) return { ok: false, code: 'INVALID_ARGUMENT', message: t('pwd.needOld') }
    if (newPassword.length < 8) return { ok: false, code: 'INVALID_ARGUMENT', message: t('pwd.tooShort') }
    if (newPassword === oldPassword) {
      return { ok: false, code: 'INVALID_ARGUMENT', message: t('pwd.same') }
    }

    const r = await withSecret((secret) =>
      runWrite(secret, async () => {
        await changeMasterPassword(cli.path!, dbPath, oldPassword, newPassword)
        // 不广播 locked：用户不该因为改了个密码被弹回解锁页。旧 Buffer 在 replaceSecret 里零化。
        ctx.session.replaceSecret(Buffer.from(newPassword, 'utf8'))
        // 记下换密码的时间：更早的自动备份用的是旧密码，抽检要把它们跳过（见 backup.ts pickBackupToCheck）
        ctx.config.patch({ vaultPasswordChangedAt: Date.now() })
        // 返回新密钥，让 runWrite 用它重建索引
        return ctx.session.get() ?? undefined
      }),
    )
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return r
  })

  // ---------- CSV 导入 ----------

  /**
   * 已解析、待导入的记录。
   *
   * **只存在主进程内存里**：里面是明文密码，绝不能过 IPC 交给渲染进程
   * （那边有 DevTools、有 Pinia 的响应式快照，泄露面太大）。
   * 用完、锁定、重新选文件都立刻置空，不留副本。
   */
  let pendingImport: { fileName: string; records: CsvRecord[] } | null = null

  ipcMain.handle(
    CH.vaultImportPick,
    async (): Promise<{ ok: boolean; canceled?: boolean; preview?: CsvImportPreview; code?: string; message?: string }> => {
      const win = parentWindow()
      const opts: Electron.OpenDialogOptions = {
        title: t('importMsg.pickTitle'),
        properties: ['openFile'],
        filters: [
          { name: t('importMsg.filterCsv'), extensions: ['csv', 'tsv', 'txt'] },
          { name: t('importMsg.filterAll'), extensions: ['*'] },
        ],
      }
      const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true }

      const file = picked.filePaths[0]
      const fileName = basename(file)
      try {
        const buf = readFileSync(file)
        if (buf.length > MAX_IMPORT_BYTES) {
          return {
            ok: false,
            code: 'INVALID_ARGUMENT',
            message: t('importMsg.tooLarge', { mb: Math.round(buf.length / 1048576) }),
          }
        }

        const parsed = parseImportCsv(decodeCsvBuffer(buf))
        if (parsed.records.length === 0) {
          const firstSkip = parsed.skipped[0]
          return {
            ok: false,
            code: 'INVALID_ARGUMENT',
            message: firstSkip
              ? t('importMsg.noneWithReason', { line: firstSkip.line, reason: firstSkip.reason })
              : t('importMsg.none'),
          }
        }

        pendingImport = { fileName, records: parsed.records }
        // 日志只记条数，绝不记内容（里面有密码）
        console.log('[import] 已解析 %s：%d 条可导入，%d 行被跳过', fileName, parsed.records.length, parsed.skipped.length)
        return { ok: true, preview: buildPreview(fileName, parsed) }
      } catch (err) {
        return {
          ok: false,
          code: 'INVALID_ARGUMENT',
          message: err instanceof Error ? err.message : t('importMsg.readFailed'),
        }
      }
    },
  )

  ipcMain.handle(CH.vaultImportRun, async (_e, targetGroup: string): Promise<CsvImportResult> => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    const stash = pendingImport
    if (!stash || stash.records.length === 0) {
      return { ok: false, code: 'INVALID_ARGUMENT', message: t('importMsg.noFilePicked') }
    }

    let group = ''
    try {
      group = normalizeGroup(String(targetGroup ?? ''))
    } catch (err) {
      return { ok: false, code: 'INVALID_ARGUMENT', message: err instanceof Error ? err.message : t('importMsg.badGroup') }
    }

    // 逐条 add 每条都是一次解密，条目多时会很慢 → 把进度推给界面（遮罩里显示 x/N）
    const push = (done: number, total: number, current: string): void => {
      // 顺手续期：几百条要跑几分钟，若不 touch，空闲锁会在导入中途触发 lock()，
      // 把会话密钥 Buffer 就地零化 —— 剩下的行全部报「凭据无效」，而前面已写入的回不去
      ctx.session.touch()
      const payload: ProgressEvent = { label: t('importMsg.progress'), done, total, current }
      safeSend(CH.pushProgress, payload)
    }

    const existingPaths = new Set(ctx.getEntries().map((e) => e.path))
    let outcome: Awaited<ReturnType<typeof importRecords>> | undefined

    // 整批走一次 runWrite：写前备份只需一份（逐条 runWrite 会把 20 份轮转迅速冲掉），
    // 索引也只在最后重建一次
    const r = await withSecret((secret) =>
      runWrite(secret, async () => {
        outcome = await importRecords(cli.path!, dbPath, secret, stash.records, {
          group,
          knownGroups: knownGroups(),
          existingPaths,
          onProgress: push,
        })
      }),
    )
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }

    // 无论成败都清掉明文：失败时让用户重新选文件，比让密码无限期停在内存里好
    pendingImport = null

    if (!r.ok) return { ok: false, code: r.code, message: r.message }

    console.log(
      '[import] %s → 目标组「%s」：成功 %d，失败 %d，重名改名 %d',
      stash.fileName,
      group || '（根组）',
      outcome?.imported ?? 0,
      outcome?.failed ?? 0,
      outcome?.renamed ?? 0,
    )

    return {
      ok: true,
      imported: outcome?.imported ?? 0,
      failed: outcome?.failed ?? 0,
      renamed: outcome?.renamed ?? 0,
      errors: outcome?.errors ?? [],
      entries: r.entries,
    }
  })

  // ---------- CSV 导出 ----------

  /**
   * 最近一次导出的文件路径。**由主进程记住，不接受渲染层回传**：
   * 让渲染层传路径给 `shell.showItemInFolder` 等于开放"任意路径交给系统外壳"的能力，
   * 没有任何必要（我们自己刚写完那个文件，最清楚它在哪）。
   */
  let lastExportPath = ''

  ipcMain.handle(CH.vaultExportCsv, async (): Promise<CsvExportResult> => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    const d = new Date()
    const p = (n: number): string => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
    const defaultPath = join(app.getPath('documents'), `kpvault-export-${stamp}.csv`)

    const win = parentWindow()
    const opts: Electron.SaveDialogOptions = {
      title: t('exportMsg.dialogTitle'),
      defaultPath,
      filters: [{ name: t('exportMsg.filterCsv'), extensions: ['csv'] }],
    }
    const picked = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true }

    // 用户可能把后缀删了；补上，否则下次导入的文件选择框里看不到它
    const target = /\.csv$/i.test(picked.filePath) ? picked.filePath : `${picked.filePath}.csv`

    try {
      const data = await withSecret((secret) => exportVaultCsv(cli.path!, dbPath, secret))
      if (isLocked(data)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }

      // 空库不落盘：写个只有表头的文件，用户下次导入会得到"没有可导入的记录"，更迷惑
      if (data.count === 0) {
        return { ok: false, code: 'INVALID_ARGUMENT', message: t('exportMsg.empty') }
      }

      // BOM：Excel 打开中文才不乱码（导入侧 decodeCsvBuffer 会跳掉 BOM，往返无副作用）
      const text = `\uFEFF${data.csv}`
      writeFileSync(target, text, 'utf8')
      lastExportPath = target

      console.log('[export] 已导出 %d 条（跳过回收站 %d 条）→ %s', data.count, data.skippedRecycle, target)
      return {
        ok: true,
        path: target,
        count: data.count,
        bytes: Buffer.byteLength(text, 'utf8'),
        skippedRecycle: data.skippedRecycle,
      }
    } catch (err) {
      const code = err instanceof VaultError ? err.code : 'UNKNOWN_CLI_ERROR'
      return { ok: false, code, message: err instanceof Error ? err.message : t('exportMsg.failed') }
    }
  })

  ipcMain.handle(CH.vaultExportOpenFolder, async (): Promise<{ ok: boolean }> => {
    if (!lastExportPath || !existsSync(lastExportPath)) return { ok: false }
    shell.showItemInFolder(lastExportPath)
    return { ok: true }
  })

  // ---------- 通用 ----------

  ipcMain.handle(CH.appCopyText, async (_e, text: string) => {
    if (typeof text !== 'string' || text.length === 0 || text.length > 4096) {
      return { ok: false, message: t('ipc.copyEmpty') }
    }
    await clipboard.writeText(text) // Electron 45 起是 Promise API
    return { ok: true }
  })

  // ---------- 设置 ----------

  /* ---------------- WebDAV 同步主库（v1.36） ---------------- */

  /** 试读一个候选库文件：能让当前主密码打开才算可用 */
  async function verifyVaultFile(file: string): Promise<boolean> {
    const cli = ctx.getCli()
    const secret = ctx.session.get()
    if (!cli.ok || !cli.path || !secret) return false
    try {
      const r = await runCli(cli.path, ['ls', file], { stdin: [secret], timeoutMs: 20_000 })
      return r.code === 0
    } catch {
      return false
    }
  }

  /**
   * 用远端内容替换本地主库。
   * 顺序是硬要求：先备份当前本地库（万一远端那个是错的）→ 覆盖 → 重建索引。
   * 全程置位 writeState，让外部变更监视把这当成"自己写的"，否则会立刻报一次假的外部修改。
   */
  async function replaceLocalVault(data: Buffer): Promise<void> {
    const dbPath = ctx.config.get().vaultPath
    const cli = ctx.getCli()
    const secret = ctx.session.get()
    if (!dbPath || !cli.ok || !cli.path || !secret) {
      throw new Error(t('davMsg.notUnlocked'))
    }

    ctx.writeState.active = true
    try {
      backupBeforeWrite(dbPath, ctx.backupDir, 20)
      writeFileSync(dbPath, data)
      await applyIndex(cli.path, dbPath, secret)
    } finally {
      ctx.writeState.active = false
    }

    ctx.sync?.markSelfWrite()
    safeSend(CH.pushEntries, { entries: ctx.getEntries(), emptyGroups: [...ctx.emptyGroups.list].sort() })
  }

  const davSyncer = new RemoteSyncer(
    {
      getVaultPath: () => ctx.config.get().vaultPath,
      getLocalEntryCount: () => ctx.getEntries().length,
      verifyVault: verifyVaultFile,
      replaceLocal: replaceLocalVault,
      markSelfWrite: () => ctx.sync?.markSelfWrite(),
      stateFile: join(app.getPath('userData'), 'webdav-sync-state.json'),
    },
    (opts) =>
      new WebDavClient({
        baseUrl: opts.url,
        username: opts.username,
        password: opts.password,
        timeoutMs: 30_000,
        allowSelfSigned: Boolean(opts.allowSelfSigned),
      }),
  )

  /** 组装当前状态（渲染层展示用，绝不返回密码） */
  const webdavSnapshot = (): WebDavSettings => {
    const cfg = ctx.config.get().webdav
    const st = davSyncer.getStatus()
    return {
      enabled: cfg.enabled,
      configured: Boolean(cfg.url && cfg.username && cfg.passwordEnc),
      url: cfg.url,
      username: cfg.username,
      remoteDir: cfg.remoteDir,
      autoUpload: cfg.autoUpload,
      intervalMs: cfg.intervalMs,
      allowSelfSigned: cfg.allowSelfSigned,
      hasPassword: Boolean(cfg.passwordEnc),
      passwordPlain: cfg.passwordPlain,
      running: st.running,
      lastResult: st.lastResult,
      lastError: st.lastError,
      lastSyncAt: st.lastSyncAt,
      pendingConflictFile: st.pendingConflictFile,
    }
  }

  /** 改 WebDAV 配置（设置页与独立通道共用这一份逻辑） */
  async function applyWebdavPatch(w: WebDavPatch): Promise<void> {
    const cur = ctx.config.get().webdav
    const next = { ...cur }

    if (typeof w.enabled === 'boolean') next.enabled = w.enabled
    // 末尾斜杠会在拼 URL 时产生 `//`，某些服务器直接 404
    if (typeof w.url === 'string') next.url = w.url.trim().replace(/\/+$/, '')
    if (typeof w.username === 'string') next.username = w.username.trim()
    if (typeof w.remoteDir === 'string') next.remoteDir = w.remoteDir.trim() || '/kpvault'
    if (typeof w.autoUpload === 'boolean') next.autoUpload = w.autoUpload
    if (typeof w.allowSelfSigned === 'boolean') next.allowSelfSigned = w.allowSelfSigned
    if (typeof w.intervalMs === 'number' && Number.isFinite(w.intervalMs)) {
      next.intervalMs = Math.max(15_000, Math.min(3_600_000, Math.round(w.intervalMs)))
    }

    // 密码：空串表示清除，非空则加密后存（和浏览器令牌同一套 safeStorage 封装）
    if (typeof w.password === 'string') {
      if (w.password === '') {
        next.passwordEnc = null
        next.passwordPlain = false
      } else {
        const enc = await encryptToken(w.password)
        next.passwordEnc = enc.tokenEnc
        next.passwordPlain = enc.tokenPlain
      }
    }

    ctx.config.patch({ webdav: next })
    restartDavTimer()
  }

  const pushWebdav = (): void => {
    safeSend(CH.pushWebdavState, webdavSnapshot())
  }

  /** 取一次解密后的凭据；没有密码就直接返回 null（不拿空密码去连） */
  async function davCredentials(): Promise<{ username: string; password: string } | null> {
    const cfg = ctx.config.get().webdav
    if (!cfg.passwordEnc) return null
    const password = cfg.passwordPlain ? cfg.passwordEnc : await decryptToken(cfg.passwordEnc)
    if (!password) return null
    return { username: cfg.username, password }
  }

  /**
   * 跑一轮同步。所有触发点都走这里：写库后（push）、定时（auto）、用户点（manual）。
   * **任何失败都只记状态，不抛给调用方** —— 网盘挂了不能影响本地写库。
   */
  async function runDavSync(mode: 'auto' | 'push' | 'manual'): Promise<RemoteResult> {
    const cfg = ctx.config.get().webdav
    const vaultPath = ctx.config.get().vaultPath

    if (!cfg.enabled) return { ok: false, action: 'skipped', message: t('davMsg.disabled') }
    if (!cfg.url || !cfg.username) return { ok: false, action: 'skipped', message: t('davMsg.incomplete') }
    if (!vaultPath) return { ok: false, action: 'skipped', message: t('davMsg.noVault') }

    const cred = await davCredentials()
    if (!cred) return { ok: false, action: 'skipped', message: t('davMsg.noPassword') }

    pushWebdav()
    const r = await davSyncer.syncOnce(mode, {
      url: cfg.url,
      remoteDir: cfg.remoteDir,
      vaultPath,
      username: cred.username,
      password: cred.password,
      allowSelfSigned: cfg.allowSelfSigned,
    })
    pushWebdav()
    return r
  }

  /** 定时检查远端；启用状态或间隔变化时重建 */
  let davTimer: NodeJS.Timeout | null = null
  function restartDavTimer(): void {
    if (davTimer) {
      clearInterval(davTimer)
      davTimer = null
    }
    const cfg = ctx.config.get().webdav
    if (!cfg.enabled) return
    const interval = Math.max(15_000, cfg.intervalMs || 60_000)
    davTimer = setInterval(() => {
      void runDavSync('auto')
    }, interval)
    // 定时器不该拖住进程退出
    davTimer.unref?.()
  }

  const readSettings = (): AppSettings => {
    const cfg = ctx.config.get()
    return {
      idleTimeoutMs: cfg.session.idleTimeoutMs,
      closeToTray: cfg.window.closeToTray,
      globalShortcut: cfg.shortcuts.globalToggle,
      globalAccelerator: cfg.shortcuts.accelerator,
      updateEnabled: cfg.update.enabled,
      updateBaseUrl: cfg.update.baseUrl,
      language: cfg.ui.language,
      // 判定只在这里做一次：渲染层拿到的是**结果**，它自己不再算（否则 auto 两边会算岔）
      resolvedLanguage: resolveSetting(cfg.ui.language, app.getLocale()),
      browserConfirmReveal: cfg.browser.confirmReveal,
      webdav: webdavSnapshot(),
      cliPath: cfg.cli.path,
      vaultPath: cfg.vaultPath,
      appVersion: app.getVersion(),
    }
  }

  ipcMain.handle(CH.settingsGet, (): AppSettings => readSettings())

  /**
   * 首屏语言（preload 里 sendSync）。必须在窗口加载前注册好 —— `registerIpc` 早于
   * `createWindow`，顺序天然满足。
   */
  ipcMain.on(CH.appLang, (event) => {
    event.returnValue = resolveSetting(ctx.config.get().ui.language, app.getLocale())
  })

  ipcMain.handle(CH.settingsPatch, async (_e, patch: SettingsPatch): Promise<AppSettings> => {
    const cfg = ctx.config.get()

    if (typeof patch.idleTimeoutMs === 'number' && Number.isFinite(patch.idleTimeoutMs)) {
      // 下限 30s：太短会频繁锁，反而让人不想用
      const ms = Math.min(60 * 60 * 1000, Math.max(30_000, Math.round(patch.idleTimeoutMs)))
      ctx.config.patch({ session: { idleTimeoutMs: ms } })
      ctx.session.setIdleTimeout(ms)
    }

    if (typeof patch.closeToTray === 'boolean') {
      ctx.config.patch({ window: { closeToTray: patch.closeToTray } })
    }

    if (typeof patch.globalShortcut === 'boolean') {
      // 注册失败时回写 false，避免界面显示"已开启"但实际没生效
      const ok = ctx.setGlobalShortcut ? ctx.setGlobalShortcut(patch.globalShortcut) : false
      ctx.config.patch({ shortcuts: { ...cfg.shortcuts, globalToggle: ok } })
    }

    if (typeof patch.updateEnabled === 'boolean' || typeof patch.updateBaseUrl === 'string') {
      const baseUrl = typeof patch.updateBaseUrl === 'string' ? patch.updateBaseUrl.trim() : cfg.update.baseUrl
      const enabled = typeof patch.updateEnabled === 'boolean' ? patch.updateEnabled : cfg.update.enabled
      // 启用但没填地址 → 视为未启用，避免每次都请求空 URL
      ctx.config.patch({ update: { ...cfg.update, baseUrl, enabled: enabled && baseUrl.length > 0 } })
    }

    if (patch.language === 'auto' || patch.language === 'zh' || patch.language === 'en') {
      ctx.config.patch({ ui: { language: patch.language } })
      // 主进程立即切：托盘菜单每次右键重建、对话框每次调用时组文案，所以不需要重建托盘。
      // 渲染层从返回值里的 resolvedLanguage 跟着切（同一次 IPC 内完成，不会出现两边不一致）。
      initLang(patch.language, app.getLocale())
      // 更新状态里的 message 是**生成时**用旧语言拼好的，读也读不回新语言 →
      // 直接丢掉（状态本身保留），下次检查会重新生成；否则界面上会中英混排。
      if (updateState.message) {
        updateState = { ...updateState, message: undefined }
        safeSend(CH.pushUpdateState, updateState)
      }
    }

    if (patch.webdav) {
      // 配置改动即时生效：密码重新加密、定时器重建
      await applyWebdavPatch(patch.webdav)
    }

    if (typeof patch.browserConfirmReveal === 'boolean') {
      // 即时生效：confirmForBrowser 每次都读配置，不需要重启桥
      ctx.config.patch({
        browser: { ...ctx.config.get().browser, confirmReveal: patch.browserConfirmReveal },
      })
    }

    return readSettings()
  })

  // ---------- 浏览器填充桥（v1.13：本地 HTTP + 令牌） ----------

  let bridge: BridgeHandle | null = null

  /**
   * 取或生成配对令牌。
   *
   * 关键：**解密失败时绝不静默重新生成** —— 那会让用户已经配对好的扩展突然失效，
   * 而且每次重启都换一次，表现为"令牌不匹配但不知道去哪改"。改为返回空串 + 明确提示，
   * 由用户主动点「更换」。
   */
  /**
   * safeStorage 在 Electron 45 起全部改成异步 API，同步版已标废弃（会打警告）。
   * 注意 `decryptStringAsync` 返回的是 `{ shouldReEncrypt, result }` 对象，
   * 不是字符串 —— 直接 await 会得到对象，后续 `token.trim()` 立刻抛错（已踩过）。
   */
  const canEncrypt = async (): Promise<boolean> => {
    const ss = safeStorage as unknown as { isAsyncEncryptionAvailable?: () => Promise<boolean> }
    try {
      if (typeof ss.isAsyncEncryptionAvailable === 'function') return await ss.isAsyncEncryptionAvailable()
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  const encryptToken = async (plainText: string): Promise<{ tokenEnc: string; tokenPlain: boolean }> => {
    const ss = safeStorage as unknown as { encryptStringAsync?: (s: string) => Promise<Buffer> }
    if (!(await canEncrypt())) return { tokenEnc: plainText, tokenPlain: true }
    try {
      if (typeof ss.encryptStringAsync === 'function') {
        return { tokenEnc: (await ss.encryptStringAsync(plainText)).toString('base64'), tokenPlain: false }
      }
      return { tokenEnc: safeStorage.encryptString(plainText).toString('base64'), tokenPlain: false }
    } catch {
      return { tokenEnc: plainText, tokenPlain: true }
    }
  }

  const decryptToken = async (enc: string): Promise<string> => {
    const ss = safeStorage as unknown as {
      decryptStringAsync?: (b: Buffer) => Promise<{ shouldReEncrypt?: boolean; result: string }>
    }
    if (typeof ss.decryptStringAsync === 'function') {
      const r = await ss.decryptStringAsync(Buffer.from(enc, 'base64'))
      return r.result
    }
    return safeStorage.decryptString(Buffer.from(enc, 'base64'))
  }

  const browserToken = async (): Promise<{ token: string; plain: boolean; error?: string }> => {
    const cfg = ctx.config.get().browser
    if (cfg.tokenEnc) {
      if (cfg.tokenPlain) return { token: cfg.tokenEnc, plain: true }
      if (await canEncrypt()) {
        try {
          return { token: await decryptToken(cfg.tokenEnc), plain: false }
        } catch {
          return { token: '', plain: false, error: t('bridgeMsg.tokenUndecryptable') }
        }
      }
      return { token: '', plain: false, error: t('bridgeMsg.tokenSystemLocked') }
    }
    const fresh = makeToken()
    const stored = await encryptToken(fresh)
    ctx.config.patch({ browser: { ...cfg, ...stored } })
    return { token: fresh, plain: stored.tokenPlain }
  }

  const bridgeSnapshot = async (over: Partial<BrowserBridgeState> = {}): Promise<BrowserBridgeState> => {
    const cfg = ctx.config.get().browser
    const { token, plain, error } = await browserToken()
    return {
      enabled: cfg.enabled,
      // 固定端口：桥没起来时也返回配置值，设置页才能显示「该填到扩展里的端口」
      port: bridge?.port ?? cfg.port,
      token,
      tokenPlain: plain,
      running: Boolean(bridge),
      ...(error ? { message: error } : {}),
      ...over,
    }
  }

  /** 浏览器请求密码：CLI 一次解密 */
  const revealForBrowser = async (entryPath: string): Promise<string> => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    const secret = ctx.session.get()
    if (!cli.ok || !cli.path || !dbPath || !secret) throw new Error(t('bridgeMsg.cliUnavailable'))
    ctx.session.touch()
    return readPassword(cli.path, dbPath, secret, entryPath)
  }

  /**
   * 浏览器保存的一律落在这个组。
   *
   * ⚠️ 这是**数据**（库里的真实分组名），不是界面文案，所以**不要**跟着界面语言变：
   * 一变就会变成两个组，用户已有的条目留在旧组里，看起来像"条目丢了"。
   *
   * 标题清洗（`sanitizeTitle`）与重名后缀（`uniqueTitle`）都在 `vault/ops`：
   * 页面 title 是外部输入，含 `/` 会被当成 KeePass 的层级分隔，长度也要截断。
   */
  const BROWSER_GROUP = '浏览器'

  /**
   * 浏览器保存登录：走写队列（写前备份 + 重建索引）。
   *
   * 两种落点：
   *   1. 带 `path`（扩展里显示「覆盖」时传来的命中条目）→ **改那一条的密码**，
   *      不新建。早期版本不带 path，于是"覆盖"其实是在 add，撞上同名条目后
   *      直接失败（用户看到「本地处理失败」）—— 按钮文案和实际行为不一致。
   *   2. 不带 path → 新建；同名不再失败，自动加 ` (2)`、` (3)` 后缀
   *      （同一个站点存第二个账号时页面标题必然相同，见 `ops.uniqueTitle`）。
   */
  const saveForBrowser = async (input: {
    url: string
    username: string
    password: string
    title?: string
    path?: string
  }): Promise<string> => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    const secret = ctx.session.get()
    if (!cli.ok || !cli.path || !dbPath || !secret) throw new Error(t('bridgeMsg.cliUnavailable'))
    ctx.session.touch()

    // 只认索引里真实存在的路径：path 来自扩展，不能当成任意写入目标
    const wanted = String(input.path ?? '').trim()
    const existing = wanted ? ctx.getEntries().find((e) => e.path === wanted) : undefined

    let created = ''
    const r = await runWrite(secret, async () => {
      if (existing) {
        // 只改密码；URL 仅在原来为空时补上（保留用户/回调地址已有的写法）
        await editEntry(cli.path!, dbPath, secret, existing.path, {
          password: input.password,
          ...(existing.url ? {} : { url: input.url }),
        })
        created = existing.path
        return
      }

      const title = uniqueTitle(
        new Set(ctx.getEntries().map((e) => e.path)),
        BROWSER_GROUP,
        sanitizeTitle(input.title) || 'browser',
      )
      created = await addEntry(
        cli.path!,
        dbPath,
        secret,
        {
          group: BROWSER_GROUP,
          title,
          username: input.username,
          password: input.password,
          url: input.url,
          notes: '',
        },
        knownGroups(),
      )
    })
    if (!r.ok) throw new Error(r.message)
    return created
  }

  /** 必须由用户在主应用里点一下（原生对话框，置顶且不会被浏览器抢焦点） */
  const confirmForBrowser = async (req: {
    kind: 'reveal' | 'save' | 'copy'
    title: string
    url?: string
    username?: string
  }): Promise<boolean> => {
    /**
     * 这个对话框属于**应用**，不是扩展：语言要用应用当前语言，
     * 不能用桥的按请求语言（否则中文界面会弹英文确认框）。
     */
    const tl = (key: Parameters<typeof t>[0], params?: Parameters<typeof t>[1]): string =>
      tAs(getLang(), key, params)
    // v1.22：曾经默认直接放行（用户要求填充不再弹确认），v0.4.3 起默认值翻回 true。
    // 理由：这是密码工具，"人在环"应当默认开启 —— 令牌是本机唯一门槛，任何拿到它的
    // 进程都能取明文。想省这一步的用户自己去设置里关，别让不知情的人默认裸奔。
    if (!ctx.config.get().browser.confirmReveal) {
      // 日志只记站点与条目名，绝不记密码（§4.8 安全约束）
      console.log('[browser] %s 直接放行：%s → %s', req.kind, hostOf(req.url ?? ''), req.title)
      return true
    }

    const wc = ctx.getWebContents()
    const win = wc ? BrowserWindow.fromWebContents(wc) : null
    const opts: Electron.MessageBoxOptions = {
      type: 'question',
      buttons: [tl('dialog.allow'), tl('dialog.deny')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: req.kind === 'copy' ? tl('dialog.copyTitle') : tl('dialog.fillTitle'),
      message:
        req.kind === 'reveal'
          ? tl('dialog.allowReveal')
          : req.kind === 'copy'
            ? tl('dialog.allowCopy')
            : tl('dialog.allowSave'),
      detail:
        (req.kind === 'reveal' ? tl('dialog.site') : `${tl('dialog.saveAsNew')}\n\n${tl('dialog.site')}`) +
        `${req.url ?? '—'}\n${tl('dialog.username')}${req.username ?? '—'}` +
        (req.kind === 'reveal' || req.kind === 'copy' ? `\n${tl('dialog.entry')}${req.title}` : '') +
        (req.kind === 'copy' ? `\n\n${tl('dialog.copyTtl', { seconds: CLIPBOARD_TTL / 1000 })}` : ''),
    }
    const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
    return r.response === 0
  }

  const ensureBridge = async (): Promise<BrowserBridgeState> => {
    const cfg = ctx.config.get().browser
    if (!cfg.enabled) {
      if (bridge) {
        await bridge.close()
        bridge = null
      }
      return await bridgeSnapshot({ enabled: false, running: false })
    }
    if (bridge) return await bridgeSnapshot()

    // 令牌是桥唯一接受的值，必须与设置页展示的完全一致（之前桥自己 makeToken 导致永远 401）
    const { token, error } = await browserToken()
    if (!token) {
      return await bridgeSnapshot({ enabled: true, running: false, message: error ?? t('bridgeMsg.emptyToken') })
    }

    try {
      bridge = await startBridge(
        {
          version: app.getVersion(),
          isUnlocked: () => ctx.session.isUnlocked(),
          lock: () => ctx.session.lock('manual'),
          // 解锁走与主界面完全相同的实现（含失败节流），并回推一次给渲染进程
          unlock: (password: string) => unlockWithPassword(password, true),
          getIndexMeta: indexMeta,
          getIndex: buildIndexPayload,
          getEntries: () => ctx.getEntries(),
          revealPassword: revealForBrowser,
          // 复制账号/密码：由主进程写剪贴板（25 秒自动清除），明文不回传给扩展
          copyText: (text: string) => copyWithAutoClear(text),
          saveLogin: saveForBrowser,
          confirm: confirmForBrowser,
        },
        { token, preferredPort: cfg.port },
      )
      // v1.45：端口固定，绝不再写回 config.json。旧实现顺延后把新端口存进配置，
      // 扩展的端口却在 chrome.storage.local 里，两边一旦错开就永久失联。
      // 只打印端口与令牌长度，绝不打印令牌本身
      console.log('[browser] 本地桥已启动 port=%d token长度=%d', bridge.port, bridge.token.length)
      return await bridgeSnapshot()
    } catch (err) {
      console.warn('[browser] 本地桥启动失败：%s', err instanceof Error ? err.message : String(err))
      bridge = null
      return await bridgeSnapshot({
        enabled: true,
        running: false,
        message: err instanceof Error ? err.message : t('bridgeMsg.startFailed'),
      })
    }
  }

  ipcMain.handle(CH.browserState, (): Promise<BrowserBridgeState> => bridgeSnapshot())

  ipcMain.handle(CH.browserSetEnabled, async (_e, enabled: boolean): Promise<BrowserBridgeState> => {
    const cfg = ctx.config.get().browser
    ctx.config.patch({ browser: { ...cfg, enabled: Boolean(enabled) } })
    return ensureBridge()
  })

  ipcMain.handle(CH.browserRegenerateToken, async (): Promise<BrowserBridgeState> => {
    const cfg = ctx.config.get().browser
    const fresh = makeToken()
    const stored = await encryptToken(fresh)
    ctx.config.patch({ browser: { ...cfg, ...stored } })
    // 换令牌后桥必须用新令牌重启，否则"换了令牌但旧令牌仍有效"
    if (bridge) {
      await bridge.close()
      bridge = null
    }
    const state = await ensureBridge()
    return { ...state, message: t('bridgeMsg.tokenRegenerated') }
  })

  ipcMain.handle(CH.browserOpenExtFolder, async () => {
    const dir = app.isPackaged
      ? join(process.resourcesPath ?? '', 'browser-extension')
      : join(app.getAppPath(), 'browser-extension')
    const r = await shell.openPath(dir)
    return { ok: r === '' }
  })

  // 启动时若已启用则拉起本地桥
  void ensureBridge()

  app.on('will-quit', () => {
    void bridge?.close()
  })

  // ---------- 更新（L1：只提示 + 打开下载页，不自动安装） ----------

  const platformKey = `${process.platform}-${process.arch}`
  let updateState: UpdateState = {
    enabled: Boolean(ctx.config.get().update.enabled && ctx.config.get().update.baseUrl.trim()),
    currentVersion: app.getVersion(),
    status: ctx.config.get().update.enabled ? 'idle' : 'disabled',
  }

  const runUpdateCheck = async (manual: boolean): Promise<UpdateState> => {
    const cfg = ctx.config.get().update
    if (!cfg.enabled || !cfg.baseUrl.trim()) {
      updateState = {
        enabled: false,
        currentVersion: app.getVersion(),
        status: 'disabled',
        message: t('updateMsg.disabled'),
      }
      return updateState
    }

    updateState = { ...updateState, enabled: true, status: 'checking' }
    safeSend(CH.pushUpdateState, updateState)

    const r = await checkForUpdate({
      baseUrl: cfg.baseUrl,
      currentVersion: app.getVersion(),
      platformKey,
    })

    // 自动检查失败时静默（只写日志）；手动检查才把原因带回去（§14.4）
    const message = r.status === 'error' ? (manual ? r.message : undefined) : r.message
    updateState = {
      enabled: true,
      currentVersion: r.currentVersion,
      status: r.status,
      latest: r.latest,
      notes: r.notes,
      releasePage: r.releasePage,
      downloadUrl: r.downloadUrl,
      size: r.size,
      minSupportedVersion: r.minSupportedVersion,
      message,
      checkedAt: new Date().toISOString(),
    }

    if (r.status === 'error' && !manual) {
      console.warn('[update] 自动检查失败：%s', r.message)
    }
    console.log('[update] %s → status=%s latest=%s', manual ? '手动' : '自动', r.status, r.latest ?? '-')
    safeSend(CH.pushUpdateState, updateState)
    return updateState
  }

  /**
   * 打开链接的白名单：只允许 https + 更新源所在主机。
   *
   * v0.3.1 起清单与安装包都托管在 GitHub Releases（Gitee 只留源码），
   * 所以这里只认 github.com 与它下载时重定向到的域名。
   * **写死在代码里，不动态信任清单里的 url** —— 否则清单被替换就能把用户导向任意站点。
   */
  const isAllowedUrl = (raw: string): boolean => {
    try {
      const u = new URL(raw)
      if (u.protocol !== 'https:') return false
      const hosts = new Set([
        'github.com',
        'www.github.com',
        'objects.githubusercontent.com',
        'release-assets.githubusercontent.com',
      ])
      const base = ctx.config.get().update.baseUrl.trim()
      if (base) {
        try {
          hosts.add(new URL(base).host)
        } catch {
          /* baseUrl 不合法就忽略 */
        }
      }
      return hosts.has(u.host)
    } catch {
      return false
    }
  }

  ipcMain.handle(CH.updateState, (): UpdateState => updateState)

  ipcMain.handle(CH.updateCheck, async (_e, req: { manual?: boolean }): Promise<UpdateState> => {
    return runUpdateCheck(Boolean(req?.manual))
  })

  ipcMain.handle(CH.updateOpenReleasePage, async (_e, raw: string) => {
    if (!isAllowedUrl(raw)) return { ok: false, message: t('updateMsg.urlNotAllowed') }
    await shell.openExternal(raw)
    return { ok: true }
  })

  // 启动 30s 后检查一次，之后每 24h（用递归 setTimeout，避免 setInterval 漂移）
  if (ctx.config.get().update.enabled && ctx.config.get().update.baseUrl.trim()) {
    const tick = (delay: number): void => {
      setTimeout(() => {
        void runUpdateCheck(false).finally(() => tick(24 * 60 * 60 * 1000))
      }, delay)
    }
    tick(30_000)
  }

  // ---------- 同步：外部变更 / 冲突副本 ----------

  ipcMain.handle(CH.syncState, (): SyncState => {
    return (
      ctx.sync?.getState() ?? {
        watching: false,
        pendingExternalChange: false,
        conflicts: [],
        localWritesSinceKnown: false,
        hasVault: Boolean(ctx.config.get().vaultPath),
      }
    )
  })

  ipcMain.handle(CH.syncOpenVaultFolder, async () => {
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false }
    const r = await shell.openPath(dirname(dbPath))
    return { ok: r === '' }
  })

  /** 用户确认载入外部变更：重建索引 + 刷新 known 哈希 */
  ipcMain.handle(CH.syncReloadExternal, async () => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    if (!cli.ok || !cli.path || !dbPath) {
      return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    }

    const r = await withSecret(async (secret) => {
      const idx = await applyIndex(cli.path!, dbPath, secret)
      ctx.sync?.markReloaded()
      return idx.entries
    })
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return { ok: true, entries: r }
  })

  ipcMain.handle(CH.syncMergeConflict, async (_e, copyPath: string): Promise<MergeReport> => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    if (!cli.ok || !cli.path) {
      return { ok: false, merged: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    }
    if (!dbPath) return { ok: false, merged: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    // 只允许合并"库所在目录内的 .kdbx"，避免被诱导合并任意路径
    if (
      typeof copyPath !== 'string' ||
      extname(copyPath).toLowerCase() !== '.kdbx' ||
      dirname(copyPath) !== dirname(dbPath)
    ) {
      return { ok: false, merged: false, code: 'INVALID_ARGUMENT', message: t('syncMsg.mergeOnlySameDir') }
    }
    if (!existsSync(copyPath)) {
      return { ok: false, merged: false, code: 'VAULT_NOT_FOUND', message: t('syncMsg.copyMissing') }
    }

    let outcome: MergeOutcome | undefined
    const r = await withSecret((secret) =>
      runWrite(secret, async () => {
        // 第 1 步：合并前备份，失败则不合并
        backupBeforeMerge(dbPath, ctx.backupDir)
        outcome = await mergeConflictCopy(cli.path!, dbPath, secret, copyPath, { rootName: ctx.getRootName() })
      }),
    )
    if (isLocked(r)) return { ok: false, merged: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    if (!r.ok) return { ok: false, merged: false, code: r.code, message: r.message }

    return {
      ok: true,
      merged: outcome?.merged ?? false,
      actions: outcome?.actions.map((a) => ({ action: a.action, path: a.path })) ?? [],
      archivedAs: outcome?.archivedAs,
    }
  })

  // ---------- 备份 ----------

  /** 用 CLI 试读某份备份（一次解密）；只读，不改任何文件 */
  const verifyBackupFile = async (cliPath: string, secret: Buffer, path: string): Promise<boolean> => {
    const r = await runCli(cliPath, ['ls', path], { stdin: [secret], timeoutMs: 20_000 })
    return r.code === 0
  }

  ipcMain.handle(CH.syncListBackups, () => {
    try {
      return { ok: true, entries: listBackups(ctx.backupDir), dir: ctx.backupDir }
    } catch (err) {
      return { ok: false, code: 'BACKUP_LIST_FAILED', message: err instanceof Error ? err.message : t('backupMsg.listFailed') }
    }
  })

  ipcMain.handle(CH.syncBackupNow, () => {
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath || !existsSync(dbPath)) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }
    try {
      const ref = backupNow(dbPath, ctx.backupDir)
      return { ok: true, id: ref.id }
    } catch (err) {
      return { ok: false, code: 'BACKUP_FAILED', message: err instanceof Error ? err.message : t('backupMsg.failed') }
    }
  })

  ipcMain.handle(CH.syncCheckBackup, async () => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }

    const r = await withSecret(async (secret) => {
      const state = await checkOneBackup({
        backupDir: ctx.backupDir,
        stateFile: ctx.backupCheckFile,
        verify: (p) => verifyBackupFile(cli.path!, secret, p),
        sinceMs: ctx.config.get().vaultPasswordChangedAt,
        force: true,
      })
      return { state }
    })
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return { ok: true, state: r.state }
  })

  ipcMain.handle(CH.syncOpenBackupFolder, async () => {
    const r = await shell.openPath(ctx.backupDir)
    return { ok: r === '' }
  })

  /**
   * 从备份恢复。
   *
   * 顺序很重要：**先验证备份能解密**，再覆盖。否则一个损坏的备份会把好库直接顶掉，
   * 那就成了"恢复操作导致数据丢失"。
   * 覆盖前还会把当前库另存为 pre-restore-*，让恢复本身也可回退。
   */
  ipcMain.handle(CH.syncRestoreBackup, async (_e, id: string) => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    if (!dbPath || !existsSync(dbPath)) return { ok: false, code: 'VAULT_NOT_FOUND', message: errorMessage('VAULT_NOT_FOUND') }

    // id 只允许安全字符，且必须落在备份目录内（防目录穿越）
    if (typeof id !== 'string' || !BACKUP_ID_RE.test(id)) {
      return { ok: false, code: 'INVALID_ARGUMENT', message: t('backupMsg.badId') }
    }
    const target = join(ctx.backupDir, `${id}.kdbx`)
    if (!existsSync(target)) return { ok: false, code: 'VAULT_NOT_FOUND', message: t('backupMsg.fileMissing') }

    const r = await withSecret(async (secret) => {
      // 入写队列：写前备份 → 校验备份可读 → 另存当前库 → 覆盖 → 重建索引
      return runWrite(secret, () =>
        restoreFromBackup(dbPath, ctx.backupDir, target, async (p) => {
          const check = await runCli(cli.path!, ['ls', p], { stdin: [secret], timeoutMs: 20_000 })
          return check.code === 0
        }).catch((err: unknown) => {
          // BACKUP_UNREADABLE 要变成用户能看懂的提示，而不是笼统的"恢复失败"
          const msg = err instanceof Error ? err.message : ''
          if (msg === 'BACKUP_UNREADABLE') {
            throw new VaultError('UNKNOWN_CLI_ERROR', t('backupMsg.unreadable'))
          }
          throw err
        }),
      )
    })
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }
    return r
  })

  // ---------- 搜索（备注）----------

  ipcMain.handle(CH.vaultSearch, async (_e, term: string): Promise<SearchResult> => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    if (!cli.ok || !cli.path || !dbPath) {
      return { ok: false, code: 'CLI_NOT_FOUND', message: errorMessage('CLI_NOT_FOUND') }
    }

    const r = await withSecret((secret) => searchEntries(cli.path!, dbPath, secret, term))
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: t('common.locked') }

    return { ok: true, paths: r, truncated: r.length >= 200 }
  })

  /* ---------------- WebDAV 同步的 IPC ---------------- */

  ipcMain.handle(CH.webdavState, () => ({ ok: true, state: webdavSnapshot() }))

  ipcMain.handle(CH.webdavPatch, async (_e, patch: WebDavPatch) => {
    await applyWebdavPatch(patch ?? {})
    pushWebdav()
    return { ok: true, state: webdavSnapshot() }
  })

  /**
   * 测试连接。可传草稿：设置页改成「填完统一点保存」之后，用户往往想**先试再存**
   * —— 只把草稿覆盖到这一次请求上，配置一个字节都不动。
   */
  ipcMain.handle(CH.webdavTest, async (_e, patch?: WebDavPatch) => {
    const cfg = ctx.config.get().webdav
    const url = (patch?.url ?? cfg.url).trim()
    const username = (patch?.username ?? cfg.username).trim()
    const allowSelfSigned =
      typeof patch?.allowSelfSigned === 'boolean' ? patch.allowSelfSigned : cfg.allowSelfSigned

    if (!url || !username) {
      return { ok: false, message: t('davMsg.needUrlUser') }
    }

    // 密码：草稿里填了就用草稿（首次配置时配置里还没存）；否则用已保存的
    let password = typeof patch?.password === 'string' ? patch.password : ''
    if (!password) {
      const cred = await davCredentials()
      password = cred?.password ?? ''
    }
    if (!password) return { ok: false, message: t('davMsg.needPassword') }

    const client = new WebDavClient({
      baseUrl: url,
      username,
      password,
      timeoutMs: 20_000,
      allowSelfSigned,
    })
    return client.test()
  })

  ipcMain.handle(CH.webdavSyncNow, async () => runDavSync('manual'))

  /**
   * 新设备首次使用：把远端主库下载到固定位置。
   *
   * 这条路径存在的意义是**别让第二台机器自己建库** —— 两台机器各建一个库再用同一个
   * 主密码，同步时分不清哪边是对的，只能靠冲突副本救。
   *
   * 此时还没有主密码，没法用 `keepassxc-cli` 试读，所以只校验 KDBX 文件头。
   * 本地已有库时**一律拒绝**，绝不覆盖。
   */
  ipcMain.handle(CH.webdavDownloadVault, async () => {
    const cfg = ctx.config.get().webdav
    if (!cfg.url || !cfg.username) return { ok: false, message: t('davMsg.needUrlUser') }
    const cred = await davCredentials()
    if (!cred) return { ok: false, message: t('davMsg.needPassword') }

    const target = fixedVaultPath()
    if (existsSync(target)) {
      return { ok: false, message: t('davMsg.localExists', { path: target }) }
    }

    const client = new WebDavClient({
      baseUrl: cfg.url,
      username: cred.username,
      password: cred.password,
      timeoutMs: 30_000,
      allowSelfSigned: cfg.allowSelfSigned,
    })
    const remotePath = remoteVaultPath(cfg.remoteDir, target)

    try {
      const info = await client.stat(remotePath)
      if (!info.exists) {
        return { ok: false, message: t('davMsg.remoteMissing', { path: remotePath }) }
      }
      // 数据库不会这么大；挡住"远端放了个几百 MB 的东西"把内存吃穿
      if (info.size > 100 * 1024 * 1024) {
        return { ok: false, message: t('davMsg.remoteTooLarge', { mb: Math.round(info.size / 1048576) }) }
      }
      const buf = await client.download(remotePath)
      if (!looksLikeKdbx(buf)) {
        return { ok: false, message: t('davMsg.remoteNotDb') }
      }

      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, buf)
      // 记住"这个远端文件我们已经有了"，避免首次同步又把它判成冲突
      await davSyncer.adoptRemote(cfg.url, cfg.remoteDir, target, buf, info.etag, info.size)
      pushWebdav()
      console.log('[webdav] 已从远端恢复主库：%s（%d 字节）', target, buf.length)
      return { ok: true, path: target, size: buf.length }
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : t('davMsg.downloadFailed') }
    }
  })

  // 启动时若已启用，起定时器（第一次检查留出 20s 让解锁/索引稳定）
  restartDavTimer()

  // 锁定时：清空索引 + 通知渲染进程清空内存视图（§3.2 / D5）
  ctx.session.onLock((reason: LockReason) => {
    ctx.setEntries([])
    // 未完成的导入里是明文密码，锁屏时必须一起清掉
    pendingImport = null
    safeSend(CH.pushLocked, { reason })
  })
}
