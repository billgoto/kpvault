<script setup lang="ts">
import { computed, ref } from 'vue'
import { DAV_PROVIDERS, providerOf } from '../../../shared/dav'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'
import { providerLabel, t } from '../i18n'

const st = useSettingsStore()
const ui = useUiStore()

/**
 * 整页设置是「草稿 + 保存」（v0.4.1）：所有可编辑项先写到 `st.draft`，
 * 点右上角「保存」才一次性落盘。这里只留几个纯 UI 的小逻辑。
 */

/** 服务商下拉框的值：命中预置就显示那条，否则落到「自定义地址」（空串） */
const davProviderValue = computed(() => providerOf(st.draft.dav.url)?.url ?? '')

function pickProvider(e: Event): void {
  st.draft.dav.url = (e.target as HTMLSelectElement).value
}

/** 用**当前填写的内容**试连，不落盘 —— 首次配置时配置里还没有地址和密码 */
function testDav(): void {
  void st.testDav({
    url: st.draft.dav.url.trim(),
    username: st.draft.dav.username.trim(),
    password: st.draft.dav.password,
    allowSelfSigned: st.draft.dav.allowSelfSigned,
  })
}

// ---- 改主密码 ----
// 三段密码只活在这个组件里，提交后立刻清空；不放进 Pinia（store 里有快照，没必要多留一份明文）
const pwOpen = ref(false)
const pwOld = ref('')
const pwNew = ref('')
const pwNew2 = ref('')
const pwError = ref('')

function resetPwForm(): void {
  pwOld.value = ''
  pwNew.value = ''
  pwNew2.value = ''
  pwError.value = ''
}

function togglePwForm(): void {
  pwOpen.value = !pwOpen.value
  resetPwForm()
}

/**
 * 只拦"肯定不对"的：三段非空、新密码够长。
 * 两次不一致**不在这里拦** —— 否则按钮变灰、下面那行提示永远出不来，用户不知道该怎么改。
 */
const pwCanSubmit = computed(
  () => !ui.busy && pwOld.value.length > 0 && pwNew.value.length >= 8 && pwNew2.value.length > 0,
)

async function submitPw(): Promise<void> {
  pwError.value = ''
  if (pwNew.value.length < 8) {
    pwError.value = t('settings.errPwShort')
    return
  }
  if (pwNew.value !== pwNew2.value) {
    pwError.value = t('settings.errPwMismatch')
    return
  }
  if (pwNew.value === pwOld.value) {
    pwError.value = t('settings.errPwSame')
    return
  }

  const r = await st.changeMasterPassword(pwOld.value, pwNew.value)
  if (!r.ok) {
    pwError.value = r.message ?? t('settings.errPwFailed')
    return
  }
  pwOpen.value = false
  resetPwForm()
}
</script>

