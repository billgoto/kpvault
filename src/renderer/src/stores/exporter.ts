import { ref } from 'vue'
import { defineStore } from 'pinia'
import { useEntryStore } from './entry'
import { useUiStore } from './ui'
import type { CsvExportResult } from '../../../shared/types'

/**
 * CSV 导出域。
 *
 * 导出的是**明文**（含密码列），所以：
 *  - 落盘位置由用户在系统保存对话框里自己选，主进程只负责写；
 *  - 结果把完整路径回显出来，并给一个"打开所在目录"，避免用户忘了自己存到哪；
 *  - 主进程自己记住最近一次路径，渲染层不传路径给外壳（不给任意路径开文件管理器）。
 */
export const useExportStore = defineStore('exporter', () => {
  const ui = useUiStore()
  const entry = useEntryStore()

  const open = ref(false)
  const result = ref<CsvExportResult | null>(null)
  const error = ref('')

  /** 导出条数按索引里的可见条目估算（回收站已剔除；实际以主进程为准） */
  const estimate = (): number => entry.normalEntries.length

  function openPanel(): void {
    open.value = true
    error.value = ''
    result.value = null
  }

  function close(): void {
    open.value = false
    result.value = null
    error.value = ''
  }

  async function run(): Promise<void> {
    error.value = ''
    result.value = null
    try {
      await ui.runAction('export', '正在导出（先解密一次，条目多时需要几秒）…', async () => {
        const r = await window.api.vault.exportCsv()
        if (r.canceled) return
        if (!r.ok) {
          error.value = r.message ?? '导出失败'
          return
        }
        result.value = r
        ui.flash(`已导出 ${r.count ?? 0} 条到 ${r.path ?? '文件'}`)
      })
    } catch (err) {
      error.value = err instanceof Error ? err.message : '导出失败'
    }
  }

  async function openFolder(): Promise<void> {
    const r = await window.api.vault.openExportFolder()
    if (!r.ok) error.value = '文件可能已被移动或删除'
  }

  return { open, result, error, estimate, openPanel, close, run, openFolder }
})
