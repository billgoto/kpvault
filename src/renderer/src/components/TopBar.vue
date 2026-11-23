<script setup lang="ts">
import { closeAllPanels, openPanel } from '../composables/panels'
import { useSessionStore } from '../stores/session'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'
import { t } from '../i18n'

const ui = useUiStore()
const session = useSessionStore()
const settings = useSettingsStore()

/** 窗口不可最大化，只保留最小化 / 关闭；close 仍由主进程判断是否收进托盘 */
const minimize = (): void => void window.api.win.minimize()
const close = (): void => void window.api.win.close()

/** 检查更新会把结果面板打开，先收掉当前面板，避免叠在设置上面 */
function onCheckUpdate(): void {
  closeAllPanels()
  void settings.checkUpdate()
}
</script>

<template>
  <header class="bar">
    <strong>KPVault</strong>
    <span
      class="status"
      :class="{ bad: !session.cli.ok }"
      :title="
        session.cli.ok
          ? t('topbar.cliTitle')
          : (session.cli.reason ?? '')
      "
    >
      <template v-if="session.cli.ok">KeePassXC {{ session.cli.version }}</template>
      <template v-else>{{ session.cli.reason }}</template>
    </span>
    <span class="spacer" />
    <button
      :disabled="ui.busy"
      :title="t('topbar.detectTitle')"
      @click="session.detect"
    >
      <span v-if="ui.action === 'detect'" class="spinner xs" />
      {{ ui.action === 'detect' ? t('topbar.detecting') : t('topbar.detect') }}
    </button>
    <button
      :disabled="ui.busy"
      :title="t('topbar.pickDirTitle')"
      @click="session.pickCliDirectory"
    >
      <span v-if="ui.action === 'pickCli'" class="spinner xs" />
      {{ t('topbar.pickDir') }}
    </button>
    <button :disabled="ui.busy || !session.unlocked" @click="openPanel('backup')">{{ t('topbar.backup') }}</button>
    <button
      :disabled="ui.busy || !session.unlocked"
      :title="session.unlocked ? t('topbar.settings') : t('topbar.unlockFirst')"
      @click="openPanel('settings')"
    >
      {{ t('topbar.settings') }}
    </button>
    <button
      class="version-btn"
      :class="{ available: settings.update.status === 'available' }"
      :disabled="ui.busy || !settings.update.enabled"
      :title="settings.update.enabled ? t('topbar.checkUpdate') : t('topbar.updateOff')"
      @click="onCheckUpdate"
    >
      <span v-if="ui.action === 'update'" class="spinner xs" />
      {{
        settings.update.status === 'available'
          ? t('topbar.newVersion', { version: settings.update.latest ?? '' })
          : `v${settings.update.currentVersion || '—'}`
      }}
    </button>
    <button :disabled="!session.unlocked" @click="session.lock">{{ t('topbar.lock') }}</button>

    <!-- 自绘窗口按钮：frame:false 后系统那一栏不再存在；窗口不可最大化 -->
    <div class="win-controls">
      <button class="win-btn" :title="t('topbar.minimize')" @click="minimize">−</button>
      <button class="win-btn close" :title="t('topbar.close')" @click="close">×</button>
    </div>
  </header>
</template>
