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
      数据库是一个加密的 <code>.kdbx</code> 文件。点「创建数据库」会直接建在安装目录的
      <code>data/</code> 下，文件名为 <code>kpvault.kdbx</code>；也可以自己指定位置或打开已有的库。
    </p>
    <div class="row wrap">
      <button class="primary" :disabled="ui.busy" @click="session.startCreate">创建数据库</button>
      <button :disabled="ui.busy" @click="session.chooseCreatePath">自定义位置…</button>
      <button :disabled="ui.busy" @click="session.openExisting">打开已有数据库</button>
    </div>
    <p v-if="ui.error" class="err">{{ ui.error }}</p>
    <p class="hint">
      想让多设备同步，用「自定义位置…」把库放进同步盘（OneDrive / 坚果云 / Dropbox…）。主密码不会存到任何地方，忘了就打不开。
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
      <button :disabled="ui.busy" @click="session.openExisting">换个库文件</button>
    </div>
  </section>
</template>
