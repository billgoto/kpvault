<script setup lang="ts">
import { computed, ref } from 'vue'
import { DAV_PROVIDERS, DEFAULT_DAV_URL } from '../../../shared/dav'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'

const st = useSettingsStore()
const ui = useUiStore()

/** 下拉框当前值：配置里没填就显示默认的坚果云（启用时会一并补齐配置） */
const davUrl = computed(() => st.dav?.url || DEFAULT_DAV_URL)

/** 配置里是预置之外的自定义地址时，给它单独补一个 option，否则下拉框会显示空白 */
const customDavUrl = computed(() => {
  const url = st.dav?.url ?? ''
  return url && !DAV_PROVIDERS.some((p) => p.url === url) ? url : ''
})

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
    pwError.value = '新主密码至少 8 位'
    return
  }
  if (pwNew.value !== pwNew2.value) {
    pwError.value = '两次输入的新密码不一致'
    return
  }
  if (pwNew.value === pwOld.value) {
    pwError.value = '新主密码与当前主密码相同'
    return
  }

  const r = await st.changeMasterPassword(pwOld.value, pwNew.value)
  if (!r.ok) {
    pwError.value = r.message ?? '改主密码失败'
    return
  }
  pwOpen.value = false
  resetPwForm()
}
</script>

<template>
  <div class="backup-panel settings-panel">
    <div class="backup-head">
      <h2>设置</h2>
      <button @click="st.open = false">关闭</button>
    </div>

    <section class="settings-group">
      <h3>会话</h3>
      <label class="setting">
        <span>空闲自动锁定</span>
        <select :value="String(st.settings?.idleTimeoutMs ?? 300000)" @change="st.onIdleChange">
          <option value="60000">1 分钟</option>
          <option value="300000">5 分钟</option>
          <option value="900000">15 分钟</option>
          <option value="1800000">30 分钟</option>
        </select>
      </label>
      <label class="setting">
        <span>关闭窗口时</span>
        <select :value="st.settings?.closeToTray ? 'tray' : 'quit'" @change="st.onCloseChange">
          <option value="tray">最小化到托盘</option>
          <option value="quit">直接退出</option>
        </select>
      </label>
    </section>

    <section class="settings-group">
      <h3>主密码</h3>
      <div class="setting">
        <span>更换主密码</span>
        <button class="mini" :disabled="ui.busy" @click="togglePwForm">
          {{ pwOpen ? '取消' : '修改…' }}
        </button>
      </div>
      <p class="hint-line">
        改密码是整库重加密：写前自动备份（旧密码仍能打开这份备份），成功后当前会话直接切到新密码，不会退回解锁页。
      </p>

      <div v-if="pwOpen" class="pw-change">
        <div class="form-field">
          <label for="cp-old">当前主密码</label>
          <input id="cp-old" v-model="pwOld" type="password" autocomplete="current-password" :disabled="ui.busy" />
        </div>
        <div class="form-field">
          <label for="cp-new">新主密码<span class="label-hint">至少 8 位</span></label>
          <input id="cp-new" v-model="pwNew" type="password" autocomplete="new-password" :disabled="ui.busy" />
        </div>
        <div class="form-field">
          <label for="cp-new2">再输一次新密码</label>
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
            {{ ui.action === 'changePassword' ? '重新加密中…' : '改密码' }}
          </button>
          <button :disabled="ui.busy" @click="togglePwForm">取消</button>
        </div>

        <p class="hint-line">
          改完后其它设备上的旧密码立即失效，在那些设备上输入新密码即可（库内容不变）。主密码依旧不保存在任何地方，忘了就打不开。
        </p>
      </div>
    </section>

    <section class="settings-group">
      <h3>快捷键</h3>
      <label class="setting">
        <span>全局呼出</span>
        <input type="checkbox" :checked="st.settings?.globalShortcut" @change="st.onGlobalShortcutChange" />
      </label>
      <p class="hint-line">
        当前快捷键 {{ st.settings?.globalAccelerator ?? '—' }} ·
        应用内：Ctrl+F 搜索 · Ctrl+N 新建 · Ctrl+Shift+N 新建分组 · Ctrl+L 锁定 · Ctrl+C 复制密码
      </p>
    </section>

    <section class="settings-group">
      <h3>更新</h3>
      <label class="setting">
        <span>启用检查更新</span>
        <input type="checkbox" :checked="st.settings?.updateEnabled" @change="st.onUpdateEnabledChange" />
      </label>
      <p class="hint-line">更新源已内置，无需填写。开启后启动 30 秒检查一次，之后每 24 小时一次。</p>
    </section>

    <section class="settings-group">
      <h3>WebDAV 同步主库</h3>
      <label class="setting">
        <span>启用</span>
        <input type="checkbox" :checked="st.dav?.enabled" @change="st.onDavEnabled" />
      </label>

      <template v-if="st.dav?.enabled">
        <label class="setting">
          <span>服务商</span>
          <select :value="davUrl" @change="st.onDavUrl">
            <option v-for="p in DAV_PROVIDERS" :key="p.url" :value="p.url">{{ p.label }}</option>
            <!-- 配置里存着非预设地址（手工改过 config.json / 旧版本留下的）时补一项，避免下拉框显示成空 -->
            <option v-if="customDavUrl" :value="customDavUrl">{{ customDavUrl }}</option>
          </select>
        </label>
        <label class="setting">
          <span>用户名</span>
          <input :value="st.dav?.username" autocomplete="off" @change="st.onDavUser" />
        </label>
        <label class="setting">
          <span>密码</span>
          <input
            type="password"
            :placeholder="st.dav?.hasPassword ? '已保存，留空表示不修改' : '应用密码（不是登录密码）'"
            autocomplete="off"
            @change="st.onDavPassword"
          />
        </label>
        <label class="setting">
          <span>远端目录</span>
          <input :value="st.dav?.remoteDir" placeholder="/kpvault" @change="st.onDavDir" />
        </label>
        <label class="setting">
          <span>写库后自动上传</span>
          <input type="checkbox" :checked="st.dav?.autoUpload" @change="st.onDavAutoUpload" />
        </label>
        <label class="setting">
          <span>检查远端的间隔</span>
          <select :value="String((st.dav?.intervalMs ?? 60000) / 1000)" @change="st.onDavInterval">
            <option value="30">30 秒</option>
            <option value="60">1 分钟</option>
            <option value="300">5 分钟</option>
            <option value="900">15 分钟</option>
          </select>
        </label>

        <div class="row">
          <button :disabled="st.davBusy" @click="st.testDav">测试连接</button>
          <button class="primary" :disabled="st.davBusy || st.dav?.running" @click="st.syncDav">
            立即同步
          </button>
        </div>

        <p v-if="st.davMessage" class="hint-line">{{ st.davMessage }}</p>
        <p v-else-if="st.dav?.lastError" class="warn">{{ st.dav.lastError }}</p>
        <p v-else-if="st.dav?.lastSyncAt" class="hint-line">
          上次同步：{{ st.dav.lastSyncAt.replace('T', ' ').slice(0, 19) }}
          {{ st.dav.lastResult ? `（${st.dav.lastResult}）` : '' }}
        </p>
        <p v-if="st.dav?.pendingConflictFile" class="warn">
          两端都改过，远端版本已存为「{{ st.dav.pendingConflictFile.split(/[\\/]/).pop() }}」。
          到左侧冲突面板合并后，这里才会继续自动同步。
        </p>
        <p class="hint-line">
          同步的是主库本身：写库后自动上传，定时比对远端；两端都改过时不会自动合并，
          而是把远端存成冲突副本让你处理。密码用系统密钥加密保存。
        </p>
      </template>
    </section>

    <section class="settings-group">
      <h3>浏览器填充</h3>
      <label class="setting">
        <span>启用本地桥</span>
        <input type="checkbox" :checked="st.browser?.enabled" @change="st.onBrowserToggle" />
      </label>
      <div class="setting">
        <span>本地端口</span>
        <div class="token-row">
          <code class="token">{{ st.browser?.port ?? '—' }}</code>
          <button class="mini" @click="st.copyBrowserPort">复制</button>
        </div>
      </div>
      <p class="hint-line">
        {{ st.browser?.running ? '运行中' : '未运行' }}。端口固定、不会自动顺延 —— 悄悄换端口会让扩展永久连不上；
        被占用时请在下方看报错并处理占用程序。扩展「重新配对」里的端口必须与此处一致（默认 47823）。
      </p>
      <p v-if="st.browser?.message && !st.browser?.running" class="warn">{{ st.browser.message }}</p>

      <label class="setting">
        <span>填充前在应用内确认</span>
        <input
          type="checkbox"
          :checked="st.settings?.browserConfirmReveal"
          @change="st.onConfirmRevealChange"
        />
      </label>
      <p v-if="!st.settings?.browserConfirmReveal" class="warn">
        关闭时（默认）点「填充」直接把密码发给浏览器，不再弹确认框。配对令牌因而成为唯一门槛：
        任何拿到令牌的本机程序都能取到明文。只在你完全信任本机环境时保持关闭。
      </p>

      <div class="setting">
        <span>配对令牌</span>
        <div class="token-row">
          <code class="token">{{ st.browser?.token ?? '—' }}</code>
          <button class="mini" @click="st.copyBrowserToken">复制</button>
          <button class="mini" @click="st.regenBrowserToken">更换</button>
        </div>
      </div>

      <p v-if="st.browser?.tokenPlain" class="warn">当前系统不支持安全存储，令牌以明文保存在配置文件里。</p>

      <div class="row">
        <button class="mini" @click="st.openExtensionFolder">打开扩展目录</button>
      </div>

      <p class="hint-line">
        加载扩展：Chrome 打开 <code>chrome://extensions</code> → 开启「开发者模式」→
        「加载已解压的扩展程序」→ 选上面那个目录 → 点扩展图标粘贴此处的令牌。
        本机任何程序都能访问该端口，令牌是唯一门槛；需要每次确认时请打开上面的「填充前在应用内确认」。
      </p>
    </section>

    <section class="settings-group">
      <h3>关于</h3>
      <dl class="update-meta">
        <dt>版本</dt>
        <dd>v{{ st.settings?.appVersion ?? '—' }}</dd>
        <dt>keepassxc-cli</dt>
        <dd class="mono">{{ st.settings?.cliPath || '未配置' }}</dd>
        <dt>数据库</dt>
        <dd class="mono">{{ st.settings?.vaultPath || '未配置' }}</dd>
      </dl>
      <p class="hint-line">
        位置固定为 <code>%APPDATA%\KPVault\data\main.kdbx</code>，不支持更换 —— 升级/卸载都不会删除，也避免和网盘同步互相覆盖。
      </p>
    </section>
  </div>
</template>
