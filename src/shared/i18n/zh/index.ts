import { app } from './app'
import { bridge } from './bridge'
import { main } from './main'

/**
 * 中文是**源语言**：新增 key 只改这里，英文漏翻会在 `en/` 的 `Record<keyof …>` 上报错。
 * 按区域拆文件只是为了让 diff 好读（`zh/app.ts` 界面、`zh/main.ts` 主进程、`zh/bridge.ts` 桥）。
 */
export const zh = { ...app, ...bridge, ...main }
