<script setup lang="ts">
import { openPanel } from '../composables/panels'
import { useSyncStore } from '../stores/sync'
import { useUiStore } from '../stores/ui'
import { t } from '../i18n'

const ui = useUiStore()
const sync = useSyncStore()
</script>

<template>
  <div
    class="sync-bar"
    :class="{ danger: sync.pendingExternalChange && sync.localWritesSinceKnown }"
  >
    <span class="sync-text">
      <template v-if="sync.pendingExternalChange">
        <template v-if="sync.localWritesSinceKnown">
          <strong>{{ t('syncBar.overwrittenStrong') }}</strong>{{ t('syncBar.overwrittenBody') }}
        </template>
        <template v-else>{{ t('syncBar.externalChanged') }}</template>
      </template>
      <template v-else>{{ t('syncBar.conflicts', { n: sync.conflicts.length }) }}</template>
    </span>
    <span class="spacer" />
    <button v-if="sync.pendingExternalChange" class="mini" :disabled="ui.busy" @click="sync.reloadExternal">
      <span v-if="ui.action === 'reload'" class="spinner xs" />
      {{ t('syncBar.reload') }}
    </button>
    <button v-if="sync.conflicts.length > 0" class="mini" @click="openPanel('conflict')">
      {{ t('syncBar.viewCopies') }}
    </button>
  </div>
</template>
