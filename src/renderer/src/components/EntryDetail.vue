<script setup lang="ts">
import { computed } from 'vue'
import { useEntryStore } from '../stores/entry'
import { useUiStore } from '../stores/ui'
import type { EntryDetail } from '../../../shared/types'

const ui = useUiStore()
const entry = useEntryStore()

/**
 * 详情对象的非空视图：卡片只在 detail 存在时渲染，
 * 这里给一个空壳是为了让模板不必到处写 `!` 或可选链。
 */
const cur = computed<EntryDetail>(
  () => entry.detail ?? { path: '', title: '', username: '', url: '', notes: '' },
)
</script>

<template>
  <!-- 空态 -->
  <p v-if="entry.mode === 'view' && !entry.detail" class="muted center">
    从左边选一个条目，或点「新建」。<br />
    <span class="shortcut-hint">Ctrl+F 搜索 · Ctrl+N 新建 · Ctrl+Shift+N 新建分组 · Ctrl+L 锁定</span>
  </p>

  <!-- 查看 -->
  <div v-else-if="entry.mode === 'view' && entry.detail" class="card">
    <h2>{{ cur.title }}</h2>
    <dl>
      <dt>用户名</dt>
      <dd>{{ cur.username || '—' }}</dd>
      <dt>密码</dt>
      <dd>
        <code class="pw">{{ entry.showPassword ? entry.plainPassword : '••••••••' }}</code>
        <button class="mini" :disabled="ui.action === 'reveal'" @click="entry.revealPassword">
          <span v-if="ui.action === 'reveal'" class="spinner xs" />
          <template v-if="ui.action === 'reveal'">解密中…</template>
          <template v-else>{{ entry.showPassword ? '隐藏' : '显示' }}</template>
        </button>
        <button class="mini" :disabled="ui.action === 'copy'" @click="entry.copyPassword(entry.selected)">
          <span v-if="ui.action === 'copy'" class="spinner xs" />
          复制
        </button>
      </dd>
      <dt>URL</dt>
      <dd>{{ cur.url || '—' }}</dd>
      <dt>备注</dt>
      <dd class="notes">{{ cur.notes || '—' }}</dd>
    </dl>
    <div class="row wrap">
      <button :disabled="ui.busy" @click="entry.startEdit">编辑</button>
      <button :disabled="ui.busy" @click="entry.openMove(cur)">移动到…</button>
      <button v-if="!entry.confirmDelete" class="danger" :disabled="ui.busy" @click="entry.confirmDelete = true">
        删除
      </button>
      <template v-else>
        <span class="warn">确认彻底删除「{{ cur.title }}」？不可恢复。</span>
        <button class="danger" :disabled="ui.busy" @click="entry.doDelete">
          <span v-if="ui.action === 'delete'" class="spinner sm" />
          {{ ui.action === 'delete' ? '删除中…' : '确认删除' }}
        </button>
        <button :disabled="ui.busy" @click="entry.confirmDelete = false">取消</button>
      </template>
    </div>
  </div>

  <!-- 新建 / 编辑 -->
  <form v-else class="card" @submit.prevent="entry.saveEntry">
    <h2>{{ entry.mode === 'new' ? '新建条目' : '编辑条目' }}</h2>
    <label>分组（留空为根组）</label>
    <input v-model="entry.form.group" :disabled="ui.busy || entry.mode === 'edit'" placeholder="如 Work / 邮箱" />
    <label>标题</label>
    <input v-model="entry.form.title" :disabled="ui.busy" placeholder="如 GitHub" />
    <label>用户名</label>
    <input v-model="entry.form.username" :disabled="ui.busy" autocomplete="off" />
    <label>{{ entry.mode === 'edit' ? '新密码（留空表示不改）' : '密码' }}</label>
    <input v-model="entry.form.password" type="password" :disabled="ui.busy" autocomplete="off" />
    <label>URL</label>
    <input v-model="entry.form.url" :disabled="ui.busy" autocomplete="off" />
    <label>备注</label>
    <textarea v-model="entry.form.notes" :disabled="ui.busy" rows="3" />
    <p v-if="ui.error" class="err">{{ ui.error }}</p>
    <div class="row wrap">
      <button class="primary" type="submit" :disabled="ui.busy || !entry.form.title">
        <span v-if="ui.action === 'save'" class="spinner sm" />
        {{ ui.action === 'save' ? '保存中…' : '保存' }}
      </button>
      <button type="button" :disabled="ui.busy" @click="entry.resetView">取消</button>
    </div>
    <p class="hint">写入前会自动备份到 userData/backups；分组不存在时会自动创建。</p>
  </form>
</template>
