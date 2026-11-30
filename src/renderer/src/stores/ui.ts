import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { usePending } from '../composables/usePending'
import { t } from '../i18n'
import type { ProgressEvent } from '../../../shared/types'

/**
 * 操作键：驱动按钮上的内联转圈与文案。
 * 每个走 CLI 的入口一个 key（§10.5.6 的表），新增功能必须同步补一条。
 */
export type ActionKey =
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
  | 'importPick'
  | 'import'
  | 'export'
  | 'purge'
  | 'backup'
  | 'restore'
  | 'check'
  | 'reload'
  | 'merge'
  | 'update'
  | 'davRestore'
  | 'changePassword'

/**
 * 全局界面反馈：耗时状态、错误行、toast、长任务进度。
 *
 * 这里的 `error` 是**全应用唯一**的错误行（首屏、侧栏、各面板共用），
 * 与拆分前一致：任何操作失败都写到同一条，避免界面上同时挂三处红字。
 */
export const useUiStore = defineStore('ui', () => {
  const pending = usePending()
  /** 立即为 true —— 只用于禁用按钮、防连点 */
  const busy = pending.active
  /** 延迟 150ms 且最短停留 300ms —— 只驱动视觉 */
  const showPending = pending.visible
  const pendingLabel = pending.label

  const action = ref<ActionKey | null>(null)
  /** 长任务进度（重命名分组会逐条 mv，每条一次解密） */
  const progress = ref<ProgressEvent | null>(null)
  const toast = ref('')
  const error = ref('')

  let toastTimer: number | null = null

  /** 遮罩里显示的文案：有进度就带上 x/N，让用户知道在动而不是卡死 */
  const currentLabel = computed(() => {
    const p = progress.value
    if (p && p.total > 1) return p.label + t('ui.progressSuffix', { done: p.done, total: p.total })
    return pendingLabel.value
  })

  async function runAction<T>(key: ActionKey, label: string, task: () => Promise<T>): Promise<T> {
    action.value = key
    try {
      return await pending.run(label, task)
    } finally {
      progress.value = null
      if (action.value === key) action.value = null
      /**
       * 解锁 / 建库要把遮罩**立刻**撤掉，不等 300ms 最短停留。
       *
       * `usePending` 的最短停留是为了让"一闪而过"的转圈不至于像故障，
       * 但这两个动作结束时页面会直接切走（解锁页 → 主界面），
       * 多留的那几百毫秒就变成"输入完密码干等"，正是"解锁慢"的主观来源。
       */
      if (key === 'unlock' || key === 'create') pending.reset()
    }
  }

  function flash(msg: string): void {
    toast.value = msg
    if (toastTimer) window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => (toast.value = ''), 4000)
  }

  /** 组件卸载时清计时器 */
  function disposeToast(): void {
    if (toastTimer) window.clearTimeout(toastTimer)
    toastTimer = null
  }

  return {
    busy,
    showPending,
    action,
    progress,
    toast,
    error,
    currentLabel,
    runAction,
    flash,
    disposeToast,
  }
})
