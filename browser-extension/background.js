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

/**
 * `autoLaunch`（v0.3.5）：点条目发现应用没启动时，是否自动拉起。
 * 默认开 —— 用户点条目的意图就是"现在就要密码"，让他再去点扩展图标找启动按钮是多余的。
 * 关掉后只提示不拉起（有人不喜欢网页把本地应用唤起来）。
 */
const DEFAULTS = { port: 47823, token: '', autoLaunch: true }
const CACHE_KEY = 'cache'
/** 登录跳转前暂存的那一份（只存一条，60 秒过期）。session 存储在内存里，不落盘 */
const PENDING_KEY = 'pendingSave'
const PENDING_TTL = 60_000

/**
 * 端口自愈（v1.45）。主进程已取消顺延、端口固定，这里只兜两种存量情况：
 * 旧版把顺延后的端口写进了应用 config.json；或用户在扩展里手填过端口。
 * 扫描 47823-47832 只是**兜底**，正常路径不会再触发。
 */
const PORT_SCAN_FIRST = 47823
const PORT_SCAN_LAST = 47832
const PORT_SCAN_TIMEOUT_MS = 600
const PORT_SCAN_COOLDOWN_MS = 2000
let portScanInFlight = null
let lastPortScanAt = 0

async function getConfig() {
  const stored = await chrome.storage.local.get(DEFAULTS)
  return {
    port: Number(stored.port) || DEFAULTS.port,
    token: String(stored.token || ''),
    // 只有显式存成 false 才算关；老版本没这个键时默认开
    autoLaunch: stored.autoLaunch !== false,
  }
}

/**
 * 发一次 RPC。`token` 为空时**不发送 Authorization** —— 端口探测会打到 9 个
 * 未知端口，带令牌等于主动把凭据交给任何监听者（明文密码就靠这道门槛）。
 */
async function request(port, token, type, payload, timeoutMs = 0) {
  const ctrl = new AbortController()
  const timer = timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : null
  try {
    const headers = { 'Content-Type': 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    const res = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ type, ...payload }),
      ...(timeoutMs > 0 ? { signal: ctrl.signal } : {}),
    })
    let body = null
    try {
      body = await res.json()
    } catch {
      /* 非 JSON：不是 KPVault 桥 */
    }
    return { status: res.status, body }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 判断某端口上是不是 KPVault 桥：不带令牌发 hello，真桥会在 Origin / 令牌校验处
 * 返回 403 BAD_ORIGIN 或 401 BAD_TOKEN（取决于这次 fetch 有没有带 Origin 头）。
 * 这两个 code 是 KPVault 专有响应，普通服务给不出来。
 */
async function probePort(port) {
  try {
    const r = await request(port, '', 'hello', {}, PORT_SCAN_TIMEOUT_MS)
    const code = r.body?.code
    return (
      (r.status === 200 && r.body?.app === 'kpvault') ||
      code === 'BAD_TOKEN' ||
      code === 'BAD_ORIGIN'
    )
  } catch {
    return false
  }
}

async function findBridgePort(currentPort) {
  const candidates = []
  for (let p = PORT_SCAN_FIRST; p <= PORT_SCAN_LAST; p += 1) {
    if (p !== currentPort) candidates.push(p)
  }
  const hits = await Promise.all(
    candidates.map(async (port) => ({ port, hit: await probePort(port) })),
  )
  return hits.find((x) => x.hit)?.port ?? null
}

/** 命中即写回 storage；冷却 + 去重，避免轮询里反复扫 10 个端口 */
async function recoverPort(currentPort) {
  if (portScanInFlight) return null
  if (Date.now() - lastPortScanAt < PORT_SCAN_COOLDOWN_MS) return null
  lastPortScanAt = Date.now()
  portScanInFlight = (async () => {
    try {
      const found = await findBridgePort(currentPort)
      if (found == null) return null
      await chrome.storage.local.set({ port: found })
      return found
    } finally {
      portScanInFlight = null
    }
  })()
  return portScanInFlight
}

