/*
 * KPVault - KeePassXC 的 Windows 桌面界面层
 * Copyright (C) 2026 goo
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, version 3 of the License.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { app, BrowserWindow, globalShortcut, Menu, powerMonitor, session as electronSession, shell } from 'electron'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { CliStatus, EntrySummary } from '../shared/types'
import { ConfigStore } from './config/store'
import { SessionStore } from './session/store'
import { registerIpc } from './ipc'
import { detectCli } from './cli/locator'
import { createTray, type TrayHandle } from './tray'
import { initLang, t } from './i18n'
import { SyncWatcher } from './sync/engine'
import { CH } from '../shared/channels'

const isDev = !app.isPackaged

/**
 * 窗口图标（任务栏 / Alt+Tab）。
 *
 * `win.icon` 只影响 exe 本身与安装包快捷方式，BrowserWindow 不指定就落到
 * Electron 默认图标 —— 一个密码管理器顶着 Electron 默认图标很掉价。
 * 打包后由 extraResources 放到 resourcesPath，开发期回落到工程里的 resources/。
 * 找不到就返回 undefined（Electron 用自己的默认值，不至于起不来）。
 */
function windowIconPath(): string | undefined {
  const candidates = [
    join(process.resourcesPath ?? '', 'icon.ico'),
    join(app.getAppPath(), 'resources', 'icon.ico'),
    join(__dirname, '../../resources/icon.ico'),
  ]
  return candidates.find((p) => p && existsSync(p))
}

/**
 * 开发态隔离 userData（v1.44）。
 * Electron 默认按 productName 取名，开发态与打包版共用 `%APPDATA%\KPVault`。库位置改成
 * userData 之后，跑一次 `npm run dev` 就会把生产 config.json 的 vaultPath 钉到开发路径，
 * 两边互相覆盖。这里把开发态整体挪到 `%APPDATA%\KPVault-dev`（配置、备份、库一并隔离）。
 * 必须在任何 `app.getPath('userData')` 之前调用 —— ConfigStore 在 whenReady 里才创建。
 */
if (isDev) {
  app.setPath('userData', join(dirname(app.getPath('userData')), 'KPVault-dev'))
}

// 单实例：第二个实例把已有窗口顶到前面（§3.4）
//
// v1.45 修复：拿不到锁的第二实例**绝不能做任何初始化**。
// app.quit() 是异步的，既不阻断后续顶层代码，也不保证 app.whenReady() 不 resolve；
// 早期版本这里只写了一句 quit，从 kpvault://launch 拉起的第二实例照样走完
// registerIpc → ensureBridge：发现端口被第一实例占着就顺延 +1 并写回 config.json，
// 而扩展的端口是独立存储，于是永久失联（每点一次启动按钮端口涨一号）。
// 现在所有顶层 app 事件与启动流程都显式加 gotTheLock 守卫。
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null
let tray: TrayHandle | null = null
/** 正在真正退出：用于区分"关窗最小化到托盘"与"退出时关窗" */
let quitting = false
let globalShortcutOn = false

const sessionStore = new SessionStore()
let config: ConfigStore
let cliStatus: CliStatus = { ok: false, reason: '' }
let entries: EntrySummary[] = []
const throttle = { failures: 0, until: 0 }
const clipboardTimer: { id: NodeJS.Timeout | null } = { id: null }
/** 上次已知的库文件指纹，供写闸门比对 */
let vaultFp: { mtimeMs: number; size: number } | null = null
/** 写操作进行中标志（同步监视据此忽略自己造成的文件变化） */
const writeState = { active: false }
/** 回收站里的条目路径（v1.34：索引里已剔掉，删除时要靠它补删副本） */
const buried = { list: [] as string[] }
/**
 * 库内**没有条目**的分组（`export -f csv` 导不出来，只能由写操作自己记账）。
 * 只在本次会话内有效；锁定不解散，重启后重新从空开始（见 IpcContext 的说明）。
 */
const emptyGroups = { list: new Set<string>() }
let syncWatcher: SyncWatcher | null = null
/** 库的本地化根组名，用于把 merge 输出里的绝对路径剥成相对路径 */
let rootName = ''

