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

importScripts('common.js', 'i18n.js')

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
    /**
     * 语言由**浏览器**决定，不是应用界面语言：中文应用 + 英文浏览器时，
     * 应用返回的错误文案必须是英文。主进程按这个头逐请求求值（AsyncLocalStorage）。
     */
    const headers = { 'Content-Type': 'application/json', 'Accept-Language': KP_LANG }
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
    return { ok: false, code: 'NO_TOKEN', message: KP_T('bg.noToken') }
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
        ? KP_T('bg.portFixed', { port, found })
        : KP_T('bg.unreachable', { port }),
    }
  }

  if (r.status === 401) {
    return { ok: false, code: 'BAD_TOKEN', message: KP_T('bg.badToken') }
  }
  return r.body ?? { ok: false, code: 'BAD_RESPONSE', message: KP_T('bg.badResponse') }
}

/**
 * 对外统一的 rpc。
 *
 * `NOT_FOUND` 分两种原因，处理方式不同（v0.4.3）：
 *
 *   1. **索引空窗**：解锁瞬间 / 索引刚重建，条目会短暂查不到。应用侧已把「先建索引
 *      再标记解锁」的顺序修好，这里是第二道保险（旧版应用靠它也能被救回来）。
 *   2. **路径已失效**：用户在应用里改了目录结构（重命名分组 = 建新组 + 逐条 mv + 删旧组，
 *      path 全部重建），而扩展缓存里还留着旧 path。**这类错误等多久都不会自己好** ——
 *      旧版就是干等 3×600ms 然后报「条目不存在」，用户完全不知道点一下「刷新列表」就好了。
 *
 * 所以在重试之前先 `syncIndex(false)` 静默拉一次新索引再重试：
 * 第 2 种原因立刻被治好；第 1 种原因也顺带多覆盖一层（拉索引本身要几百毫秒，
 * 正好是空窗期的量级），后面的几次等待依旧保留给大库建索引。
 *
 * **必须传 `force=false`**：`force` 会允许空数组覆盖非空缓存（见 `syncIndex` 的注释），
 * 这里是自动路径，绝不能在用户不知情时把缓存清空。
 * 应用没解锁 / 桥离线时 `syncIndex` 直接返回，白跑一次也无害。
 */
