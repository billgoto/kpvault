/**
 * KPVault 扩展的 service worker。
 *
 * 只做一件事：把 popup / content 的请求转发到本机 HTTP 桥，
 * 并把配对信息（端口 + 令牌）放在 chrome.storage.local。
 *
 * 注意 MV3 的 service worker 会被空闲回收（约 30s），所以**不保持长连接**，
 * 每次请求现建 fetch。状态全部放 storage，不放模块作用域。
 */

const DEFAULTS = { port: 47823, token: '' }

async function getConfig() {
  const stored = await chrome.storage.local.get(DEFAULTS)
  return {
    port: Number(stored.port) || DEFAULTS.port,
    token: String(stored.token || ''),
  }
}

async function rpc(type, payload = {}) {
  const { port, token } = await getConfig()
  if (!token) {
    return { ok: false, code: 'NO_TOKEN', message: '还没有配对：请在扩展弹窗里粘贴 KPVault 设置页的令牌' }
  }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ type, ...payload }),
    })
    if (res.status === 401) {
      return { ok: false, code: 'BAD_TOKEN', message: '令牌无效，请重新配对' }
    }
    return await res.json()
  } catch (err) {
    return {
      ok: false,
      code: 'OFFLINE',
      message: `连不上本机应用（127.0.0.1:${port}）：请确认 KPVault 正在运行且已开启浏览器填充`,
    }
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.scope !== 'kpvault') return false
  ;(async () => {
    try {
      sendResponse(await rpc(msg.type, msg.payload ?? {}))
    } catch (err) {
      sendResponse({ ok: false, code: 'INTERNAL', message: String(err) })
    }
  })()
  return true // 异步响应
})
