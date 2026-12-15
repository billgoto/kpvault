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
   * 右键菜单的显示条件（规则来自用户）：**至少一个能填的普通输入框 + 至少一个能填的密码框**。
   *
   * "普通输入框"用黑名单判定而不是白名单（只认 text/email/tel）：手机号登录常用
   * `type="number"`，改密页还会混进 `search`、`url` 之类；白名单会把它们漏掉，
   * 结果就是"明明有密码框却不出菜单"。checkbox/radio/submit 那些才算非文本。
   * 用 `usableTarget()` 而不是 `visible()`：浮层式登录框常是 `position: fixed`。
   */
  const NON_TEXT_INPUT =
    /^(hidden|checkbox|radio|submit|button|reset|file|image|range|color|date|time|month|week|datetime-local|password)$/

  function isPlainInput(el) {
    if (!el || el.tagName !== 'INPUT') return false
    if (NON_TEXT_INPUT.test(String(el.type || 'text').toLowerCase())) return false
    return usableTarget(el)
  }

  function isLoginPage() {
    const pws = Array.from(document.querySelectorAll('input[type="password"]')).filter(usableTarget)
    if (pws.length === 0) return false
    return Array.from(document.querySelectorAll('input')).some(isPlainInput)
  }

  /**
   * "这个框现在能填吗"。刻意不用 `visible()`：它靠 `offsetParent !== null` 判断，
   * 而 `position: fixed` 的输入框 offsetParent 就是 null，会被误判成"不可见"——
   * 登录框恰恰常常是浮层里的。这里用"有没有布局盒子"来判断。
   */
  function usableTarget(el) {
    if (!el || !el.isConnected || el.disabled || el.readOnly) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 || r.height > 0
  }

  /** 解锁窗口解锁后发来 fill 时，要填回**发起时那组框**（菜单里的「填入账号密码」填的是整组） */
  let pendingFill = null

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
   *
   * v0.4.4：新增 `ttl`（毫秒，0 = 常驻；返回一个可调的移除句柄）。
   * 拉起确认要等用户点「打开」，2.6 秒的 toast 根本撑不到那一刻 ——
   * 所以拉起路径一律用常驻提示，等结果出来再换文案或移除。
   */
  function notify(text, isErr = false, ttl = 2600) {
    void bg('toast', { text, err: Boolean(isErr), ttl })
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
.row { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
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

  /**
   * 「不再提醒」的站点名单（扩展 0.4.2）：只存**域名**（`KP.pageHost` 规则：去 www、
   * 小写 —— 与 popup 的就地恢复行用同一把 key，见 common.js 的唯一实现），不存用户名、
   * 更不存密码。整键读写 `chrome.storage.local` 的 `neverSave`，上限 500 条
   * （Set 保持插入序，截尾 = 留新汰旧）。
   */
  const NEVER_SAVE_KEY = 'neverSave'
  const NEVER_SAVE_MAX = 500
  const neverSave = { loaded: false, set: new Set() }

  /** 惰性读一次名单；读失败按空名单处理（最坏结果是多弹一次气泡，不该中断主流程） */
  async function ensureNeverSave() {
    if (neverSave.loaded) return neverSave.set
    neverSave.loaded = true
    try {
      const s = await chrome.storage.local.get({ [NEVER_SAVE_KEY]: [] })
      const list = Array.isArray(s[NEVER_SAVE_KEY]) ? s[NEVER_SAVE_KEY] : []
      for (const h of list) {
        if (typeof h === 'string' && h) neverSave.set.add(h)
      }
    } catch (_err) {
      /* 忽略 */
    }
    return neverSave.set
  }

  /** 判定前必须先 `ensureNeverSave()`（同步读的是内存缓存） */
  function isNeverSaved(url) {
    return neverSave.set.has(KP.pageHost(url))
  }

  /** 点「不再提醒」时调用：归一化域名后写回 storage（写失败不致命，下次登录会再问一次） */
  async function addNeverSave(url) {
    const host = KP.pageHost(url)
    if (!host) return
    neverSave.set.add(host)
    try {
      await chrome.storage.local.set({ [NEVER_SAVE_KEY]: [...neverSave.set].slice(-NEVER_SAVE_MAX) })
    } catch (_err) {
      /* 忽略 */
    }
  }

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
    const neverAsk = document.createElement('button')
    neverAsk.type = 'button'
    neverAsk.textContent = KP_T('cnt.neverAsk')
    neverAsk.title = KP_T('cnt.neverAskTitle')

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

    neverAsk.addEventListener('click', () => {
      // 与「忽略」分开：忽略只管本页 5 分钟，这里是长期意愿，写进持久名单。
      // 之后这个域名不再自动弹保存提示；popup 的「保存此页登录」不受影响（那是明确的手动意图）。
      void addNeverSave(url)
      asked.set(askKey(url, username), Date.now())
      save.disabled = true
      ignore.disabled = true
      neverAsk.disabled = true
      msg.textContent = KP_T('cnt.neverSaved', { host: hostOf(url) })
      if (bubbleTimer) clearTimeout(bubbleTimer)
      bubbleTimer = setTimeout(closeBubble, 2400)
    })

    row.append(save, ignore, neverAsk)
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
    // 「不再提醒」名单放在 saveCheck 之前：一次 storage 读就挡掉，不必白跑一趟 RPC
    await ensureNeverSave()
    if (isNeverSaved(data.url)) return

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

  /* ---------------- 右键菜单预热 ---------------- */

  /**
   * 把"本页是不是登录页"推给 background。
   *
   * 为什么由页面侧推、而不是 background 在右键时问：`onShown` 里一旦 `await`，菜单往往
   * 已经弹出来了，随后的 `update` + `refresh()` 不一定还能改到这一次 —— 实测 Vue/SPA
   * 登录页就是"右键里什么都没有"。所以提前告知：background 收到就把菜单 `update` 好，
   * `onShown` 只做同步确认（零 await）。
   *
   * 上报内容**只有布尔值**，不含任何条目 —— 条目由 SW 自己按 URL 从缓存匹配。
   */
  let lastMenuReport = { url: '', isLogin: null, at: 0 }

  function reportMenuState(force = false) {
    const url = location.href
    const isLogin = isLoginPage()

    /**
     * iframe 只在"**这里有登录框**"时才上报。
     *
     * 网易邮箱 163 这类页面把登录表单整个放在 iframe 里：主 frame 一个密码框都没有，
     * 若只让顶层上报，菜单永远不出现；但若所有 frame 都上报，没有登录框的那个 frame
     * 又会用"false + 自己的 URL"把状态冲掉（表现为"有 KPVault 但一个账号都没有"）。
     * 折中是：iframe 只在 isLogin 为 true 时报，background 侧再按"true 优先"合并。
     */
    if (window.top !== window && !isLogin) return

    const now = Date.now()
    if (
      !force &&
      isLogin === lastMenuReport.isLogin &&
      url === lastMenuReport.url &&
      now - lastMenuReport.at < 1500
    ) {
      return
    }
    lastMenuReport = { url, isLogin, at: now }
    void bg('menuState', { isLogin, url })
  }

  // 首屏（SPA 渲染可能更晚，补两枪）+ 切回页面 + 聚焦输入框 + 右键前
  reportMenuState(true)
  window.setTimeout(() => reportMenuState(), 800)
  window.setTimeout(() => reportMenuState(), 2500)
  window.addEventListener('focus', () => reportMenuState())
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'visible') reportMenuState()
    },
    true,
  )
  document.addEventListener('focusin', () => reportMenuState(), true)
  // 右键序列是 mousedown(button=2) → contextmenu → mouseup，两次都在菜单显示前，
  // 尽量给 SW 留出"写到内存/落 session"的时间
  document.addEventListener(
    'mousedown',
    (e) => {
      if (e.button === 2) reportMenuState(true)
    },
    true,
  )
  document.addEventListener('contextmenu', () => reportMenuState(true), true)

  /* ---------------- 右键菜单：填入账号密码 / 复制 ---------------- */

  /**
   * 右键菜单三级项「填入账号密码」的落点。
   *
   * 语义：**整组填进页面上的登录框**。用户已经在菜单里选好了账号，不存在"我右键的是哪个框"
   * 这层歧义，所以目标框由页面自己挑（第一个能填的密码框 + 配对出的用户名框），
   * 既不需要先点一下输入框，也不再弹任何选择面板。
   *
   * 账号与密码都要，所以必须 `reveal`（会解锁/确认）；锁定时先存目标框与字段再开解锁窗口，
   * 解锁后窗口发回 `fill`，这里只负责填回同一组框。
   */
  async function fillLoginFromMenu(entry) {
    const pw = Array.from(document.querySelectorAll('input[type="password"]')).find(usableTarget)
    if (!pw) return { ok: false, message: KP_T('cnt.noPasswordField') }

    const done = (res) => {
      if (!res.ok) return { ok: false, message: res.message || KP_T('cnt.fillFailed') }
      closePanel()
      hideOverlay()
      return { ok: true }
    }

    let r = await bg('reveal', { path: entry.p, url: location.href })

    // 应用没启动：拉起后把这次填充做完（右键菜单没有浮层，用页面内常驻提示顶住十几秒的空窗；
    // 原来用 2.6 秒自动消失的 notify，确认框还没等到就没了，v0.4.4 起一律常驻到出结果）
    if (r && r.code === 'OFFLINE') {
      notify(KP_T('cnt.starting'), false, 0)
      const b = await bg('ensureBridge')
      if (!b || !b.ok) {
        notify((b && b.message) || KP_T('cnt.startFailed'), true, 5000)
        return { ok: false, message: (b && b.message) || KP_T('cnt.startFailed') }
      }
      // 拉起要十几秒，页面可能已经重渲染：目标框脱离文档就不能再往里写
      if (!pw.isConnected) return { ok: false, message: KP_T('cnt.startedAnchorLost') }
      if (b.locked) {
        notify(KP_T('cnt.unlockRightClick'), false, 0)
        const w = await bg('waitUnlock')
        if (!w || !w.ok) {
          notify((w && w.message) || KP_T('cnt.unlockTimeout'), true, 6000)
          return { ok: false, message: (w && w.message) || KP_T('cnt.unlockTimeout') }
        }
        if (!pw.isConnected) return { ok: false, message: KP_T('cnt.unlockedAnchorLost') }
      }
      r = await bg('reveal', { path: entry.p, url: location.href })
    }

    if (r && r.code === 'LOCKED') {
      // 解锁窗口发回的 fill 要填回这组框、且账号密码都填 → field: 'both'
      pendingFill = { anchor: pw, field: 'both' }
      closePanel()
      hideOverlay()
      await bg('openUnlock', { path: entry.p, title: entry.t })
      return { ok: true }
    }
    if (!r || !r.ok) return { ok: false, message: (r && r.message) || KP_T('cnt.getPasswordFailed') }
    if (!r.password) return { ok: false, message: KP_T('cnt.entryNoPassword') }

    return done(fillInto(pw, { username: r.username || entry.u, password: r.password }))
  }

  /**
   * 右键菜单「KPVault → 复制账号 / 复制密码」（v0.4.1）。
   *
   * 与填充的区别：**不需要锚点**（完全不碰页面 DOM），所以空白处、链接上、选中文字上
   * 右键都能用。剪贴板由**主进程**写 —— 扩展自始至终看不到明文，「25 秒后自动清除」
   * 也是主进程做的，和弹窗里的复制按钮、桌面端「复制密码」是同一套行为。
   *
   * 锁定时走独立解锁窗口（`mode: 'copy'`）：解锁后窗口自己调 `copy`，明文不回页面。
   */
  async function copyAtEntry(entry, field) {
    const f = field === 'password' ? 'password' : 'username'
    const name = f === 'password' ? KP_T('pop.fieldPassword') : KP_T('pop.fieldUsername')

    const done = () => {
      closePanel()
      hideOverlay()
      notify(f === 'password' ? KP_T('pop.copiedPassword') : KP_T('pop.copiedUsername'))
      return { ok: true }
    }

    let r = await bg('copy', { path: entry.p, field: f, url: location.href })

    // 应用没启动：拉起后把这次复制做完（右键菜单没有浮层，用页面内常驻提示顶住十几秒的空窗）
    if (r && r.code === 'OFFLINE') {
      notify(KP_T('cnt.starting'), false, 0)
      const b = await bg('ensureBridge')
      if (!b || !b.ok) {
        notify((b && b.message) || KP_T('cnt.startFailed'), true, 5000)
        return { ok: false, message: (b && b.message) || KP_T('cnt.startFailed') }
      }
      if (b.locked) {
        // 应用窗口承接解锁（方案 B）：等它解锁，再回来复制
        notify(KP_T('cnt.unlockToCopy', { name }), false, 0)
        const w = await bg('waitUnlock')
        if (!w || !w.ok) {
          notify((w && w.message) || KP_T('cnt.unlockTimeout'), true, 6000)
          return { ok: false, message: (w && w.message) || KP_T('cnt.unlockTimeout') }
        }
      }
      r = await bg('copy', { path: entry.p, field: f, url: location.href })
    }

    if (r && r.code === 'LOCKED') {
      closePanel()
      hideOverlay()
      await bg('openUnlock', { mode: 'copy', path: entry.p, title: entry.t, field: f })
      return { ok: true }
    }
    if (r && r.ok) return done()
    if (r && r.code === 'EMPTY') {
      return { ok: false, message: r.message || KP_T('pop.entryNoField', { field: name }) }
    }
    return { ok: false, message: (r && r.message) || KP_T('cnt.copyFailed') }
  }

  /* ---------------- 消息（popup 发来的填充指令） ---------------- */

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.scope !== 'kpvault-page') return false
    if (msg.action === 'fill') {
      const payload = msg.payload ?? {}
      // 解锁窗口发来的 fill 没有锚点；若这次是从菜单的「填入账号密码」发起的，就填回当时那组框
      const pending = pendingFill && pendingFill.anchor && pendingFill.anchor.isConnected ? pendingFill : null
      pendingFill = null
      let res
      if (pending && pending.field === 'both') {
        // 菜单里的「填入账号密码」：解锁后把账号和密码一起填回当时那组框
        res = fillInto(pending.anchor, { username: payload.username, password: payload.password })
      } else {
        res = fill(payload)
      }
      // 可能是"解锁窗口"发来的一次延迟填充，顺手把浮层收掉
      if (res.ok) {
        closePanel()
        hideOverlay()
      }
      sendResponse(res)
      return false
    }
    /**
     * 右键菜单三级项。payload 只带 `{path, title}`（或再带 `field`）——
     * 账号列表的选择已经在菜单里完成了，这里不需要候选、也不需要锚点。
     *
     * action 用新名字（`menuFill` / `menuCopy`）：扩展更新后，更新前打开的标签页里
     * 还是旧 content script，它不认识 → background 的 sendMessage 直接 reject →
     * 提示"刷新这个页面"，而不是把新指令误当成旧语义执行。
     */
    if (msg.action === 'menuFill' || msg.action === 'menuCopy') {
      const p = msg.payload || {}
      const entry = { p: String(p.path || ''), t: String(p.title || '') }
      const run =
        msg.action === 'menuFill'
          ? fillLoginFromMenu(entry)
          : copyAtEntry(entry, p.field === 'password' ? 'password' : 'username')
      run.then(sendResponse, (e) => sendResponse({ ok: false, message: String((e && e.message) || e) }))
      return true
    }
    /** 独立解锁窗口在 copy 模式下完成的复制：只用来弹一句提示（明文不经过这里） */
    if (msg.action === 'copied') {
      const f = msg.payload?.field === 'password' ? 'password' : 'username'
      notify(f === 'password' ? KP_T('pop.copiedPassword') : KP_T('pop.copiedUsername'))
      sendResponse({ ok: true })
      return false
    }
    if (msg.action === 'collect') {
      sendResponse(collect())
      return false
    }
    if (msg.action === 'probe') {
      sendResponse({
        ok: true,
        hasPassword: passwordFields().length > 0,
        // 右键菜单的显示条件（见 isLoginPage）；popup 只用 hasPassword
        isLogin: isLoginPage(),
        url: location.href,
      })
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

    // 「不再提醒」的域名同样不该在登录跳转后的新页面里冒出来
    // （这条接手路径不经过 offerSave，守卫要单独放一份）
    await ensureNeverSave()
    if (isNeverSaved(r.pending.url)) return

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
