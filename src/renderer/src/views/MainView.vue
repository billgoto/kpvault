<script setup lang="ts">
import BackupPanel from '../components/BackupPanel.vue'
import ConflictPanel from '../components/ConflictPanel.vue'
import EntryDetail from '../components/EntryDetail.vue'
import SettingsPanel from '../components/SettingsPanel.vue'
import SidebarPanel from '../components/SidebarPanel.vue'
import SyncBar from '../components/SyncBar.vue'
import UpdatePanel from '../components/UpdatePanel.vue'
import { useBackupStore } from '../stores/backup'
import { useSessionStore } from '../stores/session'
import { useSettingsStore } from '../stores/settings'
import { useSyncStore } from '../stores/sync'
import { useUiStore } from '../stores/ui'
import { fmtTime } from '../utils/format'

const ui = useUiStore()
const session = useSessionStore()
const sync = useSyncStore()
const settings = useSettingsStore()
const backup = useBackupStore()
</script>

<template>
  <!-- 外部变更 / 冲突副本提示条（与内容区同级，不遮挡操作） -->
  <SyncBar v-if="sync.hasNotice" />

  <div class="workspace">
    <SidebarPanel />

    <main class="detail">
      <!-- 内容区遮罩：说明"在忙什么"，同时挡住重复操作 -->
      <div v-if="ui.showPending" class="veil">
        <span class="spinner" />
        <span>{{ ui.currentLabel }}</span>
      </div>

      <!-- 四个面板互斥，都覆盖在内容区之上 -->
      <SettingsPanel v-if="settings.open" />
      <UpdatePanel v-if="settings.updateOpen" />
      <ConflictPanel v-if="sync.conflictOpen" />
      <BackupPanel v-if="backup.open" />

      <div v-if="session.backupAlarm" class="alarm">
        <span>
          <strong>备份可能已损坏</strong>：{{ session.backupAlarm?.backupId || '某个备份' }}（{{
            session.backupAlarm ? fmtTime(session.backupAlarm.at) : ''
          }}）无法解密。{{ session.backupAlarm?.error }}
        </span>
        <button class="mini" @click="backup.openPanel">查看备份</button>
      </div>

      <p v-if="session.kdfWarning" class="warn">{{ session.kdfWarning }}</p>

      <EntryDetail />
    </main>
  </div>
</template>
