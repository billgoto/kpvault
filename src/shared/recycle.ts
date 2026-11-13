/**
 * 回收站分组的识别词表。
 *
 * v1.32 起应用不再提供回收站（删除即彻底删除），但**库里可能还留着以前删进去的条目**
 * —— 它们依然会被 `export -f csv` 导出来（Group 首段是回收站名，随系统语言本地化，
 * 也可能被用户改成任意名字）。
 *
 * 处理策略集中在**建索引**这一处：这些条目一律从 `entries` 里剔掉，放进 `buried`。
 * 这样应用列表、搜索、分组树、浏览器扩展缓存天然一致，不必每个消费方各写一遍过滤；
 * 而删除动作仍能从 `buried` 里找到副本路径，把"删两次才算彻底"这件事做完。
 */
export const RECYCLE_RE = /^(回收站|recycle bin|recyclebin|trash|垃圾箱?)(\/|$)/i

/** group 是否为回收站下的路径（`回收站`、`回收站/work` 都算） */
export function isRecycleGroup(group: string): boolean {
  return RECYCLE_RE.test(group)
}
