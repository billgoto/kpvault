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
 * 扩展的文案表（无构建的纯 JS，所以不能复用应用的 TS 字典）。
 *
 * 语言**跟随浏览器界面语言**，不提供设置：`chrome.i18n.getUILanguage()`（比
 * `navigator.language` 准，不受页面 `lang` 影响）。规则与应用一致：
 * `zh` 前缀（含 zh-TW / zh-HK）→ 中文，其余一律英文。
 *
 * 为什么要独立一份：应用没运行时桥根本不通，扩展必须能自己出全部文案。
 * 唯一跨边界的是**主进程生成的错误文案**，那条走 `Accept-Language` 由应用按请求语言返回。
 */
(function () {
  const STR = {
    zh: {
      // ---- 弹窗静态文本 ----
      'pop.repair': '重新配对',
      'pop.repairTitle': '重新粘贴配对令牌',
      'pop.statusConnecting': '正在连接…',
      'pop.launch': '启动 KPVault',
      'pop.launchHint':
        '浏览器会弹「打开 KPVault？」确认框，请点「打开」（勾上「始终允许」以后不再问）。首次会短暂切换到一个确认标签页，确认完自动关闭并切回当前页面。启动后可直接在这里输主密码解锁；需安装版（开发模式未注册协议）。',
      'pop.pairHint': '把 KPVault「设置 → 浏览器填充」里的令牌粘贴到这里（64 个字符，无空格）。',
      'pop.tokenPlaceholder': '配对令牌（64 个字符）',
      'pop.saveAndConnect': '保存并连接',
      'pop.back': '返回',
      'pop.portLabel': '端口',
      'pop.portHint':
        '（应用端口固定，默认 47823，以「设置 → 浏览器填充」显示的为准；连不上时会自动探测修正）',
      'pop.searchPlaceholder': '搜索名称 / 用户名 / 域名 / 分组',
      'pop.tabMatched': '已匹配',
      'pop.tabAll': '全部',
      'pop.tabFav': '收藏',
      'pop.tabRecent': '最近',
      'pop.sync': '刷新列表',
      'pop.savePage': '保存此页登录',
      'pop.savePageTitle': '读取当前页面表单里的账号密码并保存',
      'pop.autoLaunch': '连不上时自动启动 KPVault',
      'pop.autoLaunchTitle': '点条目时如果应用没运行，自动把它启动起来（关掉就只提示，不拉起）',
      'pop.neverHint': '已设为不再提醒保存',
      'pop.neverRestore': '恢复提示',
      'pop.neverRestoreTitle': '这个域名重新恢复登录保存提示',
      'pop.neverList': '不再提醒的域名',
      'pop.neverRemove': '移除',
      'pop.neverRestored': '已恢复 {host} 的保存提示',

      // ---- 弹窗运行时提示 ----
      'pop.launching': 'KPVault 没在运行，正在启动…（若浏览器弹出确认框，请点「打开」）',
      'pop.launchFailed': '未能启动 KPVault',
      'pop.started': 'KPVault 已启动',
      'pop.buried': '库里有 {n} 条在「回收站」里，KPVault 与扩展都不显示回收站条目。在 KeePassXC 里把它们移出回收站即可',
      'pop.emptyCache': '缓存是空的。如果库里还有条目：打开 KPVault 解锁，再点下方「刷新列表」。',
      'pop.emptyNoMatch': '没有匹配的条目',
      'pop.emptyNotWeb': '当前页面不是普通网页',
      'pop.emptyNoUrl': '库里的条目都没有填「网址」，所以无法按域名匹配。在 KeePassXC 里给条目补上 URL 即可',
      'pop.emptySite': '这个站点没有匹配的条目',
      'pop.emptyFav': '还没有收藏（点条目左侧的 ★）',
      'pop.emptyRecent': '还没有使用记录',
      'pop.star': '收藏',
      'pop.unstar': '取消收藏',
      'pop.untitled': '(无标题)',
      'pop.noUsername': '(无用户名)',
      'pop.copyUsername': '复制账号',
      'pop.copyPassword': '复制密码（复制后 25 秒自动清除）',
      'pop.lockedNoCache': '已锁定 · 尚未缓存任何条目',
      'pop.noCache': '尚未缓存任何条目',
      'pop.lockedPrefix': '已锁定 · ',
      'pop.cacheMeta': '缓存 {n} 条 · 更新于 {when}',
      'pop.noCacheHint': '还没有缓存：打开 KPVault 解锁后，点下方「刷新列表」同步。',
      'pop.ungrouped': '（未分组）',
      'pop.moreHidden': '还有 {n} 条，用搜索缩小范围',
      'pop.unknownPage': '未知页面',
      'pop.noTab': '没有取到当前标签页，关掉弹窗重开一次',
      'pop.noTabShort': '没有取到当前标签页',
      'pop.scriptUnreachableShort': '页面脚本没连上：刷新这个页面后重试',
      'pop.notWeb': '当前页不是普通网页（{page}），无法填充。请到登录页再用',
      'pop.scriptUnreachable': '页面脚本没连上（{page}）：刷新这个页面后重试',
      'pop.scriptNoReply': '页面脚本无响应，刷新这个页面后重试',
      'pop.noPasswordField': '这个页面没有可填的密码框（{page}）',
      'pop.unlockToFill': '解锁后自动填入「{title}」',
      'pop.accountFallback': '该账号',
      'pop.appUnreachable': '连不上本机应用',
      'pop.getPasswordFailed': '获取密码失败',
      'pop.fillBroken': '往页面填的时候连接断了：刷新页面后重试',
      'pop.fillFailed': '填充失败',
      'pop.fieldPassword': '密码',
      'pop.fieldUsername': '账号',
      'pop.copiedPassword': '已复制密码 · 25 秒后自动清除',
      'pop.copiedUsername': '已复制账号',
      'pop.unlockToCopy': '解锁后自动复制{field}',
      'pop.entryNoField': '这个条目没有{field}',
      'pop.copyFailed': '复制失败',
      'pop.connectedBuilding': '已连接 KPVault · {n} 条（应用索引还在重建，先显示上次缓存；稍后再点「刷新列表」）',
      'pop.connectedZero': '已连接 · 0 条可见（另有 {n} 条在回收站，KPVault 不显示回收站条目）',
      'pop.connected': '已连接 KPVault · {n} 条（缓存最新）',
      'pop.synced': '已同步 {n} 条',
      'pop.tokenMismatch': '令牌不匹配，请重新粘贴',
      'pop.connectedLocked': '已连接 · 密码库已锁定（列表来自缓存，填充前需解锁）',
      'pop.unlockToPullNew': '解锁后拉取最新账号列表',
      'pop.unlockToPullFirst': '首次使用：解锁后拉取账号列表',
      'pop.portFixed': '端口已自动修正为 {port} · 点「刷新列表」连接',
      'pop.offlineCachedTap': '未连接 KPVault · 列表来自缓存（点条目或下方按钮会启动应用）',
      'pop.offlineCached': '未连接 KPVault · 列表来自缓存（点下方按钮启动应用）',
      'pop.notPaired': '还没有配对',
      'pop.pasteToken': '请粘贴令牌',
      'pop.tokenLength': '令牌应是 64 个字符，当前 {n} 个——可能没复制完整',
      'pop.repasteHint': '重新粘贴令牌。可在 KPVault「设置 → 浏览器填充」里点「复制」。',
      'pop.readFormFailed': '读不到表单内容',
      'pop.passwordEmpty': '密码框是空的：先在页面里输入密码再点这里',
      'pop.samePassword': '这个账号的密码和库里一致，无需保存',
      'pop.saved': '已保存：{path}',
      'pop.unlockToSave': '解锁后自动保存此页登录',
      'pop.saveFailed': '保存失败',

      // ---- 解锁窗口 ----
      'unl.title': '解锁 KPVault',
      'unl.masterPlaceholder': '主密码',
      'unl.unlock': '解锁',
      'unl.unlocking': '解锁中…',
      'unl.back': '返回列表',
      'unl.hint': '密码只发给 127.0.0.1 上的本机应用做一次解密，不写入浏览器存储、不出本机；解锁要跑一次 KDF。',
      'unl.needPassword': '请输入主密码',
      'unl.failed': '解锁失败',
      'unl.ctxGone': '扩展上下文已失效',
      'unl.pageGone': '解锁成功，但页面脚本没连上（刷新页面后重试）',
      'unl.saveStale': '解锁成功，但这次要保存的内容已失效，请重新点保存',
      'unl.saveFailed': '解锁成功，但保存失败',
      'unl.tabClosed': '解锁成功，但原页面已被关闭',
      'unl.readFailed': '解锁成功，但取密码失败',
      'unl.noOriginTab': '解锁成功，但没有记录发起解锁的页面',
      'unl.saveTitled': '解锁后自动保存「{title}」',
      'unl.saveCurrent': '解锁后自动保存这次登录',
      'unl.fillTitled': '解锁后自动填入「{title}」',
      'unl.fillCurrent': '解锁后自动填入当前页面',
      'unl.copyTitled': '解锁后自动复制「{title}」的{field}',
      'unl.copyCurrent': '解锁后自动复制这个条目的{field}',
      'unl.copyFailed': '解锁成功，但复制失败',

      // ---- 后台 ----
      'bg.noToken': '还没有配对：请在扩展弹窗里粘贴 KPVault 设置页的令牌',
      'bg.portFixed': '连不上 127.0.0.1:{port}，但检测到 KPVault 桥在端口 {found}，已自动改好端口，请点「刷新列表」重试',
      'bg.unreachable': '连不上本机应用（127.0.0.1:{port}）：应用没运行时点「启动 KPVault」；已运行则检查「设置 → 浏览器填充」里本地桥是否启用、端口是否一致',
      'bg.badToken': '令牌无效，请重新配对',
      'bg.badResponse': '本机应用返回了非 JSON 响应',
      'bg.entryGone': '条目不存在（可能已被重命名或删除）：点扩展图标 →「刷新列表」同步后再试',
      'bg.protocolFailed': '浏览器没能调用 kpvault:// 协议：请确认安装的是带注册表的安装版（开发模式无效）。',
      'bg.startedWaiting': 'KPVault 已启动，等待解锁',
      'bg.started': 'KPVault 已启动',
      'bg.confirmNotClicked': '没能启动：那个「打开 KPVault？」确认框还没点。点「打开」即可（勾上「始终允许」以后不再问）；若根本看不到确认框，说明当前不是安装版（开发模式、绿色版没有注册 kpvault:// 协议）。',
      'bg.startTimeout': '已请求启动，但 20 秒内连不上。应用可能还在启动，请稍后重试；若应用已在运行，检查「设置 → 浏览器填充」里本地桥是否启用、端口是否与扩展一致（默认 47823）。',
      // ---- 拉起过程的可见状态（v0.4.4）：扩展图标角标（「确认」/「启动中」）/ 悬停提示 / 原网页常驻 toast ----
      'bg.launchBadgeNeed': '确认',
      'bg.launchBadgeStarting': '启动中',
      'bg.launchTipConfirm': 'KPVault 正在打开：请看浏览器地址栏下方，点「打开」确认框即可（勾上「始终允许」以后不再问）',
      'bg.launchTipStarting': 'KPVault 正在启动，请稍候…',
      'bg.launchToastConfirm': '正在打开 KPVault：请看浏览器地址栏下方的确认框，点「打开」即可（勾上「始终允许」以后不再问）',
      'bg.launchToastStarting': '已点「打开」，KPVault 正在启动…',
      'bg.launchToastDone': 'KPVault 已启动，请稍候…',
      'bg.autoLaunchOff': '连不上本机应用（应用没运行），且「连不上时自动启动」已关闭。请手动打开 KPVault，或在扩展弹窗里点「启动 KPVault」。',
      'bg.unlockTimeout': 'KPVault 已启动，但 90 秒内没有解锁。请到 KPVault 窗口输入主密码，然后重新点一次账号。',
      'bg.locked': 'KPVault 已锁定，缓存保持不变',
      'bg.menuFill': '填入账号密码',
      'bg.menuCopyUsername': '复制账号',
      'bg.menuCopyPassword': '复制密码',
      'bg.menuEmpty': '当前页面没有匹配的账号',
      'bg.menuMore': '还有 {n} 个账号 · 在扩展弹窗里查看',
      'bg.menuStale': '菜单已过期：请重新右键',
      'bg.menuFailed': '操作失败',
      'bg.noCache': '还没有账号缓存：点扩展图标解锁一次后再试',
      'bg.hostNoMatch': '{host} 没有匹配的条目',
      'bg.currentPage': '当前页面',
      'bg.scriptUnreachable': '页面脚本没连上：刷新这个页面后重试',
      'bg.fillFailed': '填入失败',
      'bg.copyFailed': '复制失败',
      'bg.noTab': '没有拿到发起解锁的页面',

      // ---- 页面脚本（填充气泡 / 保存提示） ----
      'cnt.inputUnavailable': '输入框不可用，刷新页面再试',
      'cnt.noField': '没找到可填的输入框',
      'cnt.noPasswordField': '当前页面没有找到密码输入框',
      'cnt.noPasswordBox': '当前页面没有密码框',
      'cnt.iconTitle': 'KPVault：填入账号密码',
      'cnt.pickEntry': '选择要填入的账号',
      'cnt.pickEntryHint': '点条目直接填入当前密码框',
      'cnt.readingCache': '正在读取本地缓存…',
      'cnt.locked': 'KPVault 已锁定：点扩展图标解锁后再试',
      'cnt.noCache': '还没有缓存：打开 KPVault 扩展点一次「刷新缓存」',
      'cnt.noUrl': '库里的条目都没有填「网址」，无法按域名匹配',
      'cnt.siteNoMatch': '这个站点没有匹配的条目',
      'cnt.anchorLost': '输入框已失去焦点，请重新点一下输入框',
      'cnt.gettingPassword': '正在取密码…',
      'cnt.starting': 'KPVault 没在运行，正在启动…（浏览器弹「打开 KPVault？」时请点打开）',
      'cnt.startFailed': '没能启动 KPVault',
      'cnt.startedAnchorLost': 'KPVault 已启动，但输入框已失效：请重新点一下输入框再选账号',
      'cnt.startedUnlock': 'KPVault 已启动，请在 KPVault 窗口输入主密码，解锁后自动填入…',
      'cnt.unlockTimeout': '等待解锁超时，请重新点一次账号',
      'cnt.unlockedAnchorLost': '已解锁，但输入框已失效：请重新点一下输入框再选账号',
      'cnt.getPasswordFailed': '获取密码失败',
      'cnt.fillFailed': '填充失败',
      'cnt.saveTitle': '把这个账号保存到 KPVault？',
      'cnt.saveTitleUpdate': '用新密码覆盖 KPVault 里的这个账号？',
      'cnt.titlePrefix': '标题：{title}',
      'cnt.save': '保存',
      'cnt.overwrite': '覆盖',
      'cnt.saving': '保存中…',
      'cnt.ignore': '忽略',
      'cnt.neverAsk': '不再提醒',
      'cnt.neverAskTitle': '这个域名不再自动弹出保存提示（可随时在扩展弹窗里恢复）',
      'cnt.neverSaved': '已不再提醒 {host} 的保存提示（弹窗里可恢复）',
      'cnt.unlockToSave': '请在 KPVault 窗口输入主密码，解锁后自动保存…',
      'cnt.saved': '已保存：{path}',
      'cnt.unlockWindowShown': '已弹出解锁窗口，解锁后会自动保存',
      'cnt.saveFailed': '保存失败',
      'cnt.noAnchor': '没找到要填入的输入框：先点一下输入框再右键',
      'cnt.notInput': '这个元素不是输入框，无法填入',
      'cnt.readonly': '这个输入框当前不可编辑（隐藏、只读或禁用）',
      'cnt.entryNoUsername': '这个条目没有用户名',
      'cnt.entryNoPassword': '这个条目没有密码',
      'cnt.anchorLostRightClick': 'KPVault 已启动，但那个输入框已失效：请重新点一下输入框再右键',
      'cnt.unlockedRightClick': '已解锁，但那个输入框已失效：请重新点一下输入框再右键',
      'cnt.unlockRightClick': 'KPVault 已启动：请在 KPVault 窗口输入主密码，解锁后自动填入',
      'cnt.fillUsername': '填入账号',
      'cnt.fillPassword': '填入密码',
      'cnt.copyUsername': '复制账号',
      'cnt.copyPassword': '复制密码',
      'cnt.copying': '正在复制…',
      'cnt.copyFailed': '复制失败',
      'cnt.unlockToCopy': 'KPVault 已启动：请在 KPVault 窗口输入主密码，解锁后自动复制{name}',
      'cnt.pickFor': '{label} · 选择账号',
      'cnt.close': '关闭',
      'cnt.filling': '正在填入…',
      'cnt.pickOneHint': '点一条即可{label} · Esc 关闭',
      'cnt.emptyValue': '要填入的内容为空',
      'cnt.saveStale': '待保存的内容已失效',
      'cnt.clickAnchorFirst': '请先在要填入的输入框里点一下，再右键',
    },
    en: {
      'pop.repair': 'Re-pair',
      'pop.repairTitle': 'Paste the pairing token again',
      'pop.statusConnecting': 'Connecting…',
      'pop.launch': 'Start KPVault',
      'pop.launchHint':
        'The browser will ask "Open KPVault?" — click "Open" (tick "Always allow" to stop being asked). The first time it briefly switches to a confirmation tab, which closes and returns you here. Once it starts you can enter the master password right here; this needs the installed build (dev mode does not register the protocol).',
      'pop.pairHint': 'Paste the token from KPVault "Settings → Browser autofill" here (64 characters, no spaces).',
      'pop.tokenPlaceholder': 'Pairing token (64 characters)',
      'pop.saveAndConnect': 'Save and connect',
      'pop.back': 'Back',
      'pop.portLabel': 'Port',
      'pop.portHint': '(the app port is fixed, 47823 by default — use the one shown in "Settings → Browser autofill"; it is detected and corrected automatically when unreachable)',
      'pop.searchPlaceholder': 'Search name, username, domain or group',
      'pop.tabMatched': 'Matched',
      'pop.tabAll': 'All',
      'pop.tabFav': 'Starred',
      'pop.tabRecent': 'Recent',
      'pop.sync': 'Refresh',
      'pop.savePage': 'Save this login',
      'pop.savePageTitle': "Read the credentials in this page's form and save them",
      'pop.autoLaunch': 'Start KPVault automatically when unreachable',
      'pop.autoLaunchTitle': 'Start the app when you click an entry and it is not running (turn off to only show a hint)',
      'pop.neverHint': 'Saving prompts are muted for this site',
      'pop.neverRestore': 'Restore prompts',
      'pop.neverRestoreTitle': 'Show the save prompt on this domain again',
      'pop.neverList': 'Muted domains',
      'pop.neverRemove': 'Remove',
      'pop.neverRestored': 'Prompts restored for {host}',

      'pop.launching': 'KPVault is not running, starting it… (click "Open" if the browser asks)',
      'pop.launchFailed': 'Could not start KPVault',
      'pop.started': 'KPVault started',
      'pop.buried': '{n} entries are in the recycle bin. Neither KPVault nor the extension lists them — move them out of the bin in KeePassXC.',
      'pop.emptyCache': 'The cache is empty. If the vault has entries: unlock KPVault, then click "Refresh" below.',
      'pop.emptyNoMatch': 'No matching entries',
      'pop.emptyNotWeb': 'This page is not a regular web page',
      'pop.emptyNoUrl': 'None of the entries has a URL, so they cannot be matched by domain. Add URLs in KeePassXC.',
      'pop.emptySite': 'No entries match this site',
      'pop.emptyFav': 'Nothing starred yet (click the ★ next to an entry)',
      'pop.emptyRecent': 'No history yet',
      'pop.star': 'Star',
      'pop.unstar': 'Remove star',
      'pop.untitled': '(no title)',
      'pop.noUsername': '(no username)',
      'pop.copyUsername': 'Copy username',
      'pop.copyPassword': 'Copy password (clears from the clipboard after 25 seconds)',
      'pop.lockedNoCache': 'Locked · nothing cached yet',
      'pop.noCache': 'Nothing cached yet',
      'pop.lockedPrefix': 'Locked · ',
      'pop.cacheMeta': 'Cached: {n} · updated {when}',
      'pop.noCacheHint': 'Nothing cached yet: unlock KPVault, then click "Refresh" below.',
      'pop.ungrouped': '(no group)',
      'pop.moreHidden': '{n} more — narrow it down with search',
      'pop.unknownPage': 'unknown page',
      'pop.noTab': 'Could not read the current tab. Close the popup and open it again.',
      'pop.noTabShort': 'Could not read the current tab',
      'pop.scriptUnreachableShort': 'The page script is unreachable. Reload the page and try again.',
      'pop.notWeb': 'This page is not a regular web page ({page}), so it cannot be filled. Open the login page instead.',
      'pop.scriptUnreachable': 'The page script is not reachable ({page}). Reload the page and try again.',
      'pop.scriptNoReply': 'The page script did not respond. Reload the page and try again.',
      'pop.noPasswordField': 'This page has no password field to fill ({page})',
      'pop.unlockToFill': 'Fill "{title}" automatically after unlocking',
      'pop.accountFallback': 'this account',
      'pop.appUnreachable': 'Cannot reach the local app',
      'pop.getPasswordFailed': 'Could not read the password',
      'pop.fillBroken': 'The connection dropped while filling. Reload the page and try again.',
      'pop.fillFailed': 'Fill failed',
      'pop.fieldPassword': 'password',
      'pop.fieldUsername': 'username',
      'pop.copiedPassword': 'Password copied · clears in 25 seconds',
      'pop.copiedUsername': 'Username copied',
      'pop.unlockToCopy': 'Copy the {field} automatically after unlocking',
      'pop.entryNoField': 'This entry has no {field}',
      'pop.copyFailed': 'Copy failed',
      'pop.connectedBuilding': 'Connected to KPVault · {n} entries (the index is still rebuilding, so the last cache is shown; click "Refresh" again shortly)',
      'pop.connectedZero': 'Connected · 0 entries visible ({n} in the recycle bin, which KPVault does not list)',
      'pop.connected': 'Connected to KPVault · {n} entries (cache up to date)',
      'pop.synced': 'Synced: {n}',
      'pop.tokenMismatch': 'Token mismatch. Paste it again.',
      'pop.connectedLocked': 'Connected · the vault is locked (the list comes from the cache; unlock before filling)',
      'pop.unlockToPullNew': 'Unlock to pull the latest account list',
      'pop.unlockToPullFirst': 'First use: unlock to pull the account list',
      'pop.portFixed': 'Port corrected to {port} · click "Refresh" to connect',
      'pop.offlineCachedTap': 'Not connected to KPVault · the list comes from the cache (clicking an entry or the button below starts the app)',
      'pop.offlineCached': 'Not connected to KPVault · the list comes from the cache (click the button below to start the app)',
      'pop.notPaired': 'Not paired yet',
      'pop.pasteToken': 'Paste the token',
      'pop.tokenLength': 'The token should be 64 characters, but this one has {n} — it may not have copied fully',
      'pop.repasteHint': 'Paste the token again. You can click "Copy" in KPVault "Settings → Browser autofill".',
      'pop.readFormFailed': 'Could not read the form',
      'pop.passwordEmpty': 'The password field is empty: type the password on the page first, then click here',
      'pop.samePassword': 'This password matches the stored one; nothing to save',
      'pop.saved': 'Saved: {path}',
      'pop.unlockToSave': 'Save this login automatically after unlocking',
      'pop.saveFailed': 'Save failed',

      'unl.title': 'Unlock KPVault',
      'unl.masterPlaceholder': 'Master password',
      'unl.unlock': 'Unlock',
      'unl.unlocking': 'Unlocking…',
      'unl.back': 'Back to list',
      'unl.hint': 'The password is sent only to the app on 127.0.0.1 for one decryption — never written to browser storage, never leaves this machine. Unlocking runs one KDF.',
      'unl.needPassword': 'Enter your master password',
      'unl.failed': 'Unlock failed',
      'unl.ctxGone': 'The extension context is no longer valid',
      'unl.pageGone': 'Unlocked, but the page script is unreachable (reload the page and try again)',
      'unl.saveStale': 'Unlocked, but the pending save has expired. Click save again.',
      'unl.saveFailed': 'Unlocked, but saving failed',
      'unl.tabClosed': 'Unlocked, but the original page was closed',
      'unl.readFailed': 'Unlocked, but reading the password failed',
      'unl.noOriginTab': 'Unlocked, but the originating page was not recorded',
      'unl.saveTitled': 'Save "{title}" automatically after unlocking',
      'unl.saveCurrent': 'Save this login automatically after unlocking',
      'unl.fillTitled': 'Fill "{title}" automatically after unlocking',
      'unl.fillCurrent': 'Fill the current page automatically after unlocking',
      'unl.copyTitled': 'Copy the {field} of "{title}" automatically after unlocking',
      'unl.copyCurrent': 'Copy the {field} of this entry automatically after unlocking',
      'unl.copyFailed': 'Unlocked, but copying failed',

      'bg.noToken': 'Not paired yet: paste the token from the KPVault settings page into the extension popup',
      'bg.portFixed': 'Cannot reach 127.0.0.1:{port}, but the KPVault bridge was found on port {found}; the port has been corrected — click "Refresh" to retry',
      'bg.unreachable': 'Cannot reach the local app (127.0.0.1:{port}). If it is not running, click "Start KPVault"; if it is, check that the local bridge is enabled in "Settings → Browser autofill" and that the port matches',
      'bg.badToken': 'Invalid token. Re-pair the extension.',
      'bg.badResponse': 'The local app returned a non-JSON response',
      'bg.entryGone': 'That entry no longer exists (it may have been renamed or deleted). Click the extension icon → "Refresh", then try again.',
      'bg.protocolFailed': 'The browser could not open the kpvault:// protocol. Make sure the installed build is used (it registers the protocol; dev mode does not).',
      'bg.startedWaiting': 'KPVault started, waiting for unlock',
      'bg.started': 'KPVault started',
      'bg.confirmNotClicked': 'Could not start: the "Open KPVault?" prompt was never accepted. Click "Open" (tick "Always allow" to stop being asked). If you never see the prompt, this is not the installed build (dev and portable builds do not register the kpvault:// protocol).',
      'bg.startTimeout': 'Start was requested but the app was unreachable within 20 seconds. It may still be starting — try again shortly. If it is already running, check that the local bridge is enabled in "Settings → Browser autofill" and that the port matches (default 47823).',
      'bg.autoLaunchOff': 'Cannot reach the local app (it is not running) and automatic start is turned off. Open KPVault manually, or click "Start KPVault" in the extension popup.',
      'bg.unlockTimeout': 'KPVault started but was not unlocked within 90 seconds. Enter the master password in the KPVault window, then click the account again.',
      // ---- launch-state indicators (v0.4.4): action badge ("OPEN"/"…") / tooltip / sticky toast on the original page ----
      'bg.launchBadgeNeed': 'OPEN',
      'bg.launchBadgeStarting': '…',
      'bg.launchTipConfirm': 'KPVault is starting: look under the address bar and click "Open" in the prompt (tick "Always allow" to stop being asked)',
      'bg.launchTipStarting': 'KPVault is starting, please wait…',
      'bg.launchToastConfirm': 'Starting KPVault: look under the address bar and click "Open" in the prompt (tick "Always allow" to stop being asked)',
      'bg.launchToastStarting': 'Opened — KPVault is starting…',
      'bg.launchToastDone': 'KPVault started, please wait…',
      'bg.locked': 'KPVault is locked; the cache is unchanged',
      'bg.menuFill': 'Fill username & password',
      'bg.menuCopyUsername': 'Copy username',
      'bg.menuCopyPassword': 'Copy password',
      'bg.menuEmpty': 'No matching account for this page',
      'bg.menuMore': '{n} more · see the extension popup',
      'bg.menuStale': 'The menu is stale: right-click again',
      'bg.menuFailed': 'Action failed',
      'bg.noCache': 'No cached accounts yet: click the extension icon and unlock once',
      'bg.hostNoMatch': 'No entries match {host}',
      'bg.currentPage': 'this page',
      'bg.scriptUnreachable': 'The page script is unreachable. Reload the page and try again.',
      'bg.fillFailed': 'Fill failed',
      'bg.copyFailed': 'Copy failed',
      'bg.noTab': 'The originating page could not be found',

      'cnt.inputUnavailable': 'The input is unavailable. Reload the page and try again.',
      'cnt.noField': 'No fillable input was found',
      'cnt.noPasswordField': 'No password field was found on this page',
      'cnt.noPasswordBox': 'This page has no password box',
      'cnt.iconTitle': 'KPVault: fill username and password',
      'cnt.pickEntry': 'Choose an account to fill',
      'cnt.pickEntryHint': 'Click an entry to fill the focused password box',
      'cnt.readingCache': 'Reading the local cache…',
      'cnt.locked': 'KPVault is locked: click the extension icon to unlock, then try again',
      'cnt.noCache': 'Nothing cached yet: open the KPVault extension and click "Refresh" once',
      'cnt.noUrl': 'None of the entries has a URL, so they cannot be matched by domain',
      'cnt.siteNoMatch': 'No entries match this site',
      'cnt.anchorLost': 'The input lost focus. Click it again.',
      'cnt.gettingPassword': 'Reading the password…',
      'cnt.starting': 'KPVault is not running, starting it… (click Open if the browser asks)',
      'cnt.startFailed': 'Could not start KPVault',
      'cnt.startedAnchorLost': 'KPVault started, but the input is no longer valid: click it again and pick the account',
      'cnt.startedUnlock': 'KPVault started. Enter the master password in the KPVault window; it fills automatically after unlocking…',
      'cnt.unlockTimeout': 'Timed out waiting for unlock. Click the account again.',
      'cnt.unlockedAnchorLost': 'Unlocked, but the input is no longer valid: click it again and pick the account',
      'cnt.getPasswordFailed': 'Could not read the password',
      'cnt.fillFailed': 'Fill failed',
      'cnt.saveTitle': 'Save this account to KPVault?',
      'cnt.saveTitleUpdate': 'Overwrite this account in KPVault with the new password?',
      'cnt.titlePrefix': 'Title: {title}',
      'cnt.save': 'Save',
      'cnt.overwrite': 'Overwrite',
      'cnt.saving': 'Saving…',
      'cnt.ignore': 'Ignore',
      'cnt.neverAsk': "Don't ask again",
      'cnt.neverAskTitle': 'Stop asking to save on this domain (restore anytime from the popup)',
      'cnt.neverSaved': 'No longer asking to save on {host} (restore from the popup)',
      'cnt.unlockToSave': 'Enter the master password in the KPVault window; it saves automatically after unlocking…',
      'cnt.saved': 'Saved: {path}',
      'cnt.unlockWindowShown': 'The unlock window is open; it saves automatically after unlocking',
      'cnt.saveFailed': 'Save failed',
      'cnt.noAnchor': 'No input to fill: click the input first, then right-click',
      'cnt.notInput': 'That element is not an input, so it cannot be filled',
      'cnt.readonly': 'That input is not editable right now (hidden, read-only or disabled)',
      'cnt.entryNoUsername': 'This entry has no username',
      'cnt.entryNoPassword': 'This entry has no password',
      'cnt.anchorLostRightClick': 'KPVault started, but that input is no longer valid: click it again and right-click',
      'cnt.unlockedRightClick': 'Unlocked, but that input is no longer valid: click it again and right-click',
      'cnt.unlockRightClick': 'KPVault started: enter the master password in the KPVault window; it fills automatically after unlocking',
      'cnt.fillUsername': 'Fill username',
      'cnt.fillPassword': 'Fill password',
      'cnt.copyUsername': 'Copy username',
      'cnt.copyPassword': 'Copy password',
      'cnt.copying': 'Copying…',
      'cnt.copyFailed': 'Copy failed',
      'cnt.unlockToCopy': 'KPVault started: enter the master password in the KPVault window; it copies the {name} after unlocking',
      'cnt.pickFor': '{label} · choose an account',
      'cnt.close': 'Close',
      'cnt.filling': 'Filling…',
      'cnt.pickOneHint': 'Click one to {label} · Esc closes',
      'cnt.emptyValue': 'Nothing to fill in',
      'cnt.saveStale': 'The pending save has expired',
      'cnt.clickAnchorFirst': 'Click the input you want to fill first, then right-click',
    },
  }

  function detectLang() {
    let raw = ''
    try {
      raw = (chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || ''
    } catch (_err) {
      raw = ''
    }
    if (!raw) {
      try {
        raw = navigator.language || ''
      } catch (_err) {
        raw = ''
      }
    }
    return String(raw).toLowerCase().startsWith('zh') ? 'zh' : 'en'
  }

  const lang = detectLang()
  const table = STR[lang] || STR.zh

  /** 取文案；key 不存在就回退成 key（宁可丑也不抛） */
  function KP_T(key, params) {
    const raw = table[key]
    if (raw === undefined) return key
    if (!params) return raw
    return raw.replace(/\{(\w+)\}/g, function (whole, name) {
      return Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole
    })
  }

  /**
   * 把 HTML 里的静态文案换掉：
   *   data-i18n="key"            → textContent
   *   data-i18n-title="key"      → title
   *   data-i18n-placeholder="key"→ placeholder
   */
  function KP_APPLY_I18N(root) {
    const doc = root || document
    doc.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = KP_T(el.getAttribute('data-i18n'))
    })
    doc.querySelectorAll('[data-i18n-title]').forEach(function (el) {
      el.setAttribute('title', KP_T(el.getAttribute('data-i18n-title')))
    })
    doc.querySelectorAll('[data-i18n-placeholder]').forEach(function (el) {
      el.setAttribute('placeholder', KP_T(el.getAttribute('data-i18n-placeholder')))
    })
    try {
      doc.documentElement.setAttribute('lang', lang === 'zh' ? 'zh-CN' : 'en')
    } catch (_err) {
      /* 忽略 */
    }
  }

  globalThis.KP_I18N = { lang: lang, t: KP_T, apply: KP_APPLY_I18N }
  globalThis.KP_LANG = lang
  globalThis.KP_T = KP_T
  globalThis.KP_APPLY_I18N = KP_APPLY_I18N
})()
