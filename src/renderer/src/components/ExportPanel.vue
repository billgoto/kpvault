<script setup lang="ts">
import { useExportStore } from '../stores/exporter'
import { useUiStore } from '../stores/ui'
import { fmtSize } from '../utils/format'
import { t } from '../i18n'

const ui = useUiStore()
const exporter = useExportStore()
</script>

<template>
  <div class="backup-panel settings-panel">
    <div class="backup-head">
      <h2>{{ t('exportPanel.title') }}</h2>
      <div class="row tight">
        <button class="primary" :disabled="ui.busy" @click="exporter.run">
          <span v-if="ui.action === 'export'" class="spinner xs" />
          {{ t('exportPanel.run') }}
        </button>
        <button @click="exporter.close">{{ t('exportPanel.close') }}</button>
      </div>
    </div>

    <p class="warn export-warn">
      {{ t('exportPanel.warn') }}
    </p>

    <p class="hint">
      {{ t('exportPanel.hint1') }}
    </p>
    <p class="hint">
      {{ t('exportPanel.hint2') }}
    </p>

    <p v-if="exporter.error" class="err">{{ exporter.error }}</p>

    <section class="settings-group">
      <h3>{{ t('exportPanel.scope') }}</h3>
      <label class="setting">
        <span>{{ t('exportPanel.entries') }}</span>
        <span>{{ t('exportPanel.allEntries', { n: exporter.estimate() }) }}</span>
      </label>
      <p class="hint-line">{{ t('exportPanel.decryptHint') }}</p>
    </section>

    <section v-if="exporter.result?.ok" class="settings-group">
      <h3>{{ t('exportPanel.result') }}</h3>
      <label class="setting">
        <span>{{ t('exportPanel.file') }}</span>
        <span class="mono selectable">{{ exporter.result?.path }}</span>
      </label>
      <label class="setting">
        <span>{{ t('exportPanel.content') }}</span>
        <span>
          {{ t('exportPanel.count', { n: exporter.result?.count ?? 0 }) }} · {{ fmtSize(exporter.result?.bytes ?? 0) }}<template
            v-if="exporter.result?.skippedRecycle"
          >
            {{ t('exportPanel.skippedRecycle', { n: exporter.result?.skippedRecycle ?? 0 }) }}</template
          >
        </span>
      </label>
      <div class="row">
        <button :disabled="ui.busy" @click="exporter.openFolder">{{ t('exportPanel.openFolder') }}</button>
      </div>
    </section>
  </div>
</template>
