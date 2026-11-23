<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useSessionStore } from '../stores/session'
import { useUiStore } from '../stores/ui'
import { t } from '../i18n'

const session = useSessionStore()
const ui = useUiStore()

const showPassword = ref(false)
const passwordEl = ref<HTMLInputElement | null>(null)

/** 底部只显示文件名，完整路径放进 title，避免撑破卡片 */
const dbName = computed(() => {
  const raw = session.target.path ?? ''
  return raw.split(/[\\/]/).pop() || 'main.kdbx'
})

onMounted(() => passwordEl.value?.focus())

function submit(): void {
  void session.unlock()
}

function togglePassword(): void {
  showPassword.value = !showPassword.value
  passwordEl.value?.focus()
}
</script>

<template>
  <div class="login-screen">
    <div class="login-card">
      <div class="login-brand">
        <div class="login-logo" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="4" y="10" width="16" height="11" rx="2" />
            <path d="M8 10V7a4 4 0 0 1 8 0v3" />
            <circle cx="12" cy="15.5" r="1.1" fill="currentColor" stroke="none" />
          </svg>
        </div>
        <h1>KPVault</h1>
        <p>{{ t('unlock.subtitle') }}</p>
      </div>

      <form class="login-form" @submit.prevent="submit">
        <label for="master-password">{{ t('unlock.label') }}</label>
        <div class="login-field">
          <svg class="login-field-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="4" y="10" width="16" height="11" rx="2" />
            <path d="M8 10V7a4 4 0 0 1 8 0v3" />
          </svg>
          <input
            id="master-password"
            ref="passwordEl"
            v-model="session.password"
            :type="showPassword ? 'text' : 'password'"
            autocomplete="off"
            spellcheck="false"
            :placeholder="t('unlock.placeholder')"
            :disabled="ui.busy"
          />
          <button
            class="login-eye"
            type="button"
            :title="showPassword ? t('detail.hidePassword') : t('detail.showPassword')"
            :aria-label="showPassword ? t('detail.hidePassword') : t('detail.showPassword')"
            @click="togglePassword"
          >
            <svg v-if="!showPassword" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z" />
              <circle cx="12" cy="12" r="2.6" />
            </svg>
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 3l18 18" />
              <path d="M10.6 6.2A9.9 9.9 0 0 1 12 6c6.4 0 10 6 10 6a17 17 0 0 1-3.1 3.5M6.3 6.5C3.7 8.3 2 12 2 12s3.6 6 10 6a9.7 9.7 0 0 0 3.4-.6" />
            </svg>
          </button>
        </div>

        <p v-if="ui.error" class="login-error" role="alert">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7.5v5.5M12 16.4v.1" />
          </svg>
          <span>{{ ui.error }}</span>
        </p>

        <button class="login-submit" type="submit" :disabled="ui.busy || !session.password">
          <span v-if="ui.action === 'unlock'" class="spinner sm" />
          {{ ui.action === 'unlock' ? t('unlock.submitting') : t('unlock.submit') }}
        </button>
      </form>

      <div class="login-foot">
        <span class="login-db" :title="session.target.path ?? ''">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <ellipse cx="12" cy="5.5" rx="8" ry="3" />
            <path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
          </svg>
          {{ dbName }}
        </span>
        <span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 2.5 20 6v5.5c0 5-3.4 8.4-8 10-4.6-1.6-8-5-8-10V6l8-3.5Z" />
            <path d="m9 12 2 2 4-4" />
          </svg>
          {{ t('unlock.foot') }}
        </span>
      </div>
    </div>
  </div>
</template>
