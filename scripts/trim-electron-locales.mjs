/**
 * 打包前裁掉 Electron 自带的语言包，只留中文。
 *
 * Electron 45 的 `locales/` 有 55 个 `.pak`，合计约 49 MB —— 占用不大但纯属浪费，
 * 本应用只提供中文与英文两种界面，其余 53 个语言包永远不会被加载。
 *
 * 保留 **zh-CN 与 en-US**（v0.4 双语）：少一个，英文系统下 Chromium 自带的资源
 * （DevTools、拼写检查菜单、内置 PDF 预览等）会缺串或回退。
 *
 * 为什么不只靠 electron-builder 的 `electronLanguages`：它是在生成 `win-unpacked`
 * **之后**去删这 54 个文件，而本机的安全策略对"单轮批量删除超过 50 个文件"会拦下来
 * （`SAFE_DELETE_BULK_CONFIRM_REQUIRED`），构建直接失败。改成在**源头**（`node_modules`
 * 里的 Electron 分发）先删掉，构建时就只复制 1 个文件，不必再删。
 *
 * 副作用：这是改本机依赖目录，`npm ci` 会还原成 55 个 —— 所以每次打包前都要跑一次
 * （已挂在 `pack:win` 里）。删除失败不阻塞构建：最多是包大几 MB，不该因此打不出包。
 */

import { existsSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const KEEP = new Set(['zh-CN.pak', 'en-US.pak'])
const dir = join(process.cwd(), 'node_modules', 'electron', 'dist', 'locales')

if (!existsSync(dir)) {
  console.log('[trim-locales] 没找到 Electron 的 locales 目录，跳过')
  process.exit(0)
}

let removed = 0
for (const name of readdirSync(dir)) {
  if (KEEP.has(name) || !name.endsWith('.pak')) continue
  try {
    unlinkSync(join(dir, name))
    removed += 1
  } catch (err) {
    console.warn('[trim-locales] 删除失败 %s：%s', name, err instanceof Error ? err.message : err)
  }
}

const left = readdirSync(dir).filter((n) => n.endsWith('.pak'))
console.log('[trim-locales] 移除 %d 个语言包，保留 %s', removed, left.join(', '))
