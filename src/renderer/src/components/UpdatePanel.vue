<script setup lang="ts">
import { useSettingsStore } from '../stores/settings'
import { fmtTime } from '../utils/format'

const st = useSettingsStore()
</script>

<template>
  <!-- L1：只提供"打开下载页"，不自动下载/安装（没有代码签名，无法验证安装包来源） -->
  <div class="backup-panel">
    <div class="backup-head">
      <h2>{{ st.update.status === 'too-old' ? '版本过旧' : `发现新版本 v${st.update.latest}` }}</h2>
      <div class="row tight">
        <button @click="st.updateOpen = false">关闭</button>
      </div>
    </div>

    <p v-if="st.update.status === 'too-old'" class="warn">{{ st.update.message }}</p>

    <dl class="update-meta">
      <dt>当前版本</dt>
      <dd>v{{ st.update.currentVersion }}</dd>
      <dt>最新版本</dt>
      <dd>v{{ st.update.latest }}</dd>
      <dt>发布时间</dt>
      <dd>{{ st.update.checkedAt ? fmtTime(st.update.checkedAt) : '—' }}（检查时间）</dd>
    </dl>

    <p v-if="st.update.notes" class="update-notes">{{ st.update.notes }}</p>

    <p class="hint">
      本应用默认只做「检查 + 跳到下载页」，<strong>不会自动下载或安装</strong>——
      因为没有代码签名，无法验证安装包来源，自动安装的风险大于便利。
    </p>

    <div class="row wrap">
      <button v-if="st.update.status === 'available'" class="primary" @click="st.openReleasePage()">打开下载页</button>
      <button v-if="st.update.downloadUrl" @click="st.openReleasePage(st.update.downloadUrl)">
        直接打开安装包链接
      </button>
    </div>
  </div>
</template>
