import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BackupCheckState, BackupEntry } from '../../shared/types'
import { t } from '../i18n'

export interface BackupRef {
  id: string
  path: string
  at: string
}

export type BackupReason = BackupEntry['reason']

/** 备份 id 只允许安全字符，恢复时用它拼路径（防目录穿越） */
export const BACKUP_ID_RE = /^[A-Za-z0-9._-]+$/

function stampId(prefix: string): string {
  const now = new Date()
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-')
  return `${prefix}-${stamp}-${Math.random().toString(36).slice(2, 6)}`
}

function reasonOf(name: string): BackupReason {
  if (name.startsWith('manual-')) return 'manual'
  if (name.startsWith('pre-restore-')) return 'pre-restore'
  if (name.startsWith('before-merge-')) return 'before-merge'
  return 'auto'
}

/**
 * 列出备份，按时间倒序。
 * 只读目录，不接触库文件内容（不需要解密）。
 */
export function listBackups(backupDir: string): BackupEntry[] {
  if (!existsSync(backupDir)) return []
  return readdirSync(backupDir)
    .filter((f) => f.endsWith('.kdbx'))
    .map((f) => {
      const full = join(backupDir, f)
      let size = 0
      let mtime = 0
      try {
        const st = statSync(full)
        size = st.size
        mtime = st.mtimeMs
      } catch {
        /* 读不到就跳过大小/时间 */
      }
      const id = f.replace(/\.kdbx$/, '')
      return { id, at: new Date(mtime).toISOString(), size, reason: reasonOf(f) }
    })
    .filter((b) => b.size > 0)
    .sort((a, b) => b.at.localeCompare(a.at))
}

/** 手动备份：不参与自动轮转清理（§4.3.5） */
export function backupNow(dbPath: string, backupDir: string): BackupRef {
  if (!existsSync(dbPath)) throw new Error(t('backupMsg.noVault'))
  mkdirSync(backupDir, { recursive: true })
  const id = stampId('manual')
  const target = join(backupDir, `${id}.kdbx`)
  copyFileSync(dbPath, target)
  return { id, path: target, at: new Date().toISOString() }
}

/** 合并前的备份（§4.3.4 第 1 步）：失败就必须中止合并 */
export function backupBeforeMerge(dbPath: string, backupDir: string): BackupRef {
  if (!existsSync(dbPath)) throw new Error(t('backupMsg.noVault'))
  mkdirSync(backupDir, { recursive: true })
  const id = stampId('before-merge')
  const target = join(backupDir, `${id}.kdbx`)
  copyFileSync(dbPath, target)
  return { id, path: target, at: new Date().toISOString() }
}

/** 恢复前把"当前状态"另存一份，避免恢复本身成为不可逆操作 */
export function backupBeforeRestore(dbPath: string, backupDir: string): BackupRef {
  if (!existsSync(dbPath)) throw new Error(t('backupMsg.noVault'))
  mkdirSync(backupDir, { recursive: true })
  const id = stampId('pre-restore')
  const target = join(backupDir, `${id}.kdbx`)
  copyFileSync(dbPath, target)
  return { id, path: target, at: new Date().toISOString() }
}

/**
 * 写前备份（§4.3.5「承重墙」）。
 * 目录与库同盘的场景下这只能防"手滑写坏"，防不了整盘故障——异地镜像见 P2/G5。
 */
