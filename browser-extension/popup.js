/**
 * 扩展弹窗：配对 / 解锁 / 列表（已匹配·全部·收藏·最近）+ 搜索 + 填充。
 *
 * 列表数据**全部来自本地缓存**（`chrome.storage.local` 的 `cache`），打开即渲染，
 * 不依赖桥是否在线；只有"点条目填充"才走 `reveal`（应用内确认后拿明文）。
 */

const $ = (id) => document.getElementById(id)
const DEFAULTS = { port: 47823, token: '', cache: null, favs: [], recent: [] }
const MAX_RENDER = 300
const MAX_RECENT = 30

/** 缓存与偏好（收藏/最近） */
const store = { cache: null, favs: [], recent: [] }
/**
 * 视图状态：不放 storage，popup 关掉就重置。
 * `locked` 只影响"解锁条显示与否 + 状态文案"，**不影响列表渲染** ——
 * 缓存是元数据（标题/用户名/域名，不含密码），锁定时照常可查，取密码那一步才拦。
 */
const view = { tab: 'matched', query: '', tabId: null, url: '', host: '', locked: true }

/**
 * 因未解锁而中断的那次填充。解锁成功后自动接着填，
 * 省得用户"点填充 → 输密码 → 再点一次填充"。
 */
let pendingEntry = null

/** 同理：因未解锁而没存成的那份登录，解锁成功后自动保存 */
let pendingSavePage = null

/** 同理：因未解锁而没复制成的账号/密码，解锁成功后自动复制 */
let pendingCopy = null

function getConfig() {
  return chrome.storage.local.get(DEFAULTS).then((s) => ({
    port: Number(s.port) || DEFAULTS.port,
    token: String(s.token || ''),
    autoLaunch: s.autoLaunch !== false,
  }))
}

/**
 * 应用没启动时的统一处理（v0.3.5）：拉起 → 需要的话弹解锁视图。
 *
 * 调用方约定：先把"这次要做的事"记进 pendingXxx，再调这里 ——
 * 锁定分支下 `handleUnlock()` 解锁成功后会自己续做，调用方 return 即可。
 * 返回 `{ ok, locked }`；`locked:false` 表示桥已可用且已解锁，调用方可以重试原请求。
 */
async function bringUp(hint, { manual = false } = {}) {
  showError('')
  setStatus('KPVault 没在运行，正在启动…（若浏览器弹出确认框，请点「打开」）')
  // manual：弹窗里的「启动 KPVault」按钮，无视 autoLaunch 开关
  let r = null
  try {
    r = await rpc(manual ? 'launch' : 'ensureBridge')
  } catch {
    // Chrome 弹外部协议确认框时 popup 会失焦关闭，回执发不出去是常态 ——
    // SW 里的拉起与轮询仍在跑，用户重新打开弹窗即可。
    return { ok: false, code: 'POPUP_CLOSED' }
  }
  if (!r?.ok) {
    setStatus('未能启动 KPVault', 'err')
    showError(r?.message || '')
    return { ok: false }
  }
  if (r.locked) {
    view.locked = true
    showUnlockView(true, { hint: hint || '', allowCancel: Boolean(store.cache) })
  }
  return { ok: true, locked: Boolean(r.locked) }
}

function rpc(type, payload = {}) {
  return chrome.runtime.sendMessage({ scope: 'kpvault', type, payload })
}

function showError(msg) {
  $('error').textContent = msg || ''
}

function setStatus(text, cls = 'muted') {
  const el = $('status')
  el.textContent = text
  el.className = cls
}

/** 只在「连不上本机应用（OFFLINE）」时露出启动按钮，其它状态一律收起 */
function showLaunch(on) {
  const el = $('launchBox')
  if (el) el.classList.toggle('hidden', !on)
}

function showPair(message, fromMain) {
  $('pair').classList.remove('hidden')
  $('browser').classList.add('hidden')
  $('cancelPair').classList.toggle('hidden', !fromMain)
  if (message) {
    $('pairHint').textContent = message
    $('pairHint').className = 'err'
  }
  void chrome.storage.local.get({ token: '' }).then((s) => {
    if (s.token && !$('token').value) $('token').value = s.token
  })
}

function showBrowser() {
  $('pair').classList.add('hidden')
  $('browser').classList.remove('hidden')
}

/**
 * 解锁是**独立的一屏**（v1.28）：显示时列表整体让位，不再挤在列表上方。
 * 视图本身由共享的 `KPUnlock` 渲染，和页面浮层弹出的独立解锁窗口用同一份实现。
 */
