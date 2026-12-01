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
 * 独立解锁窗口的逻辑。三种用途，由 `mode` 区分：
 *   - `fill`：解锁 → `reveal` 取明文 → 发给发起页面填进去；
 *   - `copy`：解锁 → 调 `copy` 让**主进程**写剪贴板 → 通知页面"已复制"（明文不回页面）；
 *   - `save`：解锁 → 向发起页面要"这次要存的那份"（`takeSaveIntent`）→ `save` → 通知页面已保存。
 *
 * 三种都不经手 `storage`：待保存的账号密码由页面通过一次消息交换交给窗口，
 * **绝不放进 URL**（URL 会进历史与日志）。
 */

const params = new URLSearchParams(location.search)
const tabId = Number(params.get('tab') || 0)
const frameId = Number(params.get('frame') || 0)
const entryPath = params.get('path') || ''
const entryTitle = params.get('title') || ''
const field = params.get('field') === 'password' ? 'password' : 'username'
const mode = params.get('mode') === 'save' ? 'save' : params.get('mode') === 'copy' ? 'copy' : 'fill'

const fieldName = field === 'password' ? KP_T('pop.fieldPassword') : KP_T('pop.fieldUsername')

async function pageMessage(action, payload) {
  // 必须发回发起填充的那个 frame：登录框可能在 iframe 里（网易邮箱 163 等），
  // 不带 frameId 会广播给所有 frame，主 frame 的 content script 接不到这个活
  return chrome.tabs.sendMessage(tabId, { scope: 'kpvault-page', action, payload }, { frameId })
}

/** 解锁后保存：数据由页面持有，窗口只是把它送进桥 */
async function saveAfterUnlock() {
  let intent = null
  try {
    const r = await pageMessage('takeSaveIntent')
    intent = r && r.ok ? r.data : null
  } catch {
    return { ok: false, message: KP_T('unl.pageGone') }
  }
  if (!intent || !intent.password) {
    return { ok: false, message: KP_T('unl.saveStale') }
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
    return { ok: false, message: (saved && saved.message) || KP_T('unl.saveFailed') }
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
    return { ok: false, message: KP_T('unl.tabClosed') }
  }

  const rv = await KPUnlock.rpc('reveal', { path: entryPath, url })
  if (!rv || !rv.ok) {
    return { ok: false, message: (rv && rv.message) || KP_T('unl.readFailed') }
  }

  try {
    await pageMessage('fill', { username: rv.username, password: rv.password })
  } catch {
    return { ok: false, message: KP_T('unl.pageGone') }
  }

  window.close()
  return { ok: true }
}

/**
 * 解锁后复制：明文**不经过页面**，由主进程直接写系统剪贴板（25 秒后自动清除）。
 * 页面只收一句"已复制"，用来弹提示。
 */
async function copyAfterUnlock() {
  let url = ''
  try {
    const tab = await chrome.tabs.get(tabId)
    url = tab.url || ''
  } catch {
    return { ok: false, message: KP_T('unl.tabClosed') }
  }

  const r = await KPUnlock.rpc('copy', { path: entryPath, field, url })
  if (!r || !r.ok) {
    return { ok: false, message: (r && r.message) || KP_T('unl.copyFailed') }
  }

  try {
    await pageMessage('copied', { field })
  } catch {
    /* 页面已切走：剪贴板里已经是新内容，结果不受影响 */
  }
  window.close()
  return { ok: true }
}

async function onUnlock(password) {
  const r = await KPUnlock.rpc('unlock', { password })
  if (!r || !r.ok) return r
  if (!tabId) return { ok: false, message: KP_T('unl.noOriginTab') }

  if (mode === 'save') return saveAfterUnlock()
  if (mode === 'copy') return copyAfterUnlock()
  return fillAfterUnlock()
}

KPUnlock.mount(document.getElementById('root'), {
  hint:
    mode === 'save'
      ? entryTitle
        ? KP_T('unl.saveTitled', { title: entryTitle })
        : KP_T('unl.saveCurrent')
      : mode === 'copy'
        ? entryTitle
          ? KP_T('unl.copyTitled', { title: entryTitle, field: fieldName })
          : KP_T('unl.copyCurrent', { field: fieldName })
        : entryTitle
          ? KP_T('unl.fillTitled', { title: entryTitle })
          : KP_T('unl.fillCurrent'),
  onUnlock,
})