export function backupBeforeWrite(dbPath: string, backupDir: string, keep = 20): BackupRef {
  if (!existsSync(dbPath)) throw new Error(t('backupMsg.noVault'))
  mkdirSync(backupDir, { recursive: true })

  const now = new Date()
  const id = stampId('auto')
  const target = join(backupDir, `${id}.kdbx`)
  copyFileSync(dbPath, target)

  // 只保留最近 keep 份
  try {
    const files = readdirSync(backupDir)
      .filter((f) => f.startsWith('auto-') && f.endsWith('.kdbx'))
      .map((f) => ({ f, t: statSync(join(backupDir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    for (const old of files.slice(keep)) {
      try {
        unlinkSync(join(backupDir, old.f))
      } catch {
        /* 删不掉不影响本次写入 */
      }
    }
  } catch {
    /* 清理失败忽略 */
  }

  return { id, path: target, at: now.toISOString() }
}

/**
 * 从备份恢复。
 *
 * 顺序是硬要求：**先验证备份可读，再覆盖**。反过来的话，一个损坏的备份会把好库顶掉，
 * "恢复"就成了数据丢失的原因。覆盖前还会另存当前库（pre-restore），让恢复本身可回退。
 *
 * `verify` 由调用方注入（用 CLI 试读一次），这样本函数不依赖 CLI，可直接单测。
 */
export async function restoreFromBackup(
  dbPath: string,
  backupDir: string,
  backupPath: string,
  verify: (path: string) => Promise<boolean>,
): Promise<{ preRestoreId: string }> {
  if (!existsSync(backupPath)) throw new Error(t('backupMsg.fileMissingSrc'))
  if (!existsSync(dbPath)) throw new Error(t('backupMsg.currentMissing'))

  const readable = await verify(backupPath)
  if (!readable) throw new Error('BACKUP_UNREADABLE')

  const pre = backupBeforeRestore(dbPath, backupDir)
  copyFileSync(backupPath, dbPath)
  return { preRestoreId: pre.id }
}


/** 抽检间隔：7 天（§8.6 加固 3） */
export const BACKUP_CHECK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000

/** 抽检状态文件（userData/backup-check.json），与用户配置分开存 */
export function readCheckState(file: string): BackupCheckState | null {
  try {
    if (!existsSync(file)) return null
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<BackupCheckState>
    if (!raw || typeof raw.at !== 'string' || typeof raw.ok !== 'boolean') return null
    return { at: raw.at, ok: raw.ok, backupId: raw.backupId, error: raw.error }
  } catch {
    return null // 状态文件坏了就当没检查过，重新查一次即可
  }
}

export function writeCheckState(file: string, state: BackupCheckState): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(state, null, 2), 'utf8')
  } catch {
    /* 写不了状态不影响抽检本身，只是下次会再查一遍 */
  }
}

/** 是否该做抽检：没记录 / 记录时间不可解析 / 距上次超过 interval */
export function isCheckDue(
  last: BackupCheckState | null,
  now: number,
  intervalMs: number = BACKUP_CHECK_INTERVAL_MS,
): boolean {
  if (!last) return true
  const lastAt = Date.parse(last.at)
  if (Number.isNaN(lastAt)) return true
  return now - lastAt >= intervalMs
}

/**
 * 挑一个备份来验。
 * 优先 `auto`（数量最多、也是真正回滚时会用到的那类）；
 * 尽量避开上次检查过的那个，让抽样覆盖面更大。
 */
export function pickBackupToCheck(entries: BackupEntry[], lastId?: string, sinceMs = 0): BackupEntry | null {
  // 改主密码之前生成的备份仍用**旧密码**加密，拿当前会话密钥去验必然失败。
  // 把它们排除出抽样池，否则每次解锁都会误报「备份可能已损坏」——那种红条只会教用户忽略告警。
  const usable = sinceMs > 0 ? entries.filter((b) => Date.parse(b.at) >= sinceMs) : entries
  if (usable.length === 0) return null
  const autos = usable.filter((b) => b.reason === 'auto')
  const pool = autos.length > 0 ? autos : usable
  const candidates = pool.length > 1 ? pool.filter((b) => b.id !== lastId) : pool
  const list = candidates.length > 0 ? candidates : pool
  return list[Math.floor(Math.random() * list.length)] ?? null
}

/**
 * 执行一次抽检（到期待检时）。
 *
 * 返回 `null` 表示"没查"（未到期或没有备份），调用方据此决定是否展示结果。
 * 检查只读文件、不改任何备份；失败时把状态写下来，让下次启动继续提示。
 */
export async function checkOneBackup(opts: {
  backupDir: string
  stateFile: string
  verify: (path: string) => Promise<boolean>
  /** 忽略 7 天间隔（用户手动点「立即检查」时用） */
  force?: boolean
  /**
   * 只抽这个时间点之后生成的备份（ms）。传"上次改主密码的时间"：
   * 更早的备份用旧密码加密，验不过不代表损坏。
   */
  sinceMs?: number
  now?: number
}): Promise<BackupCheckState | null> {
  const now = opts.now ?? Date.now()
  const last = readCheckState(opts.stateFile)
  if (!opts.force && !isCheckDue(last, now)) return null

  const entries = listBackups(opts.backupDir)
  const target = pickBackupToCheck(entries, last?.backupId, opts.sinceMs ?? 0)
  if (!target) return null // 没有备份，或改过密码后还没产生新备份 —— 都不算失败

  let ok = false
  let error: string | undefined
  try {
    ok = await opts.verify(join(opts.backupDir, `${target.id}.kdbx`))
    if (!ok) error = t('backupMsg.checkUnreadable')
  } catch (err) {
    error = err instanceof Error ? err.message : t('backupMsg.checkFailed')
  }

  const state: BackupCheckState = {
    at: new Date(now).toISOString(),
    ok,
    backupId: target.id,
    ...(error ? { error } : {}),
  }
  writeCheckState(opts.stateFile, state)
  return state
}

/** 用于写闸门的轻量指纹：只 stat，不读内容 */
export function fingerprint(dbPath: string): { mtimeMs: number; size: number } | null {
  try {
    const s = statSync(dbPath)
    return { mtimeMs: s.mtimeMs, size: s.size }
  } catch {
    return null
  }
}
