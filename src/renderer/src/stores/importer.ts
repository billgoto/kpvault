import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { useEntryStore } from './entry'
import { useUiStore } from './ui'
import { t } from '../i18n'
import type { CsvImportPreview, CsvImportResult } from '../../../shared/types'

/**
 * CSV 导入域：选文件 → 预览 → 选目标分组 → 逐条写入。
 *
 * **密码不经过这里**：主进程解析完只回传"标题/用户名/URL/有没有密码"，
 * 明文密码留在主进程内存里，导入完成或锁屏即清空。
 *
 * 耗时全部走 `ui.runAction`：写入期间主进程会推 `vault:progress`，
 * 遮罩上会显示 x/N（每条约 1 秒的独立解密，不给进度用户会以为卡死）。
 */
export const useImportStore = defineStore('importer', () => {
  const ui = useUiStore()
  const entry = useEntryStore()

  const open = ref(false)
  const preview = ref<CsvImportPreview | null>(null)
  const result = ref<CsvImportResult | null>(null)
  /** 目标分组；空串表示根组 */
  const group = ref(t('importer.groupDefault'))
  const error = ref('')

  /** 估算耗时（每条约 1 秒），让用户点「开始导入」前有心理准备 */
  const estimate = computed(() => {
    const n = preview.value?.total ?? 0
    if (n === 0) return ''
    if (n < 60) return t('importer.estimateSeconds', { n })
    return t('importer.estimateMinutes', { n: Math.round(n / 6) / 10 })
  })

  function openPanel(): void {
    open.value = true
    error.value = ''
  }

  function close(): void {
    open.value = false
    // 关掉面板就把预览清掉：再打开时应该是干净的起点，避免误点"开始导入"导入上一次的文件
    preview.value = null
    result.value = null
    error.value = ''
  }

  async function pick(): Promise<void> {
    error.value = ''
    result.value = null
    preview.value = null
    try {
      await ui.runAction('importPick', t('importer.readProgress'), async () => {
        const r = await window.api.vault.importCsvPick()
        if (r.canceled) return
        if (!r.ok || !r.preview) {
          error.value = r.message ?? t('importer.readFailed')
          return
        }
        preview.value = r.preview
        // 文件自带分组时默认"原样还原"（前缀留空）；否则落到「导入」组，避免污染根组
        group.value = r.preview.hasGroupColumn ? '' : t('importer.groupDefault')
      })
    } catch (err) {
      error.value = err instanceof Error ? err.message : t('importer.readFailed')
    }
  }

  async function run(): Promise<void> {
    const p = preview.value
    if (!p) return
    error.value = ''
    result.value = null
    try {
      await ui.runAction('import', t('importer.importProgress', { n: p.total }), async () => {
        const r = await window.api.vault.importCsvRun(group.value)
        result.value = r
        if (!r.ok) {
          error.value = r.message ?? t('importer.failed')
          return
        }
        // 索引以主进程为准（它刚重建过）
        entry.setEntries(r.entries ?? entry.entries)
        preview.value = null
        const parts = [t('importer.done', { n: r.imported ?? 0 })]
        if (r.renamed) parts.push(t('importer.renamed', { n: r.renamed }))
        if (r.failed) parts.push(t('importer.failedCount', { n: r.failed }))
        ui.flash(parts.join('，'))
      })
    } catch (err) {
      error.value = err instanceof Error ? err.message : t('importer.failed')
    }
  }

  return { open, preview, result, group, error, estimate, openPanel, close, pick, run }
})
