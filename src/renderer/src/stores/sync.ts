import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { useEntryStore } from './entry'
import { useUiStore } from './ui'
import { t } from '../i18n'
import type { ConflictCopy, MergeReport, SyncState } from '../../../shared/types'

/**
 * 同步域：外部变更提示 + 冲突副本合并。
 *
 * 外部变更**只提示不自动载入**（§4.3）：同步工具可能刚写了一半，
 * 自动载入会把用户正在看的内容换掉。合并前主进程强制备份。
 */
export const useSyncStore = defineStore('sync', () => {
  const ui = useUiStore()
  const entry = useEntryStore()

  const state = ref<SyncState>({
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

  const pendingExternalChange = computed(() => state.value.pendingExternalChange)
  const conflicts = computed(() => state.value.conflicts)
  const localWritesSinceKnown = computed(() => state.value.localWritesSinceKnown)
  /** 顶部提示条是否需要出现 */
  const hasNotice = computed(() => pendingExternalChange.value || conflicts.value.length > 0)

  function setState(s: SyncState): void {
    state.value = s
  }

  async function refresh(): Promise<void> {
    try {
      state.value = await window.api.vault.syncState()
    } catch {
      /* 状态读取失败不影响主流程 */
    }
  }

  async function reloadExternal(): Promise<void> {
    ui.error = ''
    try {
      await ui.runAction('reload', t('syncStore.reloadProgress'), async () => {
        const r = await window.api.vault.reloadExternal()
        if (!r.ok) {
          ui.error = r.message ?? t('syncStore.reloadFailed')
          return
        }
        entry.setEntries(r.entries ?? entry.entries)
        entry.resetView()
        await refresh()
        ui.flash(t('syncStore.reloaded'))
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('syncStore.reloadFailed')
    }
  }

  function openVaultFolder(): void {
    void window.api.vault.openVaultFolder()
  }

  async function merge(c: ConflictCopy): Promise<void> {
    // 疑似副本（(2)/(3) 这类）与真实副本一样需要两次点击，不做自动合并
    if (confirmMerge.value !== c.path) {
      confirmMerge.value = c.path
      return
    }
    mergeError.value = ''
    mergeReport.value = null
    try {
      await ui.runAction('merge', t('syncStore.mergeProgress'), async () => {
        const r = await window.api.vault.mergeConflict(c.path)
        if (!r.ok) {
          mergeError.value = r.message ?? t('syncStore.mergeFailed')
          return
        }
        mergeReport.value = r
        confirmMerge.value = ''
        const l = await window.api.vault.list()
        if (l.ok) entry.setEntries(l.entries ?? entry.entries)
        entry.resetView()
        await refresh()
        ui.flash(r.merged ? t('syncStore.mergedCount', { n: r.actions?.length ?? 0 }) : t('syncStore.mergeNoChanges'))
      })
    } catch (err) {
      mergeError.value = err instanceof Error ? err.message : t('syncStore.mergeFailed')
    }
  }

  return {
    state,
    conflictOpen,
    confirmMerge,
    mergeError,
    mergeReport,
    pendingExternalChange,
    conflicts,
    localWritesSinceKnown,
    hasNotice,
    setState,
    refresh,
    reloadExternal,
    openVaultFolder,
    merge,
  }
})
