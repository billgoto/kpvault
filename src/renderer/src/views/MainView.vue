<script setup lang="ts">
import BackupPanel from '../components/BackupPanel.vue'
import ConflictPanel from '../components/ConflictPanel.vue'
import EntryDetail from '../components/EntryDetail.vue'
import ExportPanel from '../components/ExportPanel.vue'
import ImportPanel from '../components/ImportPanel.vue'
import SettingsPanel from '../components/SettingsPanel.vue'
import SidebarPanel from '../components/SidebarPanel.vue'
import SyncBar from '../components/SyncBar.vue'
import UpdatePanel from '../components/UpdatePanel.vue'
import { closeAllPanels, openPanel } from '../composables/panels'
import { useBackupStore } from '../stores/backup'
import { useExportStore } from '../stores/exporter'
import { useImportStore } from '../stores/importer'
import { useSessionStore } from '../stores/session'
import { useSettingsStore } from '../stores/settings'
import { useSyncStore } from '../stores/sync'
import { useUiStore } from '../stores/ui'
import { fmtTime } from '../utils/format'
import { t } from '../i18n'

const ui = useUiStore()
const session = useSessionStore()
const sync = useSyncStore()
const settings = useSettingsStore()
const backup = useBackupStore()
const importer = useImportStore()
const exporter = useExportStore()

/**
 * 面板是"临时的整页视图"，侧栏才是主视图。用户一点侧栏（选条目、切分组、搜索、新建）
 * 就说明他要看列表 —— 这时把所有面板收掉，否则面板会一直盖着内容区。
 */
function onWorkspaceClick(e: MouseEvent): void {
  const el = e.target as HTMLElement | null
  if (!el || typeof el.closest !== 'function') return
  if (!el.closest('.sidebar')) return
  closeAllPanels()
}
</script>

<template>
  <!-- 外部变更 / 冲突副本提示条（与内容区同级，不遮挡操作） -->
  <SyncBar v-if="sync.hasNotice" />

  <div class="workspace" @click.capture="onWorkspaceClick">
    <SidebarPanel />

    <main class="detail">
      <!-- 内容区遮罩：说明"在忙什么"，同时挡住重复操作 -->
      <div v-if="ui.showPending" class="veil">
        <span class="spinner" />
        <span>{{ ui.currentLabel }}</span>
      </div>

      <!-- 六个面板互斥，都覆盖在内容区之上 -->
      <SettingsPanel v-if="settings.open" />
      <UpdatePanel v-if="settings.updateOpen" />
      <ConflictPanel v-if="sync.conflictOpen" />
      <BackupPanel v-if="backup.open" />
      <ImportPanel v-if="importer.open" />
      <ExportPanel v-if="exporter.open" />

      <div v-if="session.backupAlarm" class="alarm">
        <span>
          <strong>{{ t('main.backupAlarmStrong') }}</strong>{{ t('main.backupAlarmBody', {
            id: session.backupAlarm?.backupId || t('main.someBackup'),
            time: session.backupAlarm ? fmtTime(session.backupAlarm.at) : '',
            error: session.backupAlarm?.error ?? '',
          }) }}
        </span>
        <button class="mini" @click="openPanel('backup')">{{ t('main.viewBackups') }}</button>
      </div>

      <p v-if="session.kdfWarning" class="warn">{{ session.kdfWarning }}</p>

      <EntryDetail />
    </main>
  </div>
</template>
