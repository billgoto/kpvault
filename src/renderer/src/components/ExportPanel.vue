<script setup lang="ts">
import { useExportStore } from '../stores/exporter'
import { useUiStore } from '../stores/ui'
import { fmtSize } from '../utils/format'

const ui = useUiStore()
const exporter = useExportStore()
</script>

<template>
  <div class="backup-panel settings-panel">
    <div class="backup-head">
      <h2>导出 CSV</h2>
      <div class="row tight">
        <button class="primary" :disabled="ui.busy" @click="exporter.run">
          <span v-if="ui.action === 'export'" class="spinner xs" />
          导出到文件…
        </button>
        <button @click="exporter.close">关闭</button>
      </div>
    </div>

    <p class="warn export-warn">
      <strong>导出的文件是明文的</strong>：任何人拿到这个 CSV 就能直接看到全部密码。请只存到自己的加密盘，
      用完后彻底删除（删除到回收站不算）。
    </p>

    <p class="hint">
      字段为 <code>name,url,username,password,group,notes</code>，<strong>带分组列</strong>，
      所以导出的文件可以直接用「导入 CSV」再导回来（分组的层级会一起还原）。
      编码 UTF-8 带 BOM，Excel 打开中文不乱码。
    </p>
    <p class="hint">
      不含 TOTP、附件、自定义字段、图标与时间戳 —— <strong>它不能当备份用</strong>，
      完整备份请看「备份」面板或直接保管 <code>.kdbx</code> 文件。
    </p>

    <p v-if="exporter.error" class="err">{{ exporter.error }}</p>

    <section class="settings-group">
      <h3>范围</h3>
      <label class="setting">
        <span>条目</span>
        <span>整库 <strong>{{ exporter.estimate() }}</strong> 条（回收站里的不导出）</span>
      </label>
      <p class="hint-line">导出前会先解密一次；条目多时等待几秒到十几秒都属正常。</p>
    </section>

    <section v-if="exporter.result?.ok" class="settings-group">
      <h3>结果</h3>
      <label class="setting">
        <span>文件</span>
        <span class="mono selectable">{{ exporter.result?.path }}</span>
      </label>
      <label class="setting">
        <span>内容</span>
        <span>
          {{ exporter.result?.count }} 条 · {{ fmtSize(exporter.result?.bytes ?? 0) }}<template
            v-if="exporter.result?.skippedRecycle"
          >
            · 已跳过回收站 {{ exporter.result?.skippedRecycle }} 条</template
          >
        </span>
      </label>
      <div class="row">
        <button :disabled="ui.busy" @click="exporter.openFolder">打开所在目录</button>
      </div>
    </section>
  </div>
</template>
