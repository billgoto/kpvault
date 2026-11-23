<script setup lang="ts">
import { useImportStore } from '../stores/importer'
import { useUiStore } from '../stores/ui'
import { t } from '../i18n'

const ui = useUiStore()
const importer = useImportStore()
</script>

<template>
  <div class="backup-panel settings-panel">
    <div class="backup-head">
      <h2>{{ t('importPanel.title') }}</h2>
      <div class="row tight">
        <button :disabled="ui.busy" @click="importer.pick">
          <span v-if="ui.action === 'importPick'" class="spinner xs" />
          {{ importer.preview ? t('importPanel.repick') : t('importPanel.pick') }}
        </button>
        <button @click="importer.close">{{ t('importPanel.close') }}</button>
      </div>
    </div>

    <p class="hint">
      {{ t('importPanel.hint1') }}
    </p>
    <p class="hint">
      {{ t('importPanel.hint2') }}
    </p>

    <p v-if="importer.error" class="err">{{ importer.error }}</p>

    <!-- 第一步：选文件（预览出现后换成第二步；成功后换成结果） -->
    <section v-if="!importer.preview && !importer.result?.ok" class="settings-group">
      <h3>{{ t('importPanel.chooseFile') }}</h3>
      <p class="hint-line">{{ t('importPanel.chooseFileHint') }}</p>
    </section>

    <!-- 第二步：预览 + 目标分组 + 开始（注释在 v-else 之前 Vue 3 允许，已被构建验证） -->
    <template v-else>
      <section class="settings-group">
        <h3>{{ t('importPanel.preview') }}</h3>
        <label class="setting">
          <span>{{ t('importPanel.file') }}</span>
          <span class="mono">{{ importer.preview?.fileName }}</span>
        </label>
        <label class="setting">
          <span>{{ t('importPanel.importable') }}</span>
          <span>{{ t('importPanel.importableCount', { n: importer.preview?.total ?? 0 }) }}<template v-if="importer.preview?.withPassword !== undefined">{{ t('importPanel.withPassword', { n: importer.preview?.withPassword ?? 0 }) }}</template></span>
        </label>
        <label class="setting">
          <span>{{ t('importPanel.columns') }}</span>
          <span class="mono ellipsis">{{ importer.preview?.columns.join(' | ') }}</span>
        </label>

        <div class="import-sample" :class="{ 'with-group': importer.preview?.hasGroupColumn }">
          <div class="import-sample-row head">
            <span>{{ t('importPanel.colTitle') }}</span>
            <span>{{ t('importPanel.colUsername') }}</span>
            <span>URL</span>
            <span v-if="importer.preview?.hasGroupColumn">{{ t('importPanel.colGroup') }}</span>
            <span>{{ t('importPanel.colPassword') }}</span>
          </div>
          <div v-for="(s, i) in importer.preview?.sample ?? []" :key="i" class="import-sample-row">
            <span>{{ s.title }}</span>
            <span class="muted">{{ s.username || '—' }}</span>
            <span class="muted">{{ s.url || '—' }}</span>
            <span v-if="importer.preview?.hasGroupColumn" class="muted">{{ s.group || '—' }}</span>
            <span class="tag" :class="{ dim: !s.hasPassword }">{{ s.hasPassword ? t('importPanel.yes') : t('importPanel.no') }}</span>
          </div>
        </div>
        <p class="hint-line">{{ t('importPanel.sampleHint', { n: importer.preview?.sample.length ?? 0 }) }}</p>

        <template v-if="(importer.preview?.skipped.length ?? 0) > 0">
          <p class="hint-line">{{ t('importPanel.skipped', { n: importer.preview?.skipped.length ?? 0 }) }}</p>
          <ul class="import-skipped">
            <li v-for="s in importer.preview?.skipped ?? []" :key="s.line">{{ t('importPanel.skippedLine', { line: s.line, reason: s.reason }) }}</li>
          </ul>
        </template>
      </section>

      <section class="settings-group">
        <h3>{{ t('importPanel.write') }}</h3>
        <label class="setting">
          <span>{{ importer.preview?.hasGroupColumn ? t('importPanel.targetPrefix') : t('importPanel.target') }}</span>
          <input v-model="importer.group" :disabled="ui.busy" :placeholder="t('importPanel.groupPlaceholder')" spellcheck="false" />
        </label>
        <p v-if="importer.preview?.hasGroupColumn" class="hint-line">
          {{ t('importPanel.prefixHint') }}
        </p>
        <p v-else class="hint-line">
          {{ t('importPanel.groupHint') }}
        </p>
        <div class="row">
          <button class="primary" :disabled="ui.busy || !importer.preview" @click="importer.run">
            <span v-if="ui.action === 'import'" class="spinner xs" />
            {{ ui.action === 'import' ? t('importPanel.importing') : t('importPanel.start', { n: importer.preview?.total ?? 0 }) }}
          </button>
          <span v-if="importer.estimate" class="muted small">{{ importer.estimate }}</span>
        </div>
      </section>
    </template>

    <!-- 第三步：结果 -->
    <section v-if="importer.result?.ok" class="settings-group">
      <h3>{{ t('importPanel.result') }}</h3>
      <p>
        {{ t('importPanel.resultOk', { n: importer.result?.imported ?? 0 }) }}<template v-if="importer.result?.renamed"
          >{{ t('importPanel.resultRenamed', { n: importer.result.renamed }) }}</template
        ><template v-if="importer.result?.failed">{{ t('importPanel.resultFailed', { n: importer.result.failed }) }}</template
        >{{ t('importPanel.resultEnd') }}
      </p>
      <ul v-if="(importer.result?.errors?.length ?? 0) > 0" class="import-skipped">
        <li v-for="(e, i) in importer.result?.errors ?? []" :key="i">{{ t('importPanel.errorLine', { title: e.title, message: e.message }) }}</li>
      </ul>
    </section>
  </div>
</template>
