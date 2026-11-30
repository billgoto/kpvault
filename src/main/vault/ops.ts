import { runCli } from '../cli/runner'
import { errorMessage, mapCliError, type CliErrorCode } from '../cli/errors'
import { VaultError } from './index'
import { t } from '../i18n'

import type { EntryDetail, EntryPatch, EntrySummary, NewEntry } from '../../shared/types'

/**
 * "分组已存在"的判定。实测中文措辞是「群组 X 已经存在！」（不是「已存在」），
 * 只写 `已存在` 会漏判 —— 曾导致重命名分组的冲突检测失效、退化成静默合并。
 */
const GROUP_EXISTS_RE = /exists|已存在|已经存在/i

function fail(r: { code: number; stderr: string; timedOut: boolean }, fileExists = true): never {
  throw new VaultError(mapCliError({ code: r.code, stderr: r.stderr, timedOut: r.timedOut, fileExists }))
}

/**
 * 解析 `show -s` 的输出。
 * 实测（2.8.0）字段标签是英文：Title / UserName / Password / URL / Notes / TOTP。
 * 未识别的行一律并入 notes（notes 可能多行）。
 */
export function parseShowOutput(text: string): Omit<EntryDetail, 'path'> {
  const out: Omit<EntryDetail, 'path'> = { title: '', username: '', url: '', notes: '' }
  let field: keyof typeof out | null = null

  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z ]{3,12}):\s?(.*)$/.exec(line)
    if (m) {
      const label = m[1].toLowerCase()
      const value = m[2]
      if (label === 'title') {
        out.title = value
        field = 'title'
      } else if (label === 'username' || label === 'user') {
        out.username = value
        field = 'username'
      } else if (label === 'password') {
        out.password = value
        field = 'password'
      } else if (label === 'url') {
        out.url = value
        field = 'url'
      } else if (label === 'notes') {
        out.notes = value
        field = 'notes'
      } else if (label === 'totp') {
        out.totp = value
        field = 'totp'
      } else if (label === 'uuid' || label === 'attachment' || label === 'attachments') {
        // Uuid 等内部字段不展示，也不要并进 notes
        field = null
      } else {
        // 其它自定义属性，归到 notes 后面，避免丢信息
        out.notes = out.notes ? `${out.notes}\n${m[1]}: ${value}` : `${m[1]}: ${value}`
        field = 'notes'
      }
      continue
    }
    if (field && line.trim() !== '') {
      const cur = out[field] ?? ''
      out[field] = cur ? `${cur}\n${line}` : line
    }
  }
  return out
}

/** 取单条详情；密码只在 withPassword 时返回（默认列表/详情都不带密码） */
export async function showEntry(
  cliPath: string,
  dbPath: string,
  secret: Buffer,
  entryPath: string,
  opts: { withPassword?: boolean } = {},
): Promise<EntryDetail> {
  const args = ['show', ...(opts.withPassword ? ['-s'] : []), dbPath, entryPath]
  const r = await runCli(cliPath, args, { stdin: [secret], timeoutMs: 20_000 })
  if (r.code !== 0) fail(r)

  const parsed = parseShowOutput(r.stdout)
  if (!opts.withPassword) delete parsed.password
  return { path: entryPath, ...parsed }
}

/**
 * 只取密码，用 `-a password` 让 CLI 只输出值本身，省掉解析。
 * 用于"复制密码"这种高频且不希望在内存里多留一份结构的场景。
 */
export async function readPassword(cliPath: string, dbPath: string, secret: Buffer, entryPath: string): Promise<string> {
  const r = await runCli(cliPath, ['show', '-s', '-a', 'password', dbPath, entryPath], { stdin: [secret], timeoutMs: 20_000 })
  if (r.code !== 0) fail(r)
  return r.stdout.replace(/\r?\n$/, '')
}