async function rpcOnce(type, payload = {}) {
  const { port, token } = await getConfig()
  if (!token) {
    return { ok: false, code: 'NO_TOKEN', message: '还没有配对：请在扩展弹窗里粘贴 KPVault 设置页的令牌' }
  }

  let r
  try {
    r = await request(port, token, type, payload)
  } catch {
    // 连不上：扫一次看桥是不是漂到了别的端口。命中只写回 storage、不重试本次请求
    // （不把带令牌的请求直接发到刚探测到的端口）；下一次请求自然会用新端口。
    const found = await recoverPort(port).catch(() => null)
    return {
      ok: false,
      code: 'OFFLINE',
      ...(found ? { portFixed: found } : {}),
      message: found
        ? `连不上 127.0.0.1:${port}，但检测到 KPVault 桥在端口 ${found}，已自动改好端口，请点「刷新列表」重试`
        : `连不上本机应用（127.0.0.1:${port}）：应用没运行时点「启动 KPVault」；已运行则检查「设置 → 浏览器填充」里本地桥是否启用、端口是否一致`,
    }
  }

  if (r.status === 401) {
    return { ok: false, code: 'BAD_TOKEN', message: '令牌无效，请重新配对' }
  }
  return r.body ?? { ok: false, code: 'BAD_RESPONSE', message: '本机应用返回了非 JSON 响应' }
}

/**
 * 对外统一的 rpc。
 *
 * `NOT_FOUND` 多给几次机会（v0.3.6）：索引刚重建完的空窗期（解锁瞬间、外部变更后
 * 重载索引）条目会短暂查不到。应用侧已经把「先建索引再标记解锁」的顺序修好了，
 * 这里是第二道保险 —— 旧版应用（解锁标记早于索引）靠它也能被救回来。
 * 3 次 × 600ms：大库建索引要一两秒，一次 700ms 不够。
 * 仍然失败就把话说明白，让用户知道该点「刷新列表」，而不是盯着"条目不存在"发呆。
 */
async function rpc(type, payload = {}) {
  const first = await rpcOnce(type, payload)
  if (!first || first.ok || first.code !== 'NOT_FOUND') return first
  if (type !== 'reveal' && type !== 'copy') return first

  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 600))
    const again = await rpcOnce(type, payload)
    if (again?.ok) return again
    // 变成别的错误（比如应用被关掉）就没必要继续等同一个空窗
    if (again && again.code !== 'NOT_FOUND') return again
  }
  return {
    ...first,
    message: '条目不存在（可能已被重命名或删除）：点扩展图标 →「刷新列表」同步后再试',
  }
}

/* ---------------- 从扩展拉起应用（v1.43） ---------------- */

/**
 * 扩展不能直接执行本地 exe，只能借系统已注册的 kpvault:// 协议。协议由安装期
 * NSIS 脚本注册，URL 固定为 kpvault://launch、**不带任何参数**；应用侧不解析它，
 * 只当启动信号（任何网页都能触发这个 scheme）。
 *
 * 轮询放在 SW 而不在 popup：Chrome 弹「打开 KPVault？」确认框时 popup 会失焦关闭，
 * 但 SW 里这条消息通道还没断，轮询能跑完；用户下次打开 popup 会自然重新 sync。
 *
 * v0.3.5：返回值带上 `locked`，调用方据此决定"直接重试 reveal"还是"交给解锁流程"。
 */
const LAUNCH_URL = 'kpvault://launch'
const LAUNCH_POLL_MS = 600
/** 20 秒：Chrome 的确认框要人点，冷启动还要跑 CLI 探测，15 秒有时不够 */
const LAUNCH_TIMEOUT_MS = 20_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 触发外部协议后 Chrome 常留下一个空白标签页，用完即收 */
async function closeLaunchTab(tabId) {
  if (tabId == null) return
  try {
    await chrome.tabs.remove(tabId)
  } catch {
    /* 已被 Chrome 关掉 */
  }
}

