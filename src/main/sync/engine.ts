import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { hostname } from 'node:os'
import type { ConflictCopy, SyncState } from '../../shared/types'

/** 持久化的"已知状态"，重启后仍能判断库是否在关机期间被改过 */
export interface KnownState {
  /** 这份记录属于哪个库：换库后旧记录必须失效，否则会误报外部变更 */
  vaultPath: string
  hash: string
  mtimeMs: number
  size: number
  savedAt: string
}

export function hashFile(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function readKnown(file: string): KnownState | null {
  try {
    if (!existsSync(file)) return null
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<KnownState>
    if (!raw || typeof raw.hash !== 'string') return null
    return {
      vaultPath: typeof raw.vaultPath === 'string' ? raw.vaultPath : '',
      hash: raw.hash,
      mtimeMs: Number(raw.mtimeMs ?? 0),
      size: Number(raw.size ?? 0),
      savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : new Date().toISOString(),
    }
  } catch {
    return null
  }
}

export function writeKnown(file: string, state: KnownState): void {
  try {
    writeFileSync(file, JSON.stringify(state, null, 2), 'utf8')
  } catch {
    /* 写不了就退化为"每次启动都当作首次"，不影响安全 */
  }
}

/**
 * 判断某个文件名是不是主库的"冲突副本"。
 *
 * 各家同步工具命名不统一，这里按 §4.3.2 的模式表处理：
 * - `main-<本机hostname>.kdbx`（OneDrive）用**本机 hostname 精确匹配**，
 *   否则 `main-backup.kdbx` 这类自建副本会被误判；
 * - 括号形式里，纯数字（`(2)`、`(3)`）无法与用户自建副本区分 → 标记 suspicious；
 * - 只认已知词（冲突副本 / conflicted copy / 冲突 / Case Conflict），其余一律忽略。
 */
export function classifyConflictName(
  name: string,
  base: string,
  host: string,
): { conflict: boolean; suspicious: boolean } {
  if (!name.startsWith(base)) return { conflict: false, suspicious: false }
  const rest = name.slice(base.length)
  if (rest === '') return { conflict: false, suspicious: false }

  if (host && rest.toLowerCase() === `-${host}`.toLowerCase()) {
    return { conflict: true, suspicious: false }
  }

  const m = /^\s*\((.+)\)$/.exec(rest)
  if (!m) return { conflict: false, suspicious: false }

  const inner = m[1].trim()
  if (/^\d+$/.test(inner)) return { conflict: true, suspicious: true }
  if (/冲突副本|conflicted copy|冲突|case conflict|副本/i.test(inner)) {
    return { conflict: true, suspicious: false }
  }
  return { conflict: false, suspicious: false }
}

/** 扫描库所在目录（不递归），列出疑似冲突副本 */
export function scanConflicts(vaultPath: string): ConflictCopy[] {
  if (!existsSync(vaultPath)) return []
  const dir = dirname(vaultPath)
  const ext = extname(vaultPath)
  const vaultName = basename(vaultPath)
  const base = basename(vaultPath, ext)
  const host = hostname()

  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }

  const out: ConflictCopy[] = []
  for (const f of names) {
    if (f === vaultName || !f.toLowerCase().endsWith(ext.toLowerCase())) continue
    const noExt = f.slice(0, -ext.length)
    const { conflict, suspicious } = classifyConflictName(noExt, base, host)
    if (!conflict) continue

    const full = join(dir, f)
    let size = 0
    let mtimeMs = 0
    try {
      const st = statSync(full)
      if (!st.isFile()) continue
      size = st.size
      mtimeMs = st.mtimeMs
    } catch {
      continue
    }
    out.push({ path: full, name: f, size, mtimeMs, suspicious })
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

export interface WatcherOptions {
  getVaultPath: () => string | null
  /** 写操作进行中：这期间的文件变化一律视为自己造成的 */
  isSelfWriting: () => boolean
  knownFile: string
  onState: (state: SyncState) => void
  intervalMs?: number
}

/**
 * 外部变更监视（轮询，§4.3.1）。
 *
 * 为什么轮询而不是 fs.watch：`fs.watch` 在 Windows 上对同一文件常重复触发，
 * 而本场景只需 2 秒级灵敏度；stat + 必要时 sha256 的开销远小于误报带来的麻烦。
 */
export class SyncWatcher {
  private timer: NodeJS.Timeout | null = null
  private known: KnownState | null = null
  private pendingExternalChange = false
  private conflicts: ConflictCopy[] = []
  private localWritesSinceKnown = false
  private lastPayload = ''

  constructor(private readonly opts: WatcherOptions) {
    this.known = readKnown(opts.knownFile)
  }

  /** 写操作成功后更新已知状态（避免把自己的写入当成外部变更） */
  markSelfWrite(): void {
    const p = this.opts.getVaultPath()
    if (!p || !existsSync(p)) return
    try {
      const st = statSync(p)
      this.known = {
        vaultPath: p,
        hash: hashFile(p),
        mtimeMs: st.mtimeMs,
        size: st.size,
        savedAt: new Date().toISOString(),
      }
      writeKnown(this.opts.knownFile, this.known)
      this.pendingExternalChange = false
      this.localWritesSinceKnown = false
      this.emit()
    } catch {
      /* 库暂时读不到（写入中），下一轮再取 */
    }
  }

  /** 用户确认载入后调用：重建索引的同时刷新已知状态 */
  markReloaded(): void {
    this.markSelfWrite()
  }

  getState(): SyncState {
    const p = this.opts.getVaultPath()
    return {
      watching: Boolean(p) && this.timer !== null,
      pendingExternalChange: this.pendingExternalChange,
      conflicts: this.conflicts,
      localWritesSinceKnown: this.localWritesSinceKnown,
      hasVault: Boolean(p),
    }
  }

  start(): void {
    if (this.timer) return
    // 首次启动：没有记录就先把当前状态记下来（否则第一次轮询必然误报）
    if (!this.known) this.markSelfWrite()
    this.poll(true)
    this.timer = setInterval(() => this.poll(false), this.opts.intervalMs ?? 2000)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** 执行一轮检测（公开以便单测直接驱动，不必等定时器） */
  poll(forceScan = false): void {
    const p = this.opts.getVaultPath()
    if (!p) return

    // 冲突副本扫描（readdir + 少量 stat，成本很低，每轮都做）
    const conflicts = scanConflicts(p)
    const conflictsChanged =
      conflicts.length !== this.conflicts.length ||
      conflicts.some((c, i) => c.path !== this.conflicts[i]?.path)
    if (conflictsChanged) this.conflicts = conflicts

    if (!existsSync(p)) {
      if (forceScan || conflictsChanged) this.emit()
      return
    }

    try {
      const st = statSync(p)
      // 换了库（或记录属于别的库）→ 旧 known 一律作废
      if (this.known && this.known.vaultPath !== p) {
        this.known = null
        this.pendingExternalChange = false
      }
      if (!this.known) {
        this.known = {
          vaultPath: p,
          hash: hashFile(p),
          mtimeMs: st.mtimeMs,
          size: st.size,
          savedAt: new Date().toISOString(),
        }
        writeKnown(this.opts.knownFile, this.known)
      } else if (st.mtimeMs !== this.known.mtimeMs || st.size !== this.known.size) {
        // 快速路径命中：需要算哈希确认（同步工具 touch 或重写相同内容会造成假警报）
        const h = hashFile(p)
        if (h === this.known.hash) {
          this.known = { ...this.known, mtimeMs: st.mtimeMs, size: st.size }
          writeKnown(this.opts.knownFile, this.known)
        } else if (this.opts.isSelfWriting()) {
          // 写入进行中，大概率是自己造成的；等写完由 markSelfWrite 覆盖
        } else {
          if (!this.pendingExternalChange) this.localWritesSinceKnown = false
          this.pendingExternalChange = true
          this.localWritesSinceKnown = true
        }
      }
    } catch {
      /* stat 失败（文件被占用/正在替换）→ 下一轮再看 */
    }

    if (forceScan || conflictsChanged || this.pendingExternalChange) this.emit()
  }

  private emit(): void {
    const s = this.getState()
    const key = JSON.stringify({
      p: s.pendingExternalChange,
      w: s.watching,
      c: s.conflicts.map((c) => c.path),
    })
    if (key === this.lastPayload) return
    this.lastPayload = key
    this.opts.onState(s)
  }
}

/** 合并报告里的一条动作（来自 CLI 输出） */
export interface MergeAction {
  action: '添加' | '更新' | '删除' | '移动' | '其它'
  /** 已剥掉本地化根组名的路径（仅用于展示） */
  path: string
  raw: string
}

/**
 * 解析 `merge` / `merge -d` 的输出。
 *
 * 实测（2.8.0）动作行形如：
 *   `\t已添加: '/密码'/'only-in-copy' [{uuid}]`
 * 末句 dry-run 恒为「合并操作未修改数据库。」，真合并为「成功将 X 合并入 Y。」
 * ——所以**判断"有无改动"要看动作行**，不能看末句。
 */
export function parseMergeOutput(stdout: string, rootName?: string): MergeAction[] {
  const out: MergeAction[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*已(添加|更新|删除|移动|重命名)\s*[:：]\s*(.+?)\s*$/.exec(line)
    if (!m) continue
    const raw = m[2]
    const quoted = raw.match(/'([^']+)'/g)
    let path = raw
    if (quoted && quoted.length > 0) {
      // 实测每段都带前导斜杠（'/密码'/'only-in-copy'），必须剥掉再比根组名
      const parts = quoted.map((q) => q.slice(1, -1).replace(/^\/+/, ''))
      if (rootName && parts[0] === rootName) parts.shift()
      path = parts.join('/')
    }
    const action = (m[1] === '重命名' ? '移动' : m[1]) as MergeAction['action']
    out.push({ action, path, raw })
  }
  return out
}

/** 合并后把副本改名归档，避免同步工具把它当新文件再传一轮（§4.3.2） */
export function archiveConflictCopy(copyPath: string): string {
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-')
  const ext = extname(copyPath)
  const target = join(dirname(copyPath), `${basename(copyPath, ext)}.merged-${ts}${ext}`)
  renameSync(copyPath, target)
  return target
}
