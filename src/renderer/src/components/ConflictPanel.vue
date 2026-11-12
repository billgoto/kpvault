<script setup lang="ts">
import { useSyncStore } from '../stores/sync'
import { useUiStore } from '../stores/ui'
import { fmtMs, fmtSize } from '../utils/format'

const ui = useUiStore()
const sync = useSyncStore()
</script>

<template>
  <div class="backup-panel">
    <div class="backup-head">
      <h2>冲突副本</h2>
      <div class="row tight">
        <button :disabled="ui.busy" @click="sync.openVaultFolder">打开目录</button>
        <button @click="sync.conflictOpen = false">关闭</button>
      </div>
    </div>

    <p class="hint">
      这是同步工具复制出来的另一份库。<code>merge</code> 是<strong>条目级 last-write-wins</strong>：
      同一条目两端都改过时，较新的一方覆盖较旧的一方，被覆盖的修改会静默丢失；一端的删除也会被另一端复活。
      合并前会自动备份，合并后副本改名为 <code>.merged-时间</code> 归档（不删除）。
    </p>

    <p v-if="sync.mergeError" class="err">{{ sync.mergeError }}</p>
    <p v-if="sync.conflicts.length === 0" class="muted">当前没有冲突副本。</p>

    <div v-for="c in sync.conflicts" :key="c.path" class="backup-item" :class="{ bad: c.suspicious }">
      <div class="backup-meta">
        <span class="mono">{{ c.name }}</span>
        <span v-if="c.suspicious" class="tag suspicious">疑似</span>
        <span class="muted small">{{ fmtSize(c.size) }} · {{ fmtMs(c.mtimeMs) }}</span>
      </div>
      <button class="mini" :disabled="ui.busy" @click="sync.merge(c)">
        <span v-if="ui.action === 'merge' && sync.confirmMerge === c.path" class="spinner xs" />
        {{ sync.confirmMerge === c.path ? '再点一次确认合并' : '合并' }}
      </button>
    </div>

    <div v-if="sync.mergeReport" class="merge-report">
      <div class="merge-title">
        {{
          sync.mergeReport?.merged
            ? `已合并 ${sync.mergeReport?.actions?.length ?? 0} 处变更`
            : '预检无变更，副本已归档'
        }}
      </div>
      <ul>
        <li v-for="(a, i) in sync.mergeReport?.actions ?? []" :key="i">
          <span class="tag">{{ a.action }}</span> {{ a.path }}
        </li>
      </ul>
      <p v-if="sync.mergeReport?.archivedAs" class="hint mono">副本已归档：{{ sync.mergeReport?.archivedAs }}</p>
    </div>
  </div>
</template>
