<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { toPlain } from './api/plain'
import { usePending } from './composables/usePending'
import type {
  AppSettings, BackupCheckState, BackupEntry, BrowserBridgeState, CliStatus, ConflictCopy, EntryDetail,
  EntrySummary, MergeReport, NewEntry, ProgressEvent, SettingsPatch, SyncState, UpdateState, VaultTarget,
} from '../../shared/types'

const cli = ref<CliStatus>({ ok: false, reason: '正在探测…' })
const target = ref<VaultTarget>({ path: null, exists: false })
const entries = ref<EntrySummary[]>([])
const unlocked = ref(false)

const password = ref('')
const confirmPassword = ref('')
const error = ref('')
const pickError = ref('')
const kdfWarning = ref('')
const toast = ref('')

/**
 * 统一的耗时反馈（§10.5.6 的固定规则）：
 * - `active` 立即为 true → 按钮立刻禁用，防重复提交
 * - `visible` 延迟 150ms 且最短停留 300ms → 快操作不闪屏，慢操作一定能看见
 *
 * 本应用每次 CLI 调用就是一次 KDF 解密（实测 100ms / 900ms 两档），
 * 所以凡是走 CLI 的地方一律包 `runAction`。
 */
const pending = usePending()
// 注意：usePending 返回普通对象，其内部 ref 在模板里**不会自动解包**，
// 必须在这里取成顶层变量（否则 v-if="pending.visible" 恒为真，遮罩常驻）。
const busy = pending.active
const showPending = pending.visible
const pendingLabel = pending.label

type ActionKey =
  | 'detect'
  | 'pickCli'
  | 'create'
  | 'unlock'
  | 'load'
  | 'save'
  | 'delete'
  | 'reveal'
  | 'copy'
  | 'group'
  | 'search'
  | 'purge'
  | 'backup'
  | 'restore'
  | 'check'
  | 'reload'
  | 'merge'
  | 'update'
const action = ref<ActionKey | null>(null)
/** 正在载入的条目路径 —— 用于在列表项上显示小转圈 */
const loadingPath = ref('')

async function runAction<T>(key: ActionKey, label: string, task: () => Promise<T>): Promise<T> {
  action.value = key
  try {
    return await pending.run(label, task)
  } finally {
    progress.value = null
    if (action.value === key) action.value = null
  }
}

/** 非空时表示正在"新建库"，值为已选好的文件路径 */
const createPath = ref('')

// ---- 条目视图状态 ----
type Mode = 'view' | 'new' | 'edit'
const mode = ref<Mode>('view')
const selected = ref<EntrySummary | null>(null)
const detail = ref<EntryDetail | null>(null)
const plainPassword = ref('')
const showPassword = ref(false)
const confirmDelete = ref(false)
const form = ref<NewEntry>({ group: '', title: '', username: '', password: '', url: '', notes: '' })

// ---- 搜索 / 分组 / 回收站 ----
const query = ref('')
const searchInput = ref<HTMLInputElement | null>(null)
/** 备注搜索的命中路径；null 表示未做备注搜索 */
const notesHits = ref<string[] | null>(null)
const notesTruncated = ref(false)
const recycleOpen = ref(false)
/** 删除分组前的二次确认 */
const confirmGroup = ref<{ group: string; count: number } | null>(null)
/** 回收站里彻底删除的确认 */
const confirmPurge = ref('')

type PromptMode = 'createGroup' | 'moveEntry' | 'renameGroup'
const prompt = ref<{
  mode: PromptMode
  value: string
  entryPath?: string
  fromGroup?: string
  title: string
  hint: string
} | null>(null)

// ---- 备份面板 ----
const backupOpen = ref(false)
const backups = ref<BackupEntry[]>([])
const backupDir = ref('')
const backupError = ref('')
const confirmRestore = ref('')
/** 备份抽检发现的问题；非空时在详情区顶部常驻警告 */
const backupAlarm = ref<BackupCheckState | null>(null)

// ---- 设置 ----
const settingsOpen = ref(false)
const settings = ref<AppSettings | null>(null)
const browser = ref<BrowserBridgeState | null>(null)
const updateBaseUrlDraft = ref('')

// ---- 更新（L1） ----
const update = ref<UpdateState>({ enabled: false, currentVersion: '', status: 'disabled' })
const updateOpen = ref(false)

// ---- 同步：外部变更 / 冲突副本 ----
const sync = ref<SyncState>({
  watching: false,
  pendingExternalChange: false,
  conflicts: [],
  localWritesSinceKnown: false,
  hasVault: false,
})
const conflictOpen = ref(false)
const confirmMerge = ref('')
const mergeError = ref('')
const mergeReport = ref<MergeReport | null>(null)

/** 长任务进度（重命名分组会逐条 mv，每条一次解密） */
const progress = ref<ProgressEvent | null>(null)

/** 遮罩里显示的文案：有进度就带上 x/N，让用户知道在动而不是卡死 */
const currentLabel = computed(() => {
  const p = progress.value
  if (p && p.total > 1) return `${p.label}（${p.done}/${p.total}）`
  return pendingLabel.value
})

let unsubscribe: (() => void) | null = null
let unsubscribeProgress: (() => void) | null = null
let unsubscribeSync: (() => void) | null = null
let unsubscribeUpdate: (() => void) | null = null
let unsubscribeEntries: (() => void) | null = null
let toastTimer: number | null = null
/** 条目读取的请求序号，防止快速点击时旧结果覆盖新结果 */
let selectToken = 0

/**
 * 回收站是一个普通分组，但组名随系统语言本地化（中文实测为「回收站」，A-21），
 * 所以只能按词表匹配首段，不能硬编码。
 */
const RECYCLE_RE = /^(回收站|recycle bin|trash|垃圾箱?)(\/|$)/i

const recycleEntries = computed(() => entries.value.filter((e) => RECYCLE_RE.test(e.group)))
const normalEntries = computed(() => entries.value.filter((e) => !RECYCLE_RE.test(e.group)))

/** 本地搜索：标题 / 用户名 / URL / 分组，0 次解密（notes 刻意不在索引里，见 §5.8） */
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  let base = normalEntries.value
  if (notesHits.value) {
    const hit = new Set(notesHits.value)
    base = base.filter((e) => hit.has(e.path))
  }
  if (!q) return base
  return base.filter(
    (e) =>
      e.title.toLowerCase().includes(q) ||
      (e.username ?? '').toLowerCase().includes(q) ||
      (e.url ?? '').toLowerCase().includes(q) ||
      e.group.toLowerCase().includes(q),
  )
})

const groups = computed(() => {
  const map = new Map<string, EntrySummary[]>()
  for (const e of filtered.value) {
    const key = e.group || '/'
    if (!map.has(key)) map.set(key, [])
    map.get(key)!.push(e)
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
})

const groupNames = computed(() => [...new Set(normalEntries.value.map((e) => e.group).filter(Boolean))].sort())

const strength = computed(() => {
  const n = password.value.length
  if (!n) return { text: '', level: 'none' as const }
  if (n < 8) return { text: '太短（建议 ≥ 12 位，或 4 个词的口令）', level: 'bad' as const }
  if (n < 12) return { text: '偏弱（建议 ≥ 12 位）', level: 'warn' as const }
  return { text: '长度可以', level: 'good' as const }
})

function flash(msg: string): void {
  toast.value = msg
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (toast.value = ''), 4000)
}

// ---------- CLI / 库 ----------

async function detect(): Promise<void> {
  pickError.value = ''
  try {
    await runAction('detect', '正在检测 keepassxc-cli…', async () => {
      cli.value = await window.api.cli.detect()
    })
  } catch (err) {
    pickError.value = err instanceof Error ? err.message : '检测失败'
  }
}

async function refreshTarget(): Promise<void> {
  target.value = await window.api.vault.target()
}

async function pickCliDirectory(): Promise<void> {
  pickError.value = ''
  try {
    await runAction('pickCli', '正在校验所选的目录…', async () => {
      const r = await window.api.cli.pickDirectory()
      if ('ok' in r && r.ok) cli.value = r
      else pickError.value = 'reason' in r ? String(r.reason) : '选择失败'
    })
  } catch (err) {
    pickError.value = err instanceof Error ? err.message : '选择失败'
  }
}

