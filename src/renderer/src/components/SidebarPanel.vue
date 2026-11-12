<script setup lang="ts">
import { computed } from 'vue'
import { useEntryStore } from '../stores/entry'
import { useUiStore } from '../stores/ui'

const ui = useUiStore()
const entry = useEntryStore()

/** 分组输入框的绑定：prompt 为 null 时不写入（避免 v-model 拿到 null 报错） */
const promptValue = computed<string>({
  get: () => entry.prompt?.value ?? '',
  set: (v) => {
    if (entry.prompt) entry.prompt.value = v
  },
})
</script>

<template>
  <aside class="sidebar">
    <div class="sidebar-head">
      <!-- id 供 Ctrl+F 定位（全局快捷键里用 getElementById 取） -->
      <input
        id="search-input"
        v-model="entry.query"
        class="search"
        placeholder="搜索标题 / 用户名 / URL / 分组（Ctrl+F）"
      />
      <button class="primary" :disabled="ui.busy" @click="entry.startNew">新建</button>
    </div>

    <div class="sidebar-tools">
      <button class="mini ghost" :disabled="ui.busy || !entry.query.trim()" @click="entry.searchNotes">
        <span v-if="ui.action === 'search'" class="spinner xs" />
        搜备注
      </button>
      <button class="mini ghost" :disabled="ui.busy" @click="entry.openCreateGroup()">新建分组</button>
      <button v-if="entry.query || entry.notesHits" class="mini ghost" @click="entry.clearSearch">清除筛选</button>
    </div>

    <p v-if="entry.notesHits" class="hint-line">
      备注命中 {{ entry.notesHits.length }} 条<template v-if="entry.notesTruncated">（已截断，请缩小关键词）</template>
    </p>

    <!-- 分组输入：新建分组 / 移动条目 / 重命名分组共用 -->
    <form v-if="entry.prompt" class="prompt" @submit.prevent="entry.submitPrompt">
      <div class="prompt-title">{{ entry.promptTitle }}</div>
      <input v-model="promptValue" :disabled="ui.busy" placeholder="分组路径" autofocus />
      <p class="hint-line">{{ entry.promptHint }}</p>
      <div class="row">
        <button class="primary" type="submit" :disabled="ui.busy">
          <span v-if="ui.action === 'group'" class="spinner xs" />
          {{ ui.action === 'group' ? '处理中…' : '确定' }}
        </button>
        <button type="button" :disabled="ui.busy" @click="entry.prompt = null">取消</button>
      </div>
    </form>

    <p v-if="ui.error" class="err side-err">{{ ui.error }}</p>
    <p v-if="entry.filtered.length === 0" class="muted empty">
      {{ entry.query || entry.notesHits ? '没有匹配的条目。' : '这个库里还没有条目，点「新建」加一个。' }}
    </p>

    <div v-for="[group, items] in entry.groups" :key="group" class="group">
      <h3>
        <span class="group-name">{{ group === '/' ? '（根组）' : group }}</span>
        <span class="group-ops">
          <button
            class="mini ghost"
            title="在此分组下新建子组"
            @click="entry.openCreateGroup(group === '/' ? '' : group)"
          >
            ＋
          </button>
          <button v-if="group !== '/'" class="mini ghost" title="重命名分组" @click="entry.openRenameGroup(group)">
            ✎
          </button>
          <button
            v-if="group !== '/'"
            class="mini ghost danger-text"
            title="删除分组（条目进回收站）"
            @click="entry.askRemoveGroup(group)"
          >
            ×
          </button>
        </span>
      </h3>

      <div v-if="entry.confirmGroup?.group === group" class="confirm">
        <span class="warn">删除「{{ group }}」？组内 {{ entry.confirmGroup?.count }} 条会进回收站。</span>
        <div class="row">
          <button class="danger" :disabled="ui.busy" @click="entry.doRemoveGroup">
            <span v-if="ui.action === 'group'" class="spinner xs" />
            确认删除
          </button>
          <button :disabled="ui.busy" @click="entry.confirmGroup = null">取消</button>
        </div>
      </div>

      <button
        v-for="item in items"
        :key="item.path"
        class="item"
        :class="{ active: entry.selected?.path === item.path, loading: entry.loadingPath === item.path }"
        @click="entry.selectEntry(item)"
      >
        <span class="title">{{ item.title }}</span>
        <span class="muted">{{ item.username }}</span>
      </button>
    </div>

    <!-- 回收站：删除的条目会以「回收站/原组…」的形式留在库里（A-21） -->
    <div v-if="entry.recycleEntries.length > 0" class="group recycle">
      <h3>
        <button class="mini ghost" @click="entry.recycleOpen = !entry.recycleOpen">
          {{ entry.recycleOpen ? '▾' : '▸' }} 回收站（{{ entry.recycleEntries.length }}）
        </button>
      </h3>
      <template v-if="entry.recycleOpen">
        <div v-for="item in entry.recycleEntries" :key="item.path" class="recycle-item">
          <span class="title">{{ item.title }}</span>
          <span class="muted small">{{ item.group }}</span>
          <div class="row tight">
            <button class="mini" :disabled="ui.busy" @click="entry.openMove(item)">恢复…</button>
            <button class="mini danger-text" :disabled="ui.busy" @click="entry.purgeEntry(item)">
              {{ entry.confirmPurge === item.path ? '再点一次彻底删除' : '彻底删除' }}
            </button>
          </div>
        </div>
      </template>
    </div>
  </aside>
</template>