async function rpc(type, payload = {}) {
  const first = await rpcOnce(type, payload)
  if (!first || first.ok || first.code !== 'NOT_FOUND') return first
  if (type !== 'reveal' && type !== 'copy') return first

  // 同步重拉一次索引：path 变了的情况会在这一步之后恢复
  await syncIndex(false).catch(() => {})

  for (let i = 0; i < 3; i += 1) {
    const again = await rpcOnce(type, payload)
    if (again?.ok) return again
    // 变成别的错误（比如应用被关掉）就没必要继续等同一个空窗
    if (again && again.code !== 'NOT_FOUND') return again
    // 第一次重试之后就等一会儿：留给"索引正在重建"的应用几百毫秒
    if (i < 2) await new Promise((resolve) => setTimeout(resolve, 600))
  }
  return {
    ...first,
    message: KP_T('bg.entryGone'),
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

/* ---- 拉起状态（v0.4.4）：让"在拉起、请点确认"在标签页里看得见 ----
 *
 * 原来这里只做一个后台标签页 + 静默 sleep，用户几乎察觉不到：
 *   - 标签栏里多出一个空白标签页，标题和图标都是默认的；
 *   - 页面本来就是协议 URL，Chrome 的确认框挂在它上面，万一没顶到前台就完全不可见；
 *   - 轮询到底是在等应用启动、还是卡在确认框，界面上一概说不清。
 *
 * 可行的做法（Chrome 的标签标题是只读的，`tabs.update` 不支持 `title`；协议页
 * 也不能注入脚本）：
 *   1. 确认标签页**高亮**（`highlighted: true`）并切到前台 —— 标签栏里一眼能看到；
 *   2. 扩展图标**角标**改成「确认」/「启动中」（全局生效，在哪个标签页都能看见）；
 *   3. 扩展图标**悬停提示**（`action.setTitle`）给出完整说明；
 *   4. 原页面（如果是 http 页）里再弹一条常驻 toast（用户切回去也能看到）。
 */
/** 仍是拉起用的标签（已授权离开协议页后，`onUpdated` 据此把状态交还） */
const launchTabs = new Set()

/**
 * 把"请点确认 / 启动中 / 失败"推到扩展图标角标，用户在任意标签页都能看见。
 *
 * ⚠️ 必须逐 tab 写：Chrome 的角标有"全局默认 + 按 tab 覆盖"两层，用户当前标签页
 * 之前已经被 `badgeForTab` 写过匹配条数（per-tab），只改全局是盖不过它的。
 * 把每个 tab 都写成同一状态文字，切到哪个标签页看到都一样。
 * `text=''` 表示清掉，随后各 tab 会由 `badgeAllTabsSoon()` 恢复成匹配条数。
 */
async function setLaunchBadge(text, color = '#c2410c', title = '') {
  launchBadgeActive = Boolean(text)
  const fallback = (chrome.i18n && chrome.i18n.getMessage && chrome.i18n.getMessage('appName')) || 'KPVault'
  try {
    await chrome.action.setBadgeText({ text: text || '' })
    if (text) await chrome.action.setBadgeBackgroundColor({ color })
    await chrome.action.setTitle({ title: title || fallback })
  } catch {
    /* 忽略 */
  }
  try {
    const tabs = await chrome.tabs.query({})
    for (const t of tabs) {
      if (typeof t.id !== 'number') continue
      await chrome.action.setBadgeText({ tabId: t.id, text: text || '' })
      if (text) await chrome.action.setBadgeBackgroundColor({ tabId: t.id, color })
    }
  } catch {
    /* 忽略 */
  }
}

/** 失败角标：闪「!」+ 悬停原因，几秒后清掉并恢复各标签页的匹配条数 */
let failBadgeTimer = null
function flashLaunchFailBadge(reason) {
  if (failBadgeTimer) clearTimeout(failBadgeTimer)
  void setLaunchBadge('!', '#b91c1c', reason)
  failBadgeTimer = setTimeout(() => {
    failBadgeTimer = null
    // 期间若又有新的拉起在跑，别清掉它的角标
    if (launchTabs.size > 0) return
    void setLaunchBadge('').then(() => badgeAllTabsSoon())
  }, 4500)
}

/** 把拉起标签高亮并切到前台（确认框必须在前台标签上才看得见） */
async function focusLaunchTab(tabId) {
  if (tabId == null) return
  try {
    await chrome.tabs.update(tabId, { active: true, highlighted: true })
  } catch {
    /* 标签已被关掉 */
  }
}

/** 触发外部协议后 Chrome 常留下一个空白标签页，用完即收；顺手把角标与状态清掉 */
async function closeLaunchTab(tabId) {
  if (tabId == null) return
  launchTabs.delete(tabId)
  try {
    await chrome.tabs.remove(tabId)
  } catch {
    /* 已被 Chrome 关掉 */
  }
  await setLaunchBadge('')
  // 角标让位结束：把各标签页的"匹配条数"恢复（`setLaunchBadge('')` 把所有 per-tab 写空后）
  void badgeAllTabs()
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
    // 刚创建的标签在导航完成前 `url` 还是 about:blank/空，`pendingUrl` 才是目标。
    // 两个都看，否则"还没开始导航"会被误判成"已经离开协议页 → 已授权"。
    const url = String(t?.url || '')
    const pending = String(t?.pendingUrl || '')
    if (pending.startsWith('kpvault:')) return true
    if (url.startsWith('kpvault:')) return true
    // 还在 loading 且 url 为空：视为协议页还没落地，按"仍在协议页"处理更安全
    if (!url && t?.status === 'loading') return true
    return false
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
  // 记住原标签：确认框必须让那个新标签在前台才看得见，用完得把用户送回来；
  // 原标签通常就是用户正在看的网页，拉起过程的提示也可以直接弹在它上面。
  let prevTabId = null
  let prevUrl = ''
  try {
    const [cur] = await chrome.tabs.query({ active: true, currentWindow: true })
    prevTabId = cur?.id ?? null
    prevUrl = cur?.url || ''
  } catch {
    /* 拿不到就退化成"系统自己决定焦点" */
  }
  const prevIsWeb = /^https?:/i.test(prevUrl)

  let tabId = null
  try {
    // 仍然先静默创建：已授权（勾过「始终允许」）时标签会立刻离开协议页，不抢用户视线。
    const tab = await chrome.tabs.create({ url: LAUNCH_URL, active: false })
    tabId = tab?.id ?? null
  } catch {
    return {
      ok: false,
      code: 'LAUNCH_BLOCKED',
      message: KP_T('bg.protocolFailed'),
    }
  }
  if (tabId != null) launchTabs.add(tabId)

  // 原网页上先亮一条常驻提示：用户回到网页时还能看到"正在拉起"的状态
  if (prevTabId != null && prevIsWeb) {
    void toastInPage(prevTabId, KP_T('bg.launchToastConfirm'), false, 0)
  }

  /**
   * 关键一步（v0.3.9）：Chrome 的「要打开 KPVault 吗？」是**页面级模态**，
   * 挂在发起导航的那个标签上。标签在后台时它根本不可见 —— 这正是"点了启动没反应、
   * 只有切到新标签才看到提示"的原因。
   *
   * 先等一个很短的窗口：已授权时标签会立刻离开 `kpvault:`；仍停在 `kpvault:` 说明
   * 卡在确认框，就立刻把它高亮 + 切到前台（原来固定 sleep 700ms 才顶，白白多等一截）。
   */
  /** 把拉起标签高亮并切到前台（确认框必须在前台标签上才看得见） */
  const activateTab = async (id) => {
    if (id == null) return
    launchTabs.add(id)
    await focusLaunchTab(id)
    void setLaunchBadge(KP_T('bg.launchBadgeNeed'), '#c2410c', KP_T('bg.launchTipConfirm'))
  }
  let activated = false
  const activateNow = async () => {
    if (activated) return
    activated = true
    await activateTab(tabId)
  }

  let leftProtocolAt = 0
  const waitLeft = async (ms) => {
    const until = Date.now() + ms
    while (Date.now() < until) {
      if (!(await tabStillOnProtocol(tabId))) {
        leftProtocolAt = leftProtocolAt || Date.now()
        return true
      }
      await sleep(120)
    }
    return false
  }

  // 先给已授权的"瞬间离开"一点时间（无感路径）；没离开就马上顶到前台。
  // 窗口比原来手写 sleep(700) 略短一点，但足够让已授权的导航启动。
  if (!(await waitLeft(600))) {
    await activateNow()
  }

  /** 上一次自动把确认标签顶回前台的时间（防止用户主动切走后被反复拽回来） */
  let lastAutoFocusAt = activated ? Date.now() : 0

  const deadline = Date.now() + LAUNCH_TIMEOUT_MS
  let lastRecover = 0
  /** 同一状态只推一次：'confirm'（等用户点打开）或 'starting'（已授权、等应用启动） */
  let phase = ''
  /** 角标 + 悬停提示当前显示的内容，用于去重 */
  let lastBadge = ''

  const pushPhase = async (next) => {
    if (phase === next) return
    phase = next
    const isConfirm = next === 'confirm'
    const badge = KP_T(isConfirm ? 'bg.launchBadgeNeed' : 'bg.launchBadgeStarting')
    const tip = KP_T(isConfirm ? 'bg.launchTipConfirm' : 'bg.launchTipStarting')
    if (badge + tip !== lastBadge) {
      lastBadge = badge + tip
      void setLaunchBadge(badge, isConfirm ? '#c2410c' : '#2563eb', tip)
    }
    // 原网页上的常驻提示随手一起换：用户切回去时能知道"已授权、正在启动"
    if (prevTabId != null && prevIsWeb) {
      void toastInPage(prevTabId, KP_T(isConfirm ? 'bg.launchToastConfirm' : 'bg.launchToastStarting'), false, 0)
    }
  }

  while (Date.now() < deadline) {
    await sleep(LAUNCH_POLL_MS)
    const hello = await rpc('hello')
    if (hello?.ok) {
      if (prevTabId != null && prevIsWeb) {
        // 原网页上的常驻提示换成结果（几秒后自动消失）
        void toastInPage(prevTabId, KP_T('bg.launchToastDone'), false, 3000)
      }
      await finishLaunch(tabId, prevTabId)
      const locked = Boolean(hello.locked)
      return { ok: true, locked, message: locked ? KP_T('bg.startedWaiting') : KP_T('bg.started') }
    }
    const still = await tabStillOnProtocol(tabId)
    if (still) {
      if (!(await isTabActive(tabId)) && Date.now() - lastAutoFocusAt > 5000) {
        // 用户刚把确认标签切走了：先不抢焦点，5 秒后如果还停在确认页就再顶回一次
        // （确认框只有在前台标签上才看得见，一直压在后台等于用户永远看不到它）
        await activateTab(tabId)
        lastAutoFocusAt = Date.now()
      }
      await pushPhase('confirm')
    } else if (leftProtocolAt) {
      // 用户已点了「打开」，协议被系统接管，应用在冷启动中
      await pushPhase('starting')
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
  // 失败：标签留着（还在协议页说明用户正看着确认框，关掉只会更糊涂）；把失败原因
  // 写进扩展角标悬停提示，并在原网页上弹一条常驻错误提示。
  if (tabId != null) launchTabs.delete(tabId)
  const failMsg = stuck ? KP_T('bg.confirmNotClicked') : KP_T('bg.startTimeout')
  flashLaunchFailBadge(failMsg)
  if (prevTabId != null && prevIsWeb) {
    void toastInPage(prevTabId, failMsg, true, 0)
  }
  // 还在协议页 = 用户正看着那个确认框，焦点留在它上面；否则切回原标签。
  if (!stuck && prevTabId != null && prevTabId !== tabId) {
    try {
      await chrome.tabs.update(prevTabId, { active: true })
    } catch {
      /* 原标签也可能被关掉了 */
    }
  }

  if (stuck) {
    return {
      ok: false,
      code: 'LAUNCH_DECLINED',
      message: failMsg,
    }
  }
  return {
    ok: false,
    code: 'LAUNCH_TIMEOUT',
    message: failMsg,
  }
}

/** 当前这个标签页是否在前台（用户可能切走了；确认框若藏在后台就没人点） */
async function isTabActive(tabId) {
  if (tabId == null) return false
  try {
    const t = await chrome.tabs.get(tabId)
    return Boolean(t?.active)
  } catch {
    return false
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
    return { ok: false, code: 'NO_TOKEN', message: KP_T('bg.noToken') }
  }

  const hello = await rpc('hello')
  if (hello?.ok) return { ok: true, locked: Boolean(hello.locked) }
  if (hello?.code !== 'OFFLINE') {
    return hello || { ok: false, code: 'BAD_RESPONSE', message: KP_T('bg.badResponse') }
  }
  if (!autoLaunch && !manual) {
    return {
      ok: false,
      code: 'OFFLINE',
      message:
        KP_T('bg.autoLaunchOff'),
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
      KP_T('bg.unlockTimeout'),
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
    return { ok: false, code: 'LOCKED', locked: true, message: KP_T('bg.locked') }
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

/* ---------------- 后台静默校验（v0.4.3） ---------------- */

/**
 * 缓存「静默校验」的节流窗口。
 *
 * 为什么要节流：content 在首屏、focus、visibilitychange、mousedown(右键)、contextmenu
 * 都会上报 `menuState`，切几次窗口就可能连着来好几发。`hello` 本身很便宜（本地 HTTP，
 * 几百微秒），但没必要打到这个密度。
 *
 * 3 秒：远小于"用户切回应用改个目录再切回来"的时间（那是几十秒量级），
 * 又足以把同一波 focus/visibilitychange/右键 收敛成一次。
 */
const INDEX_CHECK_MS = 3000

let lastIndexCheckAt = 0
let indexCheckInFlight = false

/**
 * 静默校验索引新鲜度：比 `indexVersion`，不一致才真正拉一次 `index`。
 *
 * 这是"扩展缓存会在用户操作前变新"的**唯一主动时机**（在此之前只有打开 popup 才会校验）。
 * 应用端每次写库都会让 `indexVersion` 变（`markFresh()`），但从不会主动通知扩展 ——
 * 于是在应用里改了目录结构之后，缓存会一直停在旧 path 上，直到用户恰好打开一次 popup，
 * 中间所有右键填充/复制都以「条目不存在」告终。
 *
 * 三条硬约束：
 *   1. **`force=false`**：`syncIndex` 的 `force` 分支允许空数组覆盖非空缓存，自动路径绝不能碰；
 *   2. **绝不 await 到菜单绘制路径上**：`paintMenu()` 必须保持同步（`refresh()` 要赶在菜单
 *      渲染前发出），所以调用方一律 `void`；
 *   3. **失败一律吞掉**：应用没启动/没解锁是常态，这不是错误，用户也不需要知道。
 */
async function checkIndexFreshness() {
  const now = Date.now()
  if (indexCheckInFlight) return
  if (now - lastIndexCheckAt < INDEX_CHECK_MS) return
  indexCheckInFlight = true
  lastIndexCheckAt = now
  try {
    const r = await syncIndex(false)
    // 真拉到了新数据：角标是按旧缓存算的，顺手全部重算一遍
    // （改了目录结构通常不改变匹配条数，但改了分组/网址会）
    if (r?.ok && r.cached === false) {
      console.debug('[kpvault] index refreshed', { count: r.count })
      void badgeAllTabs()
    }
  } catch {
    /* 离线/锁定：忽略 */
  } finally {
    indexCheckInFlight = false
  }
}

/* ---------------- 角标 ---------------- */

/** 拉起状态是否占着角标（`launchBadge` 非空时，角标不能被"匹配条数"覆盖） */
let launchBadgeActive = false

/**
 * 角标只反映"缓存里这个站点有几条"——**不看是否解锁**。
 * 缓存是元数据（标题/用户名/域名），不含密码；真正的门槛在 `reveal`。
 * 拉起应用期间（`launchBadgeActive`）角标让位给拉起状态。
 */
async function badgeForTab(tabId, url) {
  if (typeof tabId !== 'number') return
  if (launchBadgeActive) return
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

/**
 * 拉起状态清掉后过一小会儿重算各标签页的角标。
 * 为什么不一清除就立刻重算：`setLaunchBadge('')` 与 `badgeAllTabs` 之间有竞态
 * （全局角标 vs 分标签角标），延后一拍能确保全局角标已经空掉、分标签的条数才能回来。
 */
function badgeAllTabsSoon() {
  setTimeout(() => {
    if (!launchBadgeActive) void badgeAllTabs()
  }, 300)
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (!(info.url || info.status === 'complete')) return
  // 拉起用的标签一旦离开协议页（用户点了「打开」），它就不该再被当作拉起标签。
  // 新建标签可能先给一个 about:blank 的过渡 URL，不能算"离开"。
  if (launchTabs.has(tabId) && info.url) {
    const u = String(info.url)
    if (!u.startsWith('kpvault:') && !u.startsWith('about:')) launchTabs.delete(tabId)
  }
  void badgeForTab(tabId, tab?.url)
})

// 拉起用的标签被用户手动关掉：别让"请点打开"的角标一直悬着（清掉后恢复各标签页的匹配条数）
chrome.tabs.onRemoved.addListener((tabId) => {
  if (!launchTabs.has(tabId)) return
  launchTabs.delete(tabId)
  if (launchTabs.size === 0) {
    void setLaunchBadge('').then(() => badgeAllTabsSoon())
  }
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

/**
 * `mode`：fill（取密码填入页面）、copy（解锁后把账号/密码写进剪贴板）或 save（解锁后保存这份登录）。
 * 待保存的账号密码**不进 URL**，由窗口通过 takeSaveIntent 向页面要。
 *
 * `field` 只有 copy 模式用：解锁窗口据此决定复制账号还是密码（明文不回页面）。
 */
async function openUnlockWindow(tabId, entryPath, entryTitle, mode, field, frameId = 0) {
  // 旧窗口可能指向另一个条目，直接换掉 —— 复用它会把密码填到错的页面上
  if (unlockWinId != null) {
    try {
      await chrome.windows.remove(unlockWinId)
    } catch {
      /* 已经关了 */
    }
    unlockWinId = null
  }

  const m = mode === 'save' ? 'save' : mode === 'copy' ? 'copy' : 'fill'
  const f = field === 'password' ? 'password' : 'username'
  // `frame`：发起填充的那个 frame（登录框可能在 iframe 里），解锁后要发回同一个
  const fr = Number.isInteger(frameId) ? frameId : 0
  const query =
    `?tab=${tabId}` +
    `&frame=${fr}` +
    `&mode=${m}` +
    `&field=${f}` +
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
 * 右键菜单（扩展 0.4.1 重构）：**三层动态账号树**
 *
 *   KPVault
 *     Example · alice
 *       填入账号密码
 *       复制账号
 *       复制密码
 *     Example · bob
 *       …
 *
 * 三个设计要点：
 *
 * 1. **只在登录页出现**。判定交给 content 侧（`isLoginPage()`：至少一个能填的普通输入框 +
 *    至少一个能填的密码框），因为只有 DOM 说得准；background 用 `probe` 问一次。
 *    原来的 `contexts: ['editable']` 做不到这一点 —— 任何输入框（包括搜索框）上右键都会冒出来。
 *
 * 2. **账号子树只能动态填**（取决于当前页面匹配到哪些条目），用 `onShown` 在菜单显示前刷槽位。
 *    槽位必须**预建**：`create` 的父子关系要在父项回调里建立，若在 `onShown` 里边建边刷，
 *    三层回调链会拖到菜单已经显示之后才完成，用户看到的是上一次的菜单。
 *    预建骨架后 `onShown` 只剩 `update`，稳定得多。
 *
 * 3. **点击时不能靠内存记"第 3 槽是谁"**：MV3 的 SW 随时会被回收，而菜单可能挂很久。
 *    所以 `onShown` 把这次槽位对应的条目写进 `chrome.storage.session`（内存存储、不落盘、
 *    关浏览器即清空），点击时按 tabId 取回来。
 */
const MENU_ROOT = 'kpvault'
const MENU_EMPTY = 'kpvault:empty'
const MENU_MORE = 'kpvault:more'
/** 账号槽位上限：正常站点 1–3 个账号；再多菜单就没法点了，超出部分提示去扩展弹窗 */
const MENU_MAX = 8
/** 三层结构：kpvault:e0（账号）→ kpvault:e0:fill（动作） */
const slotId = (i) => `${MENU_ROOT}:e${i}`
const slotActId = (i, act) => `${MENU_ROOT}:e${i}:${act}`
const SLOT_RE = /^kpvault:e(\d+)(?::(fill|user|pass))?$/

/** `onShown` 写、`onClicked` 读：`{ [tabId]: { url, items, at } }` */
const MENU_STATE_KEY = 'menuItems'
/** 只留最近这些标签页的槽位映射，避免 session 存储无限增长 */
const MENU_STATE_TABS = 20

function menuTitle(entry) {
  const title = String(entry.t || KP_T('pop.untitled'))
  const user = String(entry.u || '')
  const text = user ? `${title} · ${user}` : title
  // 菜单宽度有限，太长的标题会把子菜单箭头挤掉
  return text.length > 48 ? text.slice(0, 45) + '…' : text
}

/**
 * 菜单骨架是否已建完。
 *
 * 初值 `true`：SW 被回收后重启时，菜单由浏览器持久化着，不需要重建；
 * 只有 `buildMenuSkeleton()` 会临时置 `false`（先 removeAll 再逐项 create，
 * 那段时间里 update 任何 id 都会报 "Cannot find menu item with id kpvault:e7"）。
 */
let menuReady = true
/** 骨架里 create 完成的项数，够 MENU_TOTAL 才算就绪 */
let menuCreated = 0
/** 重建代次：并发重建时只认最新一轮 */
let menuGeneration = 0
const MENU_TOTAL = 3 + MENU_MAX * 4
/** 最近一次想画的菜单状态：骨架没就绪时先存着，建完立刻补画 */
let lastPaint = null

/**
 * 发一次 update，失败就算了。
 *
 * **必须用 Promise 形式**：`update` 对一个不存在的 id 失败时**不会调用 callback**
 * （所以 callback 里读 `lastError` 根本清不掉），错误会变成
 * "Unchecked runtime.lastError: Cannot find menu item with id kpvault:e7" 刷到控制台。
 */
let updateFailLog = 0
let lastRebuildAt = 0

function safeUpdate(id, props) {
  try {
    const ret = chrome.contextMenus.update(id, props)
    if (ret && typeof ret.catch === 'function') {
      ret.catch((err) => {
        // 只留前 3 条：足够判断"菜单项到底存不存在"，又不会刷爆控制台
        if (updateFailLog < 3) {
          updateFailLog += 1
          console.warn('[kpvault] menu update failed', id, String((err && err.message) || err))
        }
        /**
         * 自愈：项不存在 = 骨架根本没建起来（安装被中断、SW 早期状态错乱等）。
         * 重建一次，`menuReady` 会重新变 false、建完再补画，整条链路能自己走回来。
         * 2 秒内只重建一次，避免连环失败把菜单反复 removeAll。
         */
        if (Date.now() - lastRebuildAt > 2000) {
          lastRebuildAt = Date.now()
          buildMenuSkeleton()
        }
      })
    }
  } catch {
    /* 老 Chrome 没有 Promise 版本：宁可少更新，也不要刷错误 */
  }
}

/** 骨架建完：补画最近一次状态（很可能就是刚才被跳过的那次上报） */
function onMenuReady() {
  menuReady = true
  console.debug('[kpvault] menu ready', { created: menuCreated })
  // 补画时重新数一遍：上一次 paint 可能是在窗口期里被挡掉的
  const state = lastPaint
  if (state) paintMenu(state)
}

/**
 * 幂等重建骨架。`create` 建父项要用回调（同任务内先建父再建子会报
 * "Cannot find menu item with id"，菜单静默变空），所以三层是嵌套回调建的。
 *
 * `menuReady` 在这个窗口里是 false：此时到达的 `menuState` 上报只会记进 `lastPaint`，
 * 等最后一项 create 回来再补画 —— 否则就会出现
 * "Cannot find menu item with id kpvault:e7"（扩展刚重载时最容易撞上）。
 */
function buildMenuSkeleton() {
  menuReady = false
  menuCreated = 0
  // 代次令牌：onInstalled 与 onStartup 有可能连着触发，旧一轮的 create 回调仍在队列里。
  // 不认代次的话，旧回调会把新一轮的计数顶到 MENU_TOTAL，导致"提前就绪"、补画时缺项。
  const gen = ++menuGeneration

  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError
    if (gen !== menuGeneration) return

    const createItem = (opts, done) => {
      chrome.contextMenus.create(opts, () => {
        void chrome.runtime.lastError
        if (gen !== menuGeneration) return
        menuCreated += 1
        // 先跑子项的创建，再判就绪：最后一项是 e7 的「复制密码」
        if (done) done()
        if (menuCreated >= MENU_TOTAL) onMenuReady()
      })
    }

    createItem({ id: MENU_ROOT, title: 'KPVault', contexts: ['all'], visible: false }, () => {
      createItem({
        id: MENU_EMPTY,
        parentId: MENU_ROOT,
        title: KP_T('bg.menuEmpty'),
        enabled: false,
        visible: false,
        contexts: ['all'],
      })
      createItem({
        id: MENU_MORE,
        parentId: MENU_ROOT,
        // 带参数的文案先按 0 填，真正显示时一定会被 onShown 重写（否则会露出 `{n}` 字面量）
        title: KP_T('bg.menuMore', { n: 0 }),
        enabled: false,
        visible: false,
        contexts: ['all'],
      })
      for (let i = 0; i < MENU_MAX; i += 1) {
        // 账号项本身不响应点击（有子项的菜单项只负责展开），三个动作挂在它下面
        // 标题不能留空：Chrome 会把空标题项渲染成一条无法辨认的空白行，
        // 而"骨架建好后 update 才填真标题"这条路一旦没生效，用户看到的就是空白菜单
        createItem(
          { id: slotId(i), parentId: MENU_ROOT, title: '…', visible: false, contexts: ['all'] },
          () => {
            createItem({
              id: slotActId(i, 'fill'),
              parentId: slotId(i),
              title: KP_T('bg.menuFill'),
              visible: false,
              contexts: ['all'],
            })
            createItem({
              id: slotActId(i, 'user'),
              parentId: slotId(i),
              title: KP_T('bg.menuCopyUsername'),
              visible: false,
              contexts: ['all'],
            })
            createItem({
              id: slotActId(i, 'pass'),
              parentId: slotId(i),
              title: KP_T('bg.menuCopyPassword'),
              visible: false,
              contexts: ['all'],
            })
          },
        )
      }
    })
  })
}

/** 安装/更新、浏览器启动时重建一次 —— 结构随版本变，不能沿用上一版骨架 */
const rebuildMenus = () => buildMenuSkeleton()
chrome.runtime.onInstalled.addListener(rebuildMenus)
chrome.runtime.onStartup.addListener(rebuildMenus)

async function saveMenuState(tabId, url, items, frameId = 0) {
  try {
    const s = await chrome.storage.session.get(MENU_STATE_KEY)
    const all = s[MENU_STATE_KEY] || {}
    all[tabId] = {
      url,
      // 登录框可能整个在 iframe 里（网易邮箱 163 就是）：点击时必须发回那个 frame
      frameId: Number.isInteger(frameId) ? frameId : 0,
      items: items.map((e) => ({ p: e.p, t: e.t, u: e.u })),
      at: Date.now(),
    }
    const ids = Object.keys(all)
    if (ids.length > MENU_STATE_TABS) {
      ids
        .sort((x, y) => (all[x].at || 0) - (all[y].at || 0))
        .slice(0, ids.length - MENU_STATE_TABS)
        .forEach((id) => delete all[id])
    }
    await chrome.storage.session.set({ [MENU_STATE_KEY]: all })
  } catch {
    /* session 存储不可用：点击时会提示"菜单已过期"，不影响其它功能 */
  }
}

/** 取第 slot 个账号 + 它所在的 frame（填充/复制要发到那个 frame 才找得到输入框） */
async function loadMenuEntry(tabId, slot) {
  try {
    const s = await chrome.storage.session.get(MENU_STATE_KEY)
    const st = (s[MENU_STATE_KEY] || {})[tabId]
    if (!st || !Array.isArray(st.items)) return null
    const entry = st.items[slot]
    if (!entry) return null
    return { ...entry, frameId: Number.isInteger(st.frameId) ? st.frameId : 0 }
  } catch {
    return null
  }
}

/**
 * 每个标签页最近一次上报的菜单状态（内存）。
 *
 * 为什么必须有它：`onShown` 里一旦有 `await`，菜单往往已经弹出来了，之后的
 * `update` + `refresh()` 不一定还能作用到这一次（各 Chrome 版本行为不一致，实测
 * Vue/SPA 页面尤其明显：一句话之后菜单就空着）。所以正常路径做成**同步** ——
 * content 在页面加载 / 聚焦 / 右键前主动上报，这里直接把菜单 `update` 好；
 * `onShown` 命中内存时一个 await 都没有，紧跟 `refresh()` 就是官方推荐用法。
 */
const tabMenuState = new Map()
const stripHash = (u) => String(u || '').split('#')[0]

/**
 * 同步重绘菜单。**只发起、不等待**：35 次 update 都是同一条 IPC 通道上的有序调用，
 * 紧接着 `refresh()` 就能拿到最新模型（await 反而会把刷新推到菜单显示之后）。
 *
 * 骨架没就绪（正在 removeAll/create）时只记状态，等 `onMenuReady()` 补画。
 */
function paintMenu(state) {
  lastPaint = state
  if (!menuReady) return

  const items = state.isLogin ? state.items || [] : []
  const n = Math.min(items.length, MENU_MAX)
  console.debug('[kpvault] paint', { isLogin: state.isLogin, count: items.length, n })

  safeUpdate(MENU_ROOT, { visible: Boolean(state.isLogin) })
  for (let i = 0; i < MENU_MAX; i += 1) {
    const on = i < n
    safeUpdate(slotId(i), on ? { title: menuTitle(items[i]), visible: true } : { visible: false })
    for (const act of ['fill', 'user', 'pass']) {
      safeUpdate(slotActId(i, act), { visible: on })
    }
  }
  if (state.isLogin) {
    safeUpdate(MENU_EMPTY, { visible: n === 0 })
    const more = items.length > n
    safeUpdate(
      MENU_MORE,
      more ? { visible: true, title: KP_T('bg.menuMore', { n: items.length - n }) } : { visible: false },
    )
  }
}

function refreshMenu() {
  if (typeof chrome.contextMenus.refresh === 'function') {
    try {
      chrome.contextMenus.refresh()
    } catch {
      /* 只在 onShown 期间有效，外面调用会被忽略 */
    }
  }
}

/**
 * 没有预热数据时现问一次（SW 刚被回收、或页面刚跳转）。
 *
 * 走这条路通常已经赶不上本次菜单显示，所以结果主要留给**下一次**右键；
 * 这也正是 content 侧要主动上报（而非只靠这里）的原因。
 *
 * `frameId: 0` 是硬性的：不指定会广播给所有 frame，谁先响应就用谁的 ——
 * iframe 里的 content script 常常给出"没有登录框"，于是一整页的菜单凭空消失。
 */
async function resolveMenuState(tabId, url) {
  if (!tabId) return { url, isLogin: false, items: [] }
  let isLogin = false
  try {
    const probe = await chrome.tabs.sendMessage(
      tabId,
      { scope: 'kpvault-page', action: 'probe' },
      { frameId: 0 },
    )
    isLogin = Boolean(probe && probe.isLogin)
  } catch {
    // 页面脚本没接上（chrome://、PDF、扩展刚更新过的旧标签页）：显示菜单也点不动
    return { url, isLogin: false, items: [] }
  }
  if (!isLogin) return { url, isLogin: false, items: [] }
  const cache = await readCache()
  const items = cache ? KP.matchEntries(cache.entries, url) : []
  // SW 控制台留一行：排查"右键里没有 KPVault / 没有账号"时先看这里
  console.debug('[kpvault] menu', { url, isLogin, count: items.length })
  return { url, isLogin: true, items }
}

/** 记内存（同步生效）+ 落 session（点击时按 tabId 取回槽位对应的条目） */
async function rememberMenuState(tabId, state) {
  tabMenuState.set(tabId, { ...state, at: Date.now() })
  await saveMenuState(tabId, state.url, (state.items || []).slice(0, MENU_MAX), state.frameId)
}

async function applyMenuState(info, tab) {
  const tabId = tab?.id
  if (!tabId) return
  const url = stripHash(info.pageUrl || info.frameUrl || tab?.url || '')
  const cached = tabMenuState.get(tabId)

  // 快路径（绝大多数右键）：页面侧已上报过，全程同步，refresh 一定赶在菜单渲染前
  if (cached && stripHash(cached.url) === url) {
    paintMenu(cached)
    refreshMenu()
    return
  }

  // 慢路径：先藏起来 —— 绝不能把上一个页面的账号端给这一页；再去问一次
  paintMenu({ url, isLogin: false, items: [] })
  refreshMenu()

  const state = await resolveMenuState(tabId, url)
  await rememberMenuState(tabId, state)
  // 这次菜单多半已经显示，重绘留给下一次右键
  paintMenu(state)
  refreshMenu()
}

/**
 * `onShown` 是这套菜单的命门（Chrome 108+）。更老的 Chrome 上没有这个事件，
 * 此时**整个右键入口保持隐藏**（骨架全是 `visible:false`）—— 宁可没有右键菜单，
 * 也不能凭静态假设给出一份错的账号列表。绝不能直接 `chrome.contextMenus.onShown.addListener`
 * 而不判空：那会在 SW 启动时抛 TypeError，把后面所有消息路由监听一起带崩。
 */
if (chrome.contextMenus.onShown) {
  chrome.contextMenus.onShown.addListener((info, tab) => {
    void applyMenuState(info, tab)
  })
}

/** 标签页关掉就清掉它的槽位映射 */
chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    try {
      const s = await chrome.storage.session.get(MENU_STATE_KEY)
      const all = s[MENU_STATE_KEY] || {}
      if (!all[tabId]) return
      delete all[tabId]
      await chrome.storage.session.set({ [MENU_STATE_KEY]: all })
    } catch {
      /* 忽略 */
    }
  })()
})

/**
 * 页面内轻提示。
 *
 * 刻意**不依赖 content.js**：右键菜单最常见的场景恰恰是"页面脚本没接上/我们识别不到输入框"，
 * 那时候 content.js 的消息通道也可能是断的，提示得自己注入。
 * `activeTab` 会在用户点右键菜单项时授予，脚本注入因此可用。
 */
/**
 * `ms = 0` 表示常驻（不自动消失），由下一次同 id 的 toast 覆盖或调用方手动移除；
 * 拉起应用的"请点确认"提示就用它 —— 确认框可能挂在页面上等用户几秒，2.6 秒就消失太短。
 */
async function toastInPage(tabId, text, isError = false, ms = 2600) {
  if (!tabId) return
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (msg, err, ttl) => {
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
        if (ttl > 0) setTimeout(() => d.remove(), ttl)
      },
      args: [text, Boolean(isError), Number(ms) || 0],
    })
  } catch {
    /* 页面不允许注入（chrome://、PDF 阅读器等）：静默，剪贴板结果本身仍可感知 */
  }
}

/** 移除页面内的常驻 toast（拉起结束 / 失败时调用） */
async function clearToastInPage(tabId) {
  if (tabId == null) return
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const old = document.getElementById('__kpvault_toast__')
        if (old) old.remove()
      },
    })
  } catch {
    /* 页面已关闭 / 不可注入 */
  }
}