async function pickCliExe(): Promise<void> {
  pickError.value = ''
  try {
    await runAction('pickCli', '正在校验所选的文件…', async () => {
      const r = await window.api.cli.pickExe()
      if ('ok' in r && r.ok) cli.value = r
      else pickError.value = 'reason' in r ? String(r.reason) : '选择失败'
    })
  } catch (err) {
    pickError.value = err instanceof Error ? err.message : '选择失败'
  }
}

function openDownload(): void {
  void window.api.cli.openDownloadPage()
}

// ---------- 建库 / 打开 ----------

async function startCreate(): Promise<void> {
  error.value = ''
  try {
    const r = await window.api.vault.pickNewPath()
    if (!r.ok) {
      if (r.reason !== '已取消') error.value = r.reason
      return
    }
    createPath.value = r.path
    password.value = ''
    confirmPassword.value = ''
  } catch (err) {
    error.value = err instanceof Error ? err.message : '选择路径失败'
  }
}

async function doCreate(): Promise<void> {
  if (!createPath.value) return
  if (password.value.length < 8) {
    error.value = '主密码至少 8 位（建议 ≥ 12 位或 4 个词的口令）'
    return
  }
  if (password.value !== confirmPassword.value) {
    error.value = '两次输入不一致'
    return
  }

  error.value = ''
  kdfWarning.value = ''
  try {
    await runAction('create', '正在创建数据库（密钥派生约 1 秒）…', async () => {
      const r = await window.api.vault.create({ path: createPath.value, password: password.value })
      password.value = ''
      confirmPassword.value = ''
      if (!r.ok) {
        error.value = r.message ?? '建库失败'
        return
      }
      entries.value = r.entries ?? []
      unlocked.value = true
      createPath.value = ''
      await refreshTarget()
      if (r.kdf?.weak) {
        kdfWarning.value = `KDF 强度偏低（${r.kdf.raw}）：CLI 只能生成 AES-KDF。需要更强可用 KeePassXC GUI 打开此库，把 KDF 改为 Argon2id（64MB+）。`
      }
    })
  } catch (err) {
    error.value = err instanceof Error ? err.message : '建库失败'
  }
}

async function openExisting(): Promise<void> {
  error.value = ''
  try {
    const r = await window.api.vault.pickExisting()
    if (!r.ok) {
      if (r.reason !== '已取消') error.value = r.reason
      return
    }
    await refreshTarget()
    createPath.value = ''
    password.value = ''
  } catch (err) {
    error.value = err instanceof Error ? err.message : '打开失败'
  }
}

async function unlock(): Promise<void> {
  if (!password.value) return
  error.value = ''
  kdfWarning.value = ''
  try {
    await runAction('unlock', '正在解锁（解密 + 建立索引）…', async () => {
      const r = await window.api.vault.unlock(password.value)
      password.value = '' // 无论成败立刻清掉明文（§8.3）
      if (!r.ok) {
        error.value = r.message ?? '解锁失败'
        return
      }
      entries.value = r.entries ?? []
      unlocked.value = true
      backupAlarm.value = r.backupAlarm ?? null
      if (r.kdf?.weak) kdfWarning.value = `KDF 强度偏低：${r.kdf.raw}（建议在 KeePassXC GUI 里改为 Argon2id）`
    })
  } catch (err) {
    error.value = err instanceof Error ? err.message : '解锁失败'
  }
}

async function lock(): Promise<void> {
  await window.api.vault.lock()
}

/** 锁定时必须清空内存视图，不能只盖一层遮罩（§3.2 / D5） */
function clearLocalView(): void {
  entries.value = []
  password.value = ''
  confirmPassword.value = ''
  unlocked.value = false
  kdfWarning.value = ''
  backupAlarm.value = null
  error.value = ''
  loadingPath.value = ''
  resetEntryView()
}

function cancelCreate(): void {
  createPath.value = ''
  password.value = ''
  confirmPassword.value = ''
  error.value = ''
}

// ---------- 条目操作 ----------

function resetEntryView(): void {
  mode.value = 'view'
  selected.value = null
  detail.value = null
  plainPassword.value = ''
  showPassword.value = false
  confirmDelete.value = false
}

async function selectEntry(e: EntrySummary): Promise<void> {
  const token = ++selectToken
  selected.value = e
  mode.value = 'view'
  detail.value = null
  plainPassword.value = ''
  showPassword.value = false
  confirmDelete.value = false
  loadingPath.value = e.path
  try {
    await runAction('load', `正在读取「${e.title}」…`, async () => {
      const r = await window.api.vault.show(e.path, false)
      if (token !== selectToken) return // 用户已切到别的条目，丢弃这次结果
      if (r.ok && r.detail) detail.value = r.detail
      else error.value = r.message ?? '读取失败'
    })
  } catch (err) {
    if (token === selectToken) error.value = err instanceof Error ? err.message : '读取失败'
  } finally {
    if (token === selectToken) loadingPath.value = ''
  }
}

function startNew(): void {
  selectToken += 1 // 作废进行中的读取
  resetEntryView()
  mode.value = 'new'
  form.value = { group: groupNames.value[0] ?? '', title: '', username: '', password: '', url: '', notes: '' }
}

function startEdit(): void {
  if (!detail.value) return
  mode.value = 'edit'
  form.value = {
    group: detail.value.path.includes('/') ? detail.value.path.split('/').slice(0, -1).join('/') : '',
    title: detail.value.title,
    username: detail.value.username,
    password: '', // 留空表示不改密码
    url: detail.value.url,
    notes: detail.value.notes,
  }
}

async function saveEntry(): Promise<void> {
  error.value = ''
  try {
    if (mode.value === 'new') {
      await runAction('save', '正在写入并重建索引（写前已备份）…', async () => {
        // 必须展开成普通对象：form 是 ref 的响应式 Proxy，直接传 IPC 会抛
        // "An object could not be cloned."，且不会自动显示，表现为点了没反应
        const r = await window.api.vault.add(toPlain(form.value))
        if (!r.ok) {
          error.value = r.message ?? '保存失败'
          return
        }
        entries.value = r.entries ?? entries.value
        resetEntryView()
        flash('已创建')
      })
    } else if (mode.value === 'edit' && detail.value) {
      const cur = detail.value
      const patch: Record<string, string> = {}
      if (form.value.username !== detail.value.username) patch.username = form.value.username
      if (form.value.url !== detail.value.url) patch.url = form.value.url
      if (form.value.notes !== detail.value.notes) patch.notes = form.value.notes
      if (form.value.title !== detail.value.title) patch.title = form.value.title
      if (form.value.password !== '') patch.password = form.value.password

      if (Object.keys(patch).length === 0) {
        mode.value = 'view'
        return
      }
      await runAction('save', '正在保存（写前已备份）…', async () => {
        const r = await window.api.vault.edit(cur.path, patch)
        if (!r.ok) {
          error.value = r.message ?? '保存失败'
          return
        }
        entries.value = r.entries ?? entries.value
        const keep = cur.path
        const keepTitle = form.value.title
        resetEntryView()
        const again = entries.value.find((x) => x.path === keep || x.title === keepTitle)
        if (again) await selectEntry(again)
        flash('已保存')
      })
    }
  } catch (err) {
    // 兜底：IPC 层异常（如对象不可克隆）不会走 r.ok 分支，必须在这里显示
    error.value = err instanceof Error ? err.message : '保存失败（未知错误）'
  }
}

async function copyPassword(e: EntrySummary): Promise<void> {
  try {
    await runAction('copy', '正在读取密码…', async () => {
      const r = await window.api.vault.copyPassword(e.path)
      if (!r.ok) {
        error.value = r.message ?? '复制失败'
        return
      }
      flash('密码已复制，25 秒后自动清除')
    })
  } catch (err) {
    error.value = err instanceof Error ? err.message : '复制失败'
  }
}

async function revealPassword(): Promise<void> {
  const cur = detail.value
  if (!cur) return
  if (showPassword.value) {
    showPassword.value = false
    plainPassword.value = ''
    return
  }
  try {
    await runAction('reveal', '正在解密密码…', async () => {
      const r = await window.api.vault.show(cur.path, true)
      if (r.ok && r.detail?.password !== undefined) {
        plainPassword.value = r.detail.password
        showPassword.value = true
      } else {
        error.value = r.message ?? '读取密码失败'
      }
    })
  } catch (err) {
    error.value = err instanceof Error ? err.message : '读取密码失败'
  }
}

