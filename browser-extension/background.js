/**
 * KPVault 扩展的 service worker。
 *
 * 三件事：
 *   1. 把 popup / content 的请求转发到本机 HTTP 桥（`rpc`）；
 *   2. 把**不含密码**的全量索引缓存进 `chrome.storage.local`（`syncIndex`）；
 *   3. 按当前 tab 的域名算匹配条数，更新角标（`badgeForTab`）。
 *
 * MV3 的 SW 会被空闲回收（约 30s），所以状态一律放 storage，不依赖模块内存；
 * 也**不保持长连接**，每次请求现建 fetch。
 */

importScripts('common.js')

const DEFAULTS = { port: 47823, token: '' }
const CACHE_KEY = 'cache'
/** 登录跳转前暂存的那一份（只存一条，60 秒过期）。session 存储在内存里，不落盘 */
const PENDING_KEY = 'pendingSave'
const PENDING_TTL = 60_000

async function getConfig() {
  const stored = await chrome.storage.local.get(DEFAULTS)
  return {
    port: Number(stored.port) || DEFAULTS.port,
    token: String(stored.token || ''),
  }
}

async function rpc(type, payload = {}) {
  const { port, token } = await getConfig()
  if (!token) {
    return { ok: false, code: 'NO_TOKEN', message: '还没有配对：请在扩展弹窗里粘贴 KPVault 设置页的令牌' }
  }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ type, ...payload }),
    })
    if (res.status === 401) {
      return { ok: false, code: 'BAD_TOKEN', message: '令牌无效，请重新配对' }
    }
    return await res.json()
  } catch {
    return {
      ok: false,
      code: 'OFFLINE',
      message: `连不上本机应用（127.0.0.1:${port}）：请确认 KPVault 正在运行且已开启浏览器填充`,
    }
  }
}

/* ---------------- 缓存 ---------------- */

/**
 * 缓存读取带 5 秒内存 memo：`tabs.onUpdated` 在页面加载时会被高频触发，
 * 每次都读 storage 没必要。SW 被回收后 memo 自然清空。
 */
let memo = null
let memoAt = 0

async function readCache(force = false) {
  if (!force && memo && Date.now() - memoAt < 5000) return memo
  const s = await chrome.storage.local.get(CACHE_KEY)
  memo = s[CACHE_KEY] || null
  memoAt = Date.now()
  return memo
}

function setMemo(cache) {
  memo = cache
  memoAt = Date.now()
}

/**
 * 同步索引。lazy：先 `hello` 比版本，一致就什么都不做。
 *
 * 注意 `locked` 时**不清缓存**（锁定后列表仍可看），只是不再更新 ——
 * 锁定时主进程内存里本来也没有索引可给。
 */
async function syncIndex(force = false) {
  const hello = await rpc('hello')
  if (!hello?.ok) return { ...hello, ok: false }
  if (hello.locked) {
    return { ok: false, code: 'LOCKED', locked: true, message: 'KPVault 已锁定，缓存保持不变' }
  }

  const current = await readCache()
  const same =
    current && current.indexVersion === hello.indexVersion && current.vaultHash === hello.vaultHash
  if (!force && same) {
    return { ok: true, cached: true, locked: false, count: current.entries.length }
  }

  const idx = await rpc('index')
  if (!idx?.ok) return { ...idx, ok: false, locked: false }

  const cache = {
    indexVersion: idx.indexVersion,
    vaultHash: idx.vaultHash,
    syncedAt: Date.now(),
    entries: Array.isArray(idx.entries) ? idx.entries : [],
    groups: Array.isArray(idx.groups) ? idx.groups : [],
  }
  await chrome.storage.local.set({ [CACHE_KEY]: cache })
  setMemo(cache)
  await prunePrefs(cache)
  return { ok: true, cached: false, locked: false, count: cache.entries.length }
}

/**
 * 清掉收藏/最近里指向"已不存在条目"的脏数据。
 * 重命名分组会重建 path（建新组 + 逐条 mv + 删旧组），不清就会一直挂着死链。
 */
async function prunePrefs(cache) {
  const paths = new Set((cache.entries || []).map((e) => e.p))
  const s = await chrome.storage.local.get({ favs: [], recent: [] })
  const favs = (s.favs || []).filter((p) => paths.has(p))
  const recent = (s.recent || []).filter((r) => r && paths.has(r.p))
  await chrome.storage.local.set({ favs, recent })
}

/* ---------------- 角标 ---------------- */

/**
 * 角标只反映"缓存里这个站点有几条"——**不看是否解锁**。
 * 缓存是元数据（标题/用户名/域名），不含密码；真正的门槛在 `reveal`。
 */
async function badgeForTab(tabId, url) {
  if (typeof tabId !== 'number') return
  const cache = await readCache()
  const n = cache ? KP.matchEntries(cache.entries, url || '').length : 0
  try {
    await chrome.action.setBadgeText({ tabId, text: n > 0 ? String(n) : '' })
    if (n > 0) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#185FA5' })
  } catch {
    /* tab 已关闭 */
  }
}

async function badgeForActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (tab?.id) await badgeForTab(tab.id, tab.url)
}

async function badgeAllTabs() {
  const tabs = await chrome.tabs.query({})
  for (const t of tabs) void badgeForTab(t.id, t.url)
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url || info.status === 'complete') void badgeForTab(tabId, tab?.url)
})

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs
    .get(tabId)
    .then((t) => badgeForTab(tabId, t.url))
    .catch(() => {})
})

chrome.runtime.onStartup.addListener(() => void badgeAllTabs())
chrome.runtime.onInstalled.addListener(() => void badgeAllTabs())

/* ---------------- 独立解锁窗口 ---------------- */

