import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useEntryStore } from './entry'
import type { EntrySummary } from '../../../shared/types'

/** 三个分组，用来验证折叠状态是**按分组**记的，而不是全局一个开关 */
const SAMPLE: EntrySummary[] = [
  { path: 'work/a', group: 'work', title: 'a' },
  { path: 'work/b', group: 'work', title: 'b' },
  { path: 'mail/c', group: 'mail', title: 'c' },
  { path: 'd', group: '', title: 'd' },
]

describe('分组折叠', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('默认全部展开', () => {
    const store = useEntryStore()
    store.setEntries(SAMPLE)
    expect(store.groups.map(([g]) => g)).toEqual(['/', 'mail', 'work'])
    for (const [g] of store.groups) expect(store.isCollapsed(g)).toBe(false)
    expect(store.anyCollapsed).toBe(false)
  })

  it('收起只影响那一个分组', () => {
    const store = useEntryStore()
    store.setEntries(SAMPLE)
    store.toggleGroup('work')
    expect(store.isCollapsed('work')).toBe(true)
    expect(store.isCollapsed('mail')).toBe(false)
    expect(store.anyCollapsed).toBe(true)

    store.toggleGroup('work')
    expect(store.isCollapsed('work')).toBe(false)
    expect(store.anyCollapsed).toBe(false)
  })

  it('全收起 / 全展开覆盖所有当前分组', () => {
    const store = useEntryStore()
    store.setEntries(SAMPLE)
    store.collapseAll()
    expect(store.groups.every(([g]) => store.isCollapsed(g))).toBe(true)
    expect(store.anyCollapsed).toBe(true)

    store.expandAll()
    expect(store.groups.every(([g]) => store.isCollapsed(g))).toBe(false)
  })

  it('toggleAllGroups 在两个状态间切换', () => {
    const store = useEntryStore()
    store.setEntries(SAMPLE)
    store.toggleAllGroups() // 全收起
    expect(store.anyCollapsed).toBe(true)
    store.toggleAllGroups() // 全展开
    expect(store.anyCollapsed).toBe(false)
  })

  it('搜索时强制展开（否则命中被折叠在组里看不见）', () => {
    const store = useEntryStore()
    store.setEntries(SAMPLE)
    store.toggleGroup('work')
    expect(store.isCollapsed('work')).toBe(true)

    store.query = 'a'
    expect(store.isFiltering).toBe(true)
    expect(store.isCollapsed('work')).toBe(false)

    store.clearSearch()
    expect(store.isFiltering).toBe(false)
    expect(store.isCollapsed('work')).toBe(true) // 搜索结束后恢复原状态
  })

  it('新建成功后自动展开目标组', () => {
    const store = useEntryStore()
    store.setEntries(SAMPLE)
    store.toggleGroup('work')
    expect(store.isCollapsed('work')).toBe(true)
    store.expandGroup('work')
    expect(store.isCollapsed('work')).toBe(false)
  })
})

/**
 * 空分组：`export -f csv` 导不出没有条目的组，索引里天生看不到它们。
 * 主进程单独给一份名单，否则"新建分组"建完就消失（用户会以为没建成）。
 */
describe('空分组', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('名单里的空组会出现在 groups 里，且计数为 0', () => {
    const store = useEntryStore()
    store.setEntries(SAMPLE, ['新建组', 'Work/空子组'])
    const names = store.groups.map(([g]) => g)
    expect(names).toContain('新建组')
    expect(names).toContain('Work/空子组')
    expect(store.groups.find(([g]) => g === '新建组')?.[1]).toEqual([])
  })

  it('空组不参与折叠（收起它等于让分组凭空消失）', () => {
    const store = useEntryStore()
    store.setEntries(SAMPLE, ['新建组'])
    store.toggleGroup('新建组')
    expect(store.isCollapsed('新建组')).toBe(false)
  })

  it('下拉候选 = 有条目的组 + 空组，不含空串（分组只做一层，没有"不分组"这一项）', () => {
    const store = useEntryStore()
    store.setEntries(SAMPLE, ['新建组'])
    expect(store.groupNames).toEqual(['mail', 'work', '新建组'])
    expect(store.groupNames).not.toContain('')
  })

  it('setEntries 不传名单时沿用旧值（只有建索引那趟才是权威答案）', () => {
    const store = useEntryStore()
    store.setEntries(SAMPLE, ['新建组'])
    store.setEntries(SAMPLE)
    expect(store.emptyGroups).toEqual(['新建组'])
  })

  it('clearIndex 同时清掉名单（换库时不能串到新库）', () => {
    const store = useEntryStore()
    store.setEntries(SAMPLE, ['新建组'])
    store.clearIndex()
    expect(store.entries).toEqual([])
    expect(store.emptyGroups).toEqual([])
  })
})