async function doDelete(): Promise<void> {
  const cur = detail.value
  if (!cur) return
  try {
    await runAction('delete', '正在删除（写前已备份）…', async () => {
      const r = await window.api.vault.remove(cur.path)
      if (!r.ok) {
        error.value = r.message ?? '删除失败'
        return
      }
      entries.value = r.entries ?? entries.value
      resetEntryView()
      flash('已删除（进了回收站）')
    })
  } catch (err) {
    error.value = err instanceof Error ? err.message : '删除失败'
  } finally {
    confirmDelete.value = false
  }
}


// ---------- 搜索 / 分组 / 回收站 ----------

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

function fmtTime(iso: string): string {
  const d = new Date(iso)
  const p = (x: number): string => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function reasonLabel(r: BackupEntry['reason']): string {
  if (r === 'manual') return '手动'
  if (r === 'pre-restore') return '恢复前快照'
  return '自动（写前）'
}

async function loadSettings(): Promise<void> {
  try {
    settings.value = await window.api.vault.getSettings()
    updateBaseUrlDraft.value = settings.value.updateBaseUrl
    browser.value = await window.api.vault.browserState()
  } catch (err) {
    flash(err instanceof Error ? err.message : '读取设置失败')
  }
}

async function openSettings(): Promise<void> {
  backupOpen.value = false
  conflictOpen.value = false
  updateOpen.value = false
  settingsOpen.value = true
  await loadSettings()
}

async function applySettings(patch: SettingsPatch): Promise<void> {
  try {
    settings.value = await window.api.vault.patchSettings(patch)
    updateBaseUrlDraft.value = settings.value.updateBaseUrl
  } catch (err) {
    flash(err instanceof Error ? err.message : '保存设置失败')
  }
}

function onIdleChange(e: Event): void {
  const v = Number((e.target as HTMLSelectElement).value)
  void applySettings({ idleTimeoutMs: v })
}

function onCloseChange(e: Event): void {
  void applySettings({ closeToTray: (e.target as HTMLSelectElement).value === 'tray' })
}

function onGlobalShortcutChange(e: Event): void {
  void applySettings({ globalShortcut: (e.target as HTMLInputElement).checked })
}

function onUpdateEnabledChange(e: Event): void {
  void applySettings({ updateEnabled: (e.target as HTMLInputElement).checked })
}

function onUpdateBaseUrlChange(): void {
  void applySettings({ updateBaseUrl: updateBaseUrlDraft.value })
}

async function onBrowserToggle(e: Event): Promise<void> {
  const on = (e.target as HTMLInputElement).checked
  try {
    browser.value = await window.api.vault.setBrowserEnabled(on)
    if (on && browser.value && !browser.value.running) {
      flash(browser.value.message ?? '本地桥启动失败')
    }
  } catch (err) {
    flash(err instanceof Error ? err.message : '切换失败')
  }
}

async function regenBrowserToken(): Promise<void> {
  browser.value = await window.api.vault.regenerateBrowserToken()
  flash('令牌已更换，需要在扩展里重新配对')
}

async function copyBrowserToken(): Promise<void> {
  const token = browser.value?.token
  if (!token) return
  const r = await window.api.vault.copyText(token)
  flash(r.ok ? '令牌已复制（共 64 个字符）' : (r.message ?? '复制失败'))
}

function openExtensionFolder(): void {
  void window.api.vault.openExtensionFolder()
}

async function refreshUpdateState(): Promise<void> {
  try {
    update.value = await window.api.vault.updateState()
  } catch {
    /* 忽略 */
  }
}

async function doCheckUpdate(): Promise<void> {
  error.value = ''
  try {
    await runAction('update', '正在检查更新…', async () => {
      const r = await window.api.vault.checkUpdate(true)
      update.value = r
      if (r.status === 'available') {
        updateOpen.value = true
        flash(`发现新版本 v${r.latest}`)
      } else if (r.status === 'up-to-date') {
        flash('已是最新版本')
      } else if (r.status === 'too-old') {
        updateOpen.value = true
      } else if (r.status === 'disabled') {
        flash('未配置更新源')
      } else {
        flash(`检查失败：${r.message ?? '未知原因'}`)
      }
    })
  } catch (err) {
    flash(err instanceof Error ? err.message : '检查失败')
  }
}

async function openReleasePage(url?: string): Promise<void> {
  const target = url ?? update.value.releasePage
  if (!target) {
    flash('清单里没有发布页地址')
    return
  }
  const r = await window.api.vault.openReleasePage(target)
  if (!r.ok) flash(r.message ?? '无法打开链接')
}

async function refreshSyncState(): Promise<void> {
  try {
    sync.value = await window.api.vault.syncState()
  } catch {
    /* 状态读取失败不影响主流程 */
  }
}

async function doReloadExternal(): Promise<void> {
  error.value = ''
  try {
    await runAction('reload', '正在载入外部变更（重建索引）…', async () => {
      const r = await window.api.vault.reloadExternal()
      if (!r.ok) {
        error.value = r.message ?? '载入失败'
        return
      }
      entries.value = r.entries ?? entries.value
      resetEntryView()
      await refreshSyncState()
      flash('已载入外部变更')
    })
  } catch (err) {
    error.value = err instanceof Error ? err.message : '载入失败'
  }
}

function openVaultFolder(): void {
  void window.api.vault.openVaultFolder()
}

async function doMerge(c: ConflictCopy): Promise<void> {
  // 疑似副本（(2)/(3) 这类）与真实副本一样需要两次点击，不做自动合并
  if (confirmMerge.value !== c.path) {
    confirmMerge.value = c.path
    return
  }
  mergeError.value = ''
  mergeReport.value = null
  try {
    await runAction('merge', '正在合并冲突副本（合并前已备份）…', async () => {
      const r = await window.api.vault.mergeConflict(c.path)
      if (!r.ok) {
        mergeError.value = r.message ?? '合并失败'
        return
      }
      mergeReport.value = r
      confirmMerge.value = ''
      const l = await window.api.vault.list()
      if (l.ok) entries.value = l.entries ?? entries.value
      resetEntryView()
      await refreshSyncState()
      flash(r.merged ? `已合并 ${r.actions?.length ?? 0} 处变更` : '没有实际变更，副本已归档')
    })
  } catch (err) {
    mergeError.value = err instanceof Error ? err.message : '合并失败'
  }
}

function fmtMs(ms: number): string {
  return fmtTime(new Date(ms).toISOString())
}

async function refreshBackups(): Promise<void> {
  backupError.value = ''
  try {
    const r = await window.api.vault.listBackups()
    if (!r.ok) {
      backupError.value = r.message ?? '读取备份失败'
      return
    }
    backups.value = r.entries ?? []
    backupDir.value = r.dir ?? ''
  } catch (err) {
    backupError.value = err instanceof Error ? err.message : '读取备份失败'
  }
}

async function openBackups(): Promise<void> {
  backupOpen.value = true
  confirmRestore.value = ''
  await refreshBackups()
}

async function doBackupNow(): Promise<void> {
  backupError.value = ''
  try {
    await runAction('backup', '正在备份…', async () => {
      const r = await window.api.vault.backupNow()
      if (!r.ok) {
        backupError.value = r.message ?? '备份失败'
        return
      }
      await refreshBackups()
      flash('已生成手动备份')
    })
  } catch (err) {
    backupError.value = err instanceof Error ? err.message : '备份失败'
  }
}

async function doCheckBackup(): Promise<void> {
  backupError.value = ''
  try {
    await runAction('check', '正在抽检备份可读性（一次解密）…', async () => {
      const r = await window.api.vault.checkBackup()
      if (!r.ok) {
        backupError.value = r.message ?? '检查失败'
        return
      }
      if (!r.state) {
        backupError.value = '还没有备份可检查'
        return
      }
      backupAlarm.value = r.state.ok ? null : r.state
      await refreshBackups()
      flash(r.state.ok ? '抽检通过：该备份可正常解密' : '抽检失败：有备份无法解密')
    })
  } catch (err) {
    backupError.value = err instanceof Error ? err.message : '检查失败'
  }
}

function openBackupFolder(): void {
  void window.api.vault.openBackupFolder()
}

async function doRestore(id: string): Promise<void> {
  if (confirmRestore.value !== id) {
    confirmRestore.value = id
    return
  }
  backupError.value = ''
  try {
    await runAction('restore', '正在恢复（先校验备份可读）…', async () => {
      const r = await window.api.vault.restoreBackup(id)
      if (!r.ok) {
        backupError.value = r.message ?? '恢复失败'
        return
      }
      entries.value = r.entries ?? entries.value
      confirmRestore.value = ''
      backupOpen.value = false
      resetEntryView()
      flash('已从备份恢复')
    })
  } catch (err) {
    backupError.value = err instanceof Error ? err.message : '恢复失败'
  }
}

async function searchNotes(): Promise<void> {
  const term = query.value.trim()
  if (!term) {
    error.value = '请先输入关键词再搜备注'
    return
  }
  error.value = ''
  try {
    await runAction('search', '正在搜索备注（会解密一次）…', async () => {
      const r = await window.api.vault.search(term)
      if (!r.ok) {
        error.value = r.message ?? '搜索失败'
        return
      }
      notesHits.value = r.paths ?? []
      notesTruncated.value = r.truncated ?? false
      flash(notesHits.value.length > 0 ? `备注命中 ${notesHits.value.length} 条` : '备注里没有命中')
    })
  } catch (err) {
    error.value = err instanceof Error ? err.message : '搜索失败'
  }
}

function clearSearch(): void {
  query.value = ''
  notesHits.value = null
  notesTruncated.value = false
}

function openCreateGroup(parent?: string): void {
  const base = parent && parent !== '/' ? `${parent}/` : ''
  prompt.value = {
    mode: 'createGroup',
    value: base,
    title: '新建分组',
    hint: '用 / 分隔层级，如 Work/邮箱。父级不存在会自动逐级创建。',
  }
}

function openRenameGroup(group: string): void {
  prompt.value = {
    mode: 'renameGroup',
    value: group,
    fromGroup: group,
    title: `重命名分组「${group}」`,
    hint: 'CLI 没有重命名命令，会逐条把条目搬到新名字下（每条约 1 秒），条目多时需要等待。',
  }
}

function openMove(entry: { path: string; title: string; group?: string }): void {
  // 详情对象没有 group 字段，从路径反推（去掉末段）
  const group = entry.group ?? entry.path.split('/').slice(0, -1).join('/')
  prompt.value = {
    mode: 'moveEntry',
    value: group,
    entryPath: entry.path,
    title: `移动「${entry.title}」`,
    hint: '填目标分组；留空表示根组，组不存在会自动创建。',
  }
}

async function submitPrompt(): Promise<void> {
  const p = prompt.value
  if (!p) return
  error.value = ''
  try {
    await runAction('group', p.mode === 'createGroup' ? '正在创建分组…' : '正在移动条目…', async () => {
      const r =
        p.mode === 'createGroup'
          ? await window.api.vault.createGroup({ groupPath: p.value })
          : p.mode === 'renameGroup'
            ? await window.api.vault.renameGroup({ fromGroup: p.fromGroup ?? '', toGroup: p.value })
            : await window.api.vault.moveEntry({ entryPath: p.entryPath ?? '', targetGroup: p.value })
      if (!r.ok) {
        error.value = r.message ?? '操作失败'
        return
      }
      entries.value = r.entries ?? entries.value
      prompt.value = null

      if (p.mode === 'renameGroup') {
        // 改名后原路径失效，按标题找回当前条目；找不到就清空右侧
        const keepTitle = detail.value?.title
        if (keepTitle) {
          const again = entries.value.find((x) => x.title === keepTitle)
          if (again) await selectEntry(again)
          else resetEntryView()
        }
        flash(`已重命名为「${p.value}」`)
      } else if (p.mode === 'moveEntry' && p.entryPath && detail.value?.path === p.entryPath) {
        // 移动的是当前查看的条目时，路径已变，按标题找回并刷新详情
        const title = detail.value.title
        const again = entries.value.find((x) => x.title === title)
        if (again) await selectEntry(again)
        else resetEntryView()
      }

      if (p.mode !== 'renameGroup') {
        flash(p.mode === 'createGroup' ? '分组已创建' : '已移动')
      }
    })
  } catch (err) {
    error.value = err instanceof Error ? err.message : '操作失败'
  }
}

function askRemoveGroup(group: string): void {
  const count = entries.value.filter((e) => e.group === group || e.group.startsWith(`${group}/`)).length
  confirmGroup.value = { group, count }
}

async function doRemoveGroup(): Promise<void> {
  const c = confirmGroup.value
  if (!c) return
  error.value = ''
  try {
    await runAction('group', '正在删除分组…', async () => {
      const r = await window.api.vault.removeGroup({ groupPath: c.group })
      if (!r.ok) {
        error.value = r.message ?? '删除失败'
        return
      }
      entries.value = r.entries ?? entries.value
      if (detail.value?.path.startsWith(`${c.group}/`)) resetEntryView()
      flash(c.count > 0 ? `分组已删除，${c.count} 条进了回收站` : '分组已删除')
    })
  } catch (err) {
    error.value = err instanceof Error ? err.message : '删除失败'
  } finally {
    confirmGroup.value = null
  }
}

/** 回收站里再删一次 = 彻底删除（不可恢复） */
async function purgeEntry(e: EntrySummary): Promise<void> {
  if (confirmPurge.value !== e.path) {
    confirmPurge.value = e.path
    return
  }
  error.value = ''
  try {
    await runAction('purge', '正在彻底删除…', async () => {
      const r = await window.api.vault.remove(e.path)
      if (!r.ok) {
        error.value = r.message ?? '删除失败'
        return
      }
      entries.value = r.entries ?? entries.value
      flash('已彻底删除')
    })
  } catch (err) {
    error.value = err instanceof Error ? err.message : '删除失败'
  } finally {
    confirmPurge.value = ''
  }
}

/**
 * 应用内快捷键（§4.9）。
 * 规则：输入框内只放行 Esc / Ctrl+F / Ctrl+L，其余（Delete、Ctrl+C）不拦截，
 * 否则用户没法正常编辑文本。
 */
function onKeydown(e: KeyboardEvent): void {
  const mod = e.ctrlKey || e.metaKey
  const el = e.target as HTMLElement | null
  const inField = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')

  if (e.key === 'Escape') {
    if (prompt.value) {
      prompt.value = null
      e.preventDefault()
    } else if (mode.value !== 'view') {
      resetEntryView()
      e.preventDefault()
    } else if (query.value || notesHits.value) {
      clearSearch()
      e.preventDefault()
    }
    return
  }

  if (!unlocked.value) return

  if (mod && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    searchInput.value?.focus()
    searchInput.value?.select()
    return
  }
  if (mod && e.key.toLowerCase() === 'l') {
    e.preventDefault()
    void lock()
    return
  }

  // 表单编辑中不接管其余快捷键，避免误丢正在填的内容
  if (mode.value !== 'view' || inField) return

  if (mod && e.shiftKey && e.key.toLowerCase() === 'n') {
    e.preventDefault()
    openCreateGroup()
    return
  }
  if (mod && e.key.toLowerCase() === 'n') {
    e.preventDefault()
    startNew()
    return
  }
  // Ctrl+C：只在没有选中文本时接管，否则会破坏"复制一段文字"的正常行为
  if (mod && e.key.toLowerCase() === 'c' && selected.value && !window.getSelection()?.toString()) {
    e.preventDefault()
    void copyPassword(selected.value)
    return
  }
  if (e.key === 'Delete' && selected.value) {
    e.preventDefault()
    confirmDelete.value = true
  }
}

onMounted(async () => {
  cli.value = await window.api.cli.status()
  await refreshTarget()
  const st = await window.api.vault.state()
  unlocked.value = st.unlocked
  unsubscribe = window.api.vault.onLocked(() => clearLocalView())
  unsubscribeProgress = window.api.vault.onProgress((e) => {
    progress.value = e
  })
  unsubscribeSync = window.api.vault.onSyncState((s) => {
    sync.value = s
  })
  unsubscribeUpdate = window.api.vault.onUpdateState((s) => {
    update.value = s
  })
  // 浏览器扩展保存的条目由主进程写入，界面必须靠推送才知道
  unsubscribeEntries = window.api.vault.onEntries((list) => {
    // 静默更新：新条目会直接出现在列表里。不 flash，否则自己刚写的操作会连提示两条
    entries.value = list
  })
  await refreshSyncState()
  await refreshUpdateState()
  window.addEventListener('keydown', onKeydown)
})

onUnmounted(() => {
  unsubscribe?.()
  unsubscribeProgress?.()
  unsubscribeSync?.()
  unsubscribeUpdate?.()
  unsubscribeEntries?.()
  window.removeEventListener('keydown', onKeydown)
  if (toastTimer) window.clearTimeout(toastTimer)
})
</script>

<template>
  <div class="shell">
    <header class="bar">
      <strong>KPVault</strong>
      <span class="status" :class="{ bad: !cli.ok }">
        <template v-if="cli.ok">CLI {{ cli.version }}</template>
        <template v-else>{{ cli.reason }}</template>
      </span>
      <span class="spacer" />
      <button :disabled="busy" @click="detect">
        <span v-if="action === 'detect'" class="spinner xs" />
        {{ action === 'detect' ? '检测中…' : '重新检测' }}
      </button>
      <button :disabled="busy" @click="pickCliDirectory">
        <span v-if="action === 'pickCli'" class="spinner xs" />
        选择位置
      </button>
      <button :disabled="busy || !unlocked" @click="openBackups">备份</button>
      <button :disabled="busy" @click="openSettings">设置</button>
      <button
        class="version-btn"
        :class="{ available: update.status === 'available' }"
        :disabled="busy || !update.enabled"
        :title="update.enabled ? '检查更新' : '未配置更新源'"
        @click="doCheckUpdate"
      >
        <span v-if="action === 'update'" class="spinner xs" />
        {{ update.status === 'available' ? `有新版本 v${update.latest}` : `v${update.currentVersion || '—'}` }}
      </button>
      <button :disabled="!unlocked" @click="lock">锁定</button>
    </header>

    <!-- 全局进度条：任何耗时操作都会亮（延迟 150ms 才出现，避免闪屏） -->
    <div class="progress" :class="{ on: showPending }" aria-hidden="true"><i /></div>

    <p v-if="toast" class="toast">{{ toast }}</p>

    <!-- 1. 找不到 CLI -->
    <section v-if="!cli.ok" class="panel">
      <h2>找不到 keepassxc-cli</h2>
      <p class="muted">
        本应用只是 KeePassXC 的界面，需要你本机已安装它。若用的是 <strong>Portable 版</strong>，它不在系统安装目录里，
        需要你手动指一下位置——指一次之后会记住。
      </p>
      <div class="row wrap">
        <button class="primary" :disabled="busy" @click="pickCliDirectory">选择 KeePassXC 目录</button>
        <button :disabled="busy" @click="pickCliExe">选择 exe 文件</button>
        <button :disabled="busy" @click="detect">重新检测</button>
        <button :disabled="busy" @click="openDownload">去下载</button>
      </div>
      <p v-if="pickError" class="err">{{ pickError }}</p>
    </section>

    <!-- 2. 还没有库 -->
    <section v-else-if="!unlocked && !target.exists && !createPath" class="panel">
      <h2>还没有数据库</h2>
      <p class="muted">
        数据库是一个加密的 <code>.kdbx</code> 文件。第一次用需要先创建一个（或打开已有的）。
      </p>
      <div class="row wrap">
        <button class="primary" :disabled="busy" @click="startCreate">创建数据库</button>
        <button :disabled="busy" @click="openExisting">打开已有数据库</button>
      </div>
      <p v-if="error" class="err">{{ error }}</p>
      <p class="hint">
        建议放在已被同步工具接管的目录里（OneDrive / 坚果云同步盘 / Dropbox…）。主密码不会存到任何地方，忘了就打不开。
      </p>
    </section>

    <!-- 3. 建库 -->
    <section v-else-if="createPath" class="panel">
      <h2>设置主密码</h2>
      <p class="muted path">{{ createPath }}</p>
      <input v-model="password" type="password" autocomplete="off" placeholder="主密码" :disabled="busy" />
      <p class="strength" :class="strength.level">{{ strength.text }}</p>
      <input
        v-model="confirmPassword"
        type="password"
        autocomplete="off"
        placeholder="再输一次"
        :disabled="busy"
        @keyup.enter="doCreate"
      />
      <p v-if="error" class="err">{{ error }}</p>
      <div class="row">
        <button class="primary" :disabled="busy || !password" @click="doCreate">
          <span v-if="action === 'create'" class="spinner sm" />
          {{ action === 'create' ? '创建中…' : '创建并解锁' }}
        </button>
        <button :disabled="busy" @click="cancelCreate">取消</button>
      </div>
    </section>

    <!-- 4. 解锁 -->
    <section v-else-if="!unlocked" class="panel">
      <h2>解锁数据库</h2>
      <p class="muted path">{{ target.path }}</p>
      <input
        v-model="password"
        type="password"
        autocomplete="off"
        placeholder="主密码"
        :disabled="busy"
        @keyup.enter="unlock"
      />
      <p v-if="error" class="err">{{ error }}</p>
      <div class="row wrap">
        <button class="primary" :disabled="busy || !password" @click="unlock">
          <span v-if="action === 'unlock'" class="spinner sm" />
          {{ action === 'unlock' ? '解锁中…' : '解锁' }}
        </button>
        <button :disabled="busy" @click="openExisting">换个库文件</button>
      </div>
    </section>

    <!-- 5. 已解锁：列表 + 详情 -->
    <div
      v-else-if="unlocked && (sync.pendingExternalChange || sync.conflicts.length > 0)"
      class="sync-bar"
      :class="{ danger: sync.pendingExternalChange && sync.localWritesSinceKnown }"
    >
      <span class="sync-text">
        <template v-if="sync.pendingExternalChange">
          <template v-if="sync.localWritesSinceKnown">
            <strong>检测到外部覆盖</strong>，本地改动可能已丢失 —— 可从备份恢复并合并。
          </template>
          <template v-else>库文件已被其他程序修改（可能来自同步工具），当前显示的是旧内容。</template>
        </template>
        <template v-else>发现 {{ sync.conflicts.length }} 个冲突副本。</template>
      </span>
      <span class="spacer" />
      <button v-if="sync.pendingExternalChange" class="mini" :disabled="busy" @click="doReloadExternal">
        <span v-if="action === 'reload'" class="spinner xs" />
        载入
      </button>
      <button v-if="sync.conflicts.length > 0" class="mini" @click="conflictOpen = true">查看副本</button>
    </div>

    <div v-if="unlocked" class="workspace">
      <aside class="sidebar">
        <div class="sidebar-head">
          <input ref="searchInput" v-model="query" class="search" placeholder="搜索标题 / 用户名 / URL / 分组（Ctrl+F）" />
          <button class="primary" :disabled="busy" @click="startNew">新建</button>
        </div>

        <div class="sidebar-tools">
          <button class="mini ghost" :disabled="busy || !query.trim()" @click="searchNotes">
            <span v-if="action === 'search'" class="spinner xs" />
            搜备注
          </button>
          <button class="mini ghost" :disabled="busy" @click="openCreateGroup()">新建分组</button>
          <button v-if="query || notesHits" class="mini ghost" @click="clearSearch">清除筛选</button>
        </div>

        <p v-if="notesHits" class="hint-line">
          备注命中 {{ notesHits.length }} 条<template v-if="notesTruncated">（已截断，请缩小关键词）</template>
        </p>

        <!-- 分组输入：新建分组 / 移动条目共用 -->
        <form v-if="prompt" class="prompt" @submit.prevent="submitPrompt">
          <div class="prompt-title">{{ prompt.title }}</div>
          <input v-model="prompt.value" :disabled="busy" placeholder="分组路径" autofocus />
          <p class="hint-line">{{ prompt.hint }}</p>
          <div class="row">
            <button class="primary" type="submit" :disabled="busy">
              <span v-if="action === 'group'" class="spinner xs" />
              {{ action === 'group' ? '处理中…' : '确定' }}
            </button>
            <button type="button" :disabled="busy" @click="prompt = null">取消</button>
          </div>
        </form>

        <p v-if="error" class="err side-err">{{ error }}</p>
        <p v-if="filtered.length === 0" class="muted empty">
          {{ query || notesHits ? '没有匹配的条目。' : '这个库里还没有条目，点「新建」加一个。' }}
        </p>

        <div v-for="[group, items] in groups" :key="group" class="group">
          <h3>
            <span class="group-name">{{ group === '/' ? '（根组）' : group }}</span>
            <span class="group-ops">
              <button class="mini ghost" title="在此分组下新建子组" @click="openCreateGroup(group === '/' ? '' : group)">＋</button>
              <button
                v-if="group !== '/'"
                class="mini ghost"
                title="重命名分组"
                @click="openRenameGroup(group)"
              >
                ✎
              </button>
              <button
                v-if="group !== '/'"
                class="mini ghost danger-text"
                title="删除分组（条目进回收站）"
                @click="askRemoveGroup(group)"
              >
                ×
              </button>
            </span>
          </h3>

          <div v-if="confirmGroup?.group === group" class="confirm">
            <span class="warn">删除「{{ group }}」？组内 {{ confirmGroup.count }} 条会进回收站。</span>
            <div class="row">
              <button class="danger" :disabled="busy" @click="doRemoveGroup">
                <span v-if="action === 'group'" class="spinner xs" />
                确认删除
              </button>
              <button :disabled="busy" @click="confirmGroup = null">取消</button>
            </div>
          </div>

          <button
            v-for="item in items"
            :key="item.path"
            class="item"
            :class="{ active: selected?.path === item.path, loading: loadingPath === item.path }"
            @click="selectEntry(item)"
          >
            <span class="title">{{ item.title }}</span>
            <span class="muted">{{ item.username }}</span>
          </button>
        </div>

        <!-- 回收站：删除的条目会以「回收站/原组…」的形式留在库里（A-21） -->
        <div v-if="recycleEntries.length > 0" class="group recycle">
          <h3>
            <button class="mini ghost" @click="recycleOpen = !recycleOpen">
              {{ recycleOpen ? '▾' : '▸' }} 回收站（{{ recycleEntries.length }}）
            </button>
          </h3>
          <template v-if="recycleOpen">
            <div v-for="item in recycleEntries" :key="item.path" class="recycle-item">
              <span class="title">{{ item.title }}</span>
              <span class="muted small">{{ item.group }}</span>
              <div class="row tight">
                <button class="mini" :disabled="busy" @click="openMove(item)">恢复…</button>
                <button class="mini danger-text" :disabled="busy" @click="purgeEntry(item)">
                  {{ confirmPurge === item.path ? '再点一次彻底删除' : '彻底删除' }}
                </button>
              </div>
            </div>
          </template>
        </div>
      </aside>

      <main class="detail">
        <!-- 内容区遮罩：说明"在忙什么"，同时挡住重复操作 -->
        <div v-if="showPending" class="veil">
          <span class="spinner" />
          <span>{{ currentLabel }}</span>
        </div>
        <!-- 设置 -->
        <div v-if="settingsOpen" class="backup-panel">
          <div class="backup-head">
            <h2>设置</h2>
            <button @click="settingsOpen = false">关闭</button>
          </div>

          <section class="settings-group">
            <h3>会话</h3>
            <label class="setting">
              <span>空闲自动锁定</span>
              <select :value="String(settings?.idleTimeoutMs ?? 300000)" @change="onIdleChange">
                <option value="60000">1 分钟</option>
                <option value="300000">5 分钟</option>
                <option value="900000">15 分钟</option>
                <option value="1800000">30 分钟</option>
              </select>
            </label>
            <label class="setting">
              <span>关闭窗口时</span>
              <select :value="settings?.closeToTray ? 'tray' : 'quit'" @change="onCloseChange">
                <option value="tray">最小化到托盘</option>
                <option value="quit">直接退出</option>
              </select>
            </label>
          </section>

          <section class="settings-group">
            <h3>快捷键</h3>
            <label class="setting">
              <span>全局呼出（{{ settings?.globalAccelerator ?? '—' }}）</span>
              <input
                type="checkbox"
                :checked="settings?.globalShortcut"
                @change="onGlobalShortcutChange"
              />
            </label>
            <p class="hint-line">
              应用内：Ctrl+F 搜索 · Ctrl+N 新建 · Ctrl+Shift+N 新建分组 · Ctrl+L 锁定 · Ctrl+C 复制密码
            </p>
          </section>

          <section class="settings-group">
            <h3>更新源</h3>
            <label class="setting">
              <span>启用检查更新</span>
              <input
                type="checkbox"
                :checked="settings?.updateEnabled"
                @change="onUpdateEnabledChange"
              />
            </label>
            <label class="setting wide">
              <span>清单地址</span>
              <input v-model="updateBaseUrlDraft" @change="onUpdateBaseUrlChange" placeholder="https://…/releases/download/latest/" />
            </label>
          </section>

          <section class="settings-group">
            <h3>浏览器填充</h3>
            <label class="setting">
              <span>启用本地桥</span>
              <input type="checkbox" :checked="browser?.enabled" @change="onBrowserToggle" />
            </label>
            <p class="hint-line">
              端口 {{ browser?.running ? browser.port : '—' }}
              {{ browser?.running ? '（运行中）' : '（未运行）' }}
            </p>

            <div class="setting wide">
              <span>配对令牌</span>
              <div class="token-row">
                <code class="token">{{ browser?.token ?? '—' }}</code>
                <button class="mini" @click="copyBrowserToken">复制</button>
                <button class="mini" @click="regenBrowserToken">更换</button>
              </div>
            </div>

            <p v-if="browser?.tokenPlain" class="warn">
              当前系统不支持安全存储，令牌以明文保存在配置文件里。
            </p>

            <div class="row">
              <button class="mini" @click="openExtensionFolder">打开扩展目录</button>
            </div>

            <p class="hint-line">
              加载扩展：Chrome 打开 <code>chrome://extensions</code> → 开启「开发者模式」→
              「加载已解压的扩展程序」→ 选上面那个目录 → 点扩展图标粘贴此处的令牌。
              填充时应用会弹一次确认框，这是故意的：本机任何程序都能访问该端口，只有你点过的那次才会发出明文。
            </p>
          </section>

          <section class="settings-group">
            <h3>关于</h3>
            <dl class="update-meta">
              <dt>版本</dt>
              <dd>v{{ settings?.appVersion ?? '—' }}</dd>
              <dt>keepassxc-cli</dt>
              <dd class="mono">{{ settings?.cliPath || '未配置' }}</dd>
              <dt>数据库</dt>
              <dd class="mono">{{ settings?.vaultPath || '未配置' }}</dd>
            </dl>
          </section>
        </div>

        <!-- 更新面板（L1：只提供"打开下载页"，不自动安装） -->
        <div v-if="updateOpen" class="backup-panel">
          <div class="backup-head">
            <h2>{{ update.status === 'too-old' ? '版本过旧' : `发现新版本 v${update.latest}` }}</h2>
            <div class="row tight">
              <button @click="updateOpen = false">关闭</button>
            </div>
          </div>

          <p v-if="update.status === 'too-old'" class="warn">{{ update.message }}</p>

          <dl class="update-meta">
            <dt>当前版本</dt>
            <dd>v{{ update.currentVersion }}</dd>
            <dt>最新版本</dt>
            <dd>v{{ update.latest }}</dd>
            <dt>发布时间</dt>
            <dd>{{ update.checkedAt ? fmtTime(update.checkedAt) : '—' }}（检查时间）</dd>
          </dl>

          <p v-if="update.notes" class="update-notes">{{ update.notes }}</p>

          <p class="hint">
            本应用默认只做「检查 + 跳到下载页」，<strong>不会自动下载或安装</strong>——
            因为没有代码签名，无法验证安装包来源，自动安装的风险大于便利。
          </p>

          <div class="row wrap">
            <button
              v-if="update.status === 'available'"
              class="primary"
              @click="openReleasePage()"
            >
              打开下载页
            </button>
            <button v-if="update.downloadUrl" @click="openReleasePage(update.downloadUrl)">
              直接打开安装包链接
            </button>
          </div>
        </div>

        <!-- 冲突副本面板 -->
        <div v-if="conflictOpen" class="backup-panel">
          <div class="backup-head">
            <h2>冲突副本</h2>
            <div class="row tight">
              <button :disabled="busy" @click="openVaultFolder">打开目录</button>
              <button @click="conflictOpen = false">关闭</button>
            </div>
          </div>

          <p class="hint">
            这是同步工具复制出来的另一份库。<code>merge</code> 是<strong>条目级 last-write-wins</strong>：
            同一条目两端都改过时，较新的一方覆盖较旧的一方，被覆盖的修改会静默丢失；一端的删除也会被另一端复活。
            合并前会自动备份，合并后副本改名为 <code>.merged-时间</code> 归档（不删除）。
          </p>

          <p v-if="mergeError" class="err">{{ mergeError }}</p>
          <p v-if="sync.conflicts.length === 0" class="muted">当前没有冲突副本。</p>

          <div
            v-for="c in sync.conflicts"
            :key="c.path"
            class="backup-item"
            :class="{ bad: c.suspicious }"
          >
            <div class="backup-meta">
              <span class="mono">{{ c.name }}</span>
              <span v-if="c.suspicious" class="tag suspicious">疑似</span>
              <span class="muted small">{{ fmtSize(c.size) }} · {{ fmtMs(c.mtimeMs) }}</span>
            </div>
            <button class="mini" :disabled="busy" @click="doMerge(c)">
              <span v-if="action === 'merge' && confirmMerge === c.path" class="spinner xs" />
              {{ confirmMerge === c.path ? '再点一次确认合并' : '合并' }}
            </button>
          </div>

          <div v-if="mergeReport" class="merge-report">
            <div class="merge-title">
              {{ mergeReport.merged ? `已合并 ${mergeReport.actions?.length ?? 0} 处变更` : '预检无变更，副本已归档' }}
            </div>
            <ul>
              <li v-for="(a, i) in mergeReport.actions ?? []" :key="i">
                <span class="tag">{{ a.action }}</span> {{ a.path }}
              </li>
            </ul>
            <p v-if="mergeReport.archivedAs" class="hint mono">副本已归档：{{ mergeReport.archivedAs }}</p>
          </div>
        </div>

        <!-- 备份面板：覆盖内容区，不改动原有详情结构 -->
        <div v-if="backupOpen" class="backup-panel">
          <div class="backup-head">
            <h2>备份</h2>
            <div class="row tight">
              <button class="primary" :disabled="busy" @click="doBackupNow">
                <span v-if="action === 'backup'" class="spinner xs" />
                立即备份
              </button>
              <button :disabled="busy" @click="doCheckBackup">
                <span v-if="action === 'check'" class="spinner xs" />
                抽检一份
              </button>
              <button :disabled="busy" @click="openBackupFolder">打开目录</button>
              <button @click="backupOpen = false">关闭</button>
            </div>
          </div>

          <p class="hint">
            每次写入前自动备份，保留最近 20 份；手动备份不会被自动清理。
            恢复前会<strong>先校验该备份能解密</strong>，并把当前库另存一份（恢复本身也可回退）。
            应用每 7 天会自动随机抽检一份，失败会在主界面常驻提示。
          </p>

          <p v-if="backupError" class="err">{{ backupError }}</p>
          <p v-if="backups.length === 0" class="muted">还没有备份。第一次写入或点「立即备份」后会出现在这里。</p>

          <div
            v-for="b in backups"
            :key="b.id"
            class="backup-item"
            :class="{ bad: backupAlarm?.backupId === b.id }"
          >
            <div class="backup-meta">
              <span class="mono">{{ fmtTime(b.at) }}</span>
              <span class="tag">{{ reasonLabel(b.reason) }}</span>
              <span class="muted small">{{ fmtSize(b.size) }}</span>
            </div>
            <button class="mini" :disabled="busy" @click="doRestore(b.id)">
              <span v-if="action === 'restore'" class="spinner xs" />
              {{ confirmRestore === b.id ? '再点一次确认恢复' : '恢复' }}
            </button>
          </div>

          <p v-if="backupDir" class="hint mono">{{ backupDir }}</p>
        </div>

        <div v-if="backupAlarm" class="alarm">
          <span>
            <strong>备份可能已损坏</strong>：{{ backupAlarm.backupId || '某个备份' }}（{{ fmtTime(backupAlarm.at) }}）无法解密。
            {{ backupAlarm.error }}
          </span>
          <button class="mini" @click="openBackups">查看备份</button>
        </div>

        <p v-if="kdfWarning" class="warn">{{ kdfWarning }}</p>

        <!-- 空态 -->
        <p v-if="mode === 'view' && !detail" class="muted center">
          从左边选一个条目，或点「新建」。<br />
          <span class="shortcut-hint">Ctrl+F 搜索 · Ctrl+N 新建 · Ctrl+Shift+N 新建分组 · Ctrl+L 锁定</span>
        </p>

        <!-- 查看 -->
        <div v-else-if="mode === 'view' && detail" class="card">
          <h2>{{ detail.title }}</h2>
          <dl>
            <dt>用户名</dt>
            <dd>{{ detail.username || '—' }}</dd>
            <dt>密码</dt>
            <dd>
              <code class="pw">{{ showPassword ? plainPassword : '••••••••' }}</code>
              <button class="mini" :disabled="action === 'reveal'" @click="revealPassword">
                <span v-if="action === 'reveal'" class="spinner xs" />
                <template v-if="action === 'reveal'">解密中…</template>
                <template v-else>{{ showPassword ? '隐藏' : '显示' }}</template>
              </button>
              <button class="mini" :disabled="action === 'copy'" @click="copyPassword(selected!)">
                <span v-if="action === 'copy'" class="spinner xs" />
                复制
              </button>
            </dd>
            <dt>URL</dt>
            <dd>{{ detail.url || '—' }}</dd>
            <dt>备注</dt>
            <dd class="notes">{{ detail.notes || '—' }}</dd>
          </dl>
          <div class="row wrap">
            <button :disabled="busy" @click="startEdit">编辑</button>
            <button :disabled="busy" @click="openMove(detail)">移动到…</button>
            <button v-if="!confirmDelete" class="danger" :disabled="busy" @click="confirmDelete = true">删除</button>
            <template v-else>
              <span class="warn">确认删除「{{ detail.title }}」？会进回收站。</span>
              <button class="danger" :disabled="busy" @click="doDelete">
                <span v-if="action === 'delete'" class="spinner sm" />
                {{ action === 'delete' ? '删除中…' : '确认删除' }}
              </button>
              <button :disabled="busy" @click="confirmDelete = false">取消</button>
            </template>
          </div>
        </div>

        <!-- 新建 / 编辑 -->
        <form v-else class="card" @submit.prevent="saveEntry">
          <h2>{{ mode === 'new' ? '新建条目' : '编辑条目' }}</h2>
          <label>分组（留空为根组）</label>
          <input v-model="form.group" :disabled="busy || mode === 'edit'" placeholder="如 Work / 邮箱" />
          <label>标题</label>
          <input v-model="form.title" :disabled="busy" placeholder="如 GitHub" />
          <label>用户名</label>
          <input v-model="form.username" :disabled="busy" autocomplete="off" />
          <label>{{ mode === 'edit' ? '新密码（留空表示不改）' : '密码' }}</label>
          <input v-model="form.password" type="password" :disabled="busy" autocomplete="off" />
          <label>URL</label>
          <input v-model="form.url" :disabled="busy" autocomplete="off" />
          <label>备注</label>
          <textarea v-model="form.notes" :disabled="busy" rows="3" />
          <p v-if="error" class="err">{{ error }}</p>
          <div class="row wrap">
            <button class="primary" type="submit" :disabled="busy || !form.title">
              <span v-if="action === 'save'" class="spinner sm" />
              {{ action === 'save' ? '保存中…' : '保存' }}
            </button>
            <button type="button" :disabled="busy" @click="resetEntryView">取消</button>
          </div>
          <p class="hint">写入前会自动备份到 userData/backups；分组不存在时会自动创建。</p>
        </form>
      </main>
    </div>
  </div>
</template>

<style scoped>
.shell {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.bar {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
  flex: none;
}

.status {
  color: var(--muted);
  font-size: 12px;
}

.status.bad {
  color: var(--warn);
}

.spacer {
  flex: 1;
}

.toast {
  position: fixed;
  top: 56px;
  left: 50%;
  transform: translateX(-50%);
  background: #1f2a3d;
  border: 1px solid var(--accent);
  color: var(--text);
  padding: 8px 16px;
  border-radius: 8px;
  font-size: 13px;
  z-index: 20;
}

.panel {
  padding: 28px;
  max-width: 720px;
  width: 100%;
  margin: 0 auto;
  overflow: auto;
}

.panel h2 {
  margin: 0 0 8px;
  font-size: 18px;
}

.panel input + .strength {
  margin: 6px 0 12px;
  font-size: 12px;
}

.strength.bad {
  color: var(--danger);
}

.strength.warn {
  color: var(--warn);
}

.strength.good {
  color: #4ec9a5;
}

.path {
  font-size: 12px;
  word-break: break-all;
  margin: 0 0 14px;
}

.row {
  display: flex;
  gap: 10px;
  margin-top: 14px;
  align-items: center;
}

.row.wrap {
  flex-wrap: wrap;
}

button.primary {
  border-color: var(--accent);
  background: #1d2a45;
}

button.danger {
  border-color: #6b2a2a;
  background: #2a1717;
}

button.mini {
  padding: 2px 8px;
  font-size: 12px;
  margin-left: 6px;
}

.muted {
  color: var(--muted);
}

.center {
  text-align: center;
  margin-top: 80px;
}

.err {
  color: var(--danger);
  margin: 10px 0 0;
  font-size: 13px;
}

.warn {
  color: var(--warn);
  font-size: 13px;
}

.hint {
  color: var(--muted);
  font-size: 12px;
  margin-top: 16px;
  line-height: 1.7;
}

.hint code {
  background: #0e1015;
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 1px 5px;
}

/* 工作区 */
.workspace {
  flex: 1;
  display: flex;
  min-height: 0;
}

.sidebar {
  width: 300px;
  flex: none;
  border-right: 1px solid var(--border);
  overflow: auto;
  padding: 12px;
  background: #14161c;
}

.sidebar-head {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
}

.search {
  flex: 1;
  padding: 6px 10px;
  font-size: 13px;
}

.side-err {
  margin: 0 0 8px;
}

.empty {
  font-size: 13px;
  margin: 24px 6px;
}

.group h3 {
  font-size: 11px;
  color: var(--muted);
  margin: 14px 4px 6px;
  font-weight: 500;
}

.item {
  position: relative; /* 供 loading 转圈定位 */
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  width: 100%;
  text-align: left;
  padding: 7px 10px;
  margin-bottom: 4px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 7px;
}

.item:hover {
  background: #1b1f28;
}

.item.active {
  background: #1d2a45;
  border-color: var(--accent);
}

.item .title {
  font-size: 13px;
}

.item .muted {
  font-size: 11px;
}

.detail {
  position: relative; /* 供 loading 遮罩定位 */
  flex: 1;
  overflow: auto;
  padding: 24px;
}

.card {
  max-width: 560px;
}

/* ---------- 耗时反馈（§10.5.6） ---------- */

.progress {
  flex: none;
  height: 2px;
  overflow: hidden;
  background: transparent;
}

.progress i {
  display: block;
  height: 100%;
  width: 35%;
  background: linear-gradient(90deg, transparent, var(--accent), transparent);
  opacity: 0;
  transform: translateX(-100%);
}

.progress.on i {
  opacity: 1;
  animation: progress-slide 1.1s ease-in-out infinite;
}

@keyframes progress-slide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(340%);
  }
}

