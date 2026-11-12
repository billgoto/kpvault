<script setup lang="ts">
import { useBackupStore } from '../stores/backup'
import { useSessionStore } from '../stores/session'
import { useUiStore } from '../stores/ui'
import { fmtSize, fmtTime, reasonLabel } from '../utils/format'

const ui = useUiStore()
const session = useSessionStore()
const backup = useBackupStore()
</script>

<template>
  <div class="backup-panel">
    <div class="backup-head">
      <h2>备份</h2>
      <div class="row tight">
        <button class="primary" :disabled="ui.busy" @click="backup.backupNow">
          <span v-if="ui.action === 'backup'" class="spinner xs" />
          立即备份
        </button>
        <button :disabled="ui.busy" @click="backup.checkBackup">
          <span v-if="ui.action === 'check'" class="spinner xs" />
          抽检一份
        </button>
        <button :disabled="ui.busy" @click="backup.openFolder">打开目录</button>
        <button @click="backup.open = false">关闭</button>
      </div>
    </div>

    <p class="hint">
      每次写入前自动备份，保留最近 20 份；手动备份不会被自动清理。
      恢复前会<strong>先校验该备份能解密</strong>，并把当前库另存一份（恢复本身也可回退）。
      应用每 7 天会自动随机抽检一份，失败会在主界面常驻提示。
    </p>

    <p v-if="backup.error" class="err">{{ backup.error }}</p>
    <p v-if="backup.backups.length === 0" class="muted">
      还没有备份。第一次写入或点「立即备份」后会出现在这里。
    </p>

    <div
      v-for="b in backup.backups"
      :key="b.id"
      class="backup-item"
      :class="{ bad: session.backupAlarm?.backupId === b.id }"
    >
      <div class="backup-meta">
        <span class="mono">{{ fmtTime(b.at) }}</span>
        <span class="tag">{{ reasonLabel(b.reason) }}</span>
        <span class="muted small">{{ fmtSize(b.size) }}</span>
      </div>
      <button class="mini" :disabled="ui.busy" @click="backup.restore(b.id)">
        <span v-if="ui.action === 'restore'" class="spinner xs" />
        {{ backup.confirmRestore === b.id ? '再点一次确认恢复' : '恢复' }}
      </button>
    </div>

    <p v-if="backup.dir" class="hint mono">{{ backup.dir }}</p>
  </div>
</template>
