/**
 * 前置检查：Electron 二进制是否真的下载了。
 *
 * 背景：npm install 时 electron 的 postinstall 会去下载 ~200MB 的二进制，
 * 网络不畅时它会静默失败（不报错、不失败退出），结果是 `npm run dev` 完全没反应。
 * 这里提前拦住，并给出可直接复制修复命令。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const exe = join(
  'node_modules',
  'electron',
  'dist',
  process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app' : 'electron',
)

if (existsSync(exe)) process.exit(0)

const mirror = 'https://npmmirror.com/mirrors/electron/'
const fix =
  process.platform === 'win32'
    ? `set ELECTRON_MIRROR=${mirror} && node node_modules\\electron\\install.js`
    : `ELECTRON_MIRROR=${mirror} node node_modules/electron/install.js`

console.error(`
[!] Electron 二进制缺失：${exe}

    npm install 时下载失败了（通常不报错，表现为 npm run dev 毫无反应）。
    复制下面这行修复（国内镜像）：

      ${fix}

    装好后重新执行 npm run dev。
`)
process.exit(1)