function showUnlockView(on, opts = {}) {
  $('unlockView').classList.toggle('hidden', !on)
  $('browser').classList.toggle('hidden', on)
  if (!on) {
    $('unlockView').textContent = ''
    return
  }
  KPUnlock.mount($('unlockView'), {
    hint: opts.hint || '',
    allowCancel: Boolean(opts.allowCancel),
    onCancel: () => showUnlockView(false),
    onUnlock: (password) => handleUnlock(password),
  })
}

/** 解锁成功后：拉一份最新缓存 → 回列表 → 若刚才有被中断的填充，接着做完 */
async function handleUnlock(password) {
  const r = await rpc('unlock', { password })
  if (!r?.ok) return r

  // autoUnlockView:false —— 别再弹一次解锁界面（极端情况下刚解开又空闲锁定）
  await doSync(true, { autoUnlockView: false })
  showUnlockView(false)

  if (pendingEntry) {
    const entry = pendingEntry
    pendingEntry = null
    await fillEntry(entry)
    return { ok: true }
  }

  if (pendingSavePage) {
    const data = pendingSavePage
    pendingSavePage = null
    await savePageData(data)
    return { ok: true }
  }

  if (pendingCopy) {
    const job = pendingCopy
    pendingCopy = null
    await copyField(job.e, job.field)
  }
  return { ok: true }
}

async function loadStore() {
  const s = await chrome.storage.local.get({ cache: null, favs: [], recent: [] })
  store.cache = s.cache || null
  store.favs = s.favs || []
  store.recent = s.recent || []
}

/* ---------------- 列表 ---------------- */

/**
 * 缓存为空时到底该说什么。
 *
 * 「库里没有条目」和「条目都在回收站里」必须分开说（v0.3.8）：后者是主进程建索引时
 * 主动剔掉的，用户在应用和扩展里都只能看到空白，很容易以为数据丢了 —— 实测就这么
 * 排查了一整轮。
 */
function emptyCacheHint() {
  const buried = (store.cache && store.cache.buriedCount) || 0
  if (buried > 0) {
    return `库里有 ${buried} 条在「回收站」里，KPVault 与扩展都不显示回收站条目。在 KeePassXC 里把它们移出回收站即可`
  }
  return '缓存是空的。如果库里还有条目：打开 KPVault 解锁，再点下方「刷新列表」。'
}

function textForEmpty() {
  if (view.query.trim()) return '没有匹配的条目'
  if (view.tab === 'matched') {
    if (!view.host) return '当前页面不是普通网页'
    const all = (store.cache && store.cache.entries) || []
    const withHost = all.filter((e) => e.h).length
    // 缓存一条都没有：别拿"这个站点没有匹配"糊弄人，那会让人以为匹配坏了
    if (all.length === 0) return emptyCacheHint()
    // 全库都没网址 → 不是"这个站点没有"，是数据缺 URL，得说清楚
    if (withHost === 0) {
      return '库里的条目都没有填「网址」，所以无法按域名匹配。在 KeePassXC 里给条目补上 URL 即可'
    }
    return '这个站点没有匹配的条目'
  }
  if (view.tab === 'fav') return '还没有收藏（点条目左侧的 ★）'
  if (view.tab === 'recent') return '还没有使用记录'
  return emptyCacheHint()
}

function currentEntries() {
  const all = (store.cache && store.cache.entries) || []
  const q = view.query.trim().toLowerCase()
  let list

  if (view.tab === 'matched') {
    list = all.filter((e) => KP.hostMatches(e.h, view.host))
    list = KP.sortForList(list)
  } else if (view.tab === 'fav') {
    list = KP.byPaths(all, store.favs)
  } else if (view.tab === 'recent') {
    const order = new Map(store.recent.map((r, i) => [r.p, i]))
    list = all.filter((e) => order.has(e.p)).sort((a, b) => order.get(a.p) - order.get(b.p))
  } else {
    list = KP.sortForList(all)
  }

  if (q) {
    list = list.filter((e) => `${e.t} ${e.u} ${e.h} ${e.g}`.toLowerCase().includes(q))
  }
  return list
}

function emptyBox(text) {
  const p = document.createElement('div')
  p.className = 'empty'
  p.textContent = text
  return p
}

function groupHead(text) {
  const d = document.createElement('div')
  d.className = 'group-head'
  d.textContent = text
  return d
}

