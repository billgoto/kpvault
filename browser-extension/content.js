/**
 * 页面侧：找出登录表单并填充。
 *
 * 只做最小必要的事：
 * - 找可见的 password 框；
 * - 在同一个 form 内找第一个 text/email 框当用户名；
 * - 用原生 setter 赋值并派发 input/change（React/Vue 控制的表单也能生效）。
 */

function visible(el) {
  return Boolean(el && el.offsetParent !== null && !el.disabled && !el.readOnly)
}

function passwordFields() {
  return Array.from(document.querySelectorAll('input[type="password"]')).filter(visible)
}

function usernameFieldFor(pw) {
  const scope = pw.form || document
  const candidates = Array.from(scope.querySelectorAll('input')).filter(
    (el) => /^(text|email|tel)$/i.test(el.type || 'text') && visible(el),
  )
  return candidates[0] || null
}

function setValue(el, value) {
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  if (desc?.set) desc.set.call(el, value)
  else el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function fill({ username, password }) {
  const pws = passwordFields()
  if (pws.length === 0) return { ok: false, message: '当前页面没有找到密码输入框' }

  const pw = pws[0]
  const user = usernameFieldFor(pw)

  if (username && user) {
    setValue(user, username)
    user.dispatchEvent(new Event('blur', { bubbles: true }))
  }
  if (password) {
    setValue(pw, password)
    pw.dispatchEvent(new Event('blur', { bubbles: true }))
  }
  pw.focus()
  return { ok: true, filled: Boolean(password), username: Boolean(user) }
}

function collect() {
  const pws = passwordFields()
  if (pws.length === 0) return { ok: false, message: '当前页面没有密码框' }
  const pw = pws[0]
  const user = usernameFieldFor(pw)
  return {
    ok: true,
    url: location.href,
    username: user ? user.value : '',
    password: pw.value,
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.scope !== 'kpvault-page') return false
  if (msg.action === 'fill') {
    sendResponse(fill(msg.payload ?? {}))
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
