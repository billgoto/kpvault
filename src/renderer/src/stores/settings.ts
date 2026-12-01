import { computed, reactive, ref } from 'vue'
import { defineStore } from 'pinia'
import { useBackupStore } from './backup'
import { useSyncStore } from './sync'
import { useUiStore } from './ui'
import { setLang, t } from '../i18n'
import type { LanguageSetting } from '../../../shared/i18n'
import type {
  AppSettings, BrowserBridgeState, SettingsPatch, UpdateState, WebDavPatch, WebDavSettings,
} from '../../../shared/types'

/**
 * 设置域：会话/窗口/语言/快捷键/更新源/浏览器配对/WebDAV + L1 更新检查。
 *
 * **整页「草稿 + 保存」**（v0.4.1）：所有可编辑项先写进 `draft`，点右上角「保存」才一次性提交。
 * 之前每个控件 `@change` 就落盘：改 WebDAV 地址会立刻重建定时器并发出一次网络请求，
 * 也容易留下一半新一半旧的配置（刚勾了启用、地址还没填完就已经生效了）。
 *
 * 例外是**动作**而不是配置项，仍然即时生效：立即同步 / 测试连接 / 更换令牌 /
 * 复制令牌与端口 / 打开目录 / 改主密码 / 检查更新。
 */
