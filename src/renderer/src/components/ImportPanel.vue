<script setup lang="ts">
import { useImportStore } from '../stores/importer'
import { useUiStore } from '../stores/ui'

const ui = useUiStore()
const importer = useImportStore()
</script>

<template>
  <div class="backup-panel settings-panel">
    <div class="backup-head">
      <h2>导入 CSV</h2>
      <div class="row tight">
        <button :disabled="ui.busy" @click="importer.pick">
          <span v-if="ui.action === 'importPick'" class="spinner xs" />
          {{ importer.preview ? '重选文件' : '选择 CSV 文件' }}
        </button>
        <button @click="importer.close">关闭</button>
      </div>
    </div>

    <p class="hint">
      第一行必须是字段名，需要 <code>name</code>（标题）、<code>url</code>、<code>username</code>、<code>password</code>
      四列，<strong>列顺序不限</strong>，缺的列按空处理（标题缺失时用域名兜底）。支持逗号 / 分号 / Tab 分隔，
      编码支持 UTF-8、带 BOM 的 Excel CSV 与 GBK。
    </p>
    <p class="hint">
      导入是<strong>逐条写入</strong>（每条约 1 秒），写入前会自动备份一次；同名条目不会覆盖，自动加
      <code>(2)</code> 后缀。密码只在主进程内存里，不经过界面，导入完成或锁屏后立即清空。
    </p>

    <p v-if="importer.error" class="err">{{ importer.error }}</p>

    <!-- 第一步：选文件（预览出现后换成第二步；成功后换成结果） -->
    <section v-if="!importer.preview && !importer.result?.ok" class="settings-group">
      <h3>选择文件</h3>
      <p class="hint-line">点右上角「选择 CSV 文件」。选完会先显示预览，确认无误再开始写入。</p>
    </section>

    <!-- 第二步：预览 + 目标分组 + 开始（注释在 v-else 之前 Vue 3 允许，已被构建验证） -->
    <template v-else>
      <section class="settings-group">
        <h3>预览</h3>
        <label class="setting">
          <span>文件</span>
          <span class="mono">{{ importer.preview?.fileName }}</span>
        </label>
        <label class="setting">
          <span>可导入</span>
          <span>{{ importer.preview?.total }} 条<template v-if="importer.preview?.withPassword !== undefined"> · 含密码 {{ importer.preview?.withPassword }} 条</template></span>
        </label>
        <label class="setting">
          <span>识别到的列</span>
          <span class="mono ellipsis">{{ importer.preview?.columns.join(' | ') }}</span>
        </label>

        <div class="import-sample" :class="{ 'with-group': importer.preview?.hasGroupColumn }">
          <div class="import-sample-row head">
            <span>标题</span>
            <span>用户名</span>
            <span>URL</span>
            <span v-if="importer.preview?.hasGroupColumn">分组</span>
            <span>密码</span>
          </div>
          <div v-for="(s, i) in importer.preview?.sample ?? []" :key="i" class="import-sample-row">
            <span>{{ s.title }}</span>
            <span class="muted">{{ s.username || '—' }}</span>
            <span class="muted">{{ s.url || '—' }}</span>
            <span v-if="importer.preview?.hasGroupColumn" class="muted">{{ s.group || '—' }}</span>
            <span class="tag" :class="{ dim: !s.hasPassword }">{{ s.hasPassword ? '有' : '无' }}</span>
          </div>
        </div>
        <p class="hint-line">只展示前 {{ importer.preview?.sample.length ?? 0 }} 条；密码不在界面里出现。</p>

        <template v-if="(importer.preview?.skipped.length ?? 0) > 0">
          <p class="hint-line">有 {{ importer.preview?.skipped.length }} 行被跳过（其余行仍会导入）：</p>
          <ul class="import-skipped">
            <li v-for="s in importer.preview?.skipped ?? []" :key="s.line">第 {{ s.line }} 行：{{ s.reason }}</li>
          </ul>
        </template>
      </section>

      <section class="settings-group">
        <h3>写入</h3>
        <label class="setting">
          <span>{{ importer.preview?.hasGroupColumn ? '目标分组（前缀）' : '目标分组' }}</span>
          <input v-model="importer.group" :disabled="ui.busy" placeholder="留空表示根组" spellcheck="false" />
        </label>
        <p v-if="importer.preview?.hasGroupColumn" class="hint-line">
          文件里有 <code>group</code> 列：每条会落到<strong>「前缀 / 文件里的分组」</strong>。
          前缀留空就完全按文件里的层级还原；填 <code>导入</code> 就整体挂到「导入」下面。
        </p>
        <p v-else class="hint-line">
          用 <code>/</code> 分隔层级，如 <code>导入/Chrome</code>，不存在的分组会自动逐级创建。
        </p>
        <div class="row">
          <button class="primary" :disabled="ui.busy || !importer.preview" @click="importer.run">
            <span v-if="ui.action === 'import'" class="spinner xs" />
            {{ ui.action === 'import' ? '正在导入…' : `开始导入 ${importer.preview?.total ?? 0} 条` }}
          </button>
          <span v-if="importer.estimate" class="muted small">{{ importer.estimate }}</span>
        </div>
      </section>
    </template>

    <!-- 第三步：结果 -->
    <section v-if="importer.result?.ok" class="settings-group">
      <h3>结果</h3>
      <p>
        成功 <strong>{{ importer.result?.imported }}</strong> 条<template v-if="importer.result?.renamed"
          >（其中 {{ importer.result?.renamed }} 条因重名自动加了后缀）</template
        ><template v-if="importer.result?.failed">，失败 {{ importer.result?.failed }} 条</template>。
      </p>
      <ul v-if="(importer.result?.errors?.length ?? 0) > 0" class="import-skipped">
        <li v-for="(e, i) in importer.result?.errors ?? []" :key="i">{{ e.title }}：{{ e.message }}</li>
      </ul>
    </section>
  </div>
</template>
