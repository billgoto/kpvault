import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { DEFAULT_DAV_URL } from '../../../shared/dav'
import { useEntryStore } from './entry'
import { useUiStore } from './ui'
import { t } from '../i18n'
import type { BackupCheckState, CliStatus, UnlockResult, VaultTarget } from '../../../shared/types'

/**
 * 会话域：CLI 探测、目标库、建库与解锁。
 *
 * 主密码在这里只是**输入框的临时值**：解锁/建库请求发出去后立刻清空，
 * 不写任何持久化介质，也不交给渲染层的其他部分（§3.2 / §8.3）。
 */
export const useSessionStore = defineStore('session', () => {
  const ui = useUiStore()
  const entry = useEntryStore()

  const cli = ref<CliStatus>({ ok: false, reason: t('session.detectingCli') })
  const target = ref<VaultTarget>({ path: null, exists: false })
  const unlocked = ref(false)

  const password = ref('')
  const confirmPassword = ref('')
  /** 非空时表示正在"新建库"，值为已选好的文件路径 */
  const createPath = ref('')
  const kdfWarning = ref('')
  /** 备份抽检发现的问题；非空时在详情区顶部常驻警告 */
  const backupAlarm = ref<BackupCheckState | null>(null)

  const strength = computed(() => {
    const n = password.value.length
    if (!n) return { text: '', level: 'none' as const }
    if (n < 8) return { text: t('session.strengthShort'), level: 'bad' as const }
    if (n < 12) return { text: t('session.strengthWeak'), level: 'warn' as const }
    return { text: t('session.strengthOk'), level: 'good' as const }
  })

  /** 是否该走「进库」流程（首屏四段 vs 主界面） */
  const showSetup = computed(() => !cli.value.ok || !unlocked.value)

  async function detect(): Promise<void> {
    ui.error = ''
    try {
      await ui.runAction('detect', t('session.detectProgress'), async () => {
        cli.value = await window.api.cli.detect()
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('session.detectFailed')
    }
  }

  async function refreshTarget(): Promise<void> {
    target.value = await window.api.vault.target()
  }

  async function pickCliDirectory(): Promise<void> {
    ui.error = ''
    try {
      await ui.runAction('pickCli', t('session.pickDirProgress'), async () => {
        const r = await window.api.cli.pickDirectory()
        // 取消对话框不是错误：保持原 CLI 状态，也不写全局错误行（侧栏会挂它）
        if (r.canceled) return
        if (r.ok) cli.value = r
        else ui.error = r.reason ?? t('session.pickFailed')
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('session.pickFailed')
    }
  }

  async function pickCliExe(): Promise<void> {
    ui.error = ''
    try {
      await ui.runAction('pickCli', t('session.pickFileProgress'), async () => {
        const r = await window.api.cli.pickExe()
        if (r.canceled) return
        if (r.ok) cli.value = r
        else ui.error = r.reason ?? t('session.pickFailed')
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('session.pickFailed')
    }
  }

  function openDownload(): void {
    void window.api.cli.openDownloadPage()
  }

  // ---- 新设备：从 WebDAV 恢复主库（v1.38）----
  const davRestoreOpen = ref(false)
  /** 地址是下拉框，只有坚果云一个预设，所以直接给默认值，用户不用选 */
  const davRestoreUrl = ref(DEFAULT_DAV_URL)
  const davRestoreUser = ref('')
  const davRestorePassword = ref('')
  const davRestoreError = ref('')
  /** 新设备恢复时的自签证书开关（家用 NAS 几乎必备，默认关，用户在恢复面板里勾） */
  const davRestoreSelfSigned = ref(false)

  /**
   * 把远端主库拉到固定位置，然后交给首屏的解锁段。
   *
   * 这条路径是为了避免"第二台机器自己建库"：两台各建一个库、又用同一个主密码，
   * 同步时只能靠冲突副本来救。
   */
  async function restoreFromWebdav(): Promise<void> {
    davRestoreError.value = ''
    const url = davRestoreUrl.value.trim()
    const user = davRestoreUser.value.trim()
    const password = davRestorePassword.value

    if (!url || !user || !password) {
      davRestoreError.value = t('session.davNeedAll')
      return
    }

    ui.error = ''
    try {
      // 下载要走网络 + 可能几十 MB，必须有可见的进度反馈（§10.5.6）
      await ui.runAction('davRestore', t('session.davProgress'), async () => {
        // 先落配置（后续自动同步要用），再下载
        await window.api.vault.patchWebdav({
          enabled: true,
          url,
          username: user,
          password,
          allowSelfSigned: davRestoreSelfSigned.value,
        })
        const r = await window.api.vault.downloadVaultFromWebdav()
        if (!r.ok) {
          davRestoreError.value = r.message || t('session.downloadFailed')
          return
        }
        davRestorePassword.value = ''
        davRestoreOpen.value = false
        await refreshTarget()
        ui.flash(t('session.downloaded', { kb: Math.round((r.size ?? 0) / 1024) }))
      })
    } catch (err) {
      davRestoreError.value = err instanceof Error ? err.message : t('session.downloadFailed')
    }
  }

  /** 用默认路径进入建库流程：{userData}/data/main.kdbx，不再弹"另存为" */
  async function startCreate(): Promise<void> {
    ui.error = ''
    try {
      const r = await window.api.vault.pickNewPath(true)
      if (!r.ok) {
        ui.error = r.reason
        return
      }
      createPath.value = r.path
      password.value = ''
      confirmPassword.value = ''
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('session.createPrepFailed')
    }
  }

  async function doCreate(): Promise<void> {
    if (!createPath.value) return
    if (password.value.length < 8) {
      ui.error = t('session.pwTooShort')
      return
    }
    if (password.value !== confirmPassword.value) {
      ui.error = t('session.pwMismatch')
      return
    }

    ui.error = ''
    kdfWarning.value = ''
    try {
      await ui.runAction('create', t('session.creatingProgress'), async () => {
        const r = await window.api.vault.create({ path: createPath.value, password: password.value })
        password.value = ''
        confirmPassword.value = ''
        if (!r.ok) {
          ui.error = r.message ?? t('session.createFailed')
          return
        }
        entry.setEntries(r.entries ?? [])
        unlocked.value = true
        createPath.value = ''
        await refreshTarget()
        if (r.kdf?.weak) {
          kdfWarning.value = t('session.kdfOnCreate', { raw: r.kdf.raw })
        }
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('session.createFailed')
    }
  }

  async function unlock(): Promise<void> {
    if (!password.value) return
    ui.error = ''
    kdfWarning.value = ''
    try {
      await ui.runAction('unlock', t('session.unlockProgress'), async () => {
        const r = await window.api.vault.unlock(password.value)
        password.value = '' // 无论成败立刻清掉明文（§8.3）
        if (!r.ok) {
          ui.error = r.message ?? t('session.unlockFailed')
          return
        }
        entry.setEntries(r.entries ?? [])
        unlocked.value = true
        backupAlarm.value = r.backupAlarm ?? null
        if (r.kdf?.weak) kdfWarning.value = t('session.kdfOnUnlock', { raw: r.kdf.raw })
      })
    } catch (err) {
      ui.error = err instanceof Error ? err.message : t('session.unlockFailed')
    }
  }

  async function lock(): Promise<void> {
    await window.api.vault.lock()
  }

  /**
   * 浏览器扩展里敲主密码解锁成功后的推送处理。
   *
   * 与本窗口 `unlock()` 的成功分支保持同一套副作用：条目、KDF 提醒、备份警报。
   * 少了这一步，库里已经解开、界面却还停在解锁页 —— 用户会再输一次密码（白跑一次 KDF）。
   */
  function applyExternalUnlock(r: UnlockResult): void {
    if (!r.ok) return
    entry.setEntries(r.entries ?? [])
    unlocked.value = true
    backupAlarm.value = r.backupAlarm ?? null
    password.value = ''
    confirmPassword.value = ''
    createPath.value = ''
    if (r.kdf?.weak) kdfWarning.value = t('session.kdfOnUnlock', { raw: r.kdf.raw })
  }

  /** 锁定时必须清空内存视图，不能只盖一层遮罩（§3.2 / D5） */
  function clearLocalView(): void {
    // 换库/锁定时连空组名单一起清，否则上一本库的空组会串到新库的侧栏里
    entry.clearIndex()
    password.value = ''
    confirmPassword.value = ''
    unlocked.value = false
    kdfWarning.value = ''
    backupAlarm.value = null
    ui.error = ''
    entry.loadingPath = ''
    entry.resetView()
  }

  function cancelCreate(): void {
    createPath.value = ''
    password.value = ''
    confirmPassword.value = ''
    ui.error = ''
  }

  return {
    cli,
    target,
    unlocked,
    password,
    confirmPassword,
    createPath,
    kdfWarning,
    backupAlarm,
    strength,
    showSetup,
    detect,
    refreshTarget,
    davRestoreOpen,
    davRestoreUrl,
    davRestoreUser,
    davRestorePassword,
    davRestoreError,
    davRestoreSelfSigned,
    restoreFromWebdav,
    pickCliDirectory,
    pickCliExe,
    openDownload,
    startCreate,
    doCreate,
    unlock,
    lock,
    applyExternalUnlock,
    clearLocalView,
    cancelCreate,
  }
})