.veil {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 13px;
  color: var(--text);
  background: rgba(17, 19, 24, 0.72);
  backdrop-filter: blur(1.5px);
  animation: veil-in 0.12s ease-out;
}

@keyframes veil-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.spinner {
  display: inline-block;
  width: 16px;
  height: 16px;
  border: 2px solid rgba(255, 255, 255, 0.22);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

.spinner.sm {
  width: 12px;
  height: 12px;
  border-width: 2px;
  vertical-align: -1px;
  margin-right: 6px;
}

.spinner.xs {
  width: 10px;
  height: 10px;
  border-width: 1.5px;
  vertical-align: -1px;
  margin-right: 5px;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.mini {
  padding: 4px 8px;
  font-size: 12px;
  border-radius: 6px;
}

.mini.ghost {
  background: transparent;
  color: var(--muted);
}

.mini.ghost:hover:not(:disabled) {
  color: var(--text);
  border-color: var(--accent);
}

.mini.danger-text {
  color: #ff8b8b;
}

.sidebar-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.hint-line {
  color: var(--muted);
  font-size: 11px;
  line-height: 1.5;
  margin: 6px 0 0;
}

.prompt {
  margin-top: 10px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}

.prompt-title {
  font-size: 12px;
  margin-bottom: 6px;
}

.prompt .row {
  margin-top: 8px;
  gap: 8px;
}

/* 分组标题：悬停才露出 +/× ，避免侧栏噪音 */
.group h3 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.group-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.group-ops {
  display: none;
  gap: 2px;
}

.group:hover .group-ops {
  display: flex;
}

.confirm {
  padding: 8px;
  margin-bottom: 6px;
  font-size: 12px;
  border: 1px solid var(--danger);
  border-radius: 8px;
  background: rgba(255, 92, 92, 0.08);
}

.confirm .row {
  margin-top: 8px;
  gap: 6px;
}

.recycle {
  margin-top: 12px;
  padding-top: 4px;
  border-top: 1px dashed var(--border);
}

.recycle-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 10px;
  border: 1px solid transparent;
  border-radius: 7px;
}

.recycle-item:hover {
  border-color: var(--border);
  background: #171a21;
}

.recycle-item .row.tight {
  margin-top: 6px;
  gap: 6px;
}

.muted.small {
  font-size: 11px;
}

.shortcut-hint {
  font-size: 11px;
  opacity: 0.75;
}

/* ---------- 备份面板 ---------- */

.backup-panel {
  position: absolute;
  inset: 0;
  z-index: 6;
  overflow: auto;
  padding: 20px 24px;
  background: var(--bg);
}

.backup-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.backup-head .row {
  margin-top: 0;
}

.backup-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
}

