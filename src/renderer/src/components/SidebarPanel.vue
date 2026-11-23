<script setup lang="ts">
import { computed } from 'vue'
import { openPanel } from '../composables/panels'
import { useEntryStore } from '../stores/entry'
import { useUiStore } from '../stores/ui'
import { t, tCount } from '../i18n'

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
          :placeholder="t('sidebar.searchPlaceholder')"
          :title="t('sidebar.searchTitle')"
        />
        <button
          v-if="entry.query || entry.notesHits"
          class="search-clear"
          :title="t('sidebar.clearTitle')"
          :aria-label="t('sidebar.clearFilter')"
          @click="entry.clearSearch"
        >
          ×
        </button>
      </div>
      <button class="primary" :disabled="ui.busy" @click="entry.startNew">{{ t('sidebar.new') }}</button>
    </div>

    <div class="sidebar-tools">
      <button class="mini ghost" :disabled="ui.busy || !entry.query.trim()" @click="entry.searchNotes">
        <span v-if="ui.action === 'search'" class="spinner xs" />
        {{ t('sidebar.searchNotes') }}
      </button>
      <button class="mini ghost" :disabled="ui.busy" @click="entry.openCreateGroup()">{{ t('sidebar.newGroup') }}</button>
      <button class="mini ghost" :disabled="ui.busy" :title="t('sidebar.importTitle')" @click="openPanel('import')">
        {{ t('sidebar.import') }}
      </button>
      <button class="mini ghost" :disabled="ui.busy" :title="t('sidebar.exportTitle')" @click="openPanel('export')">
        {{ t('sidebar.export') }}
      </button>
      <button
        v-if="entry.groups.length >= 3"
        class="mini ghost"
        :disabled="ui.busy"
        :title="entry.anyCollapsed ? t('sidebar.expandAllTitle') : t('sidebar.collapseAllTitle')"
        @click="entry.toggleAllGroups"
      >
        {{ entry.anyCollapsed ? t('sidebar.expandAll') : t('sidebar.collapseAll') }}
      </button>
    </div>

    <p v-if="entry.notesHits" class="hint-line">
      {{ t('sidebar.notesHits', { n: entry.notesHits.length }) }}<template v-if="entry.notesTruncated">{{ t('sidebar.notesTruncated') }}</template>
    </p>

    <!-- 分组输入：新建分组 / 移动条目 / 重命名分组共用 -->
    <form v-if="entry.prompt" class="prompt" @submit.prevent="entry.submitPrompt">
      <div class="prompt-title">{{ entry.promptTitle }}</div>
      <input v-model="promptValue" :disabled="ui.busy" :placeholder="t('sidebar.groupPathPlaceholder')" autofocus />
      <p class="hint-line">{{ entry.promptHint }}</p>
      <div class="row">
        <button class="primary" type="submit" :disabled="ui.busy">
          <span v-if="ui.action === 'group'" class="spinner xs" />
          {{ ui.action === 'group' ? t('sidebar.processing') : t('sidebar.ok') }}
        </button>
        <button type="button" :disabled="ui.busy" @click="entry.prompt = null">{{ t('sidebar.cancel') }}</button>
      </div>
    </form>

    <p v-if="ui.error" class="err side-err">{{ ui.error }}</p>
    <p v-if="entry.filtered.length === 0" class="muted empty">
      {{ entry.query || entry.notesHits ? t('sidebar.emptyFiltered') : t('sidebar.emptyNew') }}
    </p>

    <div v-for="[group, items] in entry.groups" :key="group" class="group">
      <!-- 整行可点：收起/展开。操作按钮在 .group-ops 里 @click.stop，不会误触折叠 -->
      <h3 :title="entry.isCollapsed(group) ? t('sidebar.expandGroup') : t('sidebar.collapseGroup')" @click="entry.toggleGroup(group)">
        <span class="group-caret" :class="{ open: !entry.isCollapsed(group) }" aria-hidden="true" />
        <span class="group-name">{{ group === '/' ? t('sidebar.rootGroup') : group }}</span>
        <span class="group-count">{{ items.length }}</span>
        <span class="group-ops" @click.stop>
          <button
            class="mini ghost"
            :title="t('sidebar.newSubgroup')"
            @click="entry.openCreateGroup(group === '/' ? '' : group)"
          >
            ＋
          </button>
          <button v-if="group !== '/'" class="mini ghost" :title="t('sidebar.renameGroup')" @click="entry.openRenameGroup(group)">
            ✎
          </button>
          <button
            v-if="group !== '/'"
            class="mini ghost danger-text"
            :title="t('sidebar.deleteGroup')"
            @click="entry.askRemoveGroup(group)"
          >
            ×
          </button>
        </span>
      </h3>

      <div v-if="entry.confirmGroup?.group === group" class="confirm">
        <span class="warn">
          {{ tCount(entry.confirmGroup?.count ?? 0, 'sidebar.deleteConfirmOne', 'sidebar.deleteConfirmMany', { group }) }}
        </span>
        <div class="row">
          <button class="danger" :disabled="ui.busy" @click="entry.doRemoveGroup">
            <span v-if="ui.action === 'group'" class="spinner xs" />
            {{ t('sidebar.confirmDelete') }}
          </button>
          <button :disabled="ui.busy" @click="entry.confirmGroup = null">{{ t('sidebar.cancel') }}</button>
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