function itemRow(e) {
  const row = document.createElement('div')
  row.className = 'item'

  const starred = store.favs.includes(e.p)
  const star = document.createElement('button')
  star.className = 'star' + (starred ? ' on' : '')
  star.textContent = '★'
  star.title = starred ? '取消收藏' : '收藏'
  star.addEventListener('click', (ev) => {
    ev.stopPropagation()
    void toggleFav(e.p)
  })

  const body = document.createElement('div')
  body.className = 'body'
  const name = document.createElement('div')
  name.className = 'name'
  name.textContent = e.t || '(无标题)'
  const sub = document.createElement('div')
  sub.className = 'sub'
  sub.textContent = [e.u, e.h].filter(Boolean).join(' · ') || '(无用户名)'
  body.append(name, sub)
  body.addEventListener('click', () => void fillEntry(e))

  // 复制：账号不敏感直接取；密码要过确认（默认关）+ 主进程写剪贴板
  const acts = document.createElement('div')
  acts.className = 'acts'
  const act = (field, label, tip) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'act'
    b.textContent = label
    b.title = tip
    b.setAttribute('aria-label', tip)
    b.addEventListener('click', (ev) => {
      ev.stopPropagation()
      void copyField(e, field, b)
    })
    return b
  }
  acts.append(
    act('username', '账号', '复制账号'),
    act('password', '密码', '复制密码（复制后 25 秒自动清除）'),
  )

  row.append(star, body, acts)
  return row
}

function renderMeta() {
  const el = $('cacheMeta')
  if (!store.cache) {
    el.textContent = view.locked ? '已锁定 · 尚未缓存任何条目' : '尚未缓存任何条目'
    return
  }
  const when = new Date(store.cache.syncedAt).toLocaleString()
  const lock = view.locked ? '已锁定 · ' : ''
  el.textContent = `${lock}缓存 ${store.cache.entries.length} 条 · 更新于 ${when}`
}

function render() {
  // 锁定也照常渲染列表：缓存只有标题/用户名/域名，**不含密码**。
  // 真正的门槛放在"取密码"那一步（reveal 在未解锁时返回 LOCKED）。
  $('search').classList.remove('hidden')
  $('tabs').classList.remove('hidden')

  const all = (store.cache && store.cache.entries) || []
  $('nMatched').textContent = view.host ? String(KP.matchEntries(all, view.url).length) : ''

  for (const btn of document.querySelectorAll('.tabs button')) {
    btn.classList.toggle('on', btn.dataset.tab === view.tab)
  }

  const box = $('list')
  box.textContent = ''

  if (!store.cache) {
    box.appendChild(emptyBox('还没有缓存：打开 KPVault 解锁后，点下方「刷新列表」同步。'))
    renderMeta()
    return
  }

  const entries = currentEntries()
  if (entries.length === 0) {
    box.appendChild(emptyBox(textForEmpty()))
    renderMeta()
    return
  }

  const shown = entries.slice(0, MAX_RENDER)
  // 只有「全部」且没搜索时才按分组分段呈现，搜索结果平铺更好扫
  const grouped = view.tab === 'all' && !view.query.trim()
  let lastGroup = null
  for (const e of shown) {
    if (grouped) {
      const g = e.g || '（未分组）'
      if (g !== lastGroup) {
        box.appendChild(groupHead(g))
        lastGroup = g
      }
    }
    box.appendChild(itemRow(e))
  }
  if (entries.length > shown.length) {
    box.appendChild(emptyBox(`还有 ${entries.length - shown.length} 条，用搜索缩小范围`))
  }
  renderMeta()
}

/* ---------------- 动作 ---------------- */

/** 给错误提示用的页面标识：让人一眼看出是哪个页面，而不是干巴巴一句"不支持" */
function pageLabel(url) {
  try {
    const u = new URL(url)
    const host = u.host || u.href
    return /^https?:$/.test(u.protocol) ? host : `${u.protocol}//${host}`
  } catch {
    return url || '未知页面'
  }
}