.backup-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
}

.tag {
  padding: 1px 7px;
  font-size: 11px;
  color: var(--accent);
  background: #1d2a45;
  border-radius: 999px;
}

.mono {
  font-family: ui-monospace, Consolas, 'Courier New', monospace;
  font-size: 12px;
}

.version-btn {
  font-variant-numeric: tabular-nums;
  color: var(--muted);
}

.version-btn.available {
  color: var(--text);
  border-color: var(--accent);
  background: #1d2a45;
}

.settings-group {
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}

.settings-group h3 {
  margin: 0 0 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
}

.setting {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
  font-size: 13px;
}

.setting.wide {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
}

.setting select,
.setting input[type='text'] {
  min-width: 180px;
}

.setting input[type='checkbox'] {
  width: 16px;
  height: 16px;
  accent-color: var(--accent);
}

.token-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.token {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 6px 8px;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 11px;
  background: #0e1015;
  border: 1px solid var(--border);
  border-radius: 6px;
}

.update-meta {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 14px;
  margin: 12px 0;
  font-size: 13px;
}

.update-meta dt {
  color: var(--muted);
}

.update-meta dd {
  margin: 0;
}

.update-notes {
  padding: 10px 12px;
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
}

.sync-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  padding: 8px 16px;
  font-size: 13px;
  color: #ffe0b2;
  background: rgba(240, 180, 41, 0.1);
  border-bottom: 1px solid rgba(240, 180, 41, 0.35);
}

