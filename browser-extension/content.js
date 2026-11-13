/**
 * 页面侧：填充 + 输入框右侧浮层 + 登录后保存提示。
 *
 * 三条硬约束：
 *   1. **这里永远不持有全量索引**：浮层只向 background 要"当前域名匹配的那几条"；
 *   2. **这里永远不持有密码**：点条目才向 background 要 reveal，用完即弃
 *      （v1.22 起应用侧默认不再弹确认框，见设置「填充前在应用内确认」）；
 *   3. 所有 UI 都在 `closed` shadow DOM 里：页面脚本拿不到 shadowRoot，只能靠
 *      MutationObserver 看到"多了一个节点"（这点无法避免，LastPass 同样如此）。
 */

;(() => {
  'use strict'

  if (window.__kpvaultInjected) return
  window.__kpvaultInjected = true

  /* ---------------- 表单工具 ---------------- */

  function visible(el) {
    return Boolean(el && el.offsetParent !== null && !el.disabled && !el.readOnly)
  }

  function passwordFields() {
    return Array.from(document.querySelectorAll('input[type="password"]')).filter(visible)
  }

  function isTextish(el) {
    return /^(text|email|tel)$/i.test(el.type || 'text')
  }

  /** DOM 顺序上 a 是否在 b 之前 */
  function before(a, b) {
    return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
  }

  /**
   * 找与密码框配对的用户名框。
   *
   * 有 form 时就是 form 内第一个文本框；**没有 form 时必须往上找容器**，
   * 否则会退化成"document 里第一个文本框"——那通常是页面顶部的搜索框，
   * 结果用户名填到搜索框里（也给搜索框挂上了填充图标）。
   */
  function usernameFieldFor(pw) {
    if (pw.form) {
      const picks = Array.from(pw.form.querySelectorAll('input')).filter(
        (el) => isTextish(el) && visible(el),
      )
      return picks[0] || null
    }

    // 无 form：先看最近几层祖先容器里有没有文本框
    let node = pw.parentElement
    for (let i = 0; i < 4 && node; i += 1, node = node.parentElement) {
      const picks = Array.from(node.querySelectorAll('input')).filter(
        (el) => isTextish(el) && visible(el),
      )
      if (picks.length > 0) return picks[0]
    }

    // 再退一步：取 DOM 顺序上紧挨在密码框之前的那个文本框
    const all = Array.from(document.querySelectorAll('input')).filter(
      (el) => isTextish(el) && visible(el),
    )
    const preceding = all.filter((el) => before(el, pw))
    return preceding[preceding.length - 1] || null
  }

  /** 反过来：用户名框配对的密码框（浮层可以从用户名框触发） */
  function passwordFieldFor(user) {
    if (user.form) {
      const pw = user.form.querySelector('input[type="password"]')
      if (pw && visible(pw)) return pw
    }
    const all = passwordFields()
    const following = all.filter((pw) => before(user, pw))
    return following[0] || all[0] || null
  }

  /**
   * "和某个密码框配对的文本框"集合，500ms 缓存。
   * 每次 focus 一个文本框都扫全站 password 太浪费，而 focus 时 DOM 基本已稳定。
   */
  let usernameSetAt = 0
  let usernameSet = new Set()

  /**
   * 分步登录（先填邮箱、密码框后出现）时页面上还没有 password 框，
   * 配对集合里找不到它。`autocomplete="username" / "email"` 是站点主动声明的语义，
   * 误报极低，用它兜住这一类。
   */
  function hasUsernameAutocomplete(el) {
    const ac = (el.getAttribute('autocomplete') || '').trim().toLowerCase()
    return ac === 'username' || ac === 'email'
  }

  function isUsernameField(el) {
    if (!el || el.tagName !== 'INPUT' || !isTextish(el) || !visible(el)) return false
    if (Date.now() - usernameSetAt > 500) {
      const set = new Set()
      for (const pw of passwordFields()) {
        const u = usernameFieldFor(pw)
        if (u) set.add(u)
      }
      usernameSet = set
      usernameSetAt = Date.now()
    }
    return usernameSet.has(el) || hasUsernameAutocomplete(el)
  }

  function setValue(el, value) {
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
    if (desc?.set) desc.set.call(el, value)
    else el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  /**
   * 把一对账号密码填进页面。
   * `anchor` 可以是密码框，也可以是用户名框 —— 另一个用配对关系反查出来，
   * 这样从哪个框点的图标都能整组填上。
   */
  function fillInto(anchor, { username, password }) {
    if (!anchor || !visible(anchor)) {
      return { ok: false, message: '输入框不可用，刷新页面再试' }
    }

    const isPw = String(anchor.type).toLowerCase() === 'password'
    const pw = isPw ? anchor : passwordFieldFor(anchor)
    const user = isPw ? usernameFieldFor(anchor) : anchor

    if (!pw && !user) return { ok: false, message: '没找到可填的输入框' }

    if (username && user) {
      setValue(user, username)
      user.dispatchEvent(new Event('blur', { bubbles: true }))
    }
    if (password && pw) {
      setValue(pw, password)
      pw.dispatchEvent(new Event('blur', { bubbles: true }))
    }
    ;(pw || user).focus()
    return { ok: true, filled: Boolean(password && pw), username: Boolean(user) }
  }

  function fill({ username, password }) {
    const pws = passwordFields()
    if (pws.length === 0) return { ok: false, message: '当前页面没有找到密码输入框' }
    return fillInto(pws[0], { username, password })
  }

  function collect() {
    const pws = passwordFields()
    if (pws.length === 0) return { ok: false, message: '当前页面没有密码框' }
    const pw = pws[0]
    const user = usernameFieldFor(pw)
    return { ok: true, url: location.href, username: user ? user.value : '', password: pw.value }
  }

  /* ---------------- 与 background 通信 ---------------- */

  /** 扩展被重新加载后旧 content script 的 runtime 会失效 —— 一律降级为 null，不抛到页面 */
  function bg(type, payload) {
    try {
      const p = chrome.runtime.sendMessage({ scope: 'kpvault', type, payload })
      return p && typeof p.catch === 'function' ? p.catch(() => null) : Promise.resolve(null)
    } catch {
      return Promise.resolve(null)
    }
  }

  /* ---------------- 浮层 ---------------- */

  const FONT = 'font: 13px/1.5 system-ui, -apple-system, "Microsoft YaHei", sans-serif;'

  const ICON_SVG =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v6c0 4.4-3 7.4-7 9-4-1.6-7-4.6-7-9V6l7-3z"/></svg>'

  const OVERLAY_CSS = `
.wrap { ${FONT} color: #e6e8ee; }
.kp-icon { position: absolute; width: 18px; height: 18px; padding: 2px; display: flex; align-items: center;
  justify-content: center; box-sizing: border-box; background: #1a1d25; color: #9bb4ff;
  border: 1px solid #2a2f3a; border-radius: 5px; cursor: pointer; }
.kp-icon:hover { border-color: #4f8cff; color: #cfe0ff; }
.kp-panel { position: absolute; width: 260px; max-height: 264px; overflow-y: auto; box-sizing: border-box;
  background: #111318; border: 1px solid #2a2f3a; border-radius: 8px; padding: 6px; }
.kp-head { font-size: 11px; color: #6f7789; padding: 2px 4px 6px; }
.kp-foot { font-size: 11px; color: #6f7789; padding: 6px 4px 2px; border-top: 1px solid #23262f; margin-top: 4px; }
.kp-item { display: block; width: 100%; text-align: left; background: none; border: none; color: inherit;
  font: inherit; padding: 6px; border-radius: 6px; cursor: pointer; }
.kp-item:hover { background: #1a1d25; }
.kp-item .n { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kp-item .s { display: block; font-size: 11px; color: #8b93a7; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.kp-msg { padding: 8px 6px; color: #8b93a7; font-size: 12px; }
.hidden { display: none; }
`

  let overlay = null

  function ensureOverlay() {
    if (overlay) return overlay

    const host = document.createElement('div')
    host.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;'
    const shadow = host.attachShadow({ mode: 'closed' })

    const style = document.createElement('style')
    style.textContent = OVERLAY_CSS

    const wrap = document.createElement('div')
    wrap.className = 'wrap'
    wrap.style.pointerEvents = 'auto'

    const icon = document.createElement('button')
    icon.className = 'kp-icon hidden'
    icon.type = 'button'
    icon.title = 'KPVault：填入账号密码'
    icon.innerHTML = ICON_SVG

    const panel = document.createElement('div')
    panel.className = 'kp-panel hidden'
    const head = document.createElement('div')
    head.className = 'kp-head'
    head.textContent = '选择要填入的账号'
    const list = document.createElement('div')
    list.className = 'kp-list'
    const foot = document.createElement('div')
    foot.className = 'kp-foot'
    foot.textContent = '点条目直接填入当前密码框'
    panel.append(head, list, foot)

    wrap.append(icon, panel)
    shadow.append(style, wrap)
    document.documentElement.appendChild(host)

    overlay = { host, wrap, icon, panel, list, anchor: null, open: false }

    icon.addEventListener('mousedown', (e) => {
      // 用 mousedown 抢在输入框 blur 之前，否则密码框失焦后列表还没出来
      e.preventDefault()
      e.stopPropagation()
      void togglePanel()
    })

    return overlay
  }

  /** host 钉在视口左上角且尺寸为 0，所以子元素的绝对定位坐标就等于视口坐标 */
  function placeOverlay() {
    if (!overlay || !overlay.anchor) return
    const r = overlay.anchor.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) {
      hideOverlay()
      return
    }
    overlay.icon.style.left = `${Math.round(r.right - 24)}px`
    overlay.icon.style.top = `${Math.round(r.top + (r.height - 18) / 2)}px`

    const width = 260
    const left = Math.min(Math.max(8, r.right - width), Math.max(8, window.innerWidth - width - 8))
    overlay.panel.style.left = `${Math.round(left)}px`
    overlay.panel.style.top = `${Math.round(r.bottom + 6)}px`
  }

  /** anchor 可以是密码框，也可以是用户名框 */
  function showIconFor(anchor) {
    const o = ensureOverlay()
    o.anchor = anchor
    o.icon.classList.remove('hidden')
    placeOverlay()
  }

  function hideOverlay() {
    if (!overlay) return
    overlay.open = false
    overlay.anchor = null
    overlay.icon.classList.add('hidden')
    overlay.panel.classList.add('hidden')
  }

  function closePanel() {
    if (!overlay) return
    overlay.open = false
    overlay.panel.classList.add('hidden')
  }

  function setPanelMessage(text) {
    overlay.list.textContent = ''
    const p = document.createElement('div')
    p.className = 'kp-msg'
    p.textContent = text
    overlay.list.appendChild(p)
  }

  function itemRow(entry) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'kp-item'
    const n = document.createElement('span')
    n.className = 'n'
    n.textContent = entry.t || '(无标题)'
    const s = document.createElement('span')
    s.className = 's'
    s.textContent = [entry.u, entry.h].filter(Boolean).join(' · ') || '(无用户名)'
    btn.append(n, s)
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      void fillFromOverlay(entry)
    })
    return btn
  }

  async function togglePanel() {
    const o = ensureOverlay()
    if (o.open) {
      closePanel()
      return
    }
    o.open = true
    o.panel.classList.remove('hidden')
    placeOverlay()
    setPanelMessage('正在读取本地缓存…')

    const r = await bg('matches', { url: location.href })
    if (!o.open) return

    // 锁定 / 无缓存都只给一句话，绝不回退到"从本地缓存凑合显示"
    if (r && r.code === 'LOCKED') {
      setPanelMessage('KPVault 已锁定：点扩展图标解锁后再试')
      return
    }
    if (r && r.code === 'NO_CACHE') {
      setPanelMessage('还没有缓存：打开 KPVault 扩展点一次「刷新缓存」')
      return
    }

    const items = (r && r.items) || []
    if (items.length === 0) {
      setPanelMessage(
        r && r.total > 0 && r.withHost === 0
          ? '库里的条目都没有填「网址」，无法按域名匹配'
          : '这个站点没有匹配的条目',
      )
      return
    }

    o.list.textContent = ''
    for (const it of items) o.list.appendChild(itemRow(it))
  }

  async function fillFromOverlay(entry) {
    // 先抓住锚点：await 期间用户可能点别处触发 hideOverlay 把它清空
    const anchor = overlay && overlay.anchor
    if (!anchor) {
      setPanelMessage('输入框已失去焦点，请重新点一下输入框')
      return
    }

    setPanelMessage('正在取密码…')
    const r = await bg('reveal', { path: entry.p, url: location.href })

    if (r && r.code === 'LOCKED') {
      // 锁定：收起浮层，交给扩展弹一个独立的解锁窗口。
      // 解锁成功后由那个窗口直接调 reveal + 发 fill 消息，这里不用等。
      closePanel()
      hideOverlay()
      await bg('openUnlock', { path: entry.p, title: entry.t })
      return
    }

    if (!r || !r.ok) {
      setPanelMessage((r && r.message) || '获取密码失败')
      return
    }

    const res = fillInto(anchor, { username: r.username || entry.u, password: r.password })
    if (!res.ok) {
      setPanelMessage(res.message || '填充失败')
      return
    }
    closePanel()
    hideOverlay()
  }

  /* ---------------- 保存气泡 ---------------- */

  const BUBBLE_CSS = `
.wrap { ${FONT} color: #e6e8ee; }
.card { position: absolute; width: 268px; box-sizing: border-box; background: #111318;
  border: 1px solid #2a2f3a; border-radius: 8px; padding: 10px; }
.t { font-size: 13px; margin-bottom: 2px; }
.s { font-size: 11px; color: #8b93a7; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row { display: flex; gap: 6px; margin-top: 8px; }
button { font: inherit; font-size: 12px; color: inherit; background: #1a1d25; border: 1px solid #2a2f3a;
  border-radius: 6px; padding: 4px 10px; cursor: pointer; }
button:hover { border-color: #4f8cff; }
button.primary { background: #1d2a45; border-color: #4f8cff; }
.msg { font-size: 11px; color: #8b93a7; margin-top: 6px; }
.hidden { display: none; }
`

  let bubble = null
  let bubbleTimer = null
  /** 同一 host + username 5 分钟内只提示一次 */
  const asked = new Map()

  function bubbleHost() {
    if (bubble) return bubble
    const host = document.createElement('div')
    host.style.cssText =
      'position:fixed;right:16px;bottom:16px;z-index:2147483647;pointer-events:none;'
    const shadow = host.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = BUBBLE_CSS
    const wrap = document.createElement('div')
    wrap.className = 'wrap'
    wrap.style.pointerEvents = 'auto'
    const card = document.createElement('div')
    card.className = 'card hidden'
    wrap.append(card)
    shadow.append(style, wrap)
    document.documentElement.appendChild(host)
    bubble = { host, card }
    return bubble
  }

  function closeBubble() {
    if (bubbleTimer) {
      clearTimeout(bubbleTimer)
      bubbleTimer = null
    }
    if (bubble) bubble.card.classList.add('hidden')
  }

  function hostOf(url) {
    try {
      return new URL(url).host
    } catch {
      return url
    }
  }

  function askKey(url, username) {
    return `${hostOf(url)}|${username}`
  }

  function showSaveBubble({ update, username, password, url }) {
    const b = bubbleHost()
    const card = b.card
    card.textContent = ''

    const t = document.createElement('div')
    t.className = 't'
    t.textContent = update ? '用新密码覆盖 KPVault 里的这个账号？' : '把这个账号保存到 KPVault？'

    const s = document.createElement('div')
    s.className = 's'
    s.textContent = [username || '(无用户名)', hostOf(url)].filter(Boolean).join(' · ')

    const row = document.createElement('div')
    row.className = 'row'
    const save = document.createElement('button')
    save.className = 'primary'
    save.type = 'button'
    save.textContent = update ? '覆盖' : '保存'
    const ignore = document.createElement('button')
    ignore.type = 'button'
    ignore.textContent = '忽略'

    const msg = document.createElement('div')
    msg.className = 'msg'

    save.addEventListener('click', async () => {
      save.disabled = true
      save.textContent = '保存中…'
      const r = await bg('save', { url, username, password })
      if (r && r.ok) {
        msg.textContent = `已保存：${r.path}`
        if (bubbleTimer) clearTimeout(bubbleTimer)
        bubbleTimer = setTimeout(closeBubble, 2200)
      } else {
        save.disabled = false
        save.textContent = update ? '覆盖' : '保存'
        msg.textContent = (r && r.message) || '保存失败'
      }
    })

    ignore.addEventListener('click', () => {
      asked.set(askKey(url, username), Date.now())
      closeBubble()
    })

    row.append(save, ignore)
    card.append(t, s, row, msg)
    card.classList.remove('hidden')
  }

  /** 提交时先问一句"这个站点有没有这个用户名"，再决定气泡文案是"保存"还是"覆盖" */
  async function offerSave(data, duringSubmit) {
    const key = askKey(data.url, data.username)
    const last = asked.get(key)
    if (last && Date.now() - last < 5 * 60 * 1000) return

    const r = await bg('saveCheck', { url: data.url, username: data.username })
    if (!r || !r.ok) return // 锁定 / 未配对：不打扰，用户可在 popup 里手动保存

    if (duringSubmit) {
      // 登录后往往立刻跳走：把这一份交给 background 暂存（session 存储、内存、60s、单条），
      // 新页面加载时再接手上；不跳转（SPA）的话气泡就在本页显示
      void bg('rememberPending', data)
      try {
        // 同源跳转的快速路径：新页面只有看到这个标记才会去问 background，
        // 避免每个页面加载都白唤醒一次 service worker
        sessionStorage.setItem('kpv_pending', '1')
      } catch {
        /* 隐私模式下 sessionStorage 可能不可用 */
      }
    }
    showSaveBubble({ update: Boolean(r.exists), ...data })
    asked.set(key, Date.now())
  }

  function onFormSubmit(event) {
    const form = event.target
    if (!form || form.tagName !== 'FORM') return
    const pw = form.querySelector('input[type="password"]')
    if (!visible(pw) || !pw.value) return
    const user = usernameFieldFor(pw)
    void offerSave(
      { url: location.href, username: user ? user.value : '', password: pw.value },
      true,
    )
  }

  /* ---------------- 事件绑定 ---------------- */

  document.addEventListener(
    'focusin',
    (e) => {
      const t = e.target
      if (!t || t.tagName !== 'INPUT') {
        if (overlay && !overlay.open) overlay.icon.classList.add('hidden')
        return
      }

      const isPassword = String(t.type).toLowerCase() === 'password'
      // 用户名框也挂同一个图标（v1.26）。只认"与某个密码框配对"的文本框，
      // 否则页面顶部的搜索框、评论框都会长出图标。
      if (isPassword || isUsernameField(t)) {
        showIconFor(t)
        return
      }

      // 焦点移到无关输入框：收起图标；面板开着时不收（还要用鼠标去点）
      if (overlay && !overlay.open) overlay.icon.classList.add('hidden')
    },
    true,
  )

  document.addEventListener(
    'mousedown',
    (e) => {
      if (!overlay || !overlay.open) return
      const path = typeof e.composedPath === 'function' ? e.composedPath() : []
      // closed shadow 会隐藏内部节点，但 host 本身一定在路径里
      if (path.includes(overlay.host)) return
      closePanel()
    },
    true,
  )

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') closePanel()
    },
    true,
  )

  window.addEventListener('scroll', () => placeOverlay(), true)
  window.addEventListener('resize', () => placeOverlay())
  document.addEventListener('submit', onFormSubmit, true)

  /* ---------------- 消息（popup 发来的填充指令） ---------------- */

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.scope !== 'kpvault-page') return false
    if (msg.action === 'fill') {
      const res = fill(msg.payload ?? {})
      // 可能是"解锁窗口"发来的一次延迟填充，顺手把浮层收掉
      if (res.ok) {
        closePanel()
        hideOverlay()
      }
      sendResponse(res)
      return false
    }
    if (msg.action === 'collect') {
      sendResponse(collect())
      return false
    }
    if (msg.action === 'probe') {
      sendResponse({ ok: true, hasPassword: passwordFields().length > 0, url: location.href })
      return false
    }
    return false
  })

  /* ---------------- 启动：接手上一次提交留下的待保存数据 ---------------- */

  void (async () => {
    // 只有"刚才确实提交过登录表单"的页面才去问 —— 否则每个页面加载都白唤醒一次 SW
    let flagged = false
    try {
      flagged = sessionStorage.getItem('kpv_pending') === '1'
      sessionStorage.removeItem('kpv_pending')
    } catch {
      flagged = false
    }
    if (!flagged) return

    const r = await bg('takePending')
    if (!r || !r.pending) return
    let same = false
    try {
      same = new URL(r.pending.url).host === location.host
    } catch {
      same = false
    }
    if (!same) return

    // 再核对一次"新账号还是更新"，避免文案说反
    const chk = await bg('saveCheck', { url: r.pending.url, username: r.pending.username })
    if (chk && chk.ok) {
      showSaveBubble({
        update: Boolean(chk.exists),
        username: r.pending.username,
        password: r.pending.password,
        url: r.pending.url,
      })
    }
  })()
})()