async function fillEntry(e, opts = {}) {
  showError('')

  // 重新取一次当前 tab：init 时的快照可能已经过期；而且 popup 首帧时
  // activeTab 的授权可能还没落地，那时拿到的 url 是空串（表现为"页面不支持填充"）
  let tab = null
  try {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true })
    tab = t ?? null
  } catch {
    tab = null
  }
  if (!tab?.id) {
    showError('没有取到当前标签页，关掉弹窗重开一次')
    return
  }

  const url = tab.url || ''
  if (url !== view.url) {
    view.url = url
    view.host = KP.pageHost(url)
  }
  view.tabId = tab.id

  if (!/^https?:/i.test(url)) {
    // chrome:// 、edge:// 、about: 、以及未勾选「允许访问文件网址」时的 file://
    showError(`当前页不是普通网页（${pageLabel(url)}），无法填充。请到登录页再用`)
    return
  }

  // 先探一下页面脚本在不在：比"reveal 把密码取出来才发现填不进去"更早也更准
  let probe = null
  try {
    probe = await chrome.tabs.sendMessage(tab.id, { scope: 'kpvault-page', action: 'probe' })
  } catch {
    showError(`页面脚本没连上（${pageLabel(url)}）：刷新这个页面后重试`)
    return
  }
  if (!probe?.ok) {
    showError('页面脚本无响应，刷新这个页面后重试')
    return
  }
  if (!probe.hasPassword) {
    showError(`这个页面没有可填的密码框（${pageLabel(url)}）`)
    return
  }

  const r = await rpc('reveal', { path: e.p, url })
  if (!r?.ok) {
    if (r?.code === 'LOCKED') {
      // 记下这次要填的，解锁成功后 handleUnlock 会自动续填
      pendingEntry = e
      view.locked = true
      showUnlockView(true, {
        hint: `解锁后自动填入「${e.t || '该账号'}」`,
        allowCancel: Boolean(store.cache),
      })
      return
    }
    if (r?.code === 'OFFLINE') {
      if (opts.retried) {
        showError(r.message || '连不上本机应用')
        return
      }
      pendingEntry = e
      const b = await bringUp(`解锁后自动填入「${e.t || '该账号'}」`)
      if (!b.ok) {
        pendingEntry = null
        return
      }
      // 锁定：等用户在解锁视图输完密码，handleUnlock 会续填
      if (b.locked) return
      pendingEntry = null
      return fillEntry(e, { retried: true })
    }
    showError(r?.message || '获取密码失败')
    return
  }

  let res
  try {
    res = await chrome.tabs.sendMessage(tab.id, {
      scope: 'kpvault-page',
      action: 'fill',
      payload: { username: r.username || e.u, password: r.password },
    })
  } catch {
    showError('往页面填的时候连接断了：刷新页面后重试')
    return
  }
  if (!res?.ok) {
    showError(res?.message || '填充失败')
    return
  }
  await pushRecent(e.p)
  window.close()
}

/**
 * 复制账号 / 密码。
 *
 * 明文**不回到这里**：桥自己写系统剪贴板、只回 `{ ok }`，所以扩展页面（以及任何
 * 能读 popup 的 DevTools）都看不到密码；"25 秒后自动清除"也是主进程做的，
 * 与桌面端「复制密码」完全同一套行为。
 */
async function copyField(e, field, btn = null, opts = {}) {
  showError('')
  const r = await rpc('copy', { path: e.p, field, url: view.url })

  if (r?.ok) {
    const label = field === 'password' ? '密码' : '账号'
    if (btn) {
      btn.classList.add('ok')
      btn.textContent = '✓'
      window.setTimeout(() => {
        btn.classList.remove('ok')
        btn.textContent = label
      }, 1200)
    }
    setStatus(field === 'password' ? '已复制密码 · 25 秒后自动清除' : '已复制账号', 'ok')
    await pushRecent(e.p)
    return
  }

  if (r?.code === 'LOCKED') {
    // 记下来，解锁后自动补上这次复制（与填充/保存同一套续做机制）
    pendingCopy = { e, field }
    view.locked = true
    showUnlockView(true, {
      hint: `解锁后自动复制${field === 'password' ? '密码' : '账号'}`,
      allowCancel: Boolean(store.cache),
    })
    return
  }

  if (r?.code === 'OFFLINE') {
    if (opts.retried) {
      showError(r.message || '连不上本机应用')
      return
    }
    pendingCopy = { e, field }
    const b = await bringUp(`解锁后自动复制${field === 'password' ? '密码' : '账号'}`)
    if (!b.ok) {
      pendingCopy = null
      return
    }
    if (b.locked) return
    pendingCopy = null
    return copyField(e, field, btn, { retried: true })
  }

  if (r?.code === 'EMPTY') {
    showError(r.message || `这个条目没有${field === 'password' ? '密码' : '用户名'}`)
    return
  }

  showError(r?.message || '复制失败')
}

