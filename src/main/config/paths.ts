import { basename, dirname, join } from 'node:path'

/**
 * 主库固定位置（唯一真相源）：`{userData}/data/main.kdbx`（v1.44）。
 *
 * 为什么不能放安装目录：NSIS 升级会先跑旧版卸载器，卸载器 `RMDir /r $INSTDIR`
 * （app-builder-lib/templates/nsis/uninstaller.nsh:187）把整个安装目录连 `data/` 一起删掉，
 * 之后再装新版 —— 实测 v0.2.2 覆盖安装后密码库丢失。`deleteAppDataOnUninstall: false`
 * 只保护 `$APPDATA\KPVault`（uninstaller.nsh:237），保护不到 `$LOCALAPPDATA\Programs\KPVault\data`。
 *
 * userData 还顺带满足 v1.37 的约束：不在 OneDrive/文档等会被外部同步工具接管的目录里，
 * 不会出现「WebDAV 同步 + 网盘各写一份互相覆盖」；装在 Program Files 时也不需要提权建目录。
 *
 * 刻意不 import electron：路径由外部注入，方便单测（与 ConfigStore 同一约定）。
 */
export function fixedVaultPath(userDataDir: string): string {
  return join(userDataDir, 'data', 'main.kdbx')
}

/**
 * 卸载保护暂存目录（v1.44）：与 userData **同级**，卸载器 `RMDir /r "$APPDATA\${APP_FILENAME}"`
 * 删不到它。安装器的 `customUnInstall` 会把当前库同步一份到这里；用户显式带
 * `--delete-app-data` 卸载后，下次启动由 `resolveVaultSource()` 从这里回捞。
 *
 * 名字由 userData 目录派生，避免开发态（`KPVault-dev`）与打包态共用同一份暂存。
 */
export function vaultKeepDir(userDataDir: string): string {
  return join(dirname(userDataDir), `${basename(userDataDir)}-vault-keep`)
}

/**
 * 决定「从哪里把库搬到固定位置」，返回 null 表示无需复制。
 *
 * 优先级：固定位置已有（安装期预迁移已落位） > 配置里记的旧路径（v0.2.2 的安装目录
 * data/main.kdbx，或更早的自定义路径） > 卸载保护暂存。
 *
 * 纯函数，`exists` 由调用方注入，便于单测；实际复制由 ensureVaultPath() 完成。
 */
export function resolveVaultSource(
  fixed: string,
  current: string | null,
  keepDir: string,
  exists: (p: string) => boolean,
): string | null {
  if (exists(fixed)) return null
  if (current && exists(current)) return current
  const kept = join(keepDir, 'main.kdbx')
  if (exists(kept)) return kept
  return null
}
