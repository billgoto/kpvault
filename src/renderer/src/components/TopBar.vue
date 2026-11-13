<script setup lang="ts">
import { closeAllPanels, openPanel } from '../composables/panels'
import { useSessionStore } from '../stores/session'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'

const ui = useUiStore()
const session = useSessionStore()
const settings = useSettingsStore()

/** 检查更新会把结果面板打开，先收掉当前面板，避免叠在设置上面 */
function onCheckUpdate(): void {
  closeAllPanels()
  void settings.checkUpdate()
}
</script>

<template>
  <header class="bar">
    <strong>KPVault</strong>
    <span class="status" :class="{ bad: !session.cli.ok }">
      <template v-if="session.cli.ok">CLI {{ session.cli.version }}</template>
      <template v-else>{{ session.cli.reason }}</template>
    </span>
    <span class="spacer" />
    <button :disabled="ui.busy" @click="session.detect">
      <span v-if="ui.action === 'detect'" class="spinner xs" />
      {{ ui.action === 'detect' ? '检测中…' : '重新检测' }}
    </button>
    <button :disabled="ui.busy" @click="session.pickCliDirectory">
      <span v-if="ui.action === 'pickCli'" class="spinner xs" />
      选择位置
    </button>
    <button :disabled="ui.busy || !session.unlocked" @click="openPanel('backup')">备份</button>
    <button
      :disabled="ui.busy || !session.unlocked"
      :title="session.unlocked ? '设置' : '请先解锁数据库'"
      @click="openPanel('settings')"
    >
      设置
    </button>
    <button
      class="version-btn"
      :class="{ available: settings.update.status === 'available' }"
      :disabled="ui.busy || !settings.update.enabled"
      :title="settings.update.enabled ? '检查更新' : '更新检查未启用（到设置里打开）'"
      @click="onCheckUpdate"
    >
      <span v-if="ui.action === 'update'" class="spinner xs" />
      {{
        settings.update.status === 'available'
          ? `有新版本 v${settings.update.latest}`
          : `v${settings.update.currentVersion || '—'}`
      }}
    </button>
    <button :disabled="!session.unlocked" @click="session.lock">锁定</button>
  </header>
</template>