/**
 * 安全取 webContents：窗口 destroy 后访问 BrowserWindow.webContents 会抛
 * "Object has been destroyed"，退出流程里所有推送都必须先过这里。
 */
function liveWebContents() {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  const wc = mainWindow.webContents
  return wc && !wc.isDestroyed() ? wc : null
}

function applyCsp(): void {
  // dev 需要 localhost + ws（Vite HMR）；生产收紧到 self
  const csp = isDev
    ? "default-src 'self' 'unsafe-inline' http://localhost:* ws://localhost:*; script-src 'self' 'unsafe-inline' http://localhost:*"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'"

  electronSession.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } })
  })
}

/**
 * 去掉默认菜单后，Windows/Linux 上挂在菜单 role 上的标准编辑快捷键会一并失效，
 * 这里在窗口输入阶段补回。Ctrl+C 特意**不** preventDefault：无选区时它是
 * 「复制密码」快捷键（见 useGlobalKeys），有选区/输入框内则由 wc.copy() 复制文本。
 */
function installEditShortcuts(win: BrowserWindow): void {
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta)) return
    const key = input.key.toLowerCase()
    const wc = win.webContents

    // dev 下替代默认菜单里的 View > Toggle Developer Tools
    if (isDev && input.shift && key === 'i') {
      event.preventDefault()
      wc.toggleDevTools()
      return
    }

    switch (key) {
      case 'c':
        wc.copy()
        return
      case 'x':
        event.preventDefault()
        wc.cut()
        return
      case 'v':
        event.preventDefault()
        wc.paste()
        return
      case 'a':
        event.preventDefault()
        wc.selectAll()
        return
      case 'z':
        event.preventDefault()
        if (input.shift) wc.redo()
        else wc.undo()
        return
      case 'y':
        event.preventDefault()
        wc.redo()
        return
    }
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 860,
    minHeight: 560,
    show: false,
    // 任务栏 / Alt+Tab 用应用自己的图标（不指定会落到 Electron 默认图标）
    icon: windowIconPath(),
    // 完全自绘标题栏：系统标题栏交给 .bar（TopBar.vue）承担
    frame: false,
    // 禁用最大化：去掉 WS_MAXIMIZEBOX，Win+Up / 系统菜单也无法把窗口撑满
    maximizable: false,
    resizable: true,
    backgroundColor: '#111318',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
    },
  })

  // 默认菜单已移除，补回标准编辑快捷键
  installEditShortcuts(mainWindow)

  // 自绘标题栏：不再有最大化状态，也无需推送窗口状态变化
  mainWindow.on('ready-to-show', () => mainWindow?.show())

  // 窗口真正销毁后清空引用：之后 getWebContents() 直接返回 null，
  // 退出/托盘流程里也不会再碰到已销毁的对象。
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // 关窗默认最小化到托盘（§4.9）；退出流程不受影响
  mainWindow.on('close', (e) => {
    if (!quitting && config.get().window.closeToTray) {
      e.preventDefault()
      mainWindow?.hide()
    }
  })

  // 外部链接一律走系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // 开发期自检：渲染进程是否真的挂载、有没有 console 报错（生产不打日志）
  if (isDev) {
    mainWindow.webContents.on('console-message', (...args: unknown[]) => {
      const detail = args[1] as { message?: string; level?: string } | number | undefined
      console.log('[renderer]', typeof detail === 'object' ? `${detail?.level}: ${detail?.message}` : JSON.stringify(args.slice(1, 4)))
    })
    mainWindow.webContents.on('did-finish-load', () => {
      void mainWindow?.webContents
        .executeJavaScript(
          // 自检三项：挂载、preload 是否注入、遮罩是否泄漏；
          // 再探一次结构与样式——拆分组件后最容易坏的是"样式没跟着走"，
          // 这类问题在截图之外没有别的可观测渠道。
          `(() => {
             const cs = (sel, prop) => {
               const el = document.querySelector(sel)
               return el ? getComputedStyle(el)[prop] : null
             }
             const rules = [...document.styleSheets].reduce((n, s) => {
               try { return n + s.cssRules.length } catch { return n }
             }, 0)
             return {
               url: location.href,
               mounted: !!document.querySelector('#app')?.children.length,
               api: typeof window.api,
               veilLeaked: !!document.querySelector('.veil'),
               bar: !!document.querySelector('.bar'),
               panelTitle: document.querySelector('.panel h2')?.textContent ?? null,
               sidebar: !!document.querySelector('.sidebar'),
               detail: !!document.querySelector('.detail'),
               barPad: cs('.bar', 'padding'),
               btnRadius: cs('button', 'borderRadius'),
               spinnerW: cs('.shell', 'display'),
               cssRules: rules,
             }
           })()`,
        )
        .then((info) => console.log('[selfcheck]', JSON.stringify(info)))
        .catch((e) => console.log('[selfcheck] failed', String(e)))
    })
  }

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function showWindow(): void {
  if (!mainWindow) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function hideWindow(): void {
  mainWindow?.hide()
}

function toggleWindow(): void {
  if (mainWindow?.isVisible() && !mainWindow.isMinimized()) hideWindow()
  else showWindow()
}

function quitApp(): void {
  quitting = true
  app.quit()
}

/**
 * 注册/注销全局快捷键。失败只 warn，不阻断（与系统或输入法冲突是常态）。
 * 返回实际是否生效。
 */
function applyGlobalShortcut(on: boolean): boolean {
  globalShortcut.unregisterAll()
  if (!on) {
    globalShortcutOn = false
    return false
  }
  const accel = config.get().shortcuts.accelerator
  try {
    const ok = globalShortcut.register(accel, () => toggleWindow())
    if (!ok) console.warn('[shortcut] 注册失败（可能已被占用）：%s', accel)
    globalShortcutOn = ok
    return ok
  } catch (err) {
    console.warn('[shortcut] 注册异常：', err instanceof Error ? err.message : String(err))
    globalShortcutOn = false
    return false
  }
}

app.on('second-instance', () => {
  if (!gotTheLock) return
  showWindow()
  // 从 kpvault:// 被拉起时用户视线还在浏览器上（甚至在别的屏幕上）：
  // 任务栏闪一下，否则窗口出来了也可能被忽略。不解析 argv，安全边界不变。
  try {
    mainWindow?.flashFrame(true)
  } catch {
    /* 窗口刚好被销毁 */
  }
})

app.whenReady().then(async () => {
  // 第二实例可能在 app.quit() 生效前仍收到 ready：立刻返回，不创建配置/窗口/托盘/本地桥。
  if (!gotTheLock) return

  // 不显示 Electron 默认的 File / Edit / View / Window / Help 菜单栏；
  // 菜单附带的编辑快捷键由 installEditShortcuts() 在窗口侧补回
  Menu.setApplicationMenu(null)

  config = new ConfigStore(app.getPath('userData'))
  sessionStore.setIdleTimeout(config.get().session.idleTimeoutMs)
  // 界面语言：**必须在 registerIpc 与 createWindow 之前定下来** ——
  // preload 的首屏语言（同步 IPC）和托盘/对话框文案都读这里。
  // `app.getLocale()` 只有 ready 之后才准，所以不能放进模块顶层。
  initLang(config.get().ui.language, app.getLocale())
  // 初始状态文案要在 initLang 之后再求值（模块顶层时还不知道语言）
  cliStatus = { ok: false, reason: t('cliMsg.notProbed') }
  applyCsp()

  syncWatcher = new SyncWatcher({
    getVaultPath: () => config.get().vaultPath,
    isSelfWriting: () => writeState.active,
    knownFile: join(app.getPath('userData'), 'sync-state.json'),
    onState: (st) => {
      if (isDev) {
        console.log('[sync] 外部变更=%s 冲突副本=%d', st.pendingExternalChange, st.conflicts.length)
      }
      try {
        liveWebContents()?.send(CH.pushSyncState, st)
      } catch {
        /* 正在退出：窗口可能在检查之后、发送之前被销毁 */
      }
    },
  })

  registerIpc({
    config,
    session: sessionStore,
    // 退出时 window-all-closed → session.lock() 仍要推送 pushLocked，
    // 必须走安全取值，不能碰已销毁的窗口。
    getWebContents: () => liveWebContents(),
    getCli: () => cliStatus,
    setCli: (s) => {
      cliStatus = s
    },
    getEntries: () => entries,
    setEntries: (e) => {
      entries = e
    },
    throttle,
    buried,
    emptyGroups,
    backupDir: join(app.getPath('userData'), 'backups'),
    backupCheckFile: join(app.getPath('userData'), 'backup-check.json'),
    getFp: () => vaultFp,
    setFp: (fp) => {
      vaultFp = fp
    },
    clipboardTimer,
    writeState,
    sync: syncWatcher
      ? {
          getState: () => syncWatcher!.getState(),
          markSelfWrite: () => syncWatcher!.markSelfWrite(),
          markReloaded: () => syncWatcher!.markReloaded(),
        }
      : undefined,
    getRootName: () => rootName,
    setRootName: (n) => {
      rootName = n
    },
    setGlobalShortcut: (on) => {
      const ok = applyGlobalShortcut(on)
      config.patch({ shortcuts: { ...config.get().shortcuts, globalToggle: ok } })
      return ok
    },
  })

  // 启动即探测（不等界面），失败也不弹窗，界面自己展示
  cliStatus = await detectCli({
    configuredPath: config.get().cli.path ?? undefined,
    minVersion: config.get().cli.minVersion,
  })

  // 系统事件一律锁定（§4.9）
  powerMonitor.on('suspend', () => sessionStore.lock('suspend'))
  powerMonitor.on('shutdown', () => sessionStore.lock('suspend'))
  powerMonitor.on('lock-screen', () => sessionStore.lock('lock-screen'))
  powerMonitor.on('user-did-resign-active', () => sessionStore.lock('lock-screen'))

  // 系统时间跳变检测：改系统时间可以绕过空闲锁定，所以用"墙钟 vs 单调时钟"的漂移判断
  let lastWall = Date.now()
  let lastMono = process.uptime()
  setInterval(() => {
    const wall = Date.now()
    const mono = process.uptime()
    const drift = Math.abs(wall - lastWall - (mono - lastMono) * 1000)
    if (drift > 5 * 60 * 1000) {
      console.warn('[clock] 检测到系统时间跳变 %dms，已锁定', Math.round(drift))
      sessionStore.lock('time-jump')
    }
    lastWall = wall
    lastMono = mono
  }, 30_000)

  createWindow()

  // 托盘（失败不影响主流程）
  tray = createTray({
    getWindow: () => mainWindow,
    showWindow,
    hideWindow,
    isUnlocked: () => sessionStore.isUnlocked(),
    lock: () => sessionStore.lock('manual'),
    getVaultPath: () => config.get().vaultPath,
    isGlobalShortcutOn: () => globalShortcutOn,
    toggleGlobalShortcut: () => {
      const ok = applyGlobalShortcut(!globalShortcutOn)
      config.patch({ shortcuts: { ...config.get().shortcuts, globalToggle: ok } })
      return ok
    },
    getAccelerator: () => config.get().shortcuts.accelerator,
    quit: quitApp,
  })

  // 托盘是唯一的退出入口（关窗默认最小化到托盘）。万一托盘创建失败，
  // 留一个仅含「退出」的极简菜单兜底，避免用户彻底失去退出途径。
  if (!tray.ok) {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ label: t('menu.file'), submenu: [{ label: t('menu.quit'), click: quitApp }] }]),
    )
  }

  syncWatcher.start()
  console.log('[tray] created:', tray.ok)
  applyGlobalShortcut(config.get().shortcuts.globalToggle)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (!gotTheLock) return
  sessionStore.lock('manual')
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  if (!gotTheLock) return
  quitting = true
})

app.on('will-quit', () => {
  if (!gotTheLock) return
  sessionStore.lock('manual')
  if (clipboardTimer.id) clearTimeout(clipboardTimer.id)
  globalShortcut.unregisterAll()
  syncWatcher?.stop()
  tray?.destroy()
})

// 渲染进程若被强制刷新，会话也一并作废（避免"界面还在但密钥已丢"的中间态）
app.on('web-contents-created', (_e, contents) => {
  contents.on('did-start-navigation', (_ev, _url, isInPlace, isMainFrame) => {
    if (gotTheLock && isMainFrame && !isInPlace) sessionStore.lock('manual')
  })
})
