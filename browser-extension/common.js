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

/**
 * 扩展侧的共享工具。background（importScripts）与 popup（<script>）都用它，
 * 保证"什么算匹配"只有一份实现。
 *
 * 注意：主进程 `server.ts` 的 `hostOf` / `matchEntries` 是权威版本，
 * 这里的规则必须与它逐字对应 —— 偏差的表现是"角标说 2 条，列表只显示 1 条"。
 * 缓存的 `h` 字段由主进程算好，所以下面只做 host 之间的互含判断，不再解析 URL。
 */

const KP = {
  /** 页面 URL → host（去 www、小写）；解析失败返回空串 */
  pageHost(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, '').toLowerCase()
    } catch {
      return ''
    }
  },

  /** 条目 host 与页面 host 相同，或互为子域 */
  hostMatches(entryHost, host) {
    if (!entryHost || !host) return false
    return entryHost === host || host.endsWith('.' + entryHost) || entryHost.endsWith('.' + host)
  },

  /** 当前页面能匹配上的条目 */
  matchEntries(entries, url) {
    const host = KP.pageHost(url)
    if (!host || !Array.isArray(entries)) return []
    return entries.filter((e) => KP.hostMatches(e.h, host))
  },

  /** 收藏 / 最近都用 path 做键，条目被改名或删掉后自然查不到 */
  byPaths(entries, paths) {
    const set = new Set(paths || [])
    return (entries || []).filter((e) => set.has(e.p))
  },

  /** 支持 Ctrl/Cmd 组合的标题排序：先按分组、再按标题 */
  sortForList(list) {
    return [...list].sort((a, b) => {
      const ga = a.g || '\uFFFF'
      const gb = b.g || '\uFFFF'
      if (ga !== gb) return ga.localeCompare(gb, 'zh-Hans-CN')
      return (a.t || '').localeCompare(b.t || '', 'zh-Hans-CN')
    })
  },
}
