<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { PASSWORD_DEFAULT_LENGTH, PASSWORD_MAX, PASSWORD_MIN, generatePassword } from '../../../shared/password'
import { useEntryStore } from '../stores/entry'
import { useUiStore } from '../stores/ui'
import type { EntryDetail } from '../../../shared/types'
import { t } from '../i18n'

const ui = useUiStore()
const entry = useEntryStore()

/** 编辑态下"看见自己刚敲的密码"——纯展示开关，不参与保存逻辑 */
const formPwVisible = ref(false)

/** 生成器的参数：展开面板后才显示，只在本次运行内记住（不落配置，避免多一个需要维护的偏好项） */
const genOpen = ref(false)
const genLength = ref(PASSWORD_DEFAULT_LENGTH)
const genSymbols = ref(true)

/**
 * 生成并填入密码。
 * 顺手把字段切成明文：生成出来的东西看不见，用户无法判断"刚才点没点上"，
 * 也没法先确认再存。看错了随时可以点眼睛切回圆点。
 */
function fillGenerated(): void {
  const len = Math.min(PASSWORD_MAX, Math.max(PASSWORD_MIN, Math.floor(Number(genLength.value) || PASSWORD_DEFAULT_LENGTH)))
  genLength.value = len
  entry.form.password = generatePassword({ length: len, symbols: genSymbols.value })
  formPwVisible.value = true
  genOpen.value = true
}

// 换条目 / 退出编辑后复位，否则下一条进来密码框还是明文的
watch(
  () => entry.mode,
  () => {
    formPwVisible.value = false
    genOpen.value = false
  },
)

/**
 * 详情对象的非空视图：卡片只在 detail 存在时渲染，
 * 这里给一个空壳是为了让模板不必到处写 `!` 或可选链。
 */
const cur = computed<EntryDetail>(
  () => entry.detail ?? { path: '', title: '', username: '', url: '', notes: '' },
)

/** 展示用分组路径（path 末段是标题，其余是分组；空字符串即根组） */
function groupOf(path: string): string {
  return path.split('/').slice(0, -1).filter(Boolean).join(' / ') || t('detail.rootGroup')
}

const groupLabel = computed(() => groupOf(cur.value.path))
const formGroupLabel = computed(() => entry.form.group.split('/').filter(Boolean).join(' / ') || t('detail.rootGroup'))

/**
 * 表单里的分组下拉：只列已有分组（分组只有一层，没有根组这一档、也不再从这儿建分组）。
 * 现有值不在列表里时补一个选项，避免用户一进编辑页就被悄悄改成第一个分组。
 */
const groupOptions = computed(() => entry.groupNames)

const groupSelect = computed<string>({
  get: () => entry.form.group,
  set: (v) => {
    entry.form.group = v
  },
})
</script>

