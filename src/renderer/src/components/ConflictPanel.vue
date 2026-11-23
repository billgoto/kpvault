<script setup lang="ts">
import { useSyncStore } from '../stores/sync'
import { useUiStore } from '../stores/ui'
import { fmtMs, fmtSize } from '../utils/format'
import { t } from '../i18n'

const ui = useUiStore()
const sync = useSyncStore()

/**
 * merge 的动作名来自 CLI 输出（跟随系统语言，可能是中文也可能是英文），
 * 界面按当前语言重新贴标签；认不出就原样显示，别自作主张吞掉。
 */
function actionLabel(action: string): string {
  const map: Record<string, string> = {
    '添加': t('conflict.actionAdd'),
    '更新': t('conflict.actionUpdate'),
    '删除': t('conflict.actionDelete'),
    '移动': t('conflict.actionMove'),
    '其它': t('conflict.actionOther'),
    Added: t('conflict.actionAdd'),
    Updated: t('conflict.actionUpdate'),
    Removed: t('conflict.actionDelete'),
    Moved: t('conflict.actionMove'),
  }
  return map[action] ?? action
}
</script>

<template>
  <div class="backup-panel">
    <div class="backup-head">
      <h2>{{ t('conflict.title') }}</h2>
      <div class="row tight">
        <button :disabled="ui.busy" @click="sync.openVaultFolder">{{ t('conflict.openFolder') }}</button>
        <button @click="sync.conflictOpen = false">{{ t('conflict.close') }}</button>
      </div>
    </div>

    <p class="hint">
      {{ t('conflict.hint') }}
    </p>

    <p v-if="sync.mergeError" class="err">{{ sync.mergeError }}</p>
    <p v-if="sync.conflicts.length === 0" class="muted">{{ t('conflict.empty') }}</p>

    <div v-for="c in sync.conflicts" :key="c.path" class="backup-item" :class="{ bad: c.suspicious }">
      <div class="backup-meta">
        <span class="mono">{{ c.name }}</span>
        <span v-if="c.suspicious" class="tag suspicious">{{ t('conflict.suspicious') }}</span>
        <span class="muted small">{{ fmtSize(c.size) }} · {{ fmtMs(c.mtimeMs) }}</span>
      </div>
      <button class="mini" :disabled="ui.busy" @click="sync.merge(c)">
        <span v-if="ui.action === 'merge' && sync.confirmMerge === c.path" class="spinner xs" />
        {{ sync.confirmMerge === c.path ? t('conflict.confirmMerge') : t('conflict.merge') }}
      </button>
    </div>

    <div v-if="sync.mergeReport" class="merge-report">
      <div class="merge-title">
        {{
          sync.mergeReport?.merged
            ? t('conflict.mergedCount', { n: sync.mergeReport?.actions?.length ?? 0 })
            : t('conflict.noChanges')
        }}
      </div>
      <ul>
        <li v-for="(a, i) in sync.mergeReport?.actions ?? []" :key="i">
          <span class="tag">{{ actionLabel(a.action) }}</span> {{ a.path }}
        </li>
      </ul>
      <p v-if="sync.mergeReport?.archivedAs" class="hint mono">{{ t('conflict.archived', { path: sync.mergeReport.archivedAs }) }}</p>
    </div>
  </div>
</template>
