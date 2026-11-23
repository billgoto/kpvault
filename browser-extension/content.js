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

  /**
   * 右键菜单要填的那个框。
   *
   * `OnClickData` 里没有元素引用也没有坐标，只能靠焦点推断：右键 editable 元素时 Chrome
   * 一般会把焦点给它，所以先看 `document.activeElement`（可能落在 shadow DOM 深处，逐层往下钻），
   * 再退到"最近一次聚焦过的可编辑元素"。
   *
   * **不再兜底到"页面第一个密码框"**：用户的预期是"填到我右键的那个框"，
   * 找不到目标就明确提示，别猜一个框填进去。
   */
  let lastEditable = null

  const NON_TEXT_INPUT = /^(hidden|checkbox|radio|submit|button|reset|file|image|range|color|date|time|month|week|datetime-local)$/

  /**
   * "这个框现在能填吗"。刻意不用 `visible()`：它靠 `offsetParent !== null` 判断，
   * 而 `position: fixed` 的输入框 offsetParent 就是 null，会被误判成"不可见"——
   * 右键目标恰恰可能是浮层里的输入框。这里用"有没有布局盒子"来判断。
   */
  function usableTarget(el) {
    if (!el || !el.isConnected || el.disabled || el.readOnly) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 || r.height > 0
  }

  function isEditableEl(el) {
    if (!el || el.nodeType !== 1) return false
    const tag = el.tagName
    if (tag === 'TEXTAREA') return true
    if (tag === 'INPUT') return !NON_TEXT_INPUT.test(String(el.type || 'text').toLowerCase())
    return el.isContentEditable === true
  }

  /** activeElement 可能被 shadow DOM 包着，逐层往里钻到底 */
  function deepActiveElement() {
    let el = document.activeElement
    let guard = 0
    while (el && el.shadowRoot && el.shadowRoot.activeElement && guard < 10) {
      el = el.shadowRoot.activeElement
      guard += 1
    }
    return el
  }

  function editableTarget() {
    const ae = deepActiveElement()
    if (isEditableEl(ae) && usableTarget(ae)) return ae
    if (lastEditable && lastEditable.isConnected && isEditableEl(lastEditable) && usableTarget(lastEditable)) {
      return lastEditable
    }
    return null
  }

  document.addEventListener(
    'focusin',
    (e) => {
      if (isEditableEl(e.target)) lastEditable = e.target
    },
    true,
  )

  /** 解锁窗口解锁后发来 fill 时，要填回右键时那个框，以及只填哪个字段 */
  let pendingFill = null

  /**
   * 只往**这一个**框写值：不配对、不猜。
   *
   * 与 `fillInto()` 的区别是刻意的：`fillInto()` 会按配对关系把另一半填到别的框里
   * （浮层/弹窗点条目时要的就是整组），而右键菜单的语义是"填我点的这个框"。
   */
  function fillSingle(el, value) {
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      setValue(el, value)
    } else {
      // contenteditable：没有 value，聚焦后插入文本（execCommand 虽已废弃，但仍是唯一稳的跨站方案）
      el.focus()
      const sel = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(el)
      sel.removeAllRanges()
      sel.addRange(range)
      let inserted = false
      try {
        inserted = document.execCommand('insertText', false, value)
      } catch {
        inserted = false
      }
      if (!inserted) {
        el.textContent = value
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }
    el.dispatchEvent(new Event('blur', { bubbles: true }))
    el.focus()
    return { ok: true }
  }

  function setValue(el, value) {
    // textarea 与 input 是两个不同的原型：用错会抛 Illegal invocation
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const desc = Object.getOwnPropertyDescriptor(proto, 'value')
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
    if (!usableTarget(anchor)) {
      return { ok: false, message: KP_T('cnt.inputUnavailable') }
    }

    const isPw = String(anchor.type).toLowerCase() === 'password'
    const pw = isPw ? anchor : passwordFieldFor(anchor)
    const user = isPw ? usernameFieldFor(anchor) : anchor

    if (!pw && !user) return { ok: false, message: KP_T('cnt.noField') }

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
    if (pws.length === 0) return { ok: false, message: KP_T('cnt.noPasswordField') }
    return fillInto(pws[0], { username, password })
  }

  /** 页面标题当条目标题（v1.31）；空则交给主进程回退到域名 */
  function siteTitle() {
    return String(document.title || '').trim()
  }

  function collect() {
    const pws = passwordFields()
    if (pws.length === 0) return { ok: false, message: KP_T('cnt.noPasswordBox') }
    const pw = pws[0]
    const user = usernameFieldFor(pw)
    return {
      ok: true,
      url: location.href,
      username: user ? user.value : '',
      password: pw.value,
      title: siteTitle(),
    }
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

  /**
   * 页面内轻提示。用于"右键菜单 → 要拉起应用"这种**没有浮层可显示进度**的场景：
   * 拉起要等十几秒，中间没有任何反馈会让人以为按钮没反应。
   */
  function notify(text, isErr = false) {
    void bg('toast', { text, err: Boolean(isErr) })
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
    icon.title = KP_T('cnt.iconTitle')
    icon.innerHTML = ICON_SVG

    const panel = document.createElement('div')
    panel.className = 'kp-panel hidden'
    const head = document.createElement('div')
    head.className = 'kp-head'
    head.textContent = KP_T('cnt.pickEntry')
    const list = document.createElement('div')
    list.className = 'kp-list'
    const foot = document.createElement('div')
    foot.className = 'kp-foot'
    foot.textContent = KP_T('cnt.pickEntryHint')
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

    // 输入框靠近视口底部时把面板翻到上方，否则会被裁掉一半
    const panelH = overlay.panel.offsetHeight || 264
    const below = r.bottom + 6
    overlay.panel.style.top = `${
      below + panelH > window.innerHeight - 8 ? Math.max(8, r.top - 6 - panelH) : below
    }px`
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
    n.textContent = entry.t || KP_T('pop.untitled')
    const s = document.createElement('span')
    s.className = 's'
    s.textContent = [entry.u, entry.h].filter(Boolean).join(' · ') || KP_T('pop.noUsername')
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
    setPanelMessage(KP_T('cnt.readingCache'))

    const r = await bg('matches', { url: location.href })
    if (!o.open) return

    // 锁定 / 无缓存都只给一句话，绝不回退到"从本地缓存凑合显示"
    if (r && r.code === 'LOCKED') {
      setPanelMessage(KP_T('cnt.locked'))
      return
    }
    if (r && r.code === 'NO_CACHE') {
      setPanelMessage(KP_T('cnt.noCache'))
      return
    }

    const items = (r && r.items) || []
    if (items.length === 0) {
      setPanelMessage(
        r && r.total > 0 && r.withHost === 0
          ? KP_T('cnt.noUrl')
          : KP_T('cnt.siteNoMatch'),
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
      setPanelMessage(KP_T('cnt.anchorLost'))
      return
    }

    setPanelMessage(KP_T('cnt.gettingPassword'))
    let r = await bg('reveal', { path: entry.p, url: location.href })

    /**
     * 应用没启动（v0.3.5）：直接拉起，再把这一次填充做完。
     * 原来这里只显示一句"连不上本机应用"，用户得自己去点扩展图标找启动按钮、再回来重点条目。
     */
    if (r && r.code === 'OFFLINE') {
      setPanelMessage(KP_T('cnt.starting'))
      const b = await bg('ensureBridge')
      if (!b || !b.ok) {
        setPanelMessage((b && b.message) || KP_T('cnt.startFailed'))
        return
      }
      // 拉起要十几秒，期间页面可能重渲染：原输入框一旦脱离文档就不能再往里写
      if (!anchor.isConnected) {
        setPanelMessage(KP_T('cnt.startedAnchorLost'))
        return
      }
      if (b.locked) {
        /**
         * 解锁由应用自己的窗口承接（v0.3.5 方案 B）：应用窗口已经在最前面、密码框自动聚焦，
         * 扩展这边只等结果，不再另开解锁小窗 —— 两处都要密码只会互相打架。
         */
        setPanelMessage(KP_T('cnt.startedUnlock'))
        const w = await bg('waitUnlock')
        if (!w || !w.ok) {
          setPanelMessage((w && w.message) || KP_T('cnt.unlockTimeout'))
          return
        }
        if (!anchor.isConnected) {
          setPanelMessage(KP_T('cnt.unlockedAnchorLost'))
          return
        }
      }
      setPanelMessage(KP_T('cnt.gettingPassword'))
      r = await bg('reveal', { path: entry.p, url: location.href })
    }

    if (r && r.code === 'LOCKED') {
      // 锁定：收起浮层，交给扩展弹一个独立的解锁窗口。
      // 解锁成功后由那个窗口直接调 reveal + 发 fill 消息，这里不用等。
      closePanel()
      hideOverlay()
      await bg('openUnlock', { path: entry.p, title: entry.t })
      return
    }

    if (!r || !r.ok) {
      setPanelMessage((r && r.message) || KP_T('cnt.getPasswordFailed'))
      return
    }

    const res = fillInto(anchor, { username: r.username || entry.u, password: r.password })
    if (!res.ok) {
      setPanelMessage(res.message || KP_T('cnt.fillFailed'))
      return
    }
    closePanel()
    hideOverlay()
  }

  /* ---------------- 保存气泡 ---------------- */

  const BUBBLE_CSS = `
.wrap { ${FONT} color: #e6e8ee; }
.card { position: fixed; right: 16px; bottom: 16px; width: 268px; box-sizing: border-box;
  background: #111318; border: 1px solid #2a2f3a; border-radius: 8px; padding: 10px; }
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
  /**
   * 因未解锁而没存成的那一份，等独立解锁窗口来取（`takeSaveIntent`）。
   * 只放在内存里 —— 不写 storage、不进 URL。
   */
  let pendingSaveIntent = null

  function bubbleHost() {
    if (bubble) return bubble
    const host = document.createElement('div')
    // 尺寸 0、钉在视口左上角；卡片本身用 position:fixed 定位到右下角。
    // （原先 host 用 right/bottom 定位 + 卡片 absolute，卡片会被排到视口外，等于气泡永远看不见）
    host.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;'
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

  function showSaveBubble({ update, username, password, url, title, path }) {
    const b = bubbleHost()
    const card = b.card
    card.textContent = ''

    // 覆盖时要告诉桥"改哪一条"。没有这个路径，`save` 只会 add ——
    // 同一个站点存第二个账号时标题相同、add 直接失败（表现为「本地处理失败」）。
    const target = update ? String(path || '') : ''

    const t = document.createElement('div')
    t.className = 't'
    t.textContent = update ? KP_T('cnt.saveTitleUpdate') : KP_T('cnt.saveTitle')

    const s = document.createElement('div')
    s.className = 's'
    // 副标题显示"用户名 · 域名"；标题（会写进条目名）单独一行，让用户点之前就知道会存成什么
    s.textContent = [username || KP_T('pop.noUsername'), hostOf(url)].filter(Boolean).join(' · ')

    const name = document.createElement('div')
    name.className = 's'
    const saveTitle = String(title || '').trim()
    name.textContent = saveTitle && !update ? KP_T('cnt.titlePrefix', { title: saveTitle }) : ''

    const row = document.createElement('div')
    row.className = 'row'
    const save = document.createElement('button')
    save.className = 'primary'
    save.type = 'button'
    save.textContent = update ? KP_T('cnt.overwrite') : KP_T('cnt.save')
    const ignore = document.createElement('button')
    ignore.type = 'button'
    ignore.textContent = KP_T('cnt.ignore')

    const msg = document.createElement('div')
    msg.className = 'msg'

    save.addEventListener('click', async () => {
      save.disabled = true
      save.textContent = KP_T('cnt.saving')
      const payload = { url, username, password, title: saveTitle, path: target }

      const resetLabel = () => {
        save.disabled = false
        save.textContent = update ? KP_T('cnt.overwrite') : KP_T('cnt.save')
      }

      let r = await bg('save', payload)

      /**
       * 应用没启动（v0.3.5）：用户是**明确点了保存**，拉起后要把这次保存做完。
       * 与"登录后自动提示"不同 —— 那条路径 OFFLINE 时静默不打扰（见 offerSave），
       * 只有这里用户已经表达意图，才值得等十几秒。
       */
      if (r && r.code === 'OFFLINE') {
        msg.textContent = KP_T('cnt.starting')
        const b = await bg('ensureBridge')
        if (!b || !b.ok) {
          resetLabel()
          msg.textContent = (b && b.message) || KP_T('cnt.startFailed')
          return
        }
        if (b.locked) {
          // 应用窗口承接解锁（方案 B）：等解锁后重试保存，不占用 pendingSaveIntent 那条小窗链路
          msg.textContent = KP_T('cnt.unlockToSave')
          const w = await bg('waitUnlock')
          if (!w || !w.ok) {
            resetLabel()
            msg.textContent = (w && w.message) || KP_T('cnt.unlockTimeout')
            return
          }
        }
        r = await bg('save', payload)
      }

      if (r && r.ok) {
        msg.textContent = KP_T('cnt.saved', { path: r.path })
        if (bubbleTimer) clearTimeout(bubbleTimer)
        bubbleTimer = setTimeout(closeBubble, 2200)
        return
      }
      resetLabel()
      if (r && r.code === 'LOCKED') {
        // 不再要求"先去应用里解锁、回来再点一次"：记住这份数据，弹独立解锁窗口，
        // 解锁成功后由窗口通过 takeSaveIntent 取走并直接完成保存。
        pendingSaveIntent = payload
        msg.textContent = KP_T('cnt.unlockWindowShown')
        await bg('openUnlock', { mode: 'save', title: saveTitle || hostOf(url) })
        return
      }
      msg.textContent = (r && r.message) || KP_T('cnt.saveFailed')
    })

    ignore.addEventListener('click', () => {
      asked.set(askKey(url, username), Date.now())
      closeBubble()
    })

    row.append(save, ignore)
    card.append(t, s, name, row, msg)
    card.classList.remove('hidden')
  }

  /** 解锁窗口替我们存好了：把气泡更新成"已保存"再自动收起 */
  function notifySaved(path) {
    if (!bubble || bubble.card.classList.contains('hidden')) return
    const msg = bubble.card.querySelector('.msg')
    if (msg) msg.textContent = KP_T('cnt.saved', { path: path })
    if (bubbleTimer) clearTimeout(bubbleTimer)
    bubbleTimer = setTimeout(closeBubble, 2400)
  }

  /**
   * 提交时先问一句"这个站点有没有这个账号、密码是不是已经一样了"，
   * 再决定：不打扰 / "保存" / "覆盖"。
   */
  async function offerSave(data, duringSubmit) {
    const key = askKey(data.url, data.username)
    const last = asked.get(key)
    if (last && Date.now() - last < 5 * 60 * 1000) return

    // 带上刚提交的密码：桥只在"同站点同用户名"命中时才解密比一次，其余情况零成本
    const r = await bg('saveCheck', { url: data.url, username: data.username, password: data.password })
    // 应用没开 / 未配对：弹了也存不进去，别打扰
    if (!r) return
    // 锁定是例外：仍然告诉用户"有这个账号可以保存"，点保存时再提示去解锁
    if (!r.ok && r.code !== 'LOCKED') return

    // 密码和库里已经一致 → 什么都不用做。还弹"要不要覆盖"会让用户以为要改写什么
    if (r.ok && r.exists && r.samePassword === true) {
      asked.set(key, Date.now())
      return
    }

    if (duringSubmit) {
      // 登录后往往立刻跳走：把这一份交给 background 暂存（session 存储、内存、60s、单条），
      // 新页面加载时再接手上；不跳转（SPA）的话气泡就在本页显示
      void bg('rememberPending', data)
    }
    showSaveBubble({ update: Boolean(r.exists), path: r.path || '', ...data })
    asked.set(key, Date.now())
  }

  function onFormSubmit(event) {
    const form = event.target
    if (!form || form.tagName !== 'FORM') return
    const pw = form.querySelector('input[type="password"]')
    const data = credentialsOf(pw)
    if (data) void offerSave(data, true)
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

  /**
   * 很多站点（React/Vue SPA）根本不发 submit —— 按钮 click + fetch。
   * 所以再加两条弱信号：密码框回车、点"登录/提交"字样的按钮。
   * 误报的代价只是多弹一次"要保存吗"，忽略即可；漏报则用户以为功能坏了。
   */
  function credentialsOf(pw) {
    if (!pw || !visible(pw) || !pw.value) return null
    const user = usernameFieldFor(pw)
    return {
      url: location.href,
      username: user ? user.value : '',
      password: pw.value,
      title: siteTitle(),
    }
  }

  /**
   * 纯 AJAX 登录（点按钮 → fetch/XHR POST）拿不到 submit，也未必看得出按钮文案，
   * 所以再加一路**结果观察**：点任何地方时先把当前凭据记在内存里（8 秒），
   * 然后盯着"密码框消失 / URL 变化"这两个登录成功的共同特征。
   * 这两个信号出现才弹气泡 —— 比"猜按钮文字"可靠得多。
   */
  let submitWatch = null

  function stopSubmitWatch() {
    if (!submitWatch) return
    clearInterval(submitWatch.tick)
    clearTimeout(submitWatch.expire)
    submitWatch = null
  }

  function watchForAjaxLogin() {
    const pw = passwordFields()[0]
    if (!pw || !pw.value) return

    const user = usernameFieldFor(pw)
    const cred = {
      url: location.href,
      username: user ? user.value : '',
      password: pw.value,
      title: siteTitle(),
    }
    const startHref = location.href

    stopSubmitWatch()
    const tick = setInterval(() => {
      // 密码框被移除/隐藏，或 SPA 换了 URL —— 都说明这次提交成功了
      const gone = !pw.isConnected || !visible(pw)
      const moved = location.href !== startHref
      if (!gone && !moved) return
      stopSubmitWatch()
      void offerSave(cred, true)
    }, 250)

    const expire = setTimeout(stopSubmitWatch, 8000)
    submitWatch = { tick, expire }
  }

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Enter' || e.isComposing) return
      const t = e.target
      if (!t || t.tagName !== 'INPUT' || String(t.type).toLowerCase() !== 'password') return
      watchForAjaxLogin()
      const data = credentialsOf(t)
      if (data) void offerSave(data, true)
    },
    true,
  )

  document.addEventListener(
    'click',
    () => {
      // 点击目标是什么都不重要（可能是 div、图标按钮、带空格的"登 录"）——
      // 只关心"点完之后密码框有没有消失 / URL 有没有变"。
      watchForAjaxLogin()
    },
    true,
  )

  /* ---------------- 右键菜单：填入账号密码 ---------------- */

  /**
   * 右键菜单「KPVault → 填入账号 / 填入密码」的落点。
   *
   * 语义就一条：**填到右键时那个框**。不找配对框、不判断"像不像登录框"、
   * 不兜底到页面第一个密码框 —— 用户点的是哪个框就填哪个，猜错了比填不进去更糟。
   *
   * 两个字段的差别只在数据来源：
   *   - 账号：直接用扩展缓存里的用户名，**不解密**，所以库锁定也能填；
   *   - 密码：必须 `reveal`（会解锁/确认），锁定时先存锚点再开解锁窗口。
   */
  async function fillAtEntry(entry, anchor, field) {
    if (!anchor || !anchor.isConnected) {
      return { ok: false, message: KP_T('cnt.noAnchor') }
    }
    if (!isEditableEl(anchor)) {
      return { ok: false, message: KP_T('cnt.notInput') }
    }
    if (!usableTarget(anchor)) {
      return { ok: false, message: KP_T('cnt.readonly') }
    }

    const done = (res) => {
      if (!res.ok) return { ok: false, message: res.message || KP_T('cnt.fillFailed') }
      closePanel()
      hideOverlay()
      closeFillPanel()
      return { ok: true }
    }

    // ---- 只填账号：用户名就在扩展缓存里，不解密 ----
    if (field === 'username') {
      const username = String(entry.u || '')
      if (!username) return { ok: false, message: KP_T('cnt.entryNoUsername') }
      return done(fillSingle(anchor, username))
    }

    // ---- 只填密码：必须 reveal ----
    let r = await bg('reveal', { path: entry.p, url: location.href })

    /**
     * 应用没启动（v0.3.5）：拉起后把这次填充做完。
     * 右键菜单没有浮层可显示进度，用页面内提示顶上（拉起要十几秒）。
     */
    if (r && r.code === 'OFFLINE') {
      notify(KP_T('cnt.starting'))
      const b = await bg('ensureBridge')
      if (!b || !b.ok) return { ok: false, message: (b && b.message) || KP_T('cnt.startFailed') }
      // 语义是"填到我右键的那个框"，锚点失效就不能退回到别的框去猜
      if (!anchor.isConnected) {
        return { ok: false, message: KP_T('cnt.anchorLostRightClick') }
      }
      if (b.locked) {
        // 应用窗口承接解锁（方案 B）：等它解锁，然后填回右键的那个框
        notify(KP_T('cnt.unlockRightClick'))
        const w = await bg('waitUnlock')
        if (!w || !w.ok) return { ok: false, message: (w && w.message) || KP_T('cnt.unlockTimeout') }
        if (!anchor.isConnected) {
          return { ok: false, message: KP_T('cnt.unlockedRightClick') }
        }
      }
      r = await bg('reveal', { path: entry.p, url: location.href })
    }

    if (r && r.code === 'LOCKED') {
      // 解锁窗口解锁后会发 fill；记住锚点与字段，别让它去填页面里别的框
      pendingFill = { anchor, field: 'password' }
      closePanel()
      hideOverlay()
      closeFillPanel()
      await bg('openUnlock', { path: entry.p, title: entry.t })
      return { ok: true }
    }
    if (!r || !r.ok) return { ok: false, message: (r && r.message) || KP_T('cnt.getPasswordFailed') }
    if (!r.password) return { ok: false, message: KP_T('cnt.entryNoPassword') }

    return done(fillSingle(anchor, r.password))
  }

  /** 候选面板：右键命中的站点有多条账号时，让用户先选一条再填 */
  let fillPanel = null

  function closeFillPanel() {
    if (!fillPanel) return
    fillPanel.host.remove()
    fillPanel = null
    window.removeEventListener('keydown', onFillKey, true)
    window.removeEventListener('mousedown', onFillOutside, true)
  }

  function onFillKey(e) {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    closeFillPanel()
  }

  /** 点面板外关闭。closed shadow 里的事件在外部监听时会被重定向到 host，只能靠 composedPath 判断 */
  function onFillOutside(e) {
    if (!fillPanel) return
    const path = typeof e.composedPath === 'function' ? e.composedPath() : []
    if (path.includes(fillPanel.host)) return
    closeFillPanel()
  }

  const FILL_PANEL_CSS =
    OVERLAY_CSS +
    `
.kp-fill-wrap { ${FONT} color: #e6e8ee; width: 280px; max-height: 300px; overflow-y: auto; box-sizing: border-box;
  background: #111318; border: 1px solid #2a2f3a; border-radius: 8px; padding: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45); }
.kp-close { float: right; background: none; border: none; padding: 0 2px; color: #8b93a7; font: inherit; cursor: pointer; }
.kp-close:hover { color: #e6e8ee; }
.kp-err { padding: 6px 4px 0; font-size: 11px; color: #ff8b8b; }
.kp-err.hidden { display: none; }
`

  /**
   * `anchor` 在打开面板时就抓住：点面板按钮会让焦点转移，
   * 之后再读 activeElement 就不是用户右键的那个框了。
   */
  function openFillPanel(items, anchor, field) {
    closeFillPanel()
    closePanel()
    hideOverlay()

    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;right:16px;top:16px;z-index:2147483647;'
    const shadow = host.attachShadow({ mode: 'closed' })

    const style = document.createElement('style')
    style.textContent = FILL_PANEL_CSS

    const wrap = document.createElement('div')
    wrap.className = 'kp-fill-wrap'

    const head = document.createElement('div')
    head.className = 'kp-head'
    const label = field === 'password' ? KP_T('cnt.fillPassword') : KP_T('cnt.fillUsername')
    head.textContent = KP_T('cnt.pickFor', { label: label })
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'kp-close'
    close.textContent = '×'
    close.title = KP_T('cnt.close')
    close.addEventListener('click', closeFillPanel)
    head.appendChild(close)

    const list = document.createElement('div')
    list.className = 'kp-list'
    const msg = document.createElement('div')
    msg.className = 'kp-err hidden'

    const showMsg = (text) => {
      msg.textContent = text
      msg.classList.toggle('hidden', !text)
    }

    for (const it of items) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'kp-item'
      const n = document.createElement('span')
      n.className = 'n'
      n.textContent = it.t || KP_T('pop.untitled')
      const s = document.createElement('span')
      s.className = 's'
      s.textContent = [it.u, it.h].filter(Boolean).join(' · ') || KP_T('pop.noUsername')
      btn.append(n, s)
      btn.addEventListener('click', async () => {
        showMsg(KP_T('cnt.filling'))
        const res = await fillAtEntry(it, anchor, field)
        // 失败就留在面板里说明原因，别把一个说不清的错误丢给 background 去弹提示
        if (!res.ok) showMsg(res.message || KP_T('cnt.fillFailed'))
      })
      list.appendChild(btn)
    }

    const foot = document.createElement('div')
    foot.className = 'kp-foot'
    foot.textContent = KP_T('cnt.pickOneHint', { label: label })

    wrap.append(head, list, msg, foot)
    shadow.append(style, wrap)
    document.documentElement.appendChild(host)
    fillPanel = { host, shadow }

    window.addEventListener('keydown', onFillKey, true)
    // 延后一拍：触发右键菜单的那次 mousedown 不该把刚开的面板关掉
    window.setTimeout(() => window.addEventListener('mousedown', onFillOutside, true), 0)
  }

  /** background 转来的右键菜单请求：一条就直接填，多条先让用户选 */
  async function fillFromMenu(payload) {
    const items = (payload && payload.items) || []
    const field = payload && payload.field === 'password' ? 'password' : 'username'
    if (items.length === 0) return { ok: false, message: KP_T('cnt.siteNoMatch') }

    const anchor = editableTarget()
    if (!anchor) {
      return { ok: false, message: KP_T('cnt.clickAnchorFirst') }
    }
    if (items.length === 1) return fillAtEntry(items[0], anchor, field)

    openFillPanel(items, anchor, field)
    return { ok: true }
  }

  /* ---------------- 消息（popup 发来的填充指令） ---------------- */

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.scope !== 'kpvault-page') return false
    if (msg.action === 'fill') {
      const payload = msg.payload ?? {}
      // 解锁窗口发来的 fill 没有锚点；如果这次是从右键菜单发起的，就填回当时那个框、且只填那一个字段
      const pending = pendingFill && pendingFill.anchor && pendingFill.anchor.isConnected ? pendingFill : null
      pendingFill = null
      let res
      if (pending) {
        const value = pending.field === 'password' ? payload.password : payload.username
        res = value ? fillSingle(pending.anchor, value) : { ok: false, message: KP_T('cnt.emptyValue') }
      } else {
        res = fill(payload)
      }
      // 可能是"解锁窗口"发来的一次延迟填充，顺手把浮层收掉
      if (res.ok) {
        closePanel()
        hideOverlay()
        closeFillPanel()
      }
      sendResponse(res)
      return false
    }
    if (msg.action === 'fillFromMenu') {
      // 异步：要读页面焦点、可能还要 reveal
      fillFromMenu(msg.payload || {}).then(sendResponse, (e) =>
        sendResponse({ ok: false, message: String((e && e.message) || e) }),
      )
      return true
    }
    if (msg.action === 'collect') {
      sendResponse(collect())
      return false
    }
    if (msg.action === 'probe') {
      sendResponse({ ok: true, hasPassword: passwordFields().length > 0, url: location.href })
      return false
    }
    if (msg.action === 'takeSaveIntent') {
      // 独立解锁窗口解锁成功后过来取"这次要存的东西"，取走即清空
      const data = pendingSaveIntent
      pendingSaveIntent = null
      sendResponse(data ? { ok: true, data } : { ok: false, message: KP_T('cnt.saveStale') })
      return false
    }
    if (msg.action === 'saveDone') {
      notifySaved(String(msg.payload?.path ?? ''))
      sendResponse({ ok: true })
      return false
    }
    return false
  })

  /* ---------------- 启动：接手上一次提交留下的待保存数据 ---------------- */

  /**
   * 同站点判断：host 相同，或末尾两段相同（auth.example.com ↔ app.example.com）。
   * 登录后跳到另一个子域太常见，只认同 host 会漏；纯 IP 不做后缀比较，避免 10.0.0.1/10.0.0.2 互认。
   */
  function sameSite(a, b) {
    try {
      const ha = new URL(a).hostname
      const hb = new URL(b).hostname
      if (ha === hb) return true
      if (/^\d+\.\d+\.\d+\.\d+$/.test(ha) || /^\d+\.\d+\.\d+\.\d+$/.test(hb)) return false
      const tail = (h) => h.split('.').slice(-2).join('.')
      return tail(ha) === tail(hb)
    } catch {
      return false
    }
  }

  void (async () => {
    // 每次页面加载都问一次（一次本地消息，成本极低）。
    // 原先靠 sessionStorage 标记做"快速路径"，但它是按 origin 隔离的，
    // 登录后跳到另一个子域时标记不存在 —— 恰恰把最常见的情况漏掉了。
    const r = await bg('takePending')
    if (!r || !r.pending) return
    if (!sameSite(r.pending.url, location.href)) return

    // 再核对一次"新账号还是更新"，避免文案说反；密码没变则连气泡都不弹
    const chk = await bg('saveCheck', {
      url: r.pending.url,
      username: r.pending.username,
      password: r.pending.password,
    })
    if (chk && chk.ok && !(chk.exists && chk.samePassword === true)) {
      showSaveBubble({
        update: Boolean(chk.exists),
        path: chk.path || '',
        username: r.pending.username,
        password: r.pending.password,
        url: r.pending.url,
        // 登录后已经跳到新页面，用新页面的标题（比登录页的"登录 - XXX"更贴近实际站点名）
        title: siteTitle(),
      })
    }
  })()
})()