export const useSettingsStore = defineStore('settings', () => {
  const ui = useUiStore()
  const backup = useBackupStore()
  const sync = useSyncStore()

  const open = ref(false)
  const settings = ref<AppSettings | null>(null)
  const browser = ref<BrowserBridgeState | null>(null)

  // ---- WebDAV 同步主库（只读展示 + 动作） ----
  const dav = ref<WebDavSettings | null>(null)
  const davBusy = ref(false)
  const davMessage = ref('')

  // ---- 更新（L1） ----
  const update = ref<UpdateState>({ enabled: false, currentVersion: '', status: 'disabled' })
  const updateOpen = ref(false)

  // ---------------- 整页草稿 ----------------

  const draft = reactive({
    idleTimeoutMs: 300_000,
    closeToTray: true,
    language: 'auto' as LanguageSetting,
    globalShortcut: false,
    updateEnabled: false,
    /** 浏览器填充：启用本地桥（保存时才真的启停本地服务） */
    browserEnabled: false,
    /** 填充前在应用内确认（与主进程默认值保持一致：默认开启） */
    confirmReveal: true,
    dav: {
      enabled: false,
      url: '',
      username: '',
      password: '',
      remoteDir: '/kpvault',
      autoUpload: true,
      intervalMs: 60_000,
      allowSelfSigned: false,
    },
  })

  /**
   * 把**已保存**的值灌回草稿。
   * 只在打开面板、保存成功后调用 —— 后台推送（自动同步的状态更新）不能调它，
   * 否则用户正输入的地址会被冲掉。
   */
  function fillDraft(): void {
    const s = settings.value
    if (s) {
      draft.idleTimeoutMs = s.idleTimeoutMs
      draft.closeToTray = s.closeToTray
      draft.language = s.language
      draft.globalShortcut = s.globalShortcut
      draft.updateEnabled = s.updateEnabled
      draft.confirmReveal = s.browserConfirmReveal
    }
    if (browser.value) draft.browserEnabled = browser.value.enabled
    const d = dav.value
    if (d) {
      draft.dav.enabled = d.enabled
      draft.dav.url = d.url
      draft.dav.username = d.username
      // 密码不回填：留空 = 不改；明文也不该在界面里循环复制
      draft.dav.password = ''
      draft.dav.remoteDir = d.remoteDir
      draft.dav.autoUpload = d.autoUpload
      draft.dav.intervalMs = d.intervalMs
      draft.dav.allowSelfSigned = d.allowSelfSigned
    }
  }

  const davDirty = computed(() => {
    const d = dav.value
    if (!d) return false
    const x = draft.dav
    return (
      x.enabled !== d.enabled ||
      x.url.trim() !== d.url ||
      x.username.trim() !== d.username ||
      x.remoteDir.trim() !== d.remoteDir ||
      x.autoUpload !== d.autoUpload ||
      x.intervalMs !== d.intervalMs ||
      x.allowSelfSigned !== d.allowSelfSigned ||
      x.password.length > 0
    )
  })

  /** 有未保存的改动（驱动「保存」按钮与提示） */
  const dirty = computed(() => {
    const s = settings.value
    if (!s) return davDirty.value
    const base =
      draft.idleTimeoutMs !== s.idleTimeoutMs ||
      draft.closeToTray !== s.closeToTray ||
      draft.language !== s.language ||
      draft.globalShortcut !== s.globalShortcut ||
      draft.updateEnabled !== s.updateEnabled ||
      draft.confirmReveal !== s.browserConfirmReveal ||
      (browser.value ? draft.browserEnabled !== browser.value.enabled : false)
    return base || davDirty.value
  })

  const saving = ref(false)

  /** 只提交真正改过的字段：全量 patch 会顺带清掉主进程里的一次性状态（如更新失败原因） */
  function basePatch(): SettingsPatch {
    const s = settings.value
    const p: SettingsPatch = {}
    if (!s) return p
    if (draft.idleTimeoutMs !== s.idleTimeoutMs) p.idleTimeoutMs = draft.idleTimeoutMs
    if (draft.closeToTray !== s.closeToTray) p.closeToTray = draft.closeToTray
    if (draft.language !== s.language) p.language = draft.language
    if (draft.globalShortcut !== s.globalShortcut) p.globalShortcut = draft.globalShortcut
    if (draft.updateEnabled !== s.updateEnabled) p.updateEnabled = draft.updateEnabled
    if (draft.confirmReveal !== s.browserConfirmReveal) p.browserConfirmReveal = draft.confirmReveal
    return p
  }

  /**
   * 保存整页设置。顺序有讲究：
   *   1. 普通设置（语言在这里生效，返回的 resolvedLanguage 立刻驱动界面）；
   *   2. 浏览器桥启停（会真的拉起/关闭本地服务）；
   *   3. WebDAV（有改动才写，避免无谓地重建定时器、发请求）。
   */
  async function saveAll(): Promise<void> {
    if (saving.value) return
    if (draft.dav.enabled && !draft.dav.url.trim()) {
      ui.flash(t('settings.davNeedUrl'))
      return
    }
    saving.value = true
    try {
      const patch = basePatch()
      if (Object.keys(patch).length > 0) {
        const next = await window.api.vault.patchSettings(patch)
        settings.value = next
        setLang(next.resolvedLanguage)
        // 全局快捷键可能被别的程序占用：主进程会回写 false，这里必须说一声，否则像是没生效
        if (patch.globalShortcut === true && !next.globalShortcut) {
          ui.flash(t('settingsStore.shortcutFailed'))
        }
      }

      if (browser.value && draft.browserEnabled !== browser.value.enabled) {
        browser.value = await window.api.vault.setBrowserEnabled(draft.browserEnabled)
        if (draft.browserEnabled && browser.value && !browser.value.running) {
          ui.flash(browser.value.message ?? t('settingsStore.bridgeStartFailed'))
        }
      }

      if (davDirty.value) {
        const davPatch: WebDavPatch = {
          enabled: draft.dav.enabled,
          url: draft.dav.url.trim(),
          username: draft.dav.username.trim(),
          remoteDir: draft.dav.remoteDir.trim() || '/kpvault',
          autoUpload: draft.dav.autoUpload,
          intervalMs: draft.dav.intervalMs,
          allowSelfSigned: draft.dav.allowSelfSigned,
        }
        // 密码留空 = 不改（和以前的语义一致）
        if (draft.dav.password) davPatch.password = draft.dav.password
        const r = await window.api.vault.patchWebdav(davPatch)
        dav.value = r.state
      }

      fillDraft()
      ui.flash(t('settingsStore.saved'))
    } catch (err) {
      ui.flash(err instanceof Error ? err.message : t('settingsStore.saveFailed'))
    } finally {
      saving.value = false
    }
  }

  // ---------------- WebDAV 动作 ----------------

  function setDav(s: WebDavSettings): void {
    dav.value = s
  }

  async function loadDav(): Promise<void> {
    try {
      const r = await window.api.vault.webdavState()
      dav.value = r.state
    } catch {
      /* 状态读不到不影响其它设置 */
    }
  }

  /** 试连：优先用设置页里**还没保存**的值（首次配置时配置里连地址都没有），不落盘 */
  async function testDav(patch?: WebDavPatch): Promise<void> {
    davBusy.value = true
    davMessage.value = ''
    try {
      const r = await window.api.vault.testWebdav(patch)
      davMessage.value = r.ok ? t('settingsStore.testOk') : r.message
    } catch (err) {
      davMessage.value = err instanceof Error ? err.message : t('settingsStore.testFailed')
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
      davMessage.value = err instanceof Error ? err.message : t('settingsStore.syncFailed')
    } finally {
      davBusy.value = false
    }
  }

  // ---------------- 面板装载 ----------------

  async function load(): Promise<void> {
    try {
      settings.value = await window.api.vault.getSettings()
      // 语言以主进程算出的 resolvedLanguage 为准（渲染层不再自己判 auto）
      setLang(settings.value.resolvedLanguage)
      browser.value = await window.api.vault.browserState()
      dav.value = settings.value.webdav
      fillDraft()
    } catch (err) {
      ui.flash(err instanceof Error ? err.message : t('settingsStore.readFailed'))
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

  // ---------------- 浏览器填充的动作 ----------------

  async function regenBrowserToken(): Promise<void> {
    browser.value = await window.api.vault.regenerateBrowserToken()
    ui.flash(t('settingsStore.tokenRegenerated'))
  }

  async function copyBrowserToken(): Promise<void> {
    const token = browser.value?.token
    if (!token) return
    const r = await window.api.vault.copyText(token)
    ui.flash(r.ok ? t('settingsStore.tokenCopied') : (r.message ?? t('settingsStore.copyFailed')))
  }

  /** 端口固定后，扩展里填错端口是唯一的失联原因：给个一键复制避免手抄 */
  async function copyBrowserPort(): Promise<void> {
    const port = browser.value?.port
    if (!port) return
    const r = await window.api.vault.copyText(String(port))
    ui.flash(r.ok ? t('settingsStore.portCopied', { port }) : (r.message ?? t('settingsStore.copyFailed')))
  }

  function openExtensionFolder(): void {
    void window.api.vault.openExtensionFolder()
  }

  // ---------------- 主密码 ----------------

  /**
   * 改主密码。
   * 成功后主进程已经把会话密钥换成新的，界面不需要重新解锁；条目列表由 `vault:entriesChanged`
   * 推送刷新（runWrite 会推一次），所以这里只负责报结果。
   */
  async function changeMasterPassword(oldPassword: string, newPassword: string): Promise<{ ok: boolean; message?: string }> {
    let result: { ok: boolean; message?: string } = { ok: false, message: t('settingsStore.notDone') }
    await ui.runAction('changePassword', t('settingsStore.reencrypting'), async () => {
      const r = await window.api.vault.changeMasterPassword({ oldPassword, newPassword })
      if (!r.ok) {
        result = { ok: false, message: r.message ?? t('settingsStore.changeFailed') }
        return
      }
      result = { ok: true }
      ui.flash(t('settingsStore.changed'))
    })
    return result
  }

  // ---------------- 更新 ----------------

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
      await ui.runAction('update', t('settingsStore.checkingUpdate'), async () => {
        const r = await window.api.vault.checkUpdate(true)
        update.value = r
        if (r.status === 'available') {
          updateOpen.value = true
          ui.flash(t('settingsStore.newVersion', { version: r.latest ?? '' }))
        } else if (r.status === 'up-to-date') {
          ui.flash(t('settingsStore.upToDate'))
        } else if (r.status === 'too-old') {
          updateOpen.value = true
        } else if (r.status === 'disabled') {
          ui.flash(t('settingsStore.updateOff'))
        } else {
          ui.flash(t('settingsStore.checkFailedWith', { reason: r.message ?? t('settingsStore.unknownReason') }))
        }
      })
    } catch (err) {
      ui.flash(err instanceof Error ? err.message : t('settingsStore.checkFailed'))
    }
  }

  async function openReleasePage(url?: string): Promise<void> {
    const target = url ?? update.value.releasePage
    if (!target) {
      ui.flash(t('settingsStore.noReleasePage'))
      return
    }
    const r = await window.api.vault.openReleasePage(target)
    if (!r.ok) ui.flash(r.message ?? t('settingsStore.openFailed'))
  }

  return {
    open,
    settings,
    browser,
    update,
    updateOpen,
    draft,
    dirty,
    davDirty,
    saving,
    fillDraft,
    saveAll,
    load,
    openPanel,
    dav,
    davBusy,
    davMessage,
    setDav,
    loadDav,
    testDav,
    syncDav,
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