<template>
  <div class="backup-panel settings-panel">
    <div class="backup-head">
      <h2>{{ t('settings.title') }}</h2>
      <div class="row tight">
        <span v-if="st.dirty" class="hint">{{ t('settings.unsaved') }}</span>
        <button class="primary" :disabled="st.saving || !st.dirty" @click="st.saveAll">
          <span v-if="st.saving" class="spinner xs" />
          {{ t('settings.save') }}
        </button>
        <button @click="st.open = false">{{ t('settings.close') }}</button>
      </div>
    </div>

    <section class="settings-group">
      <h3>{{ t('settings.session') }}</h3>
      <label class="setting">
        <span>{{ t('settings.idleLock') }}</span>
        <select v-model.number="st.draft.idleTimeoutMs">
          <option :value="60000">{{ t('settings.min1') }}</option>
          <option :value="300000">{{ t('settings.min5') }}</option>
          <option :value="900000">{{ t('settings.min15') }}</option>
          <option :value="1800000">{{ t('settings.min30') }}</option>
        </select>
      </label>
      <label class="setting">
        <span>{{ t('settings.onClose') }}</span>
        <select :value="st.draft.closeToTray ? 'tray' : 'quit'" @change="st.draft.closeToTray = ($event.target as HTMLSelectElement).value === 'tray'">
          <option value="tray">{{ t('settings.closeToTray') }}</option>
          <option value="quit">{{ t('settings.closeQuit') }}</option>
        </select>
      </label>
    </section>

    <section class="settings-group">
      <h3>{{ t('settings.language') }}</h3>
      <label class="setting">
        <span>{{ t('settings.languageLabel') }}</span>
        <select v-model="st.draft.language">
          <option value="auto">{{ t('settings.langAuto') }}</option>
          <option value="zh">{{ t('settings.langZh') }}</option>
          <option value="en">{{ t('settings.langEn') }}</option>
        </select>
      </label>
      <p class="hint-line">{{ t('settings.languageHint') }}</p>
    </section>

    <section class="settings-group">
      <h3>{{ t('settings.masterPassword') }}</h3>
      <div class="setting">
        <span>{{ t('settings.changePassword') }}</span>
        <button class="mini" :disabled="ui.busy" @click="togglePwForm">
          {{ pwOpen ? t('settings.cancel') : t('settings.change') }}
        </button>
      </div>
      <p class="hint-line">
        {{ t('settings.pwHint') }}
      </p>

      <div v-if="pwOpen" class="pw-change">
        <div class="form-field">
          <label for="cp-old">{{ t('settings.currentPassword') }}</label>
          <input id="cp-old" v-model="pwOld" type="password" autocomplete="current-password" :disabled="ui.busy" />
        </div>
        <div class="form-field">
          <label for="cp-new">{{ t('settings.newPassword') }}<span class="label-hint">{{ t('settings.atLeast8') }}</span></label>
          <input id="cp-new" v-model="pwNew" type="password" autocomplete="new-password" :disabled="ui.busy" />
        </div>
        <div class="form-field">
          <label for="cp-new2">{{ t('settings.repeatNew') }}</label>
          <input
            id="cp-new2"
            v-model="pwNew2"
            type="password"
            autocomplete="new-password"
            :disabled="ui.busy"
            @keyup.enter="submitPw"
          />
        </div>

        <p v-if="pwError" class="err">{{ pwError }}</p>

        <div class="row">
          <button class="primary" :disabled="!pwCanSubmit" @click="submitPw">
            <span v-if="ui.action === 'changePassword'" class="spinner sm" />
            {{ ui.action === 'changePassword' ? t('settings.reencrypting') : t('settings.doChange') }}
          </button>
          <button :disabled="ui.busy" @click="togglePwForm">{{ t('settings.cancel') }}</button>
        </div>

        <p class="hint-line">
          {{ t('settings.pwDoneHint') }}
        </p>
      </div>
    </section>

    <section class="settings-group">
      <h3>{{ t('settings.shortcut') }}</h3>
      <label class="setting">
        <span>{{ t('settings.globalHotkey') }}</span>
        <input v-model="st.draft.globalShortcut" type="checkbox" />
      </label>
      <p class="hint-line">
        {{ t('settings.shortcutHint', { accel: st.settings?.globalAccelerator ?? '—' }) }}
      </p>
    </section>

    <section class="settings-group">
      <h3>{{ t('settings.update') }}</h3>
      <label class="setting">
        <span>{{ t('settings.enableUpdate') }}</span>
        <input v-model="st.draft.updateEnabled" type="checkbox" />
      </label>
      <p class="hint-line">{{ t('settings.updateHint') }}</p>
    </section>

    <section class="settings-group">
      <h3>{{ t('settings.davGroup') }}</h3>
      <label class="setting">
        <span>{{ t('settings.enable') }}</span>
        <input v-model="st.draft.dav.enabled" type="checkbox" />
      </label>

      <!-- 已启用（含草稿里的勾选）就显示字段，避免"先勾启用、没保存、字段不出现"的死角 -->
      <template v-if="st.draft.dav.enabled || st.dav?.enabled">
        <label class="setting">
          <span>{{ t('settings.provider') }}</span>
          <select :value="davProviderValue" @change="pickProvider">
            <option v-for="p in DAV_PROVIDERS" :key="p.label" :value="p.url">{{ providerLabel(p) }}</option>
          </select>
        </label>
        <label class="setting">
          <span>{{ t('settings.davUrl') }}</span>
          <input v-model="st.draft.dav.url" :placeholder="t('settings.davUrlPlaceholder')" spellcheck="false" />
        </label>
        <p class="hint-line">{{ t('settings.davUrlHint') }}</p>
        <label class="setting">
          <span>{{ t('settings.username') }}</span>
          <input v-model="st.draft.dav.username" autocomplete="off" />
        </label>
        <label class="setting">
          <span>{{ t('settings.password') }}</span>
          <input
            v-model="st.draft.dav.password"
            type="password"
            :placeholder="st.dav?.hasPassword ? t('settings.davPasswordSaved') : t('settings.davPasswordPlaceholder')"
            autocomplete="off"
          />
        </label>
        <label class="setting">
          <span>{{ t('settings.davRemoteDir') }}</span>
          <input v-model="st.draft.dav.remoteDir" :placeholder="t('settings.davRemoteDirPlaceholder')" />
        </label>
        <p class="hint-line">{{ t('settings.davRemoteDirHint') }}</p>

        <label class="setting">
          <span>{{ t('settings.davSelfSigned') }}</span>
          <input v-model="st.draft.dav.allowSelfSigned" type="checkbox" />
        </label>
        <p v-if="st.draft.dav.allowSelfSigned" class="warn">{{ t('settings.davSelfSignedWarn') }}</p>
        <label class="setting">
          <span>{{ t('settings.davAutoUpload') }}</span>
          <input v-model="st.draft.dav.autoUpload" type="checkbox" />
        </label>
        <label class="setting">
          <span>{{ t('settings.davInterval') }}</span>
          <select v-model.number="st.draft.dav.intervalMs">
            <option :value="30000">{{ t('settings.sec30') }}</option>
            <option :value="60000">{{ t('settings.min1Short') }}</option>
            <option :value="300000">{{ t('settings.min5Short') }}</option>
            <option :value="900000">{{ t('settings.min15Short') }}</option>
          </select>
        </label>

        <div class="row wrap">
          <button :disabled="st.davBusy || st.saving" @click="testDav">{{ t('settings.testConnection') }}</button>
          <button :disabled="st.davBusy || st.saving || st.dav?.running || st.davDirty" @click="st.syncDav">
            {{ t('settings.syncNow') }}
          </button>
        </div>
        <p class="hint-line">{{ t('settings.davSaveHint') }}</p>

        <p v-if="st.davMessage" class="hint-line">{{ st.davMessage }}</p>
        <p v-else-if="st.dav?.lastError" class="warn">{{ st.dav.lastError }}</p>
        <p v-else-if="st.dav?.lastSyncAt" class="hint-line">
          {{ t('settings.davLastSync', { time: st.dav.lastSyncAt.replace('T', ' ').slice(0, 19) }) }}{{ st.dav.lastResult ? t('settings.davLastResult', { result: st.dav.lastResult }) : '' }}
        </p>
        <p v-if="st.dav?.pendingConflictFile" class="warn">
          {{ t('settings.davConflict', { file: st.dav.pendingConflictFile.split(/[\\/]/).pop() ?? '' }) }}
        </p>
        <p class="hint-line">
          {{ t('settings.davHint') }}
        </p>
      </template>
    </section>

    <section class="settings-group">
      <h3>{{ t('settings.browserGroup') }}</h3>
      <label class="setting">
        <span>{{ t('settings.browserEnable') }}</span>
        <input v-model="st.draft.browserEnabled" type="checkbox" />
      </label>
      <div class="setting">
        <span>{{ t('settings.browserPort') }}</span>
        <div class="token-row">
          <code class="token">{{ st.browser?.port ?? '—' }}</code>
          <button class="mini" @click="st.copyBrowserPort">{{ t('settings.copy') }}</button>
        </div>
      </div>
      <p class="hint-line">
        {{ t('settings.browserPortHint', { state: st.browser?.running ? t('settings.browserRunning') : t('settings.browserStopped') }) }}
      </p>
      <p v-if="st.browser?.message && !st.browser?.running" class="warn">{{ st.browser.message }}</p>

      <label class="setting">
        <span>{{ t('settings.confirmReveal') }}</span>
        <input v-model="st.draft.confirmReveal" type="checkbox" />
      </label>
      <p v-if="!st.draft.confirmReveal" class="warn">
        {{ t('settings.confirmRevealOff') }}
      </p>

      <div class="setting">
        <span>{{ t('settings.token') }}</span>
        <div class="token-row">
          <code class="token">{{ st.browser?.token ?? '—' }}</code>
          <button class="mini" @click="st.copyBrowserToken">{{ t('settings.copy') }}</button>
          <button class="mini" @click="st.regenBrowserToken">{{ t('settings.regenerate') }}</button>
        </div>
      </div>

      <p v-if="st.browser?.tokenPlain" class="warn">{{ t('settings.tokenPlain') }}</p>

      <div class="row">
        <button class="mini" @click="st.openExtensionFolder">{{ t('settings.openExtFolder') }}</button>
      </div>

      <p class="hint-line">
        {{ t('settings.extHint') }}
      </p>
    </section>

    <section class="settings-group">
      <h3>{{ t('settings.about') }}</h3>
      <dl class="update-meta">
        <dt>{{ t('settings.version') }}</dt>
        <dd>v{{ st.settings?.appVersion ?? '—' }}</dd>
        <dt>keepassxc-cli</dt>
        <dd class="mono">{{ st.settings?.cliPath || t('settings.notConfigured') }}</dd>
        <dt>{{ t('settings.database') }}</dt>
        <dd class="mono">{{ st.settings?.vaultPath || t('settings.notConfigured') }}</dd>
      </dl>
      <p class="hint-line">
        {{ t('settings.pathHint') }}
      </p>
    </section>
  </div>
</template>
