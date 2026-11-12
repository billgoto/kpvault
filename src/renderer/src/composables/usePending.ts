import { getCurrentInstance, onUnmounted, ref, type Ref } from 'vue'

export interface UsePendingOptions {
  /** 超过这个时长才显示 loading，避免快操作闪一下（默认 150ms） */
  delayMs?: number
  /** 一旦显示，至少停留这个时长，避免"闪一下就消失"（默认 300ms） */
  minVisibleMs?: number
}

export interface Pending {
  /** 真实进行中，立即为 true —— 用于禁用按钮、防重复提交 */
  active: Ref<boolean>
  /** 是否显示 loading 视觉 —— 延迟开启、最短停留 */
  visible: Ref<boolean>
  /** 当前操作的说明文案 */
  label: Ref<string>
  run<T>(label: string, task: () => Promise<T>): Promise<T>
  reset(): void
}

/**
 * 耗时操作的统一反馈原语。
 *
 * 为什么要"延迟显示 + 最短停留"：
 * - 不延迟：本地 50ms 就完成的操作会闪一下转圈，比不显示更烦；
 * - 不最短停留：刚好 160ms 完成时，转圈出现 10ms 就消失，看起来像故障闪烁。
 *
 * 本项目的一次 CLI 调用就是一次 KDF 解密（实测 100ms / 900ms 两档），
 * 所以凡是有 CLI 往返的地方都必须包一层（规则见 §10.5.6）。
 *
 * ⚠️ 返回值是普通对象，内部的 ref **在模板里不会自动解包**。
 * 用法：在 setup 中解构出顶层变量再用，例如
 * `const pending = usePending(); const show = pending.visible`，
 * 模板里写 `v-if="show"`。写成 `v-if="pending.visible"` 会恒为真。
 */
export function usePending(opts: UsePendingOptions = {}): Pending {
  const delayMs = opts.delayMs ?? 150
  const minVisibleMs = opts.minVisibleMs ?? 300

  const active = ref(false)
  const visible = ref(false)
  const label = ref('')

  let showTimer: ReturnType<typeof setTimeout> | null = null
  let hideTimer: ReturnType<typeof setTimeout> | null = null
  let shownAt = 0

  const clearShow = (): void => {
    if (showTimer) {
      clearTimeout(showTimer)
      showTimer = null
    }
  }
  const clearHide = (): void => {
    if (hideTimer) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
  }

  const start = (text: string): void => {
    clearHide()
    active.value = true
    label.value = text
    if (visible.value) return // 已在显示，保持原有计时起点
    clearShow()
    showTimer = setTimeout(() => {
      showTimer = null
      shownAt = Date.now()
      visible.value = true
    }, delayMs)
  }

  const stop = (): void => {
    active.value = false
    clearShow()
    if (!visible.value) return

    const rest = minVisibleMs - (Date.now() - shownAt)
    if (rest <= 0) {
      visible.value = false
      return
    }
    clearHide()
    hideTimer = setTimeout(() => {
      hideTimer = null
      visible.value = false
    }, rest)
  }

  const run = async <T>(text: string, task: () => Promise<T>): Promise<T> => {
    start(text)
    try {
      return await task()
    } finally {
      stop()
    }
  }

  const reset = (): void => {
    clearShow()
    clearHide()
    active.value = false
    visible.value = false
    label.value = ''
  }

  // 组件卸载时清计时器，避免定时器泄漏（在 setup 外调用时不注册）
  if (getCurrentInstance()) onUnmounted(reset)

  return { active, visible, label, run, reset }
}
