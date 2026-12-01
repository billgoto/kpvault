import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

/**
 * 产物开头的 GPL 声明：源码文件头注释会被 Rollup 剥掉，必须显式打进 bundle，
 * 否则分发的 main/preload 文件不含任何许可标识（GPL v3 §5）。
 */
const licenseBanner = `/*
 * KPVault - KeePassXC 的 Windows 桌面界面层
 * Copyright (C) 2026 goo
 * Licensed under the GNU General Public License version 3 only.
 * Full text: https://www.gnu.org/licenses/gpl-3.0.txt
 */`

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
        output: { banner: licenseBanner },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      // sandbox:true 下 preload 只能是 CJS；这里显式锁定，避免以后误开 "type":"module"
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].js', banner: licenseBanner },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [vue()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
      },
    },
  },
})
