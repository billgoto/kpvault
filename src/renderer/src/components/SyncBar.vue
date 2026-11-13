<script setup lang="ts">
import { openPanel } from '../composables/panels'
import { useSyncStore } from '../stores/sync'
import { useUiStore } from '../stores/ui'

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
          <strong>检测到外部覆盖</strong>，本地改动可能已丢失 —— 可从备份恢复并合并。
        </template>
        <template v-else>库文件已被其他程序修改（可能来自同步工具），当前显示的是旧内容。</template>
      </template>
      <template v-else>发现 {{ sync.conflicts.length }} 个冲突副本。</template>
    </span>
    <span class="spacer" />
    <button v-if="sync.pendingExternalChange" class="mini" :disabled="ui.busy" @click="sync.reloadExternal">
      <span v-if="ui.action === 'reload'" class="spinner xs" />
      载入
    </button>
    <button v-if="sync.conflicts.length > 0" class="mini" @click="openPanel('conflict')">
      查看副本
    </button>
  </div>
</template>
