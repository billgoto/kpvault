<script setup lang="ts">
import { computed } from 'vue'
import { DAV_PROVIDERS, providerOf } from '../../../shared/dav'
import { useSessionStore } from '../stores/session'
import { useUiStore } from '../stores/ui'
import { t, providerLabel } from '../i18n'
import UnlockView from './UnlockView.vue'

const ui = useUiStore()
const session = useSessionStore()

/** 下拉只是快捷填入；地址以输入框为准（自建 NAS 的地址没法做预置） */
const davProviderValue = computed(() => providerOf(session.davRestoreUrl)?.url ?? '')
</script>

<template>
  <!-- 1. 找不到 CLI -->
  <section v-if="!session.cli.ok" class="panel">
    <h2>{{ t('setup.noCliTitle') }}</h2>
    <p class="muted">
      {{ t('setup.noCliBody') }}
    </p>
    <div class="row wrap">
      <button class="primary" :disabled="ui.busy" @click="session.pickCliDirectory">{{ t('setup.pickDir') }}</button>
      <button :disabled="ui.busy" @click="session.pickCliExe">{{ t('setup.pickExe') }}</button>
      <button :disabled="ui.busy" @click="session.detect">{{ t('setup.redetect') }}</button>
      <button :disabled="ui.busy" @click="session.openDownload">{{ t('setup.download') }}</button>
    </div>
    <p v-if="ui.error" class="err">{{ ui.error }}</p>
  </section>

  <!-- 2. 还没有库 -->
  <section v-else-if="!session.unlocked && !session.target.exists && !session.createPath" class="panel">
    <h2>{{ t('setup.noVaultTitle') }}</h2>
    <p class="muted">
      {{ t('setup.noVaultBody') }}
    </p>
    <div class="row wrap">
      <button class="primary" :disabled="ui.busy" @click="session.startCreate">{{ t('setup.create') }}</button>
      <button :disabled="ui.busy" @click="session.davRestoreOpen = !session.davRestoreOpen">
        {{ session.davRestoreOpen ? t('setup.cancel') : t('setup.restoreDav') }}
      </button>
    </div>

    <!-- 新设备：别自己建库，把远端那份拉下来 -->
    <div v-if="session.davRestoreOpen" class="dav-restore">
      <p class="muted">
        {{ t('setup.davBody') }}
      </p>
      <select
        :value="davProviderValue"
        :aria-label="t('setup.davProvider')"
        @change="session.davRestoreUrl = ($event.target as HTMLSelectElement).value"
      >
        <option v-for="p in DAV_PROVIDERS" :key="p.label" :value="p.url">{{ providerLabel(p) }}</option>
      </select>
      <input
        v-model="session.davRestoreUrl"
        :placeholder="t('settings.davUrlPlaceholder')"
        spellcheck="false"
        autocomplete="off"
      />
      <p class="hint-line">{{ t('settings.davUrlHint') }}</p>
      <input v-model="session.davRestoreUser" :placeholder="t('setup.davUserPlaceholder')" autocomplete="off" />
      <input
        v-model="session.davRestorePassword"
        type="password"
        :placeholder="t('setup.davPasswordPlaceholder')"
        autocomplete="off"
      />
      <label class="check">
        <input v-model="session.davRestoreSelfSigned" type="checkbox" />
        <span>{{ t('settings.davSelfSigned') }}</span>
      </label>
      <div class="row">
        <button class="primary" :disabled="ui.busy" @click="session.restoreFromWebdav">
          <span v-if="ui.action === 'davRestore'" class="spinner sm" />
          {{ ui.action === 'davRestore' ? t('setup.downloading') : t('setup.downloadDb') }}
        </button>
      </div>
      <p v-if="session.davRestoreError" class="err">{{ session.davRestoreError }}</p>
    </div>

    <p v-if="ui.error" class="err">{{ ui.error }}</p>
    <p class="hint">
      {{ t('setup.fixedHint') }}
    </p>
  </section>

  <!-- 3. 建库 -->
  <section v-else-if="session.createPath" class="panel">
    <h2>{{ t('setup.masterTitle') }}</h2>
    <p class="muted path">{{ session.createPath }}</p>
    <input v-model="session.password" type="password" autocomplete="off" :placeholder="t('setup.masterPlaceholder')" :disabled="ui.busy" />
    <p class="strength" :class="session.strength.level">{{ session.strength.text }}</p>
    <input
      v-model="session.confirmPassword"
      type="password"
      autocomplete="off"
      :placeholder="t('setup.repeat')"
      :disabled="ui.busy"
      @keyup.enter="session.doCreate"
    />
    <p v-if="ui.error" class="err">{{ ui.error }}</p>
    <div class="row">
      <button class="primary" :disabled="ui.busy || !session.password" @click="session.doCreate">
        <span v-if="ui.action === 'create'" class="spinner sm" />
        {{ ui.action === 'create' ? t('setup.creating') : t('setup.createUnlock') }}
      </button>
      <button :disabled="ui.busy" @click="session.cancelCreate">{{ t('setup.cancel') }}</button>
    </div>
  </section>

  <!-- 4. 解锁：独立的登录式界面（UnlockView），与前三段的说明型面板区分开 -->
  <UnlockView v-else-if="!session.unlocked" />
</template>
