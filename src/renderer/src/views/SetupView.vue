<script setup lang="ts">
import { useSessionStore } from '../stores/session'
import { useUiStore } from '../stores/ui'

const ui = useUiStore()
const session = useSessionStore()
</script>

<template>
  <!-- 1. 找不到 CLI -->
  <section v-if="!session.cli.ok" class="panel">
    <h2>找不到 keepassxc-cli</h2>
    <p class="muted">
      本应用只是 KeePassXC 的界面，需要你本机已安装它。若用的是 <strong>Portable 版</strong>，它不在系统安装目录里，
      需要你手动指一下位置——指一次之后会记住。
    </p>
    <div class="row wrap">
      <button class="primary" :disabled="ui.busy" @click="session.pickCliDirectory">选择 KeePassXC 目录</button>
      <button :disabled="ui.busy" @click="session.pickCliExe">选择 exe 文件</button>
      <button :disabled="ui.busy" @click="session.detect">重新检测</button>
      <button :disabled="ui.busy" @click="session.openDownload">去下载</button>
    </div>
    <p v-if="ui.error" class="err">{{ ui.error }}</p>
  </section>

  <!-- 2. 还没有库 -->
  <section v-else-if="!session.unlocked && !session.target.exists && !session.createPath" class="panel">
    <h2>还没有数据库</h2>
    <p class="muted">
      数据库是一个加密的 <code>.kdbx</code> 文件，位置固定为安装目录的
      <code>data/main.kdbx</code>。点「创建数据库」会在这里新建；如果它已经存在，直接解锁就行。
    </p>
    <div class="row wrap">
      <button class="primary" :disabled="ui.busy" @click="session.startCreate">创建数据库</button>
      <button :disabled="ui.busy" @click="session.davRestoreOpen = !session.davRestoreOpen">
        {{ session.davRestoreOpen ? '取消' : '从 WebDAV 恢复…' }}
      </button>
    </div>

    <!-- 新设备：别自己建库，把远端那份拉下来 -->
    <div v-if="session.davRestoreOpen" class="dav-restore">
      <p class="muted">
        如果<strong>另一台电脑</strong>已经把库同步到 WebDAV，用这里把库拉下来 ——
        不要在这台机器上新建库，否则会变成两个不同的库。
      </p>
      <input
        v-model="session.davRestoreUrl"
        placeholder="https://dav.jianguoyun.com/dav（按 Tab 直接填入）"
        spellcheck="false"
        @keydown.tab="session.fillDefaultDavUrl"
      />
      <input v-model="session.davRestoreUser" placeholder="用户名（坚果云是邮箱）" autocomplete="off" />
      <input
        v-model="session.davRestorePassword"
        type="password"
        placeholder="应用密码（不是登录密码）"
        autocomplete="off"
      />
      <div class="row">
        <button class="primary" :disabled="ui.busy" @click="session.restoreFromWebdav">
          <span v-if="ui.action === 'davRestore'" class="spinner sm" />
          {{ ui.action === 'davRestore' ? '下载中…' : '下载数据库' }}
        </button>
      </div>
      <p v-if="session.davRestoreError" class="err">{{ session.davRestoreError }}</p>
    </div>

    <p v-if="ui.error" class="err">{{ ui.error }}</p>
    <p class="hint">
      位置固定是为了不和网盘同步互相覆盖；多设备同步请用「WebDAV 同步主库」。
      主密码不会存到任何地方，忘了就打不开。
    </p>
  </section>

  <!-- 3. 建库 -->
  <section v-else-if="session.createPath" class="panel">
    <h2>设置主密码</h2>
    <p class="muted path">{{ session.createPath }}</p>
    <input v-model="session.password" type="password" autocomplete="off" placeholder="主密码" :disabled="ui.busy" />
    <p class="strength" :class="session.strength.level">{{ session.strength.text }}</p>
    <input
      v-model="session.confirmPassword"
      type="password"
      autocomplete="off"
      placeholder="再输一次"
      :disabled="ui.busy"
      @keyup.enter="session.doCreate"
    />
    <p v-if="ui.error" class="err">{{ ui.error }}</p>
    <div class="row">
      <button class="primary" :disabled="ui.busy || !session.password" @click="session.doCreate">
        <span v-if="ui.action === 'create'" class="spinner sm" />
        {{ ui.action === 'create' ? '创建中…' : '创建并解锁' }}
      </button>
      <button :disabled="ui.busy" @click="session.cancelCreate">取消</button>
    </div>
  </section>

  <!-- 4. 解锁 -->
  <section v-else-if="!session.unlocked" class="panel">
    <h2>解锁数据库</h2>
    <p class="muted path">{{ session.target.path }}</p>
    <input
      v-model="session.password"
      type="password"
      autocomplete="off"
      placeholder="主密码"
      :disabled="ui.busy"
      @keyup.enter="session.unlock"
    />
    <p v-if="ui.error" class="err">{{ ui.error }}</p>
    <div class="row wrap">
      <button class="primary" :disabled="ui.busy || !session.password" @click="session.unlock">
        <span v-if="ui.action === 'unlock'" class="spinner sm" />
        {{ ui.action === 'unlock' ? '解锁中…' : '解锁' }}
      </button>
    </div>
  </section>
</template>
