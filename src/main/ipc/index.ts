import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell, type WebContents } from 'electron'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { CH } from '../../shared/channels'
import type {
  AppSettings, BrowserBridgeState, CliStatus, CreateRequest, EntrySummary, GroupRequest, MoveRequest,
  NewEntry, EntryPatch, MergeReport, ProgressEvent, RenameGroupRequest, SearchResult, SessionState,
  SettingsPatch, SyncState, UnlockResult, UpdateState, VaultTarget,
} from '../../shared/types'
import type { ConfigStore } from '../config/store'
import type { SessionStore } from '../session/store'
import { detectCli, findCliInDir, probeCli } from '../cli/locator'
import { buildIndex, checkKdf, VaultError, type IndexResult } from '../vault'
import { createDatabase } from '../vault/create'
import {
  addEntry, createGroup, editEntry, moveEntry, readPassword, removeEntry, removeGroup, renameGroup,
  searchEntries, showEntry,
} from '../vault/ops'
import {
  BACKUP_ID_RE, backupBeforeMerge, backupBeforeWrite, backupNow, checkOneBackup, fingerprint,
  listBackups, readCheckState, restoreFromBackup,
} from '../vault/backup'
import { mergeConflictCopy, type MergeOutcome } from '../sync/merge'
import { checkForUpdate } from '../updater/check'
import { makeToken, hostOf, startBridge, type BridgeHandle, type IndexPayload } from '../browser/server'
import { createHash } from 'node:crypto'
import { runCli } from '../cli/runner'
import { ERROR_MESSAGE } from '../cli/errors'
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

const KDBX_FILTER = [{ name: 'KeePass 数据库', extensions: ['kdbx'] }]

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
        message: err instanceof Error ? err.message : '内部错误',
      }
    }
  })
}

