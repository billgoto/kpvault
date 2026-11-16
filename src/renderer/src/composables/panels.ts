/**
 * 面板（设置 / 更新 / 备份 / 冲突副本）的**唯一开合入口**。
 *
 * 这四个面板都"覆盖在内容区之上"，语义上是四个互斥的临时页面。
 * 之前是四个独立的布尔开关，注释写着"互斥"却没有任何代码保证 ——
 * 结果点「设置」之后再去点左侧菜单，设置面板一直盖着账号信息（v1.35 修的就是这个）。
 *
 * 放在 composables 而不是某个 store 里：它要同时读写 settings / backup / sync 三个 store，
 * 而这三个之间有既定的单向依赖（settings→backup/sync、backup 不反向 import settings），
 * 视图层的协调逻辑不该塞进任何一个。
 */

import { useBackupStore } from '../stores/backup'
import { useExportStore } from '../stores/exporter'
import { useImportStore } from '../stores/importer'
import { useSettingsStore } from '../stores/settings'
import { useSyncStore } from '../stores/sync'

export type PanelId = 'settings' | 'update' | 'backup' | 'conflict' | 'import' | 'export'

/** 收起全部面板（回到「账号列表」这种正常视图） */
export function closeAllPanels(): void {
  const settings = useSettingsStore()
  const backup = useBackupStore()
  const sync = useSyncStore()
  const importer = useImportStore()
  const exporter = useExportStore()

  settings.open = false
  settings.updateOpen = false
  backup.open = false
  sync.conflictOpen = false
  importer.open = false
  exporter.open = false
}

/** 打开某个面板，并保证其余面板关闭 */
export function openPanel(which: PanelId): void {
  closeAllPanels()

  const settings = useSettingsStore()
  const backup = useBackupStore()
  const sync = useSyncStore()
  const importer = useImportStore()
  const exporter = useExportStore()

  if (which === 'settings') void settings.openPanel()
  else if (which === 'update') settings.updateOpen = true
  else if (which === 'backup') void backup.openPanel()
  else if (which === 'import') importer.openPanel()
  else if (which === 'export') exporter.openPanel()
  else sync.conflictOpen = true
}
