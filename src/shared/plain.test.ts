import { describe, expect, it } from 'vitest'
import { toPlain } from './plain'

describe('toPlain', () => {
  it('基本类型原样返回', () => {
    expect(toPlain('a')).toBe('a')
    expect(toPlain(1)).toBe(1)
    expect(toPlain(true)).toBe(true)
    expect(toPlain(null)).toBeNull()
    expect(toPlain(undefined)).toBeUndefined()
  })

  it('展开 Proxy（模拟 Vue 的响应式对象）', () => {
    const target = { group: '', title: 'GitHub', username: 'u', password: 'p', url: '', notes: '' }
    const proxy = new Proxy(target, {
      get: (t, k) => t[k as keyof typeof t],
      ownKeys: (t) => Reflect.ownKeys(t),
      getOwnPropertyDescriptor: (t, k) => Reflect.getOwnPropertyDescriptor(t, k),
    })

    const plain = toPlain(proxy)
    expect(plain).not.toBe(proxy)
    expect(plain).toEqual(target)
    // 关键：展开后必须能被 structuredClone（IPC 正是用它）
    expect(() => structuredClone(plain)).not.toThrow()
    expect(() => structuredClone(proxy)).toThrow()
  })

  it('递归处理嵌套对象与数组，且不共享引用', () => {
    const src = { a: { b: 1 }, list: [{ c: 2 }] }
    const out = toPlain(src)
    expect(out).toEqual(src)
    expect(out.a).not.toBe(src.a)
    expect(out.list).not.toBe(src.list)
  })

  it('不修改原对象', () => {
    const src = { a: 1 }
    toPlain(src)
    expect(src).toEqual({ a: 1 })
  })
})
