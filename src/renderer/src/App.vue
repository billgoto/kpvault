<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import TopBar from './components/TopBar.vue'
import SetupView from './views/SetupView.vue'
import MainView from './views/MainView.vue'
import { useGlobalKeys } from './composables/useGlobalKeys'
import { t } from './i18n'
import { useEntryStore } from './stores/entry'
import { useSessionStore } from './stores/session'
import { useSettingsStore } from './stores/settings'
import { useSyncStore } from './stores/sync'
import { useUiStore } from './stores/ui'

const ui = useUiStore()
const session = useSessionStore()
const entry = useEntryStore()
const sync = useSyncStore()
const settings = useSettingsStore()

useGlobalKeys()

let unsubscribe: (() => void) | null = null
let unsubscribeUnlocked: (() => void) | null = null
let unsubscribeProgress: (() => void) | null = null
let unsubscribeSync: (() => void) | null = null
let unsubscribeUpdate: (() => void) | null = null
let unsubscribeEntries: (() => void) | null = null
let unsubscribeKdf: (() => void) | null = null
let unsubscribeAlarm: (() => void) | null = null
let unsubscribeWebdav: (() => void) | null = null

onMounted(async () => {
  session.cli = await window.api.cli.status()
  await session.refreshTarget()
  const st = await window.api.vault.state()
  session.unlocked = st.unlocked

  unsubscribe = window.api.vault.onLocked(() => session.clearLocalView())
  // 浏览器扩展里敲主密码解锁：主进程推过来，界面跟着进门（否则看起来还锁着）
  unsubscribeUnlocked = window.api.vault.onUnlocked((r) => session.applyExternalUnlock(r))
  unsubscribeProgress = window.api.vault.onProgress((e) => {
    ui.progress = e
  })
  unsubscribeSync = window.api.vault.onSyncState((s) => {
    sync.setState(s)
  })
  unsubscribeUpdate = window.api.vault.onUpdateState((s) => {
    settings.update = s
  })
  // 解锁后异步算出的 KDF 体检 / 备份抽检结果：不挡解锁，算完了再补一条提示
  unsubscribeKdf = window.api.vault.onKdf((kdf) => {
    session.kdfWarning = t('session.kdfOnUnlock', { raw: kdf.raw })
  })
  unsubscribeAlarm = window.api.vault.onBackupAlarm((state) => {
    session.backupAlarm = state
  })
  // 浏览器扩展保存的条目由主进程写入，界面必须靠推送才知道
  unsubscribeEntries = window.api.vault.onEntries((payload) => {
    // 静默更新：新条目会直接出现在列表里。不 flash，否则自己刚写的操作会连提示两条
    entry.setEntries(payload.entries, payload.emptyGroups)
  })
  // WebDAV 同步状态（自动同步发生时设置页要能实时显示结果）
  unsubscribeWebdav = window.api.vault.onWebdavState((s) => {
    settings.setDav(s)
  })

  await sync.refresh()
  await settings.refreshUpdateState()
})

onUnmounted(() => {
  unsubscribe?.()
  unsubscribeUnlocked?.()
  unsubscribeProgress?.()
  unsubscribeSync?.()
  unsubscribeUpdate?.()
  unsubscribeEntries?.()
  unsubscribeKdf?.()
  unsubscribeAlarm?.()
  unsubscribeWebdav?.()
  ui.disposeToast()
})
</script>

<template>
  <div class="shell">
    <TopBar />

    <!-- 全局进度条：任何耗时操作都会亮（延迟 150ms 才出现，避免闪屏） -->
    <div class="progress" :class="{ on: ui.showPending }" aria-hidden="true"><i /></div>

    <p v-if="ui.toast" class="toast">{{ ui.toast }}</p>

    <!-- 五段式首屏里，前四段（找不到 CLI / 无库 / 建库 / 解锁）由 SetupView 承担 -->
    <SetupView v-if="session.showSetup" />
    <MainView v-else />
  </div>
</template>