async function toggleFav(path) {
  const s = await chrome.storage.local.get({ favs: [] })
  const set = new Set(s.favs || [])
  if (set.has(path)) set.delete(path)
  else set.add(path)
  const favs = [...set]
  await chrome.storage.local.set({ favs })
  store.favs = favs
  render()
}

async function pushRecent(path) {
  const s = await chrome.storage.local.get({ recent: [] })
  const list = (s.recent || []).filter((r) => r && r.p !== path)
  list.unshift({ p: path, at: Date.now() })
  await chrome.storage.local.set({ recent: list.slice(0, MAX_RECENT) })
}

/**
 * @param force 手动刷新（「刷新账号列表」按钮）
 * @param opts.autoUnlockView 锁定且需要拉取时是否弹解锁界面（默认 true）
 */
async function doSync(force, { autoUnlockView = true } = {}) {
  showError('')
  showLaunch(false)
  const r = await rpc('sync', { force })

  if (r?.ok) {
    view.locked = false
    await loadStore()
    showUnlockView(false)
    render()
    const buried = Number(r.buriedCount) || 0
    const allBuried = r.count === 0 && buried > 0
    setStatus(
      r.stale
        ? `已连接 KPVault · ${r.count} 条（应用索引还在重建，先显示上次缓存；稍后再点「刷新列表」）`
        : allBuried
          ? `已连接 · 0 条可见（另有 ${buried} 条在回收站，KPVault 不显示回收站条目）`
          : r.cached
            ? `已连接 KPVault · ${r.count} 条（缓存最新）`
            : `已同步 ${r.count} 条`,
      r.stale || allBuried ? 'err' : 'ok',
    )
    return
  }

  if (r?.code === 'BAD_TOKEN' || r?.code === 'NO_TOKEN') {
    showPair(r.message || '令牌不匹配，请重新粘贴')
    return
  }

  // 锁定 / 离线都照常展示缓存（元数据，不含密码），只是标出状态
  await loadStore()
  view.locked = true

  if (r?.code === 'LOCKED') {
    render()
    setStatus('已连接 · 密码库已锁定（列表来自缓存，填充前需解锁）')

    // 三种情况需要立刻要主密码：手动刷新、首次没有缓存、点条目被拦下。
    // 单纯浏览已有缓存时不该打断，所以这里只在前两种自动弹。
    if (autoUnlockView && (force || !store.cache)) {
      showUnlockView(true, {
        hint: store.cache ? '解锁后拉取最新账号列表' : '首次使用：解锁后拉取账号列表',
        allowCancel: Boolean(store.cache),
      })
    }
    return
  }

  render()
  // 端口自动修正成功说明应用其实在跑，这时该点「刷新列表」而不是再拉起一个进程
  if (r?.portFixed) {
    $('port').value = String(r.portFixed)
    setStatus(`端口已自动修正为 ${r.portFixed} · 点「刷新列表」连接`, 'err')
  } else {
    const { autoLaunch } = await getConfig()
    setStatus(
      autoLaunch
        ? '未连接 KPVault · 列表来自缓存（点条目或下方按钮会启动应用）'
        : '未连接 KPVault · 列表来自缓存（点下方按钮启动应用）',
      'err',
    )
  }
  showError(r?.message || '')
  showLaunch(!r?.portFixed)
}

/* ---------------- 初始化 ---------------- */

