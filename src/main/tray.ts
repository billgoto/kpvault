import { app, Menu, nativeImage, shell, Tray, type BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { t } from './i18n'

/**
 * 托盘（§4.9）。
 *
 * 两条纪律：
 * 1. **菜单里不出现任何条目内容**——锁屏状态下从托盘泄露密码名是最常见的低级错误；
 * 2. 菜单在每次右键时**重新构建**，状态永远是最新的，不需要到处打刷新补丁。
 */
export interface TrayContext {
  getWindow: () => BrowserWindow | null
  showWindow: () => void
  hideWindow: () => void
  isUnlocked: () => boolean
  lock: () => void
  getVaultPath: () => string | null
  isGlobalShortcutOn: () => boolean
  /** 返回切换后的实际状态（注册失败会返回 false） */
  toggleGlobalShortcut: () => boolean
  getAccelerator: () => string
  quit: () => void
}

/** 打包后走 extraResources；开发期走工程里的 resources/ */
function resourcePath(name: string): string {
  const candidates = [
    join(process.resourcesPath ?? '', name),
    join(app.getAppPath(), 'resources', name),
    join(__dirname, '../../resources', name),
  ]
  return candidates.find((p) => p && existsSync(p)) ?? candidates[1]
}

export interface TrayHandle {
  destroy: () => void
  /** 托盘是否创建成功（失败不影响主流程，只是没有托盘） */
  ok: boolean
}

export function createTray(ctx: TrayContext): TrayHandle {
  const iconNormal = nativeImage.createFromPath(resourcePath('tray.png'))
  const iconLocked = nativeImage.createFromPath(resourcePath('tray-locked.png'))
  let tray: Tray
  try {
    tray = new Tray(iconNormal.isEmpty() ? nativeImage.createEmpty() : iconNormal)
  } catch (err) {
    // 无桌面环境 / 图标加载失败：不该因此起不来（Linux 无显示会话时常见）
    console.warn('[tray] 创建失败，已跳过：', err instanceof Error ? err.message : String(err))
    return { destroy: () => {}, ok: false }
  }

  // 菜单在每次右键时重建 → 这里的 t() 每次调用都取**当前**语言，切语言不需要重建托盘
  const buildMenu = (): Menu =>
    Menu.buildFromTemplate([
      {
        label: ctx.isUnlocked() ? t('tray.show') : t('tray.showLocked'),
        click: () => ctx.showWindow(),
      },
      {
        label: t('tray.lock'),
        enabled: ctx.isUnlocked(),
        click: () => {
          ctx.lock()
          ctx.showWindow()
        },
      },
      { type: 'separator' },
      {
        label: t('tray.openVaultFolder'),
        enabled: Boolean(ctx.getVaultPath()),
        click: () => {
          const p = ctx.getVaultPath()
          if (p) void shell.openPath(dirname(p))
        },
      },
      {
        label: t('tray.shortcut', { accelerator: ctx.getAccelerator() }),
        type: 'checkbox',
        checked: ctx.isGlobalShortcutOn(),
        click: () => {
          const on = ctx.toggleGlobalShortcut()
          if (on !== ctx.isGlobalShortcutOn()) {
            // 注册失败时保持未勾选，并提示一次（不弹窗，避免打断）
            console.warn('[tray] 全局快捷键注册失败')
          }
        },
      },
      { type: 'separator' },
      { label: t('tray.quit'), click: () => ctx.quit() },
    ])

  tray.on('click', () => {
    const win = ctx.getWindow()
    if (win && win.isVisible() && !win.isMinimized()) ctx.hideWindow()
    else ctx.showWindow()
  })
  tray.on('right-click', () => tray.popUpContextMenu(buildMenu()))

  const applyState = (): void => {
    const unlocked = ctx.isUnlocked()
    const icon = unlocked ? iconNormal : iconLocked
    if (!icon.isEmpty()) tray.setImage(icon)
    tray.setToolTip(unlocked ? t('tray.tooltipUnlocked') : t('tray.tooltipLocked'))
  }
  applyState()

  // 图标状态用轮询跟随（解锁发生在 ipc，不想为此到处插回调）；只有变化时才 setImage
  let last = ctx.isUnlocked()
  const timer = setInterval(() => {
    const now = ctx.isUnlocked()
    if (now !== last) {
      last = now
      applyState()
    }
  }, 2000)

  return {
    ok: true,
    destroy: () => {
      clearInterval(timer)
      tray.destroy()
    },
  }
}