/**
 * 超时后判断"协议到底有没有被系统接管"：
 * 仍停在 `kpvault:` → 多半是用户点了取消，或这台机器没注册协议（开发模式/绿色版）；
 * 已经不在 → 协议确实被接管了，问题在桥那边（没启用/端口不一致）。
 * 用它分流文案，比笼统一句"连不上"有用得多。
 */
async function tabStillOnProtocol(tabId) {
  if (tabId == null) return false
  try {
    const t = await chrome.tabs.get(tabId)
    return typeof t?.url === 'string' && t.url.startsWith('kpvault:')
  } catch {
    return false
  }
}

/** 确认框 / 空白页用完即收，并把用户送回原来那个标签（否则焦点会落到相邻标签上） */
async function finishLaunch(tabId, prevTabId) {
  await closeLaunchTab(tabId)
  if (prevTabId == null || prevTabId === tabId) return
  try {
    await chrome.tabs.update(prevTabId, { active: true })
  } catch {
    /* 原标签也可能被关掉了 */
  }
}

async function launchApp() {
  // 记住原标签：确认框必须让那个新标签在前台才看得见，用完得把用户送回来
  let prevTabId = null
  try {
    const [cur] = await chrome.tabs.query({ active: true, currentWindow: true })
    prevTabId = cur?.id ?? null
  } catch {
    /* 拿不到就退化成"系统自己决定焦点" */
  }

  let tabId = null
  try {
    // 先静默触发：已授权（勾过「始终允许」）时标签会立刻离开协议页，用户完全无感
    const tab = await chrome.tabs.create({ url: LAUNCH_URL, active: false })
    tabId = tab?.id ?? null
  } catch {
    return {
      ok: false,
      code: 'LAUNCH_BLOCKED',
      message: '浏览器没能调用 kpvault:// 协议：请确认安装的是带注册表的安装版（开发模式无效）。',
    }
  }

  /**
   * 关键一步（v0.3.9）：Chrome 的「要打开 KPVault 吗？」是**页面级模态**，
   * 挂在发起导航的那个标签上。标签在后台时它根本不可见 —— 这正是"点了启动没反应、
   * 只有切到新标签才看到提示"的原因。
   *
   * 判据：已授权时标签会立刻离开 `kpvault:`；仍停在那儿说明卡在确认框，把它顶到前台。
   */
  await sleep(700)
  if (await tabStillOnProtocol(tabId)) {
    try {
      await chrome.tabs.update(tabId, { active: true })
    } catch {
      /* 标签已被关掉 */
    }
  }

  const deadline = Date.now() + LAUNCH_TIMEOUT_MS
  let lastRecover = 0
  while (Date.now() < deadline) {
    await sleep(LAUNCH_POLL_MS)
    const hello = await rpc('hello')
    if (hello?.ok) {
      await finishLaunch(tabId, prevTabId)
      const locked = Boolean(hello.locked)
      return { ok: true, locked, message: locked ? 'KPVault 已启动，等待解锁' : 'KPVault 已启动' }
    }
    // 存量配置里的端口可能还停在漂移后的值（v1.45 前的老版本写进过 config）：
    // 每 2 秒顺手探一次，命中即写回 storage，下一轮 rpc 就用新端口
    if (Date.now() - lastRecover > 2000) {
      lastRecover = Date.now()
      const cfg = await getConfig()
      await recoverPort(cfg.port).catch(() => null)
    }
  }

  const stuck = await tabStillOnProtocol(tabId)
  await finishLaunch(tabId, prevTabId)

  if (stuck) {
    return {
      ok: false,
      code: 'LAUNCH_DECLINED',
      message:
        '没能启动：那个「打开 KPVault？」确认框还没点。点「打开」即可（勾上「始终允许」以后不再问）；' +
        '若根本看不到确认框，说明当前不是安装版（开发模式、绿色版没有注册 kpvault:// 协议）。',
    }
  }
  return {
    ok: false,
    code: 'LAUNCH_TIMEOUT',
    message:
      '已请求启动，但 20 秒内连不上。应用可能还在启动，请稍后重试；' +
      '若应用已在运行，检查「设置 → 浏览器填充」里本地桥是否启用、端口是否与扩展一致（默认 47823）。',
  }
}

