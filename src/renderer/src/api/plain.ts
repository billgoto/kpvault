/**
 * 渲染进程侧的唯一出口：所有要交给 IPC 的对象都必须先过这里。
 *
 * 为什么不能放在 preload 里做：contextBridge 在把参数交给 preload 之前
 * 就执行了 structured clone，Vue 的响应式 Proxy 会在那一步直接抛
 * `An object could not be cloned.`，preload 里的函数根本不会被调用
 * （已实测确认）。所以展开必须发生在**调用 IPC 之前**，也就是这里。
 */
export { toPlain } from '../../../shared/plain'
