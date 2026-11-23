import { ref } from 'vue'
import { defineStore } from 'pinia'
import { useEntryStore } from './entry'
import { useSessionStore } from './session'
import { useUiStore } from './ui'
import { t } from '../i18n'
import type { BackupEntry } from '../../../shared/types'

/**
 * 备份域：列表 / 立即备份 / 抽检 / 恢复。
 *
 * 恢复的顺序是硬要求（§4.3.5）：主进程先校验备份可读、再把当前库另存为
 * `pre-restore-*`，最后才覆盖——否则一个坏备份会把好库顶掉。
 * 面板这边只负责把结果反映到界面。
 */
export const useBackupStore = defineStore('backup', () => {
  const ui = useUiStore()
  const entry = useEntryStore()
  const session = useSessionStore()

  const open = ref(false)
  const backups = ref<BackupEntry[]>([])
  const dir = ref('')
  /** 面板内自己的错误行（与全局 error 分开，避免和详情区的提示互相覆盖） */
  const error = ref('')
  const confirmRestore = ref('')

  async function refresh(): Promise<void> {
    error.value = ''
    try {
      const r = await window.api.vault.listBackups()
      if (!r.ok) {
        error.value = r.message ?? t('backupStore.readFailed')
        return
      }
      backups.value = r.entries ?? []
      dir.value = r.dir ?? ''
    } catch (err) {
      error.value = err instanceof Error ? err.message : t('backupStore.readFailed')
    }
  }

  async function openPanel(): Promise<void> {
    open.value = true
    confirmRestore.value = ''
    await refresh()
  }

  async function backupNow(): Promise<void> {
    error.value = ''
    try {
      await ui.runAction('backup', t('backupStore.progress'), async () => {
        const r = await window.api.vault.backupNow()
        if (!r.ok) {
          error.value = r.message ?? t('backupStore.failed')
          return
        }
        await refresh()
        ui.flash(t('backupStore.done'))
      })
    } catch (err) {
      error.value = err instanceof Error ? err.message : t('backupStore.failed')
    }
  }

  /** 抽检一份（一次解密）；结果写进会话，主界面常驻红条据此显示 */
  async function checkBackup(): Promise<void> {
    error.value = ''
    try {
      await ui.runAction('check', t('backupStore.checkProgress'), async () => {
        const r = await window.api.vault.checkBackup()
        if (!r.ok) {
          error.value = r.message ?? t('backupStore.checkFailed')
          return
        }
        if (!r.state) {
          error.value = t('backupStore.nothingToCheck')
          return
        }
        session.backupAlarm = r.state.ok ? null : r.state
        await refresh()
        ui.flash(r.state.ok ? t('backupStore.checkOk') : t('backupStore.checkBad'))
      })
    } catch (err) {
      error.value = err instanceof Error ? err.message : t('backupStore.checkFailed')
    }
  }

  function openFolder(): void {
    void window.api.vault.openBackupFolder()
  }

  async function restore(id: string): Promise<void> {
    // 两次点击确认：恢复会覆盖当前库
    if (confirmRestore.value !== id) {
      confirmRestore.value = id
      return
    }
    error.value = ''
    try {
      await ui.runAction('restore', t('backupStore.restoreProgress'), async () => {
        const r = await window.api.vault.restoreBackup(id)
        if (!r.ok) {
          error.value = r.message ?? t('backupStore.restoreFailed')
          return
        }
        entry.setEntries(r.entries ?? entry.entries)
        confirmRestore.value = ''
        open.value = false
        entry.resetView()
        ui.flash(t('backupStore.restored'))
      })
    } catch (err) {
      error.value = err instanceof Error ? err.message : t('backupStore.restoreFailed')
    }
  }

  return { open, backups, dir, error, confirmRestore, refresh, openPanel, backupNow, checkBackup, openFolder, restore }
})
