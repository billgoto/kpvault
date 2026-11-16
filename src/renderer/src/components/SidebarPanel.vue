<script setup lang="ts">
import { computed } from 'vue'
import { openPanel } from '../composables/panels'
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
      <!-- 搜索框自带清除叉号（有筛选项才出现），不再单占一个「清除筛选」按钮 -->
      <div class="search-wrap">
        <!-- id 供 Ctrl+F 定位（全局快捷键里用 getElementById 取） -->
        <input
          id="search-input"
          v-model="entry.query"
          class="search"
          placeholder="搜索标题 / 用户名 / URL / 分组"
          title="Ctrl+F 聚焦搜索；匹配标题、用户名、URL 与分组名"
        />
        <button
          v-if="entry.query || entry.notesHits"
          class="search-clear"
          title="清除搜索与筛选（Esc）"
          aria-label="清除筛选"
          @click="entry.clearSearch"
        >
          ×
        </button>
      </div>
      <button class="primary" :disabled="ui.busy" @click="entry.startNew">新建</button>
    </div>

    <div class="sidebar-tools">
      <button class="mini ghost" :disabled="ui.busy || !entry.query.trim()" @click="entry.searchNotes">
        <span v-if="ui.action === 'search'" class="spinner xs" />
        搜备注
      </button>
      <button class="mini ghost" :disabled="ui.busy" @click="entry.openCreateGroup()">新建分组</button>
      <button class="mini ghost" :disabled="ui.busy" title="从 CSV 批量导入账号" @click="openPanel('import')">
        导入
      </button>
      <button class="mini ghost" :disabled="ui.busy" title="导出为明文 CSV（含分组列）" @click="openPanel('export')">
        导出
      </button>
      <button
        v-if="entry.groups.length >= 3"
        class="mini ghost"
        :disabled="ui.busy"
        :title="entry.anyCollapsed ? '展开全部已收起的分组' : '收起全部分组'"
        @click="entry.toggleAllGroups"
      >
        {{ entry.anyCollapsed ? '全展开' : '全收起' }}
      </button>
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
      <!-- 整行可点：收起/展开。操作按钮在 .group-ops 里 @click.stop，不会误触折叠 -->
      <h3 :title="entry.isCollapsed(group) ? '展开分组' : '收起分组'" @click="entry.toggleGroup(group)">
        <span class="group-caret" :class="{ open: !entry.isCollapsed(group) }" aria-hidden="true" />
        <span class="group-name">{{ group === '/' ? '（根组）' : group }}</span>
        <span class="group-count">{{ items.length }}</span>
        <span class="group-ops" @click.stop>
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
            title="彻底删除分组（不可恢复）"
            @click="entry.askRemoveGroup(group)"
          >
            ×
          </button>
        </span>
      </h3>

      <div v-if="entry.confirmGroup?.group === group" class="confirm">
        <span class="warn">
          删除「{{ group }}」？组内 {{ entry.confirmGroup?.count }} 条会一起彻底删除，不可恢复。
        </span>
        <div class="row">
          <button class="danger" :disabled="ui.busy" @click="entry.doRemoveGroup">
            <span v-if="ui.action === 'group'" class="spinner xs" />
            确认删除
          </button>
          <button :disabled="ui.busy" @click="entry.confirmGroup = null">取消</button>
        </div>
      </div>

      <template v-if="!entry.isCollapsed(group)">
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
      </template>
    </div>

  </aside>
</template>