/** 当前被页面浮层打开的解锁窗口（同一时刻只留一个） */
let unlockWinId = null

chrome.windows.onRemoved.addListener((id) => {
  if (id === unlockWinId) unlockWinId = null
})

async function openUnlockWindow(tabId, entryPath, entryTitle, mode) {
  // 旧窗口可能指向另一个条目，直接换掉 —— 复用它会把密码填到错的页面上
  if (unlockWinId != null) {
    try {
      await chrome.windows.remove(unlockWinId)
    } catch {
      /* 已经关了 */
    }
    unlockWinId = null
  }

  // `mode`：fill（取密码填入页面）或 save（解锁后保存这份登录）。
  // 待保存的账号密码**不进 URL**，由窗口通过 takeSaveIntent 向页面要。
  const query =
    `?tab=${tabId}` +
    `&mode=${mode === 'save' ? 'save' : 'fill'}` +
    `&path=${encodeURIComponent(entryPath || '')}` +
    `&title=${encodeURIComponent(entryTitle || '')}`

  const width = 360
  const height = 320

  /**
   * 居中到屏幕中间。Service worker 里没有 `window.screen`，用当前浏览器窗口
   * 的中心来近似 —— 绝大多数时候浏览器是最大化的，两者重合。
   * 拿不到几何信息就不传 left/top，交给系统决定（不额外申请 system.display 权限）。
   */
  let left
  let top
  try {
    const cur = await chrome.windows.getLastFocused({ windowTypes: ['normal'] })
    if (typeof cur.left === 'number' && typeof cur.width === 'number') {
      left = Math.round(cur.left + (cur.width - width) / 2)
      top = Math.round((cur.top ?? 0) + ((cur.height ?? 0) - height) / 2)
    }
  } catch {
    /* 没有可用窗口：保持系统默认位置 */
  }

  const options = {
    url: chrome.runtime.getURL('unlock.html' + query),
    type: 'popup',
    width,
    height,
    focused: true,
  }
  if (Number.isFinite(left) && Number.isFinite(top)) {
    options.left = left
    options.top = top
  }

  const win = await chrome.windows.create(options)
  unlockWinId = win.id ?? null
  return win.id
}

/* ---------------- 消息路由 ---------------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.scope !== 'kpvault') return false
  ;(async () => {
    try {
      switch (msg.type) {
        case 'sync': {
          const r = await syncIndex(Boolean(msg.payload?.force))
          await badgeForActiveTab()
          sendResponse(r)
          return
        }
        case 'cache':
          sendResponse({ ok: true, cache: await readCache() })
          return
        case 'badgeRefresh':
          await badgeForActiveTab()
          sendResponse({ ok: true })
          return

        /**
         * 页面浮层选中账号后需要解锁：开独立小窗口。
         * 为什么不复用扩展弹窗 —— 弹窗一旦失去焦点就会关闭，开窗等于把它关掉。
         */
        case 'openUnlock': {
          const tabId = sender && sender.tab && sender.tab.id
          if (!tabId) {
            sendResponse({ ok: false, code: 'NO_TAB', message: '没有拿到发起解锁的页面' })
            return
          }
          const p = msg.payload || {}
          const id = await openUnlockWindow(tabId, p.path, p.title, p.mode)
          sendResponse({ ok: true, windowId: id })
          return
        }

        /** 浮层用：当前域名匹配的候选（只给这一页的，绝不下发全量索引） */
        case 'matches': {
          // 锁定也给候选：候选只有标题/用户名，不含密码；点选后 reveal 才要解锁
          const cache = await readCache()
          if (!cache) {
            sendResponse({ ok: false, code: 'NO_CACHE', items: [] })
            return
          }
          const items = KP.matchEntries(cache.entries, msg.payload?.url || '').slice(0, 20)
          // 带上"全库有多少条、其中多少条填了网址"，浮层才能区分
          // "这个站点没有条目" 和 "库里压根没有网址"（后者是数据缺 URL，不是匹配失效）
          sendResponse({
            ok: true,
            items,
            total: cache.entries.length,
            withHost: cache.entries.filter((e) => e.h).length,
          })
          return
        }

        /**
         * 登录提交时暂存 `{url, username, password}`，等新页面接手。
         * 只允许一条、60 秒过期；用 `storage.session`（内存）而不是 `local`（会落盘）。
         */
        case 'rememberPending': {
          if (!chrome.storage.session) {
            sendResponse({ ok: false, code: 'NO_SESSION_STORE' })
            return
          }
          const p = msg.payload || {}
          if (!p.password) {
            sendResponse({ ok: false, code: 'BAD_BODY' })
            return
          }
          await chrome.storage.session.set({
            [PENDING_KEY]: {
              url: String(p.url || ''),
              username: String(p.username || ''),
              password: String(p.password),
              at: Date.now(),
            },
          })
          sendResponse({ ok: true })
          return
        }

        /** 新页面接手：读完即删，过期或不存在都返回 null */
        case 'takePending': {
          if (!chrome.storage.session) {
            sendResponse({ ok: true, pending: null })
            return
          }
          const s = await chrome.storage.session.get(PENDING_KEY)
          await chrome.storage.session.remove(PENDING_KEY)
          const p = s[PENDING_KEY]
          if (!p || Date.now() - p.at > PENDING_TTL) {
            sendResponse({ ok: true, pending: null })
            return
          }
          sendResponse({
            ok: true,
            pending: { url: p.url, username: p.username, password: p.password },
          })
          return
        }

        default:
          sendResponse(await rpc(msg.type, msg.payload ?? {}))
      }
    } catch (err) {
      sendResponse({ ok: false, code: 'INTERNAL', message: String(err) })
    }
  })()
  return true // 异步响应
})
