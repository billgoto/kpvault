/**
 * 独立解锁窗口的逻辑（由页面浮层触发）。
 *
 * 流程：解锁 → 直接 `reveal` 取明文 → 发给发起页面填进去 → 关窗。
 * 中间不经手任何存储，也不把密码交还给 content script 之外的方。
 */

const params = new URLSearchParams(location.search)
const tabId = Number(params.get('tab') || 0)
const entryPath = params.get('path') || ''
const entryTitle = params.get('title') || ''

async function onUnlock(password) {
  const r = await KPUnlock.rpc('unlock', { password })
  if (!r || !r.ok) return r

  if (!tabId) return { ok: false, message: '解锁成功，但没有记录发起解锁的页面' }

  let url = ''
  try {
    const tab = await chrome.tabs.get(tabId)
    url = tab.url || ''
  } catch {
    return { ok: false, message: '解锁成功，但原页面已被关闭' }
  }

  const rv = await KPUnlock.rpc('reveal', { path: entryPath, url })
  if (!rv || !rv.ok) {
    return { ok: false, message: (rv && rv.message) || '解锁成功，但取密码失败' }
  }

  try {
    await chrome.tabs.sendMessage(tabId, {
      scope: 'kpvault-page',
      action: 'fill',
      payload: { username: rv.username, password: rv.password },
    })
  } catch {
    return { ok: false, message: '解锁成功，但页面脚本没连上（刷新页面后重试）' }
  }

  window.close()
  return { ok: true }
}

KPUnlock.mount(document.getElementById('root'), {
  hint: entryTitle ? `解锁后自动填入「${entryTitle}」` : '解锁后自动填入当前页面',
  onUnlock,
})
