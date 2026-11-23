<script setup lang="ts">
import { useSettingsStore } from '../stores/settings'
import { fmtTime } from '../utils/format'
import { t } from '../i18n'

const st = useSettingsStore()
</script>

<template>
  <!-- L1：只提供"打开下载页"，不自动下载/安装（没有代码签名，无法验证安装包来源） -->
  <div class="backup-panel">
    <div class="backup-head">
      <h2>{{ st.update.status === 'too-old' ? t('updatePanel.tooOld') : t('updatePanel.newVersion', { version: st.update.latest ?? '' }) }}</h2>
      <div class="row tight">
        <button @click="st.updateOpen = false">{{ t('updatePanel.close') }}</button>
      </div>
    </div>

    <p v-if="st.update.status === 'too-old'" class="warn">{{ st.update.message }}</p>

    <dl class="update-meta">
      <dt>{{ t('updatePanel.current') }}</dt>
      <dd>v{{ st.update.currentVersion }}</dd>
      <dt>{{ t('updatePanel.latest') }}</dt>
      <dd>v{{ st.update.latest }}</dd>
      <dt>{{ t('updatePanel.published') }}</dt>
      <dd>{{ st.update.checkedAt ? fmtTime(st.update.checkedAt) : '—' }}{{ t('updatePanel.checkedAt') }}</dd>
    </dl>

    <p v-if="st.update.notes" class="update-notes">{{ st.update.notes }}</p>

    <p class="hint">
      {{ t('updatePanel.hint') }}
    </p>

    <div class="row wrap">
      <button v-if="st.update.status === 'available'" class="primary" @click="st.openReleasePage()">{{ t('updatePanel.openDownload') }}</button>
      <button v-if="st.update.downloadUrl" @click="st.openReleasePage(st.update.downloadUrl)">
        {{ t('updatePanel.openInstaller') }}
      </button>
    </div>
  </div>
</template>