export function registerIpc(ctx: IpcContext): void {
  const parentWindow = (): BrowserWindow | null => {
    const wc = ctx.getWebContents()
    return wc ? BrowserWindow.fromWebContents(wc) : null
  }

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
    markFresh()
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
    return { ...indexMeta(), entries, groups }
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
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    if (!dbPath || !existsSync(dbPath)) return { ok: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }

    const now = fingerprint(dbPath)
    const known = ctx.getFp()
    if (known && now && (known.mtimeMs !== now.mtimeMs || known.size !== now.size)) {
      return { ok: false, code: 'STALE_BEFORE_WRITE', message: '数据库已在其他设备更新，请先重新载入后再修改' }
    }

    try {
      backupBeforeWrite(dbPath, ctx.backupDir, 20)
    } catch {
      return { ok: false, code: 'BACKUP_FAILED', message: '备份失败，操作已中止（不会在没有备份的情况下改库）' }
    }

    try {
      await action()
    } catch (err) {
      return { ok: false, code: 'UNKNOWN_CLI_ERROR', message: err instanceof Error ? err.message : '操作失败' }
    }

    try {
      const idx = await applyIndex(cli.path, dbPath, secret)
      return { ok: true, entries: idx.entries }
    } catch {
      return { ok: false, code: 'DB_UNREADABLE_AFTER_WRITE', message: '写入后校验失败，请从备份恢复' }
    }
  }

  /**
   * 所有写操作的统一入口。
   * 除了原来的三道闸，这里还负责：写期间置位 writeState（让同步监视忽略自己的文件变化），
   * 写成功后刷新 known 哈希。
   */
  const runWrite = async (
    secret: Buffer,
    action: () => Promise<unknown>,
  ): Promise<{ ok: true; entries: EntrySummary[] } | { ok: false; code: string; message: string }> => {
    ctx.writeState.active = true
    try {
      const r = await runWriteInner(secret, action)
      if (r.ok) {
        ctx.sync?.markSelfWrite()
        // 推给渲染进程：浏览器扩展/托盘等"本窗口之外"的写入，界面不会自动知道
        ctx.getWebContents()?.send(CH.pushEntries, r.entries)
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
            ? '该目录缺少运行库，请重新解压完整的 KeePassXC（不要只复制 exe）'
            : r.reason === 'not-keepassxc-cli'
              ? '这不是 keepassxc-cli'
              : r.reason === 'not-found'
                ? '该路径不存在'
                : `无法执行（${r.reason}）`,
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
      title: '选择 KeePassXC 目录（解压后的文件夹）',
      properties: ['openDirectory'],
    }
    const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (picked.canceled || picked.filePaths.length === 0) return { ok: false, reason: '已取消' }

    const found = findCliInDir(picked.filePaths[0], 2)
    if (!found) {
      return { ok: false, reason: '该目录（及其下一层）里没有 keepassxc-cli.exe，请改用「选择文件」直接指定它' }
    }
    return adopt(found)
  })

  handle(CH.cliPickExe, async () => {
    const win = parentWindow()
    const opts: Electron.OpenDialogOptions = {
      title: '选择 keepassxc-cli.exe',
      properties: ['openFile'],
      filters:
        process.platform === 'win32'
          ? [{ name: 'keepassxc-cli', extensions: ['exe'] }]
          : [{ name: 'All', extensions: ['*'] }],
    }
    const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (picked.canceled || picked.filePaths.length === 0) return { ok: false, reason: '已取消' }
    return adopt(picked.filePaths[0])
  })

  handle(CH.cliChoosePath, async (_e, candidate: string) => adopt(candidate))

  handle(CH.cliOpenDownload, async () => {
    await shell.openExternal('https://keepassxc.org/download/')
    return { ok: true }
  })

  // ---------- 库文件定位 ----------

  /**
   * 默认库位置：<安装目录>/data/kpvault.kdbx。
   * 打包后安装目录 = exe 所在目录；开发态用项目根目录，避免落到 node_modules/electron/dist 下。
   */
  const defaultVaultPath = (): string =>
    join(app.isPackaged ? dirname(app.getPath('exe')) : app.getAppPath(), 'data', 'kpvault.kdbx')

  handle(CH.vaultTarget, (): VaultTarget => {
    const p = ctx.config.get().vaultPath
    return { path: p, exists: !!p && existsSync(p) }
  })

  handle(CH.vaultPickNewPath, async (_e, useDefault?: boolean) => {
    const defaultPath = defaultVaultPath()

    // 默认路径：跳过"另存为"，直接落到安装目录 data/，并先把目录建好
    if (useDefault) {
      const dir = dirname(defaultPath)
      try {
        mkdirSync(dir, { recursive: true })
      } catch {
        return {
          ok: false,
          reason: `无法创建数据目录：${dir}。程序可能装在受保护目录，请以管理员身份运行，或点「自定义位置…」另选路径`,
        }
      }
      if (existsSync(defaultPath)) {
        return {
          ok: false,
          reason: `默认数据库已存在：${defaultPath}。请点「打开已有数据库」选中它，或点「自定义位置…」新建另一个`,
        }
      }
      return { ok: true, path: defaultPath }
    }

    const win = parentWindow()
    const opts: Electron.SaveDialogOptions = {
      title: '新建数据库',
      defaultPath,
      filters: KDBX_FILTER,
    }
    const picked = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (picked.canceled || !picked.filePath) return { ok: false, reason: '已取消' }
    if (existsSync(picked.filePath)) {
      // 绝不覆盖已有库
      return { ok: false, reason: '该文件已存在，请换个文件名（本应用不会覆盖已有数据库）' }
    }
    return { ok: true, path: picked.filePath }
  })

  handle(CH.vaultPickExisting, async () => {
    const win = parentWindow()
    const opts: Electron.OpenDialogOptions = {
      title: '打开已有数据库',
      properties: ['openFile'],
      filters: KDBX_FILTER,
    }
    const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (picked.canceled || picked.filePaths.length === 0) return { ok: false, reason: '已取消' }
    const p = picked.filePaths[0]
    ctx.config.patch({ vaultPath: p })
    return { ok: true, path: p }
  })

  // ---------- 建库 ----------

  handle(CH.vaultCreate, async (_e, req: CreateRequest) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }

    const created = await createDatabase(cli.path, req.path, req.password)
    if (!created.ok) {
      return { ok: false, code: 'DB_CREATE_FAILED', message: `建库失败：${created.error ?? '未知错误'}` }
    }

    ctx.config.patch({ vaultPath: req.path })

    // 建完立刻解锁，省一次输密码
    const secret = Buffer.from(req.password, 'utf8')
    try {
      const kdf = await checkKdf(cli.path, req.path, secret).catch(() => undefined)
      ctx.session.set(secret, req.path)
      const idx = await applyIndex(cli.path, req.path, secret)
      return { ok: true, entries: idx.entries, kdf }
    } catch {
      secret.fill(0)
      return { ok: false, code: 'UNKNOWN_CLI_ERROR', message: '数据库已创建，但自动打开失败，请手动解锁' }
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
      return { ok: false, code: 'UNLOCK_THROTTLED', message: `尝试过于频繁，请 ${wait} 秒后再试` }
    }

    const cli = ctx.getCli()
    const cfg = ctx.config.get()
    if (!cli.ok || !cli.path) {
      return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    }
    if (!cfg.vaultPath || !existsSync(cfg.vaultPath)) {
      return { ok: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }
    }

    const secret = Buffer.from(password, 'utf8')
    try {
      const kdf = await checkKdf(cli.path, cfg.vaultPath, secret).catch(() => undefined)

      ctx.session.set(secret, cfg.vaultPath)
      const idx = await applyIndex(cli.path, cfg.vaultPath, secret)
      const entries = idx.entries
      ctx.throttle.failures = 0
      ctx.throttle.until = 0

      // 备份抽检：7 天一次（§8.6 加固 3）。代价是一次解密，因此必须先判到期。
      // 失败不阻断解锁——但要带回去让 UI 常驻提示。
      await checkOneBackup({
        backupDir: ctx.backupDir,
        stateFile: ctx.backupCheckFile,
        verify: (p) => verifyBackupFile(cli.path!, secret, p),
      }).catch(() => null)
      const checkState = readCheckState(ctx.backupCheckFile)
      const backupAlarm = checkState && !checkState.ok ? checkState : undefined

      const result: UnlockResult = { ok: true, entries, kdf, ...(backupAlarm ? { backupAlarm } : {}) }
      // 只在"别人替我解开"时才推：渲染进程自己发起的解锁已经从返回值拿到了同样的东西
      if (notifyRenderer) ctx.getWebContents()?.send(CH.pushUnlocked, result)
      return result
    } catch (err) {
      secret.fill(0)
      const code = err instanceof VaultError ? err.code : 'UNKNOWN_CLI_ERROR'
      if (code === 'INVALID_PASSWORD') {
        ctx.throttle.failures += 1
        const delay = Math.min(8000, 1000 * 2 ** (ctx.throttle.failures - 1))
        ctx.throttle.until = Date.now() + delay
      }
      return { ok: false, code, message: err instanceof VaultError ? err.message : ERROR_MESSAGE.UNKNOWN_CLI_ERROR }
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
    if (!cli.ok || !cli.path || !dbPath) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }

    const r = await withSecret((secret) => showEntry(cli.path!, dbPath, secret, req.path, { withPassword: req.withPassword }))
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    return { ok: true, detail: r }
  })

  handle(CH.vaultAdd, async (_e, entry: NewEntry) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }

    const r = await withSecret((secret) => runWrite(secret, () => addEntry(cli.path!, dbPath, secret, entry, knownGroups())))
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    return r
  })

  handle(CH.vaultEdit, async (_e, req: { path: string; patch: EntryPatch }) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }

    const r = await withSecret((secret) => runWrite(secret, () => editEntry(cli.path!, dbPath, secret, req.path, req.patch)))
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    return r
  })

  handle(CH.vaultRemove, async (_e, entryPath: string) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }

    const first = await withSecret((secret) => runWrite(secret, () => removeEntry(cli.path!, dbPath, secret, entryPath)))
    if (isLocked(first)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    if (!first.ok) return first

    // 库启用回收站时，第一次 rm 只是把条目移进「回收站/原路径」（v1.32 起不再提供回收站，直接删干净）。
    // 那些副本不会被放进索引（v1.34 起建索引就剔掉），但路径留在 ctx.buried 里，正好用来补删。
    const buriedPath = ctx.buried.list.find((p) => p !== entryPath && p.endsWith(`/${entryPath}`))
    if (!buriedPath) return first

    const second = await withSecret((secret) =>
      runWrite(secret, () => removeEntry(cli.path!, dbPath, secret, buriedPath)),
    )
    if (isLocked(second)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    return second
  })

  handle(CH.vaultCopy, async (_e, entryPath: string) => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    if (!cli.ok || !cli.path || !dbPath) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }

    const r = await withSecret(async (secret) => {
      const pw = await readPassword(cli.path!, dbPath, secret, entryPath)
      await copyWithAutoClear(pw)
      return pw.length
    })
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    return { ok: true }
  })

  // ---------- 分组 ----------

  ipcMain.handle(CH.vaultCreateGroup, async (_e, req: GroupRequest) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }

    const r = await withSecret((secret) => runWrite(secret, () => createGroup(cli.path!, dbPath, secret, req.groupPath, knownGroups())))
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    return r
  })

  ipcMain.handle(CH.vaultRemoveGroup, async (_e, req: GroupRequest) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }

    const first = await withSecret((secret) =>
      runWrite(secret, () => removeGroup(cli.path!, dbPath, secret, req.groupPath)),
    )
    if (isLocked(first)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    if (!first.ok) return first

    // 同上：整组被移进「回收站/原组路径」。从 buried 里找出它，用 rmdir 一次性删掉（含子组）。
    const prefix = `/${req.groupPath}/`
    const hit = ctx.buried.list.find((p) => p.includes(prefix))
    if (!hit) return first

    const at = hit.indexOf(prefix)
    const buriedGroup = hit.slice(0, at + 1 + req.groupPath.length)
    const second = await withSecret((secret) =>
      runWrite(secret, () => removeGroup(cli.path!, dbPath, secret, buriedGroup)),
    )
    if (isLocked(second)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    return second
  })

  ipcMain.handle(CH.vaultMoveEntry, async (_e, req: MoveRequest) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }

    const r = await withSecret((secret) =>
      runWrite(secret, () => moveEntry(cli.path!, dbPath, secret, req.entryPath, req.targetGroup, knownGroups())),
    )
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    return r
  })

  ipcMain.handle(CH.vaultRenameGroup, async (_e, req: RenameGroupRequest) => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath) return { ok: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }

    // 逐条 mv 每条都是一次解密，条目多时会很慢 → 必须把进度推给界面
    const push = (done: number, total: number, current: string): void => {
      const payload: ProgressEvent = { label: '正在重命名分组（逐条移动）', done, total, current }
      ctx.getWebContents()?.send(CH.pushProgress, payload)
    }

    const r = await withSecret((secret) =>
      runWrite(secret, () =>
        renameGroup(cli.path!, dbPath, secret, req.fromGroup, req.toGroup, ctx.getEntries(), knownGroups(), push),
      ),
    )
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    return r
  })

  // ---------- 通用 ----------

  ipcMain.handle(CH.appCopyText, async (_e, text: string) => {
    if (typeof text !== 'string' || text.length === 0 || text.length > 4096) {
      return { ok: false, message: '文本为空或过长' }
    }
    await clipboard.writeText(text) // Electron 45 起是 Promise API
    return { ok: true }
  })

  // ---------- 设置 ----------

  const readSettings = (): AppSettings => {
    const cfg = ctx.config.get()
    return {
      idleTimeoutMs: cfg.session.idleTimeoutMs,
      closeToTray: cfg.window.closeToTray,
      globalShortcut: cfg.shortcuts.globalToggle,
      globalAccelerator: cfg.shortcuts.accelerator,
      updateEnabled: cfg.update.enabled,
      updateBaseUrl: cfg.update.baseUrl,
      browserConfirmReveal: cfg.browser.confirmReveal,
      cliPath: cfg.cli.path,
      vaultPath: cfg.vaultPath,
      appVersion: app.getVersion(),
    }
  }

  ipcMain.handle(CH.settingsGet, (): AppSettings => readSettings())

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
          return { token: '', plain: false, error: '已保存的令牌无法解密，请点「更换」重新生成' }
        }
      }
      return { token: '', plain: false, error: '当前系统无法解密令牌，请点「更换」重新生成' }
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
      port: bridge?.port ?? 0,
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
    if (!cli.ok || !cli.path || !dbPath || !secret) throw new Error('CLI 或会话不可用')
    ctx.session.touch()
    return readPassword(cli.path, dbPath, secret, entryPath)
  }

  /** 浏览器保存登录：走写队列（写前备份 + 重建索引） */
  /**
   * 条目标题清洗（浏览器保存用）。
   *
   * 页面 title 是外部输入，直接当条目名会踩两件事：① 含 `/` 会被当成 KeePass 的路径分隔，
   * 写出意料之外的多级条目；② 常见"登录 - XXX - 官网"这类长文案，截断避免路径过长。
   */
  const sanitizeEntryTitle = (raw: string | undefined): string => {
    const t = String(raw ?? '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/[\\/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    return t.length > 60 ? t.slice(0, 60).trim() : t
  }

  const saveForBrowser = async (input: {
    url: string
    username: string
    password: string
    title?: string
  }): Promise<string> => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    const secret = ctx.session.get()
    if (!cli.ok || !cli.path || !dbPath || !secret) throw new Error('CLI 或会话不可用')
    ctx.session.touch()

    let created = ''
    const r = await runWrite(secret, async () => {
      created = await addEntry(
        cli.path!,
        dbPath,
        secret,
        {
          group: '浏览器',
          title: sanitizeEntryTitle(input.title) || 'browser',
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
    kind: 'reveal' | 'save'
    title: string
    url?: string
    username?: string
  }): Promise<boolean> => {
    // v1.22：默认直接放行（用户要求填充不再弹确认）。
    // 这是一次**安全模型的放宽**：原来"人在环"是挡本机其他进程的最后一道，
    // 现在令牌成了唯一门槛。想恢复人工确认就把设置里的开关勾上。
    if (!ctx.config.get().browser.confirmReveal) {
      // 日志只记站点与条目名，绝不记密码（§4.8 安全约束）
      console.log('[browser] reveal 直接放行：%s → %s', hostOf(req.url ?? ''), req.title)
      return true
    }

    const wc = ctx.getWebContents()
    const win = wc ? BrowserWindow.fromWebContents(wc) : null
    const opts: Electron.MessageBoxOptions = {
      type: 'question',
      buttons: ['允许', '拒绝'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: '浏览器填充请求',
      message: req.kind === 'reveal' ? '允许把密码发送到浏览器？' : '允许保存这个登录信息？',
      detail:
        (req.kind === 'reveal' ? '站点：' : '将保存为新条目。\n\n站点：') +
        `${req.url ?? '—'}\n用户名：${req.username ?? '—'}` +
        (req.kind === 'reveal' ? `\n条目：${req.title}` : ''),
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
      return await bridgeSnapshot({ enabled: false, running: false, port: 0 })
    }
    if (bridge) return await bridgeSnapshot()

    // 令牌是桥唯一接受的值，必须与设置页展示的完全一致（之前桥自己 makeToken 导致永远 401）
    const { token, error } = await browserToken()
    if (!token) {
      return await bridgeSnapshot({ enabled: true, running: false, port: 0, message: error ?? '配对令牌为空' })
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
          saveLogin: saveForBrowser,
          confirm: confirmForBrowser,
        },
        { token, preferredPort: cfg.port },
      )
      if (bridge.port !== cfg.port) {
        ctx.config.patch({ browser: { ...cfg, port: bridge.port } })
      }
      // 只打印端口与令牌长度，绝不打印令牌本身
      console.log('[browser] 本地桥已启动 port=%d token长度=%d', bridge.port, bridge.token.length)
      return await bridgeSnapshot()
    } catch (err) {
      console.warn('[browser] 本地桥启动失败：%s', err instanceof Error ? err.message : String(err))
      bridge = null
      return await bridgeSnapshot({
        enabled: true,
        running: false,
        port: 0,
        message: err instanceof Error ? err.message : '启动本地桥失败',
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
    return { ...state, message: '令牌已更换，需要到扩展里重新配对' }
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
        message: '未配置更新源',
      }
      return updateState
    }

    updateState = { ...updateState, enabled: true, status: 'checking' }
    ctx.getWebContents()?.send(CH.pushUpdateState, updateState)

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
    ctx.getWebContents()?.send(CH.pushUpdateState, updateState)
    return updateState
  }

  /** 打开链接的白名单：只允许 https + gitee.com 或配置的更新源主机 */
  const isAllowedUrl = (raw: string): boolean => {
    try {
      const u = new URL(raw)
      if (u.protocol !== 'https:') return false
      const hosts = new Set(['gitee.com', 'www.gitee.com'])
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
    if (!isAllowedUrl(raw)) return { ok: false, message: '只允许打开更新源中的 https 链接' }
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
      return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    }

    const r = await withSecret(async (secret) => {
      const idx = await applyIndex(cli.path!, dbPath, secret)
      ctx.sync?.markReloaded()
      return idx.entries
    })
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    return { ok: true, entries: r }
  })

  ipcMain.handle(CH.syncMergeConflict, async (_e, copyPath: string): Promise<MergeReport> => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    if (!cli.ok || !cli.path) {
      return { ok: false, merged: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    }
    if (!dbPath) return { ok: false, merged: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }

    // 只允许合并"库所在目录内的 .kdbx"，避免被诱导合并任意路径
    if (
      typeof copyPath !== 'string' ||
      extname(copyPath).toLowerCase() !== '.kdbx' ||
      dirname(copyPath) !== dirname(dbPath)
    ) {
      return { ok: false, merged: false, code: 'INVALID_ARGUMENT', message: '只能合并库同目录下的 .kdbx 副本' }
    }
    if (!existsSync(copyPath)) {
      return { ok: false, merged: false, code: 'VAULT_NOT_FOUND', message: '该副本文件已不存在' }
    }

    let outcome: MergeOutcome | undefined
    const r = await withSecret((secret) =>
      runWrite(secret, async () => {
        // 第 1 步：合并前备份，失败则不合并
        backupBeforeMerge(dbPath, ctx.backupDir)
        outcome = await mergeConflictCopy(cli.path!, dbPath, secret, copyPath, { rootName: ctx.getRootName() })
      }),
    )
    if (isLocked(r)) return { ok: false, merged: false, code: 'SESSION_LOCKED', message: '请先解锁' }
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
      return { ok: false, code: 'BACKUP_LIST_FAILED', message: err instanceof Error ? err.message : '读取备份目录失败' }
    }
  })

  ipcMain.handle(CH.syncBackupNow, () => {
    const dbPath = ctx.config.get().vaultPath
    if (!dbPath || !existsSync(dbPath)) return { ok: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }
    try {
      const ref = backupNow(dbPath, ctx.backupDir)
      return { ok: true, id: ref.id }
    } catch (err) {
      return { ok: false, code: 'BACKUP_FAILED', message: err instanceof Error ? err.message : '备份失败' }
    }
  })

  ipcMain.handle(CH.syncCheckBackup, async () => {
    const cli = ctx.getCli()
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }

    const r = await withSecret(async (secret) => {
      const state = await checkOneBackup({
        backupDir: ctx.backupDir,
        stateFile: ctx.backupCheckFile,
        verify: (p) => verifyBackupFile(cli.path!, secret, p),
        force: true,
      })
      return { state }
    })
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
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
    if (!cli.ok || !cli.path) return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    if (!dbPath || !existsSync(dbPath)) return { ok: false, code: 'VAULT_NOT_FOUND', message: ERROR_MESSAGE.VAULT_NOT_FOUND }

    // id 只允许安全字符，且必须落在备份目录内（防目录穿越）
    if (typeof id !== 'string' || !BACKUP_ID_RE.test(id)) {
      return { ok: false, code: 'INVALID_ARGUMENT', message: '备份标识不合法' }
    }
    const target = join(ctx.backupDir, `${id}.kdbx`)
    if (!existsSync(target)) return { ok: false, code: 'VAULT_NOT_FOUND', message: '该备份文件已不存在' }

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
            throw new VaultError('UNKNOWN_CLI_ERROR', '该备份无法解密（可能已损坏，或当时用的是别的主密码），已取消恢复')
          }
          throw err
        }),
      )
    })
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }
    return r
  })

  // ---------- 搜索（备注）----------

  ipcMain.handle(CH.vaultSearch, async (_e, term: string): Promise<SearchResult> => {
    const cli = ctx.getCli()
    const dbPath = ctx.config.get().vaultPath
    if (!cli.ok || !cli.path || !dbPath) {
      return { ok: false, code: 'CLI_NOT_FOUND', message: ERROR_MESSAGE.CLI_NOT_FOUND }
    }

    const r = await withSecret((secret) => searchEntries(cli.path!, dbPath, secret, term))
    if (isLocked(r)) return { ok: false, code: 'SESSION_LOCKED', message: '请先解锁' }

    return { ok: true, paths: r, truncated: r.length >= 200 }
  })

  // 锁定时：清空索引 + 通知渲染进程清空内存视图（§3.2 / D5）
  ctx.session.onLock((reason: LockReason) => {
    ctx.setEntries([])
    ctx.getWebContents()?.send(CH.pushLocked, { reason })
  })
}
