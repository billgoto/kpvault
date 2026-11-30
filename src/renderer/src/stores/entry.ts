import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { toPlain } from '../api/plain'
import { useUiStore } from './ui'
import { t } from '../i18n'
import { RECYCLE_RE } from '../../../shared/recycle'
import type { EntryDetail, EntrySummary, NewEntry } from '../../../shared/types'

export type EntryMode = 'view' | 'new' | 'edit'

export type PromptMode = 'createGroup' | 'moveEntry' | 'renameGroup'

export interface PromptState {
  mode: PromptMode
  value: string
  entryPath?: string
  fromGroup?: string
  title: string
  hint: string
  /**
   * 是否显示「新建子组」开关。移动条目的目标是已有分组，默认不显示；
   * 新建 / 重命名分组时才有意义（改名本来就允许改成新名字）。
   */
  allowCreate?: boolean
}

/**
 * 条目域：库索引、条目视图（选中/详情/表单）、搜索与分组。
 *
 * `entries` 是**索引的唯一所有者**——解锁、写入、恢复、合并、外部变更载入
 * 都通过 `setEntries` 写这里，避免多处各存一份导致列表不同步。
 * 浏览器扩展写入后主进程推 `vault:entriesChanged`，也是写到这儿。
 */
export const useEntryStore = defineStore('entry', () => {
  const ui = useUiStore()

  // ---- 索引 ----
  const entries = ref<EntrySummary[]>([])
  /**
   * 库里**没有任何条目**的分组（主进程给的名单）。
   *
   * 索引是 `export -f csv` 的产物，空组根本不在里面 —— 不单独记一份，
   * 用户建完分组就会看到"什么都没发生"（实际库里有，只是没条目）。
   */
  const emptyGroups = ref<string[]>([])

  // ---- 条目视图状态 ----
  const mode = ref<EntryMode>('view')
  const selected = ref<EntrySummary | null>(null)
  const detail = ref<EntryDetail | null>(null)
  const plainPassword = ref('')
  const showPassword = ref(false)
  const confirmDelete = ref(false)
  const form = ref<NewEntry>({ group: '', title: '', username: '', password: '', url: '', notes: '' })

  // ---- 搜索 / 分组 / 回收站 ----
  const query = ref('')
  /** 备注搜索的命中路径；null 表示未做备注搜索 */
  const notesHits = ref<string[] | null>(null)
  const notesTruncated = ref(false)
  /** 删除分组前的二次确认 */
  const confirmGroup = ref<{ group: string; count: number } | null>(null)
  /** 回收站里彻底删除的确认 */
  /** 分组输入框（新建分组 / 移动条目 / 重命名分组共用） */
  const prompt = ref<PromptState | null>(null)

  /** 正在载入的条目路径 —— 用于在列表项上显示小转圈 */
  const loadingPath = ref('')

  /**
   * 被收起的分组（key 是分组路径，根组是 `'/'`）。
   *
   * 用 `Record` 而不是 `Set`：`ref(new Set())` 的 `.add/.delete` 不触发更新，
   * 每次还得整体替换一份，反而更容易踩坑。
   */
  const collapsed = ref<Record<string, boolean>>({})

  /** 条目读取的请求序号，防止快速点击时旧结果覆盖新结果 */
  let selectToken = 0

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
    // 空组补进来（有内容的组已经在上面的循环里出现了，不会重复）
    for (const g of emptyGroups.value) if (g && !map.has(g)) map.set(g, [])
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
  })

  /**
   * 可选的现有分组（供下拉框用）：索引里出现的组 + 空组。
   *
   * **分组只做一层**，所以这里不再补各级父组；`''`（不分组）也不在这里，
   * 由调用方决定要不要那一项 —— 新建/编辑条目时不需要它。
   */
  const groupNames = computed(() => {
    const set = new Set<string>()
    for (const e of normalEntries.value) if (e.group) set.add(e.group)
    for (const g of emptyGroups.value) if (g) set.add(g)
    return [...set].sort()
  })

  /** 是否处于筛选状态（标题搜索或备注命中）。筛选时强制展开，否则命中被折叠起来看不见 */
  const isFiltering = computed(() => query.value.trim() !== '' || notesHits.value !== null)

  /**
   * 当前分组是否收起了。
   *
   * 空组（没有条目）单独照顾：收起它时列表会整个消失，界面上看不出"这里还有个组"。
   * 所以空组默认不参与"收起"，只有「全收起」显式要求时才收。
   */
  function isCollapsed(group: string): boolean {
    if (isFiltering.value) return false // 筛选时无视折叠状态
    if ((groups.value.find(([g]) => g === group)?.[1].length ?? 0) === 0) return false
    return Boolean(collapsed.value[group])
  }

  function toggleGroup(group: string): void {
    collapsed.value = { ...collapsed.value, [group]: !collapsed.value[group] }
  }

  function expandGroup(group: string): void {
    if (!collapsed.value[group]) return
    collapsed.value = { ...collapsed.value, [group]: false }
  }

  /** 有没有收起来的分组（驱动「全展开 / 全收起」按钮的文案） */
  const anyCollapsed = computed(() => groups.value.some(([g]) => Boolean(collapsed.value[g])))

  function collapseAll(): void {
    const next: Record<string, boolean> = {}
    for (const [g] of groups.value) next[g] = true
    collapsed.value = next
  }

  function expandAll(): void {
    collapsed.value = {}
  }

  function toggleAllGroups(): void {
    if (anyCollapsed.value) expandAll()
    else collapseAll()
  }

  /** 分组输入框的文案（拆成纯字符串，模板里不用为可空对象加判断） */
  const promptTitle = computed(() => prompt.value?.title ?? '')
  const promptHint = computed(() => prompt.value?.hint ?? '')

  /**
   * 写入结果的落点：条目列表 + 空组名单一起换。
   *
   * `emptyGroups` 缺省时**沿用旧值**而不是清空 —— 只有建索引那一趟（解锁/恢复/合并）
   * 才是权威答案，其余调用点漏传不该把名单打回空。
   */
  function setEntries(list: EntrySummary[], emptyGroupsNext?: string[]): void {
    entries.value = list
    if (emptyGroupsNext) emptyGroups.value = emptyGroupsNext
  }

  /** 解锁 / 换库时清空，避免上一本库的空组名单串到新库 */
  function clearIndex(): void {
    entries.value = []
    emptyGroups.value = []
  }

  function resetView(): void {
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
      await ui.runAction('load', t('entry.loading', { title: e.title }), async () => {
        const r = await window.api.vault.show(e.path, false)
        if (token !== selectToken) return // 用户已切到别的条目，丢弃这次结果
        if (r.ok && r.detail) detail.value = r.detail
        else ui.error = r.message ?? t('entry.loadFailed')
      })
    } catch (err) {
      if (token === selectToken) ui.error = err instanceof Error ? err.message : t('entry.loadFailed')
    } finally {
      if (token === selectToken) loadingPath.value = ''
    }
  }

  /**
   * 新建条目。
   * `group` 传了就预填到该分组 —— 侧栏每个分组标题右侧的「＋」走的就是这条路，
   * 语义是「在当前分组下新建账号密码」，而不是新建分组。
   */
  function startNew(group?: string): void {
    selectToken += 1 // 作废进行中的读取
    resetView()
    mode.value = 'new'
    form.value = {
      // 不带分组时默认第一个分组；库里还没有任何分组就留空（不分组）
      group: group ?? groupNames.value[0] ?? '',
      title: '',
      username: '',
      password: '',
      url: '',
      notes: '',
    }
    if (group) expandGroup(group)
  }

  function startEdit(): void {
    if (!detail.value) return
    mode.value = 'edit'
    // 编辑态也允许换分组：form.group 与原来不同时，保存走「移动」而不是 `edit`（见 saveEntry）
    form.value = {
      group: detail.value.path.includes('/') ? detail.value.path.split('/').slice(0, -1).join('/') : '',
      title: detail.value.title,
      username: detail.value.username,
      password: '', // 留空表示不改密码
      url: detail.value.url,
      notes: detail.value.notes,
    }
  }

  /** 取写入结果里的空组名单；没给就沿用当前值 */
  function applyWrite(r: { entries?: EntrySummary[]; emptyGroups?: string[] }): void {
    if (r.entries) setEntries(r.entries, r.emptyGroups)
  }

  async function saveEntry(): Promise<void> {
    ui.error = ''
    try {
      if (mode.value === 'new') {
        await ui.runAction('save', t('entry.saveProgress'), async () => {
          // 必须展开成普通对象：form 是 ref 的响应式 Proxy，直接传 IPC 会抛
          // "An object could not be cloned."，且不会自动显示，表现为点了没反应
          const r = await window.api.vault.add(toPlain(form.value))
          if (!r.ok) {
            ui.error = r.message ?? t('entry.saveFailed')
            return
          }
          applyWrite(r)
          // 新建的条目落在可能收起的分组里，不收起来用户会以为"没保存成功"
          const target = form.value.group
          if (target) expandGroup(target)
          resetView()
          ui.flash(t('entry.created'))
        })
      } else if (mode.value === 'edit' && detail.value) {
        const cur = detail.value
        const pathGroup = cur.path.includes('/') ? cur.path.split('/').slice(0, -1).join('/') : ''
        /** 编辑态换了分组 → 保存分两步：先改字段（CLI 的 edit 不能改路径），再 mv 过去 */
        const targetGroup = form.value.group.trim().replace(/^\/+|\/+$/g, '')
        const moved = targetGroup !== pathGroup

        const patch: Record<string, string> = {}
        if (form.value.username !== detail.value.username) patch.username = form.value.username
        if (form.value.url !== detail.value.url) patch.url = form.value.url
        if (form.value.notes !== detail.value.notes) patch.notes = form.value.notes
        if (form.value.title !== detail.value.title) patch.title = form.value.title
        if (form.value.password !== '') patch.password = form.value.password

        if (Object.keys(patch).length === 0 && !moved) {
          mode.value = 'view'
          return
        }
        await ui.runAction('save', t('entry.editProgress'), async () => {
          // 两步共用一个 label，但只算一次写：先 edit 改字段、再 mv 换组（各是一次 CLI 解密）
          if (Object.keys(patch).length > 0) {
            const r = await window.api.vault.edit(cur.path, patch)
            if (!r.ok) {
              ui.error = r.message ?? t('entry.saveFailed')
              return
            }
            applyWrite(r)
          }
          if (moved) {
            // 改名后路径已经变了（末段是新标题），mv 的入参要用新路径
            const newTitle = patch.title ?? cur.title
            const fromPath = pathGroup ? `${pathGroup}/${newTitle}` : newTitle
            const r = await window.api.vault.moveEntry({ entryPath: fromPath, targetGroup })
            if (!r.ok) {
              ui.error = r.message ?? t('entry.saveFailed')
              applyWrite(r)
              return
            }
            applyWrite(r)
            if (targetGroup) expandGroup(targetGroup)
          }
          const keepTitle = form.value.title
          resetView()
          const again = entries.value.find((x) => x.path === (moved ? (targetGroup ? `${targetGroup}/${keepTitle}` : keepTitle) : cur.path))
            ?? entries.value.find((x) => x.title === keepTitle)
          if (again) await selectEntry(again)
          ui.flash(moved ? t('entry.moved') : t('entry.saved'))
        })
      }
    } catch (err) {
      // 兜底：IPC 层异常（如对象不可克隆）不会走 r.ok 分支，必须在这里显示
      ui.error = err instanceof Error ? err.message : t('entry.saveFailedUnknown')
    }
  }

  async function copyPassword(e: EntrySummary | null): Promise<void> {
    if (!e) return
    try {
      await ui.runAction('copy', t('entry.copyProgress'), async () => {
        const r = await window.api.vault.copyPassword(e.path)
        if (!r.ok) {
          ui.error = r.message ?? t('entry.copyFailed')
          return
        }
        ui.flash(t('entry.pwCopied'))
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('entry.copyFailed')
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
      await ui.runAction('reveal', t('entry.revealProgress'), async () => {
        const r = await window.api.vault.show(cur.path, true)
        if (r.ok && r.detail?.password !== undefined) {
          plainPassword.value = r.detail.password
          showPassword.value = true
        } else {
          ui.error = r.message ?? t('entry.readFailed')
        }
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('entry.readFailed')
    }
  }

  async function doDelete(): Promise<void> {
    const cur = detail.value
    if (!cur) return
    try {
      await ui.runAction('delete', t('entry.deleteProgress'), async () => {
        const r = await window.api.vault.remove(cur.path)
        if (!r.ok) {
          ui.error = r.message ?? t('entry.deleteFailed')
          return
        }
        applyWrite(r)
        resetView()
        ui.flash(t('entry.deleted'))
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('entry.deleteFailed')
    } finally {
      confirmDelete.value = false
    }
  }

  async function searchNotes(): Promise<void> {
    const term = query.value.trim()
    if (!term) {
      ui.error = t('entry.searchNeedTerm')
      return
    }
    ui.error = ''
    try {
      await ui.runAction('search', t('entry.searchProgress'), async () => {
        const r = await window.api.vault.search(term)
        if (!r.ok) {
          ui.error = r.message ?? t('entry.searchFailed')
          return
        }
        notesHits.value = r.paths ?? []
        notesTruncated.value = r.truncated ?? false
        ui.flash(notesHits.value.length > 0 ? t('entry.notesHit', { n: notesHits.value.length }) : t('entry.notesNoHit'))
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('entry.searchFailed')
    }
  }

  function clearSearch(): void {
    query.value = ''
    notesHits.value = null
    notesTruncated.value = false
  }

  /**
   * 新建分组。分组只做一层，不需要父组参数 —— 参数留着只是为了调用点签名统一
   * （全局快捷键 `Ctrl+Shift+N` 与侧栏工具条都是无参调用）。
   */
  function openCreateGroup(): void {
    prompt.value = {
      mode: 'createGroup',
      value: '',
      title: t('entry.promptNewGroup'),
      hint: t('entry.promptNewGroupHint'),
    }
  }

  function openRenameGroup(group: string): void {
    prompt.value = {
      mode: 'renameGroup',
      value: group,
      fromGroup: group,
      title: t('entry.promptRename', { group }),
      hint: t('entry.promptRenameHint'),
    }
  }

  function openMove(entry: { path: string; title: string; group?: string }): void {
    // 详情对象没有 group 字段，从路径反推（去掉末段）
    const group = entry.group ?? entry.path.split('/').slice(0, -1).join('/')
    prompt.value = {
      mode: 'moveEntry',
      value: group,
      entryPath: entry.path,
      title: t('entry.promptMove', { title: entry.title }),
      // 「新建子组」只在建分组时出现：移动条目的目标是已有分组，从列表里选更不容易打错
      hint: t('entry.promptMoveHint'),
      allowCreate: false,
    }
  }

  async function submitPrompt(): Promise<void> {
    const p = prompt.value
    if (!p) return
    ui.error = ''
    try {
      await ui.runAction('group', p.mode === 'createGroup' ? t('entry.createGroupProgress') : t('entry.moveProgress'), async () => {
        const r =
          p.mode === 'createGroup'
            ? await window.api.vault.createGroup({ groupPath: p.value })
            : p.mode === 'renameGroup'
              ? await window.api.vault.renameGroup({ fromGroup: p.fromGroup ?? '', toGroup: p.value })
              : await window.api.vault.moveEntry({ entryPath: p.entryPath ?? '', targetGroup: p.value })
        if (!r.ok) {
          ui.error = r.message ?? t('entry.opFailed')
          return
        }
        applyWrite(r)
        prompt.value = null

        if (p.mode === 'createGroup') {
          expandGroup(p.value) // 新组默认展开（空组不会自己收起来，但用户可能刚「全收起」过）
          ui.flash(t('entry.groupCreated'))
        } else if (p.mode === 'moveEntry') {
          expandGroup(p.value) // 移动到的目标组可能正收起着
        } else if (p.mode === 'renameGroup') {
          // 折叠状态是按分组名做 key 的，改名后旧 key 作废，否则新名字带着旧名字的折叠状态（或反之）
          const next: Record<string, boolean> = {}
          for (const [k, v] of Object.entries(collapsed.value)) {
            if (k === p.fromGroup || k.startsWith(`${p.fromGroup ?? ''}/`)) {
              next[k.replace(p.fromGroup ?? '', p.value)] = v
            } else {
              next[k] = v
            }
          }
          collapsed.value = next
          expandGroup(p.value)
        }

        if (p.mode === 'renameGroup') {
          // 改名后原路径失效，按标题找回当前条目；找不到就清空右侧
          const keepTitle = detail.value?.title
          if (keepTitle) {
            const again = entries.value.find((x) => x.title === keepTitle)
            if (again) await selectEntry(again)
            else resetView()
          }
          ui.flash(t('entry.renamed', { name: p.value }))
        } else if (p.mode === 'moveEntry' && p.entryPath && detail.value?.path === p.entryPath) {
          // 移动的是当前查看的条目时，路径已变，按标题找回并刷新详情
          const title = detail.value.title
          const again = entries.value.find((x) => x.title === title)
          if (again) await selectEntry(again)
          else resetView()
        }

        if (p.mode !== 'renameGroup') {
          ui.flash(p.mode === 'createGroup' ? t('entry.groupCreated') : t('entry.moved'))
        }
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('entry.opFailed')
    }
  }

  function askRemoveGroup(group: string): void {
    const count = entries.value.filter((e) => e.group === group || e.group.startsWith(`${group}/`)).length
    confirmGroup.value = { group, count }
  }

  async function doRemoveGroup(): Promise<void> {
    const c = confirmGroup.value
    if (!c) return
    ui.error = ''
    try {
      await ui.runAction('group', t('entry.deleteGroupProgress'), async () => {
        const r = await window.api.vault.removeGroup({ groupPath: c.group })
        if (!r.ok) {
          ui.error = r.message ?? t('entry.deleteFailed')
          return
        }
        applyWrite(r)
        if (detail.value?.path.startsWith(`${c.group}/`)) resetView()
        ui.flash(c.count > 0 ? t('entry.groupDeletedMany', { n: c.count }) : t('entry.groupDeleted'))
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('entry.deleteFailed')
    } finally {
      confirmGroup.value = null
    }
  }

  return {
    entries,
    mode,
    selected,
    detail,
    plainPassword,
    showPassword,
    confirmDelete,
    form,
    query,
    notesHits,
    notesTruncated,
    confirmGroup,
    prompt,
    loadingPath,
    collapsed,
    isFiltering,
    anyCollapsed,
    isCollapsed,
    toggleGroup,
    expandGroup,
    collapseAll,
    expandAll,
    toggleAllGroups,
    normalEntries,
    filtered,
    groups,
    groupNames,
    emptyGroups,
    promptTitle,
    promptHint,
    setEntries,
    clearIndex,
    resetView,
    selectEntry,
    startNew,
    startEdit,
    saveEntry,
    copyPassword,
    revealPassword,
    doDelete,
    searchNotes,
    clearSearch,
    openCreateGroup,
    openRenameGroup,
    openMove,
    submitPrompt,
    askRemoveGroup,
    doRemoveGroup,
  }
})
