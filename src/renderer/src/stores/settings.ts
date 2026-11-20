import { ref } from 'vue'
import { defineStore } from 'pinia'
import { DEFAULT_DAV_URL } from '../../../shared/dav'
import { useBackupStore } from './backup'
import { useSyncStore } from './sync'
import { useUiStore } from './ui'
import type {
  AppSettings, BrowserBridgeState, SettingsPatch, UpdateState, WebDavPatch, WebDavSettings,
} from '../../../shared/types'

/**
 * 设置域：会话/窗口/快捷键/更新源/浏览器配对 + L1 更新检查。
 *
 * 改动即时生效（主进程改完回一条最新的 settings），所以这里不做"草稿-保存"，每个控件直接 patch。
 * 更新清单地址不在界面上暴露（内置在 config 默认值里），所以这里没有对应的 draft。
 */
export const useSettingsStore = defineStore('settings', () => {
  const ui = useUiStore()
  const backup = useBackupStore()
  const sync = useSyncStore()

  const open = ref(false)
  const settings = ref<AppSettings | null>(null)
  const browser = ref<BrowserBridgeState | null>(null)

  // ---- WebDAV 同步主库（v1.36） ----
  const dav = ref<WebDavSettings | null>(null)
  const davBusy = ref(false)
  const davMessage = ref('')

  function setDav(s: WebDavSettings): void {
    dav.value = s
  }

  async function loadDav(): Promise<void> {
    try {
      const r = await window.api.vault.webdavState()
      dav.value = r.state
      // 老配置可能"已启用但地址为空"（旧版允许不填地址就勾启用）。现在地址是下拉框，
      // 界面会显示坚果云 —— 把配置补齐，免得显示值与实际值不一致、点测试连接却报没地址。
      if (r.state.enabled && !r.state.url) void patchDav({ url: DEFAULT_DAV_URL })
    } catch {
      /* 状态读不到不影响其它设置 */
    }
  }

  async function patchDav(patch: WebDavPatch): Promise<void> {
    try {
      const r = await window.api.vault.patchWebdav(patch)
      dav.value = r.state
    } catch (err) {
      ui.flash(err instanceof Error ? err.message : '保存 WebDAV 配置失败')
    }
  }

  async function testDav(): Promise<void> {
    davBusy.value = true
    davMessage.value = ''
    try {
      const r = await window.api.vault.testWebdav()
      davMessage.value = r.ok ? '连接成功' : r.message
    } catch (err) {
      davMessage.value = err instanceof Error ? err.message : '测试失败'
    } finally {
      davBusy.value = false
    }
  }

  async function syncDav(): Promise<void> {
    davBusy.value = true
    davMessage.value = ''
    try {
      const r = await window.api.vault.syncWebdavNow()
      davMessage.value = r.message
      await loadDav()
      // 拉取成功会替换本地库，索引已经由主进程重建并推送，这里不用再动
    } catch (err) {
      davMessage.value = err instanceof Error ? err.message : '同步失败'
    } finally {
      davBusy.value = false
    }
  }

  function onDavEnabled(e: Event): void {
    const enabled = (e.target as HTMLInputElement).checked
    // 下拉框只提供预设，启用时把地址一并补上 —— 否则会出现"界面显示坚果云、配置里 url 是空"
    const patch: WebDavPatch = { enabled }
    if (enabled && !dav.value?.url) patch.url = DEFAULT_DAV_URL
    void patchDav(patch)
  }

  function onDavAutoUpload(e: Event): void {
    void patchDav({ autoUpload: (e.target as HTMLInputElement).checked })
  }

  /** 服务商下拉框：值就是写进配置的地址 */
  function onDavUrl(e: Event): void {
    const value = (e.target as HTMLSelectElement).value.trim()
    if (!value) return
    void patchDav({ url: value })
  }

  function onDavUser(e: Event): void {
    void patchDav({ username: (e.target as HTMLInputElement).value })
  }

  function onDavDir(e: Event): void {
    void patchDav({ remoteDir: (e.target as HTMLInputElement).value })
  }

  /** 密码输入框：留空不改，提交后立刻清空输入框（明文不在 DOM 里多留） */
  function onDavPassword(e: Event): void {
    const el = e.target as HTMLInputElement
    const value = el.value
    el.value = ''
    if (value) void patchDav({ password: value })
  }

  function onDavInterval(e: Event): void {
    const sec = Number((e.target as HTMLSelectElement).value)
    if (Number.isFinite(sec)) void patchDav({ intervalMs: sec * 1000 })
  }

  // ---- 更新（L1） ----
  const update = ref<UpdateState>({ enabled: false, currentVersion: '', status: 'disabled' })
  const updateOpen = ref(false)

  async function load(): Promise<void> {
    try {
      settings.value = await window.api.vault.getSettings()
      browser.value = await window.api.vault.browserState()
      dav.value = settings.value.webdav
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

  /** 填充前是否在应用内确认（默认关闭 = 直接放行，§4.8 v1.22） */
  function onConfirmRevealChange(e: Event): void {
    void apply({ browserConfirmReveal: (e.target as HTMLInputElement).checked })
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

  /**
   * 改主密码。
   * 成功后主进程已经把会话密钥换成新的，界面不需要重新解锁；条目列表由 `vault:entriesChanged`
   * 推送刷新（runWrite 会推一次），所以这里只负责报结果。
   */
  async function changeMasterPassword(oldPassword: string, newPassword: string): Promise<{ ok: boolean; message?: string }> {
    let result: { ok: boolean; message?: string } = { ok: false, message: '操作未完成' }
    await ui.runAction('changePassword', '正在用新密码重新加密数据库（写前已备份）…', async () => {
      const r = await window.api.vault.changeMasterPassword({ oldPassword, newPassword })
      if (!r.ok) {
        result = { ok: false, message: r.message ?? '改主密码失败' }
        return
      }
      result = { ok: true }
      ui.flash('主密码已更换，其它设备下次需输入新密码')
    })
    return result
  }

  async function copyBrowserToken(): Promise<void> {
    const token = browser.value?.token
    if (!token) return
    const r = await window.api.vault.copyText(token)
    ui.flash(r.ok ? '令牌已复制（共 64 个字符）' : (r.message ?? '复制失败'))
  }

  /** 端口固定后，扩展里填错端口是唯一的失联原因：给个一键复制避免手抄 */
  async function copyBrowserPort(): Promise<void> {
    const port = browser.value?.port
    if (!port) return
    const r = await window.api.vault.copyText(String(port))
    ui.flash(r.ok ? `端口 ${port} 已复制，粘贴到扩展「重新配对」的端口输入框` : (r.message ?? '复制失败'))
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
          ui.flash('未启用检查更新（设置里打开）')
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
    update,
    updateOpen,
    load,
    openPanel,
    apply,
    onIdleChange,
    onCloseChange,
    onGlobalShortcutChange,
    onUpdateEnabledChange,
    onConfirmRevealChange,
    dav,
    davBusy,
    davMessage,
    setDav,
    loadDav,
    patchDav,
    testDav,
    syncDav,
    onDavEnabled,
    onDavAutoUpload,
    onDavUrl,
    onDavUser,
    onDavDir,
    onDavPassword,
    onDavInterval,
    onBrowserToggle,
    regenBrowserToken,
    changeMasterPassword,
    copyBrowserToken,
    copyBrowserPort,
    openExtensionFolder,
    refreshUpdateState,
    checkUpdate,
    openReleasePage,
  }
})