/**
 * 保证桥可用（v0.3.5）。点条目发现 OFFLINE 时先走这里，再决定继续填充还是先解锁。
 *
 * **只对 OFFLINE 拉起应用**：`NO_TOKEN`（没配对）、`BAD_RESPONSE`（47823 被别的
 * 程序占）、桥返回的业务错误都不该开新进程 —— 否则"桥被关掉"的用户每次点条目
 * 都会被硬弹一个应用窗口。
 *
 * `manual:true` 是弹窗里的「启动 KPVault」按钮，无视 autoLaunch 开关。
 */
let bringUpInFlight = null

async function ensureBridge({ manual = false } = {}) {
  const { token, autoLaunch } = await getConfig()
  if (!token) {
    return { ok: false, code: 'NO_TOKEN', message: '还没有配对：请在扩展弹窗里粘贴 KPVault 设置页的令牌' }
  }

  const hello = await rpc('hello')
  if (hello?.ok) return { ok: true, locked: Boolean(hello.locked) }
  if (hello?.code !== 'OFFLINE') {
    return hello || { ok: false, code: 'BAD_RESPONSE', message: '本机应用返回了非 JSON 响应' }
  }
  if (!autoLaunch && !manual) {
    return {
      ok: false,
      code: 'OFFLINE',
      message:
        '连不上本机应用（应用没运行），且「连不上时自动启动」已关闭。' +
        '请手动打开 KPVault，或在扩展弹窗里点「启动 KPVault」。',
    }
  }

  // 去重：连点条目 / 浮层重试只应拉起一次
  if (bringUpInFlight) return bringUpInFlight
  bringUpInFlight = (async () => {
    try {
      return await launchApp()
    } finally {
      bringUpInFlight = null
    }
  })()
  return bringUpInFlight
}

/**
 * 等用户在主窗口输完主密码（v0.3.5 方案 B）。
 *
 * 拉起后应用窗口会自己显示、密码框 autofocus，所以**扩展不再另开解锁小窗** ——
 * 两处都要密码只会互相打架。这里只是安静地等，解锁后调用方接着把填充/复制/保存做完。
 *
 * 90 秒：够用户切窗口、输密码、看两眼库；超时不算错误，只是让调用方给一句"重新点一次"。
 */
const UNLOCK_WAIT_MS = 90_000