<template>
  <!-- 空态 -->
  <p v-if="entry.mode === 'view' && !entry.detail" class="muted center">
    {{ t('detail.empty') }}<br />
    <span class="shortcut-hint">{{ t('detail.shortcuts') }}</span>
  </p>

  <!-- 查看 -->
  <div v-else-if="entry.mode === 'view' && entry.detail" class="card">
    <header class="entry-head">
      <h2 :title="cur.title">{{ cur.title }}</h2>
      <span class="entry-group" :title="cur.path">{{ groupLabel }}</span>
    </header>

    <dl class="kv">
      <div class="kv-row">
        <dt>{{ t('detail.username') }}</dt>
        <dd class="selectable">{{ cur.username || '—' }}</dd>
      </div>
      <div class="kv-row">
        <dt>{{ t('detail.password') }}</dt>
        <dd>
          <div class="pw-row">
            <code class="pw-code" :class="{ plain: entry.showPassword }">
              {{ entry.showPassword ? entry.plainPassword : '••••••••••' }}
            </code>
            <button class="mini" :disabled="ui.action === 'reveal'" @click="entry.revealPassword">
              <span v-if="ui.action === 'reveal'" class="spinner xs" />
              <template v-if="ui.action === 'reveal'">{{ t('detail.decrypting') }}</template>
              <template v-else>{{ entry.showPassword ? t('detail.hide') : t('detail.show') }}</template>
            </button>
            <button class="mini" :disabled="ui.action === 'copy'" @click="entry.copyPassword(entry.selected)">
              <span v-if="ui.action === 'copy'" class="spinner xs" />
              {{ t('detail.copy') }}
            </button>
          </div>
        </dd>
      </div>
      <div class="kv-row">
        <dt>URL</dt>
        <dd class="selectable">{{ cur.url || '—' }}</dd>
      </div>
      <div class="kv-row tall">
        <dt>{{ t('detail.notes') }}</dt>
        <dd class="notes selectable">{{ cur.notes || '—' }}</dd>
      </div>
    </dl>

    <div class="card-actions">
      <button :disabled="ui.busy" @click="entry.startEdit">{{ t('detail.edit') }}</button>
      <button :disabled="ui.busy" @click="entry.openMove(cur)">{{ t('detail.moveTo') }}</button>
      <span class="spacer" />
      <button v-if="!entry.confirmDelete" class="danger" :disabled="ui.busy" @click="entry.confirmDelete = true">
        {{ t('detail.delete') }}
      </button>
    </div>

    <!-- 删除确认与侧栏分组删除用同一套 .confirm 样式，位置一致才不至于误解 -->
    <div v-if="entry.confirmDelete" class="confirm">
      <span>{{ t('detail.deleteConfirm', { title: cur.title }) }}</span>
      <div class="row">
        <button class="danger" :disabled="ui.busy" @click="entry.doDelete">
          <span v-if="ui.action === 'delete'" class="spinner sm" />
          {{ ui.action === 'delete' ? t('detail.deleting') : t('detail.confirmDelete') }}
        </button>
        <button :disabled="ui.busy" @click="entry.confirmDelete = false">{{ t('detail.cancel') }}</button>
      </div>
    </div>
  </div>

  <!-- 新建 / 编辑：字段单一列、控件同高，标签在上、说明在右 -->
  <form v-else class="card entry-form" @submit.prevent="entry.saveEntry">
    <header class="entry-head">
      <h2>{{ entry.mode === 'new' ? t('detail.newEntry') : t('detail.editEntry') }}</h2>
      <span v-if="entry.mode === 'edit'" class="entry-group">{{ formGroupLabel }}</span>
    </header>

    <!-- 分组：一层，只有已有分组可选（新分组在侧栏「新建分组」里建） -->
    <div class="form-field">
      <label for="ef-group">{{ t('detail.group') }}</label>
      <select id="ef-group" v-model="groupSelect" :disabled="ui.busy">
        <!-- 当前值不在已有列表里（如分组刚被删/是空组却没记进名单）时补一项，防止静默改到别的组 -->
        <option v-if="entry.form.group && !groupOptions.includes(entry.form.group)" :value="entry.form.group">
          {{ entry.form.group }}
        </option>
        <option v-for="g in groupOptions" :key="g" :value="g">{{ g }}</option>
      </select>
    </div>

    <div class="form-field">
      <label for="ef-title">{{ t('detail.title') }}</label>
      <input id="ef-title" v-model="entry.form.title" :disabled="ui.busy" :placeholder="t('detail.titlePlaceholder')" />
    </div>

    <div class="form-field">
      <label for="ef-username">{{ t('detail.username') }}</label>
      <input
        id="ef-username"
        v-model="entry.form.username"
        :disabled="ui.busy"
        autocomplete="off"
        :placeholder="t('detail.userPlaceholder')"
      />
    </div>

    <div class="form-field">
      <label for="ef-password">
        {{ t('detail.password') }}
        <span v-if="entry.mode === 'edit'" class="label-hint">{{ t('detail.keepPassword') }}</span>
        <button
          class="mini gen-btn"
          type="button"
          :disabled="ui.busy"
          :title="t('detail.generateTitle')"
          @click="fillGenerated"
        >
          {{ t('detail.generate') }}
        </button>
      </label>
      <div class="pw-field">
        <input
          id="ef-password"
          v-model="entry.form.password"
          :type="formPwVisible ? 'text' : 'password'"
          :disabled="ui.busy"
          autocomplete="new-password"
        />
        <button
          class="pw-field-btn"
          type="button"
          :disabled="ui.busy"
          :title="formPwVisible ? t('detail.hidePassword') : t('detail.showPassword')"
          :aria-label="formPwVisible ? t('detail.hidePassword') : t('detail.showPassword')"
          @click="formPwVisible = !formPwVisible"
        >
          <svg
            v-if="!formPwVisible"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" />
            <circle cx="12" cy="12" r="2.6" />
          </svg>
          <svg
            v-else
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M3 3l18 18" />
            <path d="M10.6 6.2A9.9 9.9 0 0 1 12 6c6.4 0 10 6 10 6a17 17 0 0 1-3.1 3.5M6.3 6.5C3.7 8.3 2 12 2 12s3.6 6 10 6a9.7 9.7 0 0 0 3.4-.6" />
          </svg>
        </button>
      </div>

      <!-- 生成器参数：点过「生成」才展开，改完点「再生成」才覆盖（不自动重新生成，免得冲掉手改） -->
      <div v-if="genOpen" class="pw-gen">
        <label class="pw-gen-item">
          {{ t('detail.length') }}
          <input v-model.number="genLength" class="pw-num" type="number" :min="PASSWORD_MIN" :max="PASSWORD_MAX" />
        </label>
        <label class="pw-gen-item">
          <input v-model="genSymbols" type="checkbox" />
          {{ t('detail.symbols') }}
        </label>
        <span class="spacer" />
        <button class="mini" type="button" :disabled="ui.busy" @click="fillGenerated">{{ t('detail.regenerate') }}</button>
        <button class="mini ghost" type="button" @click="genOpen = false">{{ t('detail.collapse') }}</button>
      </div>
    </div>

    <div class="form-field">
      <label for="ef-url">URL</label>
      <input id="ef-url" v-model="entry.form.url" :disabled="ui.busy" autocomplete="off" placeholder="https://…" />
    </div>

    <div class="form-field">
      <label for="ef-notes">{{ t('detail.notes') }}</label>
      <textarea id="ef-notes" v-model="entry.form.notes" :disabled="ui.busy" rows="4" />
    </div>

    <p v-if="ui.error" class="err">{{ ui.error }}</p>

    <div class="card-actions">
      <button class="primary" type="submit" :disabled="ui.busy || !entry.form.title">
        <span v-if="ui.action === 'save'" class="spinner sm" />
        {{ ui.action === 'save' ? t('detail.saving') : t('detail.save') }}
      </button>
      <button type="button" :disabled="ui.busy" @click="entry.resetView">{{ t('detail.cancel') }}</button>
      <span class="hint">{{ t('detail.writeHint') }}</span>
    </div>
  </form>
</template>
