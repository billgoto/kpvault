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
 * 解锁界面的唯一实现。两处共用：
 *   - `unlock.html`：页面浮层触发的**独立小窗口**（popup 打开时开窗会让它失焦关闭，所以页面场景必须开窗）；
 *   - 扩展弹窗里的**整屏视图**（`#unlockView`），不与账号列表混排。
 *
 * 只负责"输入主密码 + 调 unlock"；解锁成功后要做什么由调用方决定。
 */

const KPUnlock = {
  rpc(type, payload = {}) {
    try {
      const p = chrome.runtime.sendMessage({ scope: 'kpvault', type, payload })
      return p && typeof p.then === 'function' ? p : Promise.resolve(null)
    } catch {
      return Promise.resolve({ ok: false, code: 'INTERNAL', message: KP_T('unl.ctxGone') })
    }
  },

  /**
   * 渲染进 container。
   * opts: { hint, allowCancel, onCancel, onUnlock(password) => Promise<{ok, message}> }
   * 返回 { focus, setMessage }。
   */
  mount(container, opts = {}) {
    container.textContent = ''

    const wrap = document.createElement('div')
    wrap.className = 'kp-unlock'

    const title = document.createElement('div')
    title.className = 'kp-unlock-title'
    title.textContent = KP_T('unl.title')

    const hint = document.createElement('div')
    hint.className = 'kp-unlock-hint'
    hint.textContent = opts.hint || ''

    const pw = document.createElement('input')
    pw.className = 'kp-unlock-pw'
    pw.type = 'password'
    pw.placeholder = KP_T('unl.masterPlaceholder')
    pw.autocomplete = 'off'
    pw.spellcheck = false

    const row = document.createElement('div')
    row.className = 'kp-unlock-row'
    const go = document.createElement('button')
    go.className = 'primary'
    go.type = 'button'
    go.textContent = KP_T('unl.unlock')
    const cancel = document.createElement('button')
    cancel.className = 'kp-unlock-cancel hidden'
    cancel.type = 'button'
    cancel.textContent = KP_T('unl.back')
    row.append(go, cancel)

    const msg = document.createElement('div')
    msg.className = 'kp-unlock-msg'

    const note = document.createElement('div')
    note.className = 'kp-unlock-note'
    note.textContent =
      KP_T('unl.hint')

    wrap.append(title, hint, pw, row, msg, note)
    container.appendChild(wrap)

    if (opts.allowCancel) {
      cancel.classList.remove('hidden')
      cancel.addEventListener('click', () => {
        if (typeof opts.onCancel === 'function') opts.onCancel()
      })
    }

    let busy = false

    const submit = async () => {
      if (busy) return
      const password = pw.value
      // 读完立刻清空，明文不在 DOM 里多留一帧
      pw.value = ''
      msg.textContent = ''
      if (!password) {
        msg.textContent = KP_T('unl.needPassword')
        pw.focus()
        return
      }

      busy = true
      go.disabled = true
      go.textContent = KP_T('unl.unlocking')
      try {
        const r = await opts.onUnlock(password)
        if (!r || !r.ok) {
          msg.textContent = (r && r.message) || KP_T('unl.failed')
          busy = false
          go.disabled = false
          go.textContent = KP_T('unl.unlock')
          pw.focus()
        }
        // 成功：保持"解锁中…"，由调用方负责切视图或关窗口
      } catch (err) {
        msg.textContent = String((err && err.message) || err)
        busy = false
        go.disabled = false
        go.textContent = KP_T('unl.unlock')
      }
    }

    go.addEventListener('click', () => void submit())
    pw.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void submit()
    })

    // 窗口/视图刚出现就聚焦，省一次点击
    setTimeout(() => pw.focus(), 30)

    return {
      focus: () => pw.focus(),
      setMessage: (text) => {
        msg.textContent = text || ''
      },
    }
  },
}