async function waitForUnlock(timeoutMs = UNLOCK_WAIT_MS) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await sleep(500)
    const hello = await rpc('hello')
    if (hello?.ok && !hello.locked) return { ok: true, locked: false }
  }
  return {
    ok: false,
    code: 'UNLOCK_TIMEOUT',
    message:
      'KPVault 已启动，但 90 秒内没有解锁。请到 KPVault 窗口输入主密码，然后重新点一次账号。',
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

  const list = Array.isArray(idx.entries) ? idx.entries : []

  /**
   * 空索引不覆盖非空缓存（v0.3.7）。
   *
   * 实测踩过：解锁瞬间主进程可能给出一份空索引（`session` 已标记解锁、条目列表还没建好），
   * 扩展照着写就把用户整份缓存一次清光 —— 症状是「插件里一条也没有了」，而且不会自己回来。
   * 只有用户主动点「刷新列表」（`force`）才允许用空数组覆盖 —— 那才是"我真把条目删光了"的
   * 唯一可靠表达。
   */
  if (list.length === 0 && current && current.entries.length > 0 && !force) {
    return { ok: true, cached: true, stale: true, locked: false, count: current.entries.length }
  }

  const cache = {
    indexVersion: idx.indexVersion,
    vaultHash: idx.vaultHash,
    syncedAt: Date.now(),
    entries: list,
    groups: Array.isArray(idx.groups) ? idx.groups : [],
    // 回收站里被主进程剔掉的条目数：只用来区分"库真的空"和"条目都在回收站"
    buriedCount: Number(idx.buriedCount) || 0,
  }
  await chrome.storage.local.set({ [CACHE_KEY]: cache })
  setMemo(cache)
  await prunePrefs(cache)
  return {
    ok: true,
    cached: false,
    locked: false,
    count: cache.entries.length,
    buriedCount: cache.buriedCount,
  }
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

/* ---------------- 右键菜单：KPVault → 填入账号 / 填入密码 ---------------- */

/**
 * 为什么要有这条入口：页面浮层靠"我们自己识别输入框"（`input[type=password]` 或
 * `autocomplete=username`），自定义控件、聚焦时机不对的页面会识别不到；
 * 右键菜单的 `contexts: ['editable']` 由**浏览器**判定命中元素可编辑，覆盖面更宽。
 *
 * 关键限制：`OnClickData` 里**没有元素引用、也没有鼠标坐标**，所以"填到哪个框"只能靠
 * content script 侧的焦点推断（右键 editable 元素时 Chrome 通常会把焦点给它）。
 * 这个推断逻辑全在 `content.js` 的 `editableTarget()` 里，background 只负责把候选条目与字段送过去。
 *
 * 账号与密码拆成两项：只填账号时**完全不需要解密**（用户名就在扩展缓存里），
 * 连"库锁定"都不影响；只填密码时才走 reveal。
 */
const MENU_ROOT = 'kpvault'
const MENU_FILL_USER = 'kpvault:fill-username'
const MENU_FILL_PASS = 'kpvault:fill-password'

/** 幂等重建（先 removeAll）：SW 反复唤醒时不会重复创建，改名也只改一处 */
function buildContextMenus() {
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError
    // 父项建完再建子项：子项先建会报 "Cannot find menu item with id"，菜单静默变空
    chrome.contextMenus.create({ id: MENU_ROOT, title: 'KPVault', contexts: ['editable'] }, () => {
      void chrome.runtime.lastError
      chrome.contextMenus.create({
        id: MENU_FILL_USER,
        parentId: MENU_ROOT,
        title: '填入账号',
        contexts: ['editable'],
      })
      chrome.contextMenus.create({
        id: MENU_FILL_PASS,
        parentId: MENU_ROOT,
        title: '填入密码',
        contexts: ['editable'],
      })
    })
  })
}

// 菜单项由浏览器持久化，SW 空闲退出不会丢；只在安装/更新与浏览器启动时重建即可
chrome.runtime.onInstalled.addListener(buildContextMenus)
chrome.runtime.onStartup.addListener(buildContextMenus)

/**
 * 页面内轻提示。
 *
 * 刻意**不依赖 content.js**：右键菜单最常见的场景恰恰是"页面脚本没接上/我们识别不到输入框"，
 * 那时候 content.js 的消息通道也可能是断的，提示得自己注入。
 * `activeTab` 会在用户点右键菜单项时授予，脚本注入因此可用。
 */
async function toastInPage(tabId, text, isError = false) {
  if (!tabId) return
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (msg, err) => {
        const ID = '__kpvault_toast__'
        const old = document.getElementById(ID)
        if (old) old.remove()
        const d = document.createElement('div')
        d.id = ID
        d.textContent = msg
        d.style.cssText = [
          'position:fixed',
          'right:16px',
          'top:16px',
          'z-index:2147483647',
          'max-width:300px',
          'padding:8px 12px',
          'border-radius:8px',
          'font:13px/1.5 system-ui,-apple-system,"Microsoft YaHei",sans-serif',
          'box-shadow:0 6px 20px rgba(0,0,0,.35)',
          `background:${err ? '#2a1717' : '#1a1d25'}`,
          `color:${err ? '#ff8b8b' : '#e6e8ee'}`,
          `border:1px solid ${err ? '#6b2a2a' : '#2a2f3a'}`,
        ].join(';')
        document.body.appendChild(d)
        setTimeout(() => d.remove(), 2600)
      },
      args: [text, Boolean(isError)],
    })
  } catch {
    /* 页面不允许注入（chrome://、PDF 阅读器等）：静默，剪贴板结果本身仍可感知 */
  }
}

