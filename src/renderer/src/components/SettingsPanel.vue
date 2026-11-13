<script setup lang="ts">
import { useSettingsStore } from '../stores/settings'

const st = useSettingsStore()
</script>

<template>
  <div class="backup-panel">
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
      <h3>快捷键</h3>
      <label class="setting">
        <span>全局呼出（{{ st.settings?.globalAccelerator ?? '—' }}）</span>
        <input type="checkbox" :checked="st.settings?.globalShortcut" @change="st.onGlobalShortcutChange" />
      </label>
      <p class="hint-line">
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
      <h3>浏览器填充</h3>
      <label class="setting">
        <span>启用本地桥</span>
        <input type="checkbox" :checked="st.browser?.enabled" @change="st.onBrowserToggle" />
      </label>
      <p class="hint-line">
        端口 {{ st.browser?.running ? st.browser.port : '—' }}
        {{ st.browser?.running ? '（运行中）' : '（未运行）' }}
      </p>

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

      <div class="setting wide">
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
        填充时应用会弹一次确认框，这是故意的：本机任何程序都能访问该端口，只有你点过的那次才会发出明文。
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
    </section>
  </div>
</template>
