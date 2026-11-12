/** 扩展弹窗：配对 + 查询候选 + 填充/保存 */

const $ = (id) => document.getElementById(id)

const DEFAULTS = { port: 47823, token: '' }

async function getConfig() {
  const s = await chrome.storage.local.get(DEFAULTS)
  return { port: Number(s.port) || DEFAULTS.port, token: String(s.token || '') }
}

async function rpc(type, payload = {}) {
  return chrome.runtime.sendMessage({ scope: 'kpvault', type, payload })
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  return tab
}

async function pageMessage(tabId, action, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, { scope: 'kpvault-page', action, payload })
  } catch {
    return { ok: false, message: '当前页面不支持（刷新一下页面再试）' }
  }
}

function showError(msg) {
  $('error').textContent = msg || ''
}

/** 切到配对界面；`fromMain` 为真时显示「返回」，并预填当前令牌方便核对 */
function showPair(message, fromMain) {
  $('main').classList.add('hidden')
  $('pair').classList.remove('hidden')
  $('cancelPair').classList.toggle('hidden', !fromMain)
  if (message) {
    $('pairHint').textContent = message
    $('pairHint').className = 'err'
  }
  void chrome.storage.local.get({ token: '' }).then((s) => {
    if (s.token && !$('token').value) $('token').value = s.token
  })
}

function showMain() {
  $('pair').classList.add('hidden')
  $('main').classList.remove('hidden')
}

function renderStatus(state) {
  if (!state || state.ok === false) {
    $('status').textContent = '未连接'
    $('status').className = 'err'
    showError(state?.message || '')
    return
  }
  $('status').className = state.locked ? 'muted' : 'ok'
  $('status').textContent = state.locked
    ? '已连接，但 KPVault 处于锁定状态（请先在应用里解锁）'
    : `已连接 KPVault ${state.version || ''}`
}

async function paintMatches(items) {
  const box = $('matches')
  box.textContent = ''
  if (!items || items.length === 0) {
    const p = document.createElement('p')
    p.className = 'muted'
    p.textContent = '这个站点没有匹配的条目。'
    box.appendChild(p)
    return
  }
  const tab = await activeTab()
  for (const it of items) {
    const row = document.createElement('div')
    row.className = 'item'

    const left = document.createElement('div')
    left.className = 'title'
    const t = document.createElement('div')
    t.textContent = it.title
    const u = document.createElement('div')
    u.className = 'user'
    u.textContent = it.username || '(无用户名)'
    left.append(t, u)

    const btn = document.createElement('button')
    btn.className = 'primary'
    btn.textContent = '填充'
    btn.addEventListener('click', async () => {
      btn.disabled = true
      btn.textContent = '等待确认…'
      showError('')
      const r = await rpc('reveal', { path: it.path, url: tab?.url ?? '' })
      btn.disabled = false
      btn.textContent = '填充'
      if (!r?.ok) {
        showError(r?.message || '获取密码失败')
        return
      }
      const filled = await pageMessage(tab.id, 'fill', {
        username: r.username || it.username,
        password: r.password,
      })
      if (!filled?.ok) showError(filled?.message || '填充失败')
      else window.close()
    })

    row.append(left, btn)
    box.appendChild(row)
  }
}

async function refresh() {
  showError('')
  const tab = await activeTab()
  if (!tab?.url || !/^https?:/i.test(tab.url)) {
    $('status').textContent = '当前页面不是普通网页'
    return
  }
  const hello = await rpc('hello')
  if (!hello?.ok && (hello?.code === 'BAD_TOKEN' || hello?.code === 'NO_TOKEN')) {
    // 令牌失效 → 立刻给出重新输入的入口，而不是停在"未连接"
    showPair(hello.message || '令牌不匹配，请重新粘贴')
    return
  }
  renderStatus(hello)
  if (!hello?.ok) return

  const q = await rpc('query', { url: tab.url })
  if (!q?.ok) {
    showError(q?.message || '查询失败')
    return
  }
  await paintMatches(q.items)
}

async function init() {
  const { token, port } = await getConfig()
  $('port').value = String(port)

  if (!token) {
    $('pair').classList.remove('hidden')
    $('status').textContent = '还没有配对'
    return
  }

  showMain()
  await refresh()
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

  const hello = await rpc('hello')
  if (hello?.ok) {
    showMain()
    await refresh()
  } else if (hello?.code === 'OFFLINE') {
    // 应用没开：令牌先存下，等应用启动后再连
    showMain()
    renderStatus(hello)
    showError(hello.message || '')
  } else {
    showPair(`配对失败：${hello?.message || '令牌不匹配'}`, true)
  }
})

$('repair').addEventListener('click', () => {
  $('token').value = ''
  showPair('重新粘贴令牌。可在 KPVault「设置 → 浏览器填充」里点「复制」。', true)
})

$('cancelPair').addEventListener('click', () => {
  showMain()
  void refresh()
})

$('refresh').addEventListener('click', () => void refresh())

$('save').addEventListener('click', async () => {
  showError('')
  const tab = await activeTab()
  if (!tab?.id || !tab.url) return
  const got = await pageMessage(tab.id, 'collect')
  if (!got?.ok) {
    showError(got?.message || '读不到表单内容')
    return
  }
  if (!got.password) {
    showError('密码框是空的，先输入再保存')
    return
  }
  const r = await rpc('save', {
    url: got.url || tab.url,
    username: got.username,
    password: got.password,
  })
  if (!r?.ok) {
    showError(r?.message || '保存失败')
    return
  }
  $('status').textContent = `已保存：${r.path}`
  $('status').className = 'ok'
})

void init()