/**
 * 改主密码：`db-edit -p`。
 *
 * 实测（A-19）：stdin 是**旧密码 → 新密码 → 新密码**三行。个别版本不二次确认，
 * 所以失败后再退一套两行的序列 —— 多试一次的代价只是多一次解密，比"用户按手册输 3 行却卡死"好。
 *
 * 两个必须守住的点：
 * 1. **每次尝试用全新的 Buffer**：runner 写完会零化自己那份，复用同一份会让第二次变成空密码；
 * 2. 旧密码错时**不要**再试两行序列：错就是错，重试只会多一次 KDF 等待，还可能把频次限速喂满。
 *    判定用与语言无关的退出码 + `INVALID_PASSWORD` 词表（`fail()` 会把它翻成用户能看懂的文案）。
 */
export async function changeMasterPassword(
  cliPath: string,
  dbPath: string,
  oldPassword: string,
  newPassword: string,
): Promise<void> {
  const attempts: string[][] = [
    [oldPassword, newPassword, newPassword],
    [oldPassword, newPassword],
  ]

  for (const lines of attempts) {
    const r = await runCli(cliPath, ['db-edit', '-p', dbPath], {
      stdin: lines.map((s) => Buffer.from(s, 'utf8')),
      timeoutMs: 120_000, // 整库重加密：库大或 KDF 轮数高时明显慢于普通写操作
    })
    if (r.code === 0) return

    const code = mapCliError({ code: r.code, stderr: r.stderr, timedOut: r.timedOut })
    // 旧密码错 / 超时 / 文件不可读：换输入行数解决不了，直接抛
    if (code === 'INVALID_PASSWORD' || code === 'CLI_TIMEOUT' || code === 'DB_CORRUPT' || code === 'VAULT_NOT_FOUND') {
      fail(r)
    }
  }

  // 两次都不成功，且都不是上面那几种可识别的错误：多半是这个版本的 CLI 不认识 db-edit
  throw new VaultError('UNKNOWN_CLI_ERROR', t('opsMsg.changePasswordFailed'))
}

/**
 * 逐级创建分组。
 *
 * 两条实测约束（A-1b）：
 * 1. `add` 不会自动建分组；
 * 2. `mkdir` **不能一次建多级** —— `mkdir A/B/C` 在 `A/B` 不存在时报「未找到群组 A/B」。
 *    所以必须从顶层往下逐段创建。
 *
 * `known` 传索引里已存在的分组集合，命中即跳过——否则每次写入都要多跑 N 次
 * `mkdir`，而每次都是一个独立的解密进程（约 1 秒），代价过高。
 */
async function ensureGroup(
  cliPath: string,
  dbPath: string,
  secret: Buffer,
  group: string,
  known?: Set<string>,
): Promise<void> {
  if (!group) return
  const parts = group.split('/').filter(Boolean)
  let acc = ''
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part
    if (known?.has(acc)) continue
    const r = await runCli(cliPath, ['mkdir', dbPath, acc], { stdin: [secret], timeoutMs: 20_000 })
    // 已存在视为成功（幂等）；其它错误留给后续操作暴露
    if (r.code !== 0 && GROUP_EXISTS_RE.test(r.stderr) === false) {
      /* 忽略 */
    }
    known?.add(acc)
  }
}

/** 条目名长度上限：CSV 导入与浏览器保存共用（长标题会让侧栏与路径都难读） */
export const TITLE_MAX = 60
/** 标题清洗：去掉路径分隔符与控制字符（`/` 在 KeePass 里是层级分隔，必须换成空格） */
export function sanitizeTitle(raw: string | undefined): string {
  const t = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\\/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > TITLE_MAX ? t.slice(0, TITLE_MAX).trim() : t
}

/**
 * 在 `taken`（已有的**相对路径**集合）里为 `base` 找一个不冲突的条目名。
 *
 * 为什么必须有：`add` 对已存在的路径**直接失败**，而同一个站点存第二个账号时
 * 页面标题必然一模一样（同一个登录页），于是 `浏览器/<标题>` 撞车 ——
 * 浏览器扩展侧只看到「本地处理失败」。CSV 导入也共用这套后缀规则（` (2)`、` (3)`…）。
 */
export function uniqueTitle(taken: Set<string>, group: string, base: string): string {
  const pathOf = (t: string): string => (group ? `${group}/${t}` : t)
  if (!taken.has(pathOf(base))) return base
  for (let n = 2; n < 10_000; n += 1) {
    const suffix = ` (${n})`
    const room = TITLE_MAX - suffix.length
    const cand = `${base.length > room ? base.slice(0, room).trim() : base}${suffix}`
    if (!taken.has(pathOf(cand))) return cand
  }
  return `${base.slice(0, 20).trim()} ${Date.now()}`
}

