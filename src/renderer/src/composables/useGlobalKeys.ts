import { onMounted, onUnmounted } from 'vue'
import { useEntryStore } from '../stores/entry'
import { useSessionStore } from '../stores/session'

/**
 * 应用内快捷键（§4.9）。
 * 规则：输入框内只放行 Esc / Ctrl+F / Ctrl+L，其余（Delete、Ctrl+C）不拦截，
 * 否则用户没法正常编辑文本。
 *
 * Ctrl+C 只在**没有选中文本**时接管，否则会破坏"复制一段文字"的正常行为。
 */
export function useGlobalKeys(): void {
  const session = useSessionStore()
  const entry = useEntryStore()

  function focusSearch(): void {
    const el = document.getElementById('search-input') as HTMLInputElement | null
    el?.focus()
    el?.select()
  }

  function onKeydown(e: KeyboardEvent): void {
    const mod = e.ctrlKey || e.metaKey
    const el = e.target as HTMLElement | null
    const inField = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')

    if (e.key === 'Escape') {
      if (entry.prompt) {
        entry.prompt = null
        e.preventDefault()
      } else if (entry.mode !== 'view') {
        entry.resetView()
        e.preventDefault()
      } else if (entry.query || entry.notesHits) {
        entry.clearSearch()
        e.preventDefault()
      }
      return
    }

    if (!session.unlocked) return

    if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      focusSearch()
      return
    }
    if (mod && e.key.toLowerCase() === 'l') {
      e.preventDefault()
      void session.lock()
      return
    }

    // 表单编辑中不接管其余快捷键，避免误丢正在填的内容
    if (entry.mode !== 'view' || inField) return

    if (mod && e.shiftKey && e.key.toLowerCase() === 'n') {
      e.preventDefault()
      entry.openCreateGroup()
      return
    }
    if (mod && e.key.toLowerCase() === 'n') {
      e.preventDefault()
      entry.startNew()
      return
    }
    if (mod && e.key.toLowerCase() === 'c' && entry.selected && !window.getSelection()?.toString()) {
      e.preventDefault()
      void entry.copyPassword(entry.selected)
      return
    }
    if (e.key === 'Delete' && entry.selected) {
      e.preventDefault()
      entry.confirmDelete = true
    }
  }

  onMounted(() => window.addEventListener('keydown', onKeydown))
  onUnmounted(() => window.removeEventListener('keydown', onKeydown))
}