/**
 * 菜单点击：把候选条目交给页面，由页面负责"填到哪个框、怎么填"。
 *
 * 分流放在 content 里而不是这里，理由是只有页面侧看得见 DOM：
 * `editableTarget()` 要读焦点、`fillInto()` 要配对用户名框。
 * 这里只处理"连页面都没接上"和"页面明确报错"两种反馈。
 */
chrome.contextMenus.onClicked.addListener((info, tab) => {
  void handleMenuClick(info, tab)
})

async function handleMenuClick(info, tab) {
  const id = String(info.menuItemId || '')
  const field = id === MENU_FILL_USER ? 'username' : id === MENU_FILL_PASS ? 'password' : ''
  if (!field) return

  const tabId = tab?.id
  if (!tabId) return

  // iframe 里右键时 pageUrl 是顶层页、frameUrl 是 iframe：优先顶层，匹配不到再退一步
  const url = info.pageUrl || info.frameUrl || tab?.url || ''

  const cache = await readCache()
  if (!cache || !cache.entries) {
    await toastInPage(tabId, '还没有账号缓存：点扩展图标解锁一次后再试', true)
    return
  }

  const items = KP.matchEntries(cache.entries, url).slice(0, 20)
  if (items.length === 0) {
    const host = KP.pageHost(url) || '当前页面'
    await toastInPage(tabId, `${host} 没有匹配的条目`, true)
    return
  }

  let res = null
  try {
    res = await chrome.tabs.sendMessage(tabId, {
      scope: 'kpvault-page',
      action: 'fillFromMenu',
      payload: { items, field },
    })
  } catch {
    // 页面脚本没接上（扩展重载前就打开的页面）：这是右键菜单最想补的场景，必须说清楚
    await toastInPage(tabId, '页面脚本没连上：刷新这个页面后重试', true)
    return
  }

  if (res && res.ok === false) await toastInPage(tabId, res.message || '填入失败', true)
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
        /** 应用未启动时拉起它，并等桥真正可用（v0.3.5）：返回 { ok, locked } */
        case 'ensureBridge': {
          sendResponse(await ensureBridge())
          return
        }
        /** 已拉起但仍锁定：等用户在应用窗口输完主密码，解锁后调用方续做 */
        case 'waitUnlock': {
          sendResponse(await waitForUnlock())
          return
        }
        /** 弹窗里的手动「启动 KPVault」按钮：无视 autoLaunch 开关 */
        case 'launch': {
          const r = await ensureBridge({ manual: true })
          // 外部协议确认框会让 popup 失焦关闭，此时回执通道已断；
          // 轮询本身在 SW 里已经跑完，结果不必回传。
          try {
            sendResponse(r)
          } catch {
            /* popup 已关闭 */
          }
          return
        }

        case 'cache':
          sendResponse({ ok: true, cache: await readCache() })
          return

        /** 让 background 在某个 tab 里弹一条提示（解锁窗口用完即关，自己注入不了） */
        case 'toast': {
          const p = msg.payload || {}
          // 页面侧（content.js）发来的不带 tabId，用 sender 的 tab 补上
          const tabId = Number(p.tabId) || (sender && sender.tab && sender.tab.id) || 0
          await toastInPage(tabId, String(p.text || ''), Boolean(p.err))
          sendResponse({ ok: true })
          return
        }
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
