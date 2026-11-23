<script setup lang="ts">
import { useBackupStore } from '../stores/backup'
import { useSessionStore } from '../stores/session'
import { useUiStore } from '../stores/ui'
import { t } from '../i18n'
import { fmtSize, fmtTime, reasonLabel } from '../utils/format'

const ui = useUiStore()
const session = useSessionStore()
const backup = useBackupStore()
</script>

<template>
  <div class="backup-panel">
    <div class="backup-head">
      <h2>{{ t('backup.title') }}</h2>
      <div class="row tight">
        <button class="primary" :disabled="ui.busy" @click="backup.backupNow">
          <span v-if="ui.action === 'backup'" class="spinner xs" />
          {{ t('backup.now') }}
        </button>
        <button :disabled="ui.busy" @click="backup.checkBackup">
          <span v-if="ui.action === 'check'" class="spinner xs" />
          {{ t('backup.checkOne') }}
        </button>
        <button :disabled="ui.busy" @click="backup.openFolder">{{ t('backup.openFolder') }}</button>
        <button @click="backup.open = false">{{ t('backup.close') }}</button>
      </div>
    </div>

    <p class="hint">
      {{ t('backup.hint') }}
    </p>

    <p v-if="backup.error" class="err">{{ backup.error }}</p>
    <p v-if="backup.backups.length === 0" class="muted">
      {{ t('backup.empty') }}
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
        {{ backup.confirmRestore === b.id ? t('backup.restoreConfirm') : t('backup.restore') }}
      </button>
    </div>

    <p v-if="backup.dir" class="hint mono">{{ backup.dir }}</p>
  </div>
</template>
