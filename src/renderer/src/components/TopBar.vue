<script setup lang="ts">
import { closeAllPanels, openPanel } from '../composables/panels'
import { useSessionStore } from '../stores/session'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'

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
          ? '本应用需要调用 KeePassXC 的命令行组件（keepassxc-cli）来读写密码库'
          : (session.cli.reason ?? '')
      "
    >
      <template v-if="session.cli.ok">KeePassXC {{ session.cli.version }}</template>
      <template v-else>{{ session.cli.reason }}</template>
    </span>
    <span class="spacer" />
    <button
      :disabled="ui.busy"
      title="重新查找本机安装的 KeePassXC。首次安装、升级或换了安装目录后点这里"
      @click="session.detect"
    >
      <span v-if="ui.action === 'detect'" class="spinner xs" />
      {{ ui.action === 'detect' ? '检测中…' : '重新检测 KeePassXC' }}
    </button>
    <button
      :disabled="ui.busy"
      title="KeePassXC 是 Portable 版或装在非默认位置时，手动选它解压后的文件夹；设置一次后会记住"
      @click="session.pickCliDirectory"
    >
      <span v-if="ui.action === 'pickCli'" class="spinner xs" />
      指定 KeePassXC 目录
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

    <!-- 自绘窗口按钮：frame:false 后系统那一栏不再存在；窗口不可最大化 -->
    <div class="win-controls">
      <button class="win-btn" title="最小化" @click="minimize">−</button>
      <button class="win-btn close" title="关闭（按设置可能最小化到托盘）" @click="close">×</button>
    </div>
  </header>
</template>