export async function addEntry(
  cliPath: string,
  dbPath: string,
  secret: Buffer,
  entry: NewEntry,
  known?: Set<string>,
): Promise<string> {
  const title = entry.title.trim()
  if (!title) throw new VaultError('UNKNOWN_CLI_ERROR', t('opsMsg.titleEmpty'))
  if (title.includes('/')) throw new VaultError('UNKNOWN_CLI_ERROR', t('opsMsg.titleSlash'))

  await ensureGroup(cliPath, dbPath, secret, entry.group, known)

  const entryPath = entry.group ? `${entry.group}/${title}` : title
  const args = ['add', '-u', entry.username ?? '', '--url', entry.url ?? '', '--notes', entry.notes ?? '']

  /**
   * 空密码**不能**用 `--no-password`：实测 2.8.0 加了它之后仍然从 stdin 读一行"条目密码"，
   * 结果把主密码那一行吃掉，真正解锁时读到 EOF → 报「输入的凭据无效」。
   * 改成始终 `-p` 并多写一行（空密码就写空行），实测能建出 Password 为空的条目，
   * `show -a password` 也返回空串。
   */
  args.push('-p')
  args.push(dbPath, entryPath)

  const stdin: Buffer[] = [secret, Buffer.from(entry.password, 'utf8')]

  const r = await runCli(cliPath, args, { stdin, timeoutMs: 30_000 })
  if (r.code !== 0) fail(r)
  return entryPath
}

/**
 * 修改条目。
 * `edit` 的 -p 要两次输入（主密码 + 新密码，实测 A-2）；不给 -p 则不动密码。
 * 未提供的字段不传参，CLI 会保留原值。
 */
export async function editEntry(
  cliPath: string,
  dbPath: string,
  secret: Buffer,
  entryPath: string,
  patch: EntryPatch,
): Promise<void> {
  const args = ['edit']
  if (patch.title !== undefined) args.push('-t', patch.title)
  if (patch.username !== undefined) args.push('-u', patch.username)
  if (patch.url !== undefined) args.push('--url', patch.url)
  if (patch.notes !== undefined) args.push('--notes', patch.notes)

  const stdin: Buffer[] = [secret]
  if (patch.password !== undefined) {
    args.push('-p')
    stdin.push(Buffer.from(patch.password, 'utf8'))
  }
  args.push(dbPath, entryPath)

  const r = await runCli(cliPath, args, { stdin, timeoutMs: 30_000 })
  if (r.code !== 0) fail(r)
}

/**
 * 删除条目：实测 rm 无需 y 确认（A-3），只写主密码一行。
 *
 * 注意：库**启用回收站**时这条命令只是把条目移进「回收站/原路径」。
 * v1.32 起 UI 不再提供回收站，彻底删除由 ipc 层的 `vaultRemove` 再删一次完成
 * （它从重建后的索引里找出副本路径，不猜回收站组名）。
 */
export async function removeEntry(cliPath: string, dbPath: string, secret: Buffer, entryPath: string): Promise<void> {
  const r = await runCli(cliPath, ['rm', dbPath, entryPath], { stdin: [secret], timeoutMs: 30_000 })
  if (r.code !== 0) fail(r)
}


/**
 * 规范化分组路径：去空白、去重复斜杠、去首尾斜杠。
 * 拒绝 `.` / `..` —— 组树里没有这两个语义，放过它们只会让 `mv` 定位失败。
 */
export function normalizeGroup(raw: string): string {
  const parts = raw
    .split('/')
    .map((x) => x.trim())
    .filter((x) => x.length > 0)
  if (parts.some((x) => x === '.' || x === '..')) {
    throw new VaultError('INVALID_ARGUMENT', t('opsMsg.groupDot'))
  }
  return parts.join('/')
}