async function init() {
  showError('')
  showLaunch(false)
  await loadStore()

  let [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  // activeTab 的授权可能比 popup 首帧晚一拍，那一帧拿到的 url 是空串 ——
  // 结果就是"已匹配"空着、点条目报"不支持填充"。补一次查询即可。
  if (tab && !tab.url) {
    await new Promise((resolve) => setTimeout(resolve, 120))
    ;[tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  }

  view.tabId = tab?.id ?? null
  view.url = tab?.url || ''
  view.host = KP.pageHost(view.url)

  const { token, port, autoLaunch } = await getConfig()
  $('port').value = String(port)
  $('autoLaunch').checked = autoLaunch

  if (!token) {
    $('pair').classList.remove('hidden')
    setStatus('还没有配对')
    return
  }

  showBrowser()
  render()
  await doSync(false)
}

$('saveToken').addEventListener('click', async () => {
  // 去掉所有空白：从终端/文档复制时常带入换行
  const token = $('token').value.replace(/\s+/g, '')
  const port = Number($('port').value.trim()) || 47823
  if (!token) {
    showError('请粘贴令牌')
    return
  }
  if (token.length !== 64) {
    showError(`令牌应是 64 个字符，当前 ${token.length} 个——可能没复制完整`)
    return
  }
  await chrome.storage.local.set({ token, port })
  await init()
})

$('repair').addEventListener('click', () => {
  $('token').value = ''
  showPair('重新粘贴令牌。可在 KPVault「设置 → 浏览器填充」里点「复制」。', true)
})

$('cancelPair').addEventListener('click', () => void init())

$('sync').addEventListener('click', () => void doSync(true))

$('autoLaunch').addEventListener('change', (e) => {
  // 只落 storage，background 每次 ensureBridge 现读，无需通知
  void chrome.storage.local.set({ autoLaunch: Boolean(e.target.checked) })
})

/**
 * 手动启动应用（v0.3.5）：启动成功后立刻同步一次 —— 刚起来必然锁定，
 * `doSync(true)` 会直接把解锁视图顶上来，输完密码列表就有了，不用再点「刷新列表」。
 */
$('launch').addEventListener('click', async () => {
  const btn = $('launch')
  btn.disabled = true
  const b = await bringUp('', { manual: true })
  btn.disabled = false
  if (!b.ok) return
  setStatus('KPVault 已启动', 'ok')
  if (!b.locked) await doSync(true)
})

/**
 * 兜底的手动保存入口。
 *
 * 自动提示依赖"页面出现了登录成功的迹象"（submit / 密码框消失 / URL 变化），
 * 总有站点两头不沾（比如登录后原地重渲染、密码框还在）。这条路径让用户随时能自己存。
 */
$('savePage').addEventListener('click', async () => {
  showError('')
  const tab = await chrome.tabs
    .query({ active: true, currentWindow: true })
    .then((list) => list[0])
    .catch(() => null)
  if (!tab?.id) {
    showError('没有取到当前标签页')
    return
  }

  let got = null
  try {
    got = await chrome.tabs.sendMessage(tab.id, { scope: 'kpvault-page', action: 'collect' })
  } catch {
    showError('页面脚本没连上：刷新这个页面后重试')
    return
  }
  if (!got?.ok) {
    showError(got?.message || '读不到表单内容')
    return
  }
  if (!got.password) {
    showError('密码框是空的：先在页面里输入密码再点这里')
    return
  }

  const url = got.url || tab.url
  const payload = {
    url,
    username: got.username,
    password: got.password,
    // 条目名用页面标题（v1.31），没有就交给主进程回退到域名
    title: got.title || tab.title || '',
    path: '',
  }

  /**
   * 先核对"这个站点有没有这个账号"：有就覆盖那一条，没有才新建。
   * 不核对的话，同一账号再存一次会走 add —— 同名路径 add 必然失败
   * （同站点第二个账号也一样，所以主进程侧另有重名加后缀的兜底）。
   */
  const chk = await rpc('saveCheck', { url, username: got.username, password: got.password })
  if (chk?.ok && chk.exists) {
    if (chk.samePassword === true) {
      setStatus('这个账号的密码和库里一致，无需保存', 'ok')
      return
    }
    payload.path = chk.path || ''
  }

  await savePageData(payload)
})

/**
 * 保存一份登录。锁定时不报"先解锁再点一次"，而是切到解锁视图并记住这份数据，
 * 解锁成功后 `handleUnlock` 会自动把保存做完。
 */
async function savePageData(payload, opts = {}) {
  showError('')
  const r = await rpc('save', payload)

  if (r?.ok) {
    setStatus(`已保存：${r.path}`, 'ok')
    await doSync(true, { autoUnlockView: false })
    return
  }

  if (r?.code === 'LOCKED') {
    pendingSavePage = payload
    showUnlockView(true, { hint: '解锁后自动保存此页登录', allowCancel: Boolean(store.cache) })
    return
  }

  if (r?.code === 'OFFLINE') {
    if (opts.retried) {
      showError(r.message || '连不上本机应用')
      return
    }
    // 用户已经点了保存，值得等应用起来
    pendingSavePage = payload
    const b = await bringUp('解锁后自动保存此页登录')
    if (!b.ok) {
      pendingSavePage = null
      return
    }
    if (b.locked) return
    pendingSavePage = null
    return savePageData(payload, { retried: true })
  }

  showError(r?.message || '保存失败')
}

$('search').addEventListener('input', (e) => {
  view.query = e.target.value
  render()
})

for (const btn of document.querySelectorAll('.tabs button')) {
  btn.addEventListener('click', () => {
    view.tab = btn.dataset.tab
    render()
  })
}

void init()
