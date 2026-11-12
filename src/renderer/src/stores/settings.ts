import { ref } from 'vue'
import { defineStore } from 'pinia'
import { useBackupStore } from './backup'
import { useSyncStore } from './sync'
import { useUiStore } from './ui'
import type { AppSettings, BrowserBridgeState, SettingsPatch, UpdateState } from '../../../shared/types'

/**
 * 设置域：会话/窗口/快捷键/更新源/浏览器配对 + L1 更新检查。
 *
 * 改动即时生效（主进程改完回一条最新的 settings），所以这里不做"草稿-保存"，
 * 每个控件直接 patch。唯一例外是清单地址：输入框要边打字边显示，用 draft。
 */
export const useSettingsStore = defineStore('settings', () => {
  const ui = useUiStore()
  const backup = useBackupStore()
  const sync = useSyncStore()

  const open = ref(false)
  const settings = ref<AppSettings | null>(null)
  const browser = ref<BrowserBridgeState | null>(null)
  const updateBaseUrlDraft = ref('')

  // ---- 更新（L1） ----
  const update = ref<UpdateState>({ enabled: false, currentVersion: '', status: 'disabled' })
  const updateOpen = ref(false)

  async function load(): Promise<void> {
    try {
      settings.value = await window.api.vault.getSettings()
      updateBaseUrlDraft.value = settings.value.updateBaseUrl
      browser.value = await window.api.vault.browserState()
    } catch (err) {
      ui.flash(err instanceof Error ? err.message : '读取设置失败')
    }
  }

  /** 四个面板互斥：打开设置就关掉其它面板，避免叠在一起 */
  async function openPanel(): Promise<void> {
    backup.open = false
    sync.conflictOpen = false
    updateOpen.value = false
    open.value = true
    await load()
  }

  async function apply(patch: SettingsPatch): Promise<void> {
    try {
      settings.value = await window.api.vault.patchSettings(patch)
      updateBaseUrlDraft.value = settings.value.updateBaseUrl
    } catch (err) {
      ui.flash(err instanceof Error ? err.message : '保存设置失败')
    }
  }

  function onIdleChange(e: Event): void {
    const v = Number((e.target as HTMLSelectElement).value)
    void apply({ idleTimeoutMs: v })
  }

  function onCloseChange(e: Event): void {
    void apply({ closeToTray: (e.target as HTMLSelectElement).value === 'tray' })
  }

  function onGlobalShortcutChange(e: Event): void {
    void apply({ globalShortcut: (e.target as HTMLInputElement).checked })
  }

  function onUpdateEnabledChange(e: Event): void {
    void apply({ updateEnabled: (e.target as HTMLInputElement).checked })
  }

  function onUpdateBaseUrlChange(): void {
    void apply({ updateBaseUrl: updateBaseUrlDraft.value })
  }

  async function onBrowserToggle(e: Event): Promise<void> {
    const on = (e.target as HTMLInputElement).checked
    try {
      browser.value = await window.api.vault.setBrowserEnabled(on)
      if (on && browser.value && !browser.value.running) {
        ui.flash(browser.value.message ?? '本地桥启动失败')
      }
    } catch (err) {
      ui.flash(err instanceof Error ? err.message : '切换失败')
    }
  }

  async function regenBrowserToken(): Promise<void> {
    browser.value = await window.api.vault.regenerateBrowserToken()
    ui.flash('令牌已更换，需要在扩展里重新配对')
  }

  async function copyBrowserToken(): Promise<void> {
    const token = browser.value?.token
    if (!token) return
    const r = await window.api.vault.copyText(token)
    ui.flash(r.ok ? '令牌已复制（共 64 个字符）' : (r.message ?? '复制失败'))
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

  async function checkUpdate(): Promise<void> {
    ui.error = ''
    try {
      await ui.runAction('update', '正在检查更新…', async () => {
        const r = await window.api.vault.checkUpdate(true)
        update.value = r
        if (r.status === 'available') {
          updateOpen.value = true
          ui.flash(`发现新版本 v${r.latest}`)
        } else if (r.status === 'up-to-date') {
          ui.flash('已是最新版本')
        } else if (r.status === 'too-old') {
          updateOpen.value = true
        } else if (r.status === 'disabled') {
          ui.flash('未配置更新源')
        } else {
          ui.flash(`检查失败：${r.message ?? '未知原因'}`)
        }
      })
    } catch (err) {
      ui.flash(err instanceof Error ? err.message : '检查失败')
    }
  }

  async function openReleasePage(url?: string): Promise<void> {
    const target = url ?? update.value.releasePage
    if (!target) {
      ui.flash('清单里没有发布页地址')
      return
    }
    const r = await window.api.vault.openReleasePage(target)
    if (!r.ok) ui.flash(r.message ?? '无法打开链接')
  }

  return {
    open,
    settings,
    browser,
    updateBaseUrlDraft,
    update,
    updateOpen,
    load,
    openPanel,
    apply,
    onIdleChange,
    onCloseChange,
    onGlobalShortcutChange,
    onUpdateEnabledChange,
    onUpdateBaseUrlChange,
    onBrowserToggle,
    regenBrowserToken,
    copyBrowserToken,
    openExtensionFolder,
    refreshUpdateState,
    checkUpdate,
    openReleasePage,
  }
})