/** 取路径末段（条目名） */
function leafOf(entryPath: string): string {
  const parts = entryPath.split('/').filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

/** 新建分组；已存在视为成功（幂等，便于前端不区分状态直接调） */
export async function createGroup(
  cliPath: string,
  dbPath: string,
  secret: Buffer,
  groupPath: string,
  known?: Set<string>,
): Promise<string> {
  const g = normalizeGroup(groupPath)
  if (!g) throw new VaultError('INVALID_ARGUMENT', t('opsMsg.groupEmpty'))

  // 父级可能还不存在，逐级创建；每一级的"已存在"都视为成功
  await ensureGroup(cliPath, dbPath, secret, g, known)
  return g
}

/**
 * 删除分组。实测（A-20b）`rmdir` 允许删非空组，整组连同条目一起被移走 ——
 * 库启用回收站时会整组落进「回收站/原组路径」，v1.32 起由 ipc 层的
 * `vaultRemoveGroup` 再 rmdir 一次，做到真正删除。
 */
export async function removeGroup(cliPath: string, dbPath: string, secret: Buffer, groupPath: string): Promise<void> {
  const g = normalizeGroup(groupPath)
  if (!g) throw new VaultError('INVALID_ARGUMENT', t('opsMsg.noRootDelete'))

  const r = await runCli(cliPath, ['rmdir', dbPath, g], { stdin: [secret], timeoutMs: 30_000 })
  if (r.code !== 0) fail(r)
}

/**
 * 移动条目到目标分组（条目名保持不变）。
 * 实测：目标为根组时，第三参数传**空字符串**可成功（传 `/` 会被当成本地路径）；
 * 目标组不存在时先 mkdir —— `mv` 不会自动建组。
 * 返回移动后的新路径。
 */
export async function moveEntry(
  cliPath: string,
  dbPath: string,
  secret: Buffer,
  entryPath: string,
  targetGroup: string,
  known?: Set<string>,
): Promise<string> {
  const g = normalizeGroup(targetGroup)
  const leaf = leafOf(entryPath)
  if (!leaf) throw new VaultError('INVALID_ARGUMENT', t('opsMsg.entryPathEmpty'))

  if (g) await ensureGroup(cliPath, dbPath, secret, g, known)

  const r = await runCli(cliPath, ['mv', dbPath, entryPath, g], { stdin: [secret], timeoutMs: 30_000 })
  if (r.code !== 0) fail(r)
  return g ? `${g}/${leaf}` : leaf
}

/** 搜索上限：超过就提示用户缩小关键词（§5.8） */
export const SEARCH_LIMIT = 200

/**
 * 走 CLI `search`（会解密一次）。用于搜备注——索引刻意不存 notes。
 *
 * 实测（2.8.0）输出为每行一个 `/<组>/<标题>`（**带前导斜杠、不含本地化根组名**），
 * 无结果时输出英文 `No results for that search term.` 且退出码仍是 0。
 */
export async function searchEntries(
  cliPath: string,
  dbPath: string,
  secret: Buffer,
  term: string,
): Promise<string[]> {
  const q = term.trim()
  if (!q) throw new VaultError('INVALID_ARGUMENT', t('opsMsg.searchEmpty'))
  if (q.length > 128) throw new VaultError('INVALID_ARGUMENT', t('opsMsg.searchTooLong'))

  const r = await runCli(cliPath, ['search', dbPath, q], { stdin: [secret], timeoutMs: 30_000 })
  // 实测：无结果时退出码是 1，stderr 为 "No results for that search term."
  // —— 这是"零命中"而不是错误，不能抛出去让 UI 弹红字
  if (r.code !== 0 && !/no results|无结果|没有找到/i.test(`${r.stdout}${r.stderr}`)) fail(r)

  return r.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('/'))
    .map((l) => l.replace(/^\/+/, ''))
    .filter(Boolean)
    .slice(0, SEARCH_LIMIT)
}


export interface RenameGroupResult {
  from: string
  to: string
  moved: number
  /** 目标组里**没有条目**的子组路径（含未搬入条目的中间层）—— 供界面记住空组，否则它们不可见 */
  emptyGroups: string[]
}

