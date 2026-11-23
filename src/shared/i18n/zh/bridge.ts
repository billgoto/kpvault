/**
 * 浏览器填充桥的返回值文案（`main/browser/server.ts`）。
 * 这里**不能**用主进程当前语言求值：请求方是浏览器扩展，语言由扩展决定
 * （见 `Accept-Language` 的处理）。
 */
export const bridge = {
  'bridge.badOrigin': '只接受浏览器扩展的请求',
  'bridge.badToken': '令牌无效，请在扩展里重新配对',
  'bridge.badBody': '请求体不是合法 JSON',
  'bridge.fallback': '本地处理失败',
  'bridge.badType': '未知的 type：{type}',
  'bridge.emptyMasterPassword': '主密码不能为空',
  'bridge.masterPasswordTooLong': '主密码过长',
  'bridge.unlockFailed': '解锁失败',
  'bridge.locked': 'KPVault 已锁定',
  'bridge.entryNotFound': '条目不存在',
  'bridge.denied': '用户拒绝了本次请求',
  'bridge.noUsername': '这个条目没有用户名',
  'bridge.noPassword': '这个条目没有密码',
  'bridge.emptyPassword': '密码为空',
} as const