.sync-bar.danger {
  color: #ffb4b4;
  background: rgba(255, 92, 92, 0.1);
  border-bottom-color: rgba(255, 92, 92, 0.4);
}

.sync-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tag.suspicious {
  color: var(--warn);
  background: rgba(240, 180, 41, 0.14);
}

.merge-report {
  margin-top: 14px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
}

.merge-title {
  font-size: 13px;
  margin-bottom: 6px;
}

.merge-report ul {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
}

.merge-report li {
  margin: 3px 0;
}

.backup-item.bad {
  border-color: var(--danger);
  background: rgba(255, 92, 92, 0.06);
}

.alarm {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  padding: 10px 12px;
  font-size: 13px;
  color: #ffb4b4;
  background: rgba(255, 92, 92, 0.08);
  border: 1px solid var(--danger);
  border-radius: 8px;
}

/* 列表项正在载入：右侧小转圈 */
.item.loading::after {
  content: '';
  position: absolute;
  right: 10px;
  top: 50%;
  width: 10px;
  height: 10px;
  margin-top: -5px;
  border: 1.5px solid rgba(255, 255, 255, 0.22);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}

.card h2 {
  margin: 0 0 16px;
  font-size: 18px;
}

.card label {
  display: block;
  font-size: 12px;
  color: var(--muted);
  margin: 12px 0 5px;
}

.card input,
.card textarea {
  width: 100%;
  font: inherit;
  color: inherit;
  background: #0e1015;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 9px 11px;
  font-size: 13px;
}

dl {
  margin: 0;
}

dt {
  font-size: 12px;
  color: var(--muted);
  margin-top: 14px;
}

dd {
  margin: 4px 0 0;
  font-size: 13px;
  word-break: break-all;
}

.pw {
  font-family: ui-monospace, Consolas, monospace;
  background: #0e1015;
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 3px 8px;
}

.notes {
  white-space: pre-wrap;
}
</style>
