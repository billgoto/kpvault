/**
 * 把对象展开成"可 structured-clone"的普通对象。
 *
 * 为什么需要：Vue 的 `ref`/`reactive` 返回的是 Proxy，直接传给
 * `ipcRenderer.invoke` 会抛 `Error: An object could not be cloned.`。
 * 这个错误发生在渲染进程的 Promise 上，若调用方没写 catch，
 * 表现就是"点了按钮完全没反应"（实测确认）。
 *
 * 因此 preload 对所有出参统一做一次 plain 化，作为最后一道防线；
 * 渲染层仍建议传字面量或 `{ ...form }`，双重保险。
 */
export function toPlain<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((v) => toPlain(v)) as unknown as T
  // Date / RegExp 等不是本项目 IPC 的参数类型，遇到时按普通对象处理会失真，
  // 故显式放行（保持原引用），避免悄悄改语义。
  if (value instanceof Date || value instanceof RegExp) return value

  const src = value as unknown as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(src)) out[key] = toPlain(src[key])
  return out as unknown as T
}