/**
 * 菜单点击：账号已在菜单里选好，这里只把"哪一条 + 做什么"交给页面。
 *
 * 页码（第几槽）到条目的映射走 session 存储 —— 内存靠不住（SW 会被回收），
 * 而把路径塞进菜单 id 又会让 update 无法复用固定 id。
 */
chrome.contextMenus.onClicked.addListener((info, tab) => {
  void handleMenuClick(info, tab)
})

async function handleMenuClick(info, tab) {
  const m = SLOT_RE.exec(String(info.menuItemId || ''))
  // 根项 / 提示项没有行为；账号父项只负责展开（有子项的项 Chrome 不会触发 onClicked）
  if (!m || !m[2]) return

  const tabId = tab?.id
  if (!tabId) return

  const act = m[2]
  const entry = await loadMenuEntry(tabId, Number(m[1]))
  if (!entry || !entry.p) {
    await toastInPage(tabId, KP_T('bg.menuStale'), true)
    return
  }
  // 登录框可能在 iframe 里（上报时记下来的那个 frame），必须发回那里
  const frameId = Number.isInteger(entry.frameId) ? entry.frameId : 0

  const payload =
    act === 'fill'
      ? { path: entry.p, title: entry.t }
      : { path: entry.p, title: entry.t, field: act === 'pass' ? 'password' : 'username' }

  let res = null
  try {
    /**
     * 动作名带 `menu` 前缀：扩展更新后，更新前打开的标签页里还是旧 content script，
     * 它不认识这两个动作 → 下面的 catch → 提示"刷新这个页面"。
     * 若沿用旧名字，旧脚本会把新语义当成旧语义执行（比如把"填入账号密码"当成只填一个框）。
     */
    res = await chrome.tabs.sendMessage(
      tabId,
      {
        scope: 'kpvault-page',
        action: act === 'fill' ? 'menuFill' : 'menuCopy',
        payload,
      },
      // 发给"上报时发现登录框的那个 frame"：163 这类站点的登录表单整个在 iframe 里
      { frameId },
    )
  } catch {
    await toastInPage(tabId, KP_T('bg.scriptUnreachable'), true)
    return
  }

  if (res && res.ok === false) {
    await toastInPage(tabId, res.message || KP_T('bg.menuFailed'), true)
  }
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
          // ttl=0 由页面侧显式传 0：常驻；不传时用默认 2600ms
          const ttl = typeof p.ttl === 'number' && p.ttl >= 0 ? p.ttl : 2600
          await toastInPage(tabId, String(p.text || ''), Boolean(p.err), ttl)
          sendResponse({ ok: true })
          return
        }
        case 'clearToast': {
          // content.js 常驻提示的"结束"通道：移除页面内那条提示
          const tabId = sender && sender.tab && sender.tab.id
          if (tabId) await clearToastInPage(tabId)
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
            sendResponse({ ok: false, code: 'NO_TAB', message: KP_T('bg.noTab') })
            return
          }
          const p = msg.payload || {}
          const frameId = Number.isInteger(sender.frameId) ? sender.frameId : 0
          const id = await openUnlockWindow(tabId, p.path, p.title, p.mode, p.field, frameId)
          sendResponse({ ok: true, windowId: id })
          return
        }

        /**
         * content 主动上报「本页是不是登录页」：右键菜单的**预热**。
         *
         * 只传一个布尔值（条目由 SW 自己按 URL 从缓存匹配，页面侧拿不到全库）。
         * 收到就 `paintMenu()` —— 此刻不在 onShown 期间，改动会作用于**下一次**弹出的菜单，
         * 于是 onShown 走同步快路径时不需要任何 await。
         *
         * 合并规则（v0.4.1 第二轮）：
         *   1. **`isLogin === true` 直接覆盖**，并记住 `sender.frameId` —— 网易邮箱 163 这类
         *      站点把整个登录表单放在 iframe 里，主 frame 一个密码框都没有；点击填充时必须
         *      发回那个 frame 才找得到输入框。
         *   2. **同页的 `false` 不覆盖已有的 `true`**。否则"没有登录框的那个 frame"（主 frame
         *      或别的 iframe）会用"false + 自己的 URL"把状态冲掉 —— 症状正是
         *      「菜单里有 KPVault，但一个账号都没有，角标却显示 2」。
         *   3. **换页（URL 变了）一律重置**，包括重置成 false —— 否则从登录页跳到内容页后
         *      菜单会赖着不走。
         *   4. **匹配 URL 用 `sender.tab.url`**（就是角标 `badgeForTab` 用的那个），
         *      不用页面自报的 `location.href`：这样菜单条数与角标永远对得上。
         */
        case 'menuState': {
          const tabId = sender && sender.tab && sender.tab.id
          if (!tabId) {
            sendResponse({ ok: false, code: 'NO_TAB' })
            return
          }
          /**
           * 顺带做一次**静默索引校验**（v0.4.3），必须放在任何 await 之前、且用 `void`：
           *   1. content 在首屏 / focus / visibilitychange / 右键 mousedown / contextmenu
           *      都会上报，这是"用户从应用切回浏览器"时最可靠的一个钩子 ——
           *      比打开 popup 早，也覆盖了「直接右键填充、根本不打开 popup」这条常走的路径；
           *   2. `detached` 出去跑，本次菜单用的仍可能是旧缓存里的 path，
           *      但 `rpc()` 里的 NOT_FOUND → 重拉 → 重试 已经垫住这一层，下次右键就是新数据了。
           */
          void checkIndexFreshness()
          const p = msg.payload || {}
          const url = stripHash((sender.tab && sender.tab.url) || p.url || '')
          const isLogin = Boolean(p.isLogin)
          const frameId = Number.isInteger(sender.frameId) ? sender.frameId : 0
          const prev = tabMenuState.get(tabId)
          const samePage = Boolean(prev) && stripHash(prev.url) === url

          if (!isLogin && samePage && prev.isLogin) {
            // 同页已有"这里有登录框"的结论：这次 false 来自另一个没有登录框的 frame，忽略
            console.debug('[kpvault] menuState ignored (keep true)', { url, frameId })
            sendResponse({ ok: true, ignored: true })
            return
          }

          let items = []
          if (isLogin) {
            const cache = await readCache()
            items = cache ? KP.matchEntries(cache.entries, url) : []
          }
          const state = { url, isLogin, items, frameId: isLogin ? frameId : 0 }
          await rememberMenuState(tabId, state)
          paintMenu(state)
          console.debug('[kpvault] menuState', { url, isLogin, count: items.length, frameId })
          sendResponse({ ok: true, count: items.length })
          return
        }

        /** 浮层用：当前域名匹配的候选（只给这一页的，绝不下发全量索引） */
        case 'matches': {
          // 与 menuState 同理：浮层打开 = 用户正要操作条目，是最该保证缓存新鲜的时机。
          // 不 await —— 本次清单可以先用旧缓存给出，NOT_FOUND 那条路会兜住。
          void checkIndexFreshness()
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
