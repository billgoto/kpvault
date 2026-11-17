/**
 * 独立解锁窗口的逻辑。两种用途，由 `mode` 区分：
 *   - `fill`：解锁 → `reveal` 取明文 → 发给发起页面填进去；
 *   - `save`：解锁 → 向发起页面要"这次要存的那份"（`takeSaveIntent`）→ `save` → 通知页面已保存。
 *
 * 两种都不经手 `storage`：待保存的账号密码由页面通过一次消息交换交给窗口，
 * **绝不放进 URL**（URL 会进历史与日志）。
 */

const params = new URLSearchParams(location.search)
const tabId = Number(params.get('tab') || 0)
const entryPath = params.get('path') || ''
const entryTitle = params.get('title') || ''
const mode = params.get('mode') === 'save' ? 'save' : 'fill'

async function pageMessage(action, payload) {
  return chrome.tabs.sendMessage(tabId, { scope: 'kpvault-page', action, payload })
}

/** 解锁后保存：数据由页面持有，窗口只是把它送进桥 */
async function saveAfterUnlock() {
  let intent = null
  try {
    const r = await pageMessage('takeSaveIntent')
    intent = r && r.ok ? r.data : null
  } catch {
    return { ok: false, message: '解锁成功，但页面脚本没连上（刷新页面后重试）' }
  }
  if (!intent || !intent.password) {
    return { ok: false, message: '解锁成功，但这次要保存的内容已失效，请重新点保存' }
  }

  const saved = await KPUnlock.rpc('save', {
    url: intent.url,
    username: intent.username,
    password: intent.password,
    title: intent.title,
    // 「覆盖」时页面会带上命中路径；没有就是新建（同名由主进程自动加后缀）
    path: intent.path || '',
  })
  if (!saved || !saved.ok) {
    return { ok: false, message: (saved && saved.message) || '解锁成功，但保存失败' }
  }

  try {
    await pageMessage('saveDone', { path: saved.path })
  } catch {
    /* 页面已切走也不影响保存结果 */
  }
  window.close()
  return { ok: true }
}

/** 解锁后填充：取明文交给页面 */
async function fillAfterUnlock() {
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
    await pageMessage('fill', { username: rv.username, password: rv.password })
  } catch {
    return { ok: false, message: '解锁成功，但页面脚本没连上（刷新页面后重试）' }
  }

  window.close()
  return { ok: true }
}

async function onUnlock(password) {
  const r = await KPUnlock.rpc('unlock', { password })
  if (!r || !r.ok) return r
  if (!tabId) return { ok: false, message: '解锁成功，但没有记录发起解锁的页面' }

  return mode === 'save' ? saveAfterUnlock() : fillAfterUnlock()
}

KPUnlock.mount(document.getElementById('root'), {
  hint:
    mode === 'save'
      ? entryTitle
        ? `解锁后自动保存「${entryTitle}」`
        : '解锁后自动保存这次登录'
      : entryTitle
        ? `解锁后自动填入「${entryTitle}」`
        : '解锁后自动填入当前页面',
  onUnlock,
})