/**
 * 重命名分组。
 *
 * CLI **没有 rename 命令**，`mv` 也只接受条目（实测：`mv <db> Old New` 报
 * "找不到路径为 Old 的条目"）。所以只能：
 *   1. 逐级建好新组
 *   2. 把旧组（含子组）里的条目逐条 `mv` 过去
 *   3. 删掉旧组
 *
 * 代价：**每条目一次独立解密**（约 0.9s）。20 个条目的分组要 ~20 秒，
 * 因此调用方必须通过 `onProgress` 把进度暴露到 UI，否则用户会以为卡死。
 *
 * 目标已存在时直接拒绝，不做"合并两个分组"——静默合并的破坏性太大。
 */
export async function renameGroup(
  cliPath: string,
  dbPath: string,
  secret: Buffer,
  fromRaw: string,
  toRaw: string,
  entries: EntrySummary[],
  known?: Set<string>,
  onProgress?: (done: number, total: number, current: string) => void,
): Promise<RenameGroupResult> {
  const from = normalizeGroup(fromRaw)
  const to = normalizeGroup(toRaw)

  if (!from) throw new VaultError('INVALID_ARGUMENT', t('opsMsg.noRootRename'))
  if (!to) throw new VaultError('INVALID_ARGUMENT', t('opsMsg.newGroupEmpty'))
  if (from === to) return { from, to, moved: 0, emptyGroups: [] }
  if (to.startsWith(`${from}/`)) {
    throw new VaultError('INVALID_ARGUMENT', t('opsMsg.intoOwnChild'))
  }
  // 冲突判断不能只靠外部传入的 known：直接用 entries 推导已存在的分组（含各级前缀），
  // 否则调用方漏传时会退化成"mkdir 幂等成功 → 静默合并两个分组"，破坏性太大。
  const existing = new Set<string>(known ?? [])
  for (const e of entries) {
    let acc = ''
    for (const part of e.group.split('/').filter(Boolean)) {
      acc = acc ? `${acc}/${part}` : part
      existing.add(acc)
    }
  }
  if (existing.has(to)) {
    throw new VaultError('INVALID_ARGUMENT', t('opsMsg.groupExists', { group: to }))
  }

  // 先建父级（不含目标本身）
  const parent = to.includes('/') ? to.slice(0, to.lastIndexOf('/')) : ''
  if (parent) await ensureGroup(cliPath, dbPath, secret, parent, existing)

  // 用 mkdir 的返回结果判断目标是否真的存在：
  // 索引里**看不到空分组**（export 不输出空组），所以 entries 推导不出这种冲突。
  // 这一步同时承担"建组"职责：成功 = 原本不存在，报"已存在" = 冲突。
  const mk = await runCli(cliPath, ['mkdir', dbPath, to], { stdin: [secret], timeoutMs: 20_000 })
  if (mk.code !== 0) {
    if (GROUP_EXISTS_RE.test(mk.stderr)) {
      throw new VaultError('INVALID_ARGUMENT', t('opsMsg.groupExists', { group: to }))
    }
    fail(mk)
  }
  existing.add(to)

  const affected = entries.filter((e) => e.group === from || e.group.startsWith(`${from}/`))
  const total = affected.length
  let done = 0

  for (const e of affected) {
    const rel = e.group === from ? '' : e.group.slice(from.length + 1)
    const targetGroup = rel ? `${to}/${rel}` : to
    if (rel) await ensureGroup(cliPath, dbPath, secret, targetGroup, existing)

    const r = await runCli(cliPath, ['mv', dbPath, e.path, targetGroup], { stdin: [secret], timeoutMs: 30_000 })
    if (r.code !== 0) fail(r)

    done += 1
    onProgress?.(done, total, e.path)
  }

  // 此时旧组应为空；`rmdir` 对空组成功，若仍有残留会整组进回收站（不会报错）
  const del = await runCli(cliPath, ['rmdir', dbPath, from], { stdin: [secret], timeoutMs: 30_000 })
  if (del.code !== 0) fail(del)

  // 目标组若一条条目都没搬进去（旧组本来就是空的），它现在是个空组 —— 索引里看不到，
  // 必须交给调用方登记，否则界面上"改名成功了但哪都没有这个组"。
  return { from, to, moved: total, emptyGroups: total === 0 ? [to] : [] }
}

export { errorMessage }
export type { CliErrorCode }
