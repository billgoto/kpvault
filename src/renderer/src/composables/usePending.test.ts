import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { usePending } from './usePending'

describe('usePending', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('快操作（< delayMs）不显示 loading，但仍会 active 以禁用按钮', async () => {
    const p = usePending({ delayMs: 150, minVisibleMs: 300 })
    let resolve!: () => void
    const task = new Promise<void>((r) => (resolve = r))
    const running = p.run('保存中…', () => task)

    expect(p.active.value).toBe(true)
    expect(p.label.value).toBe('保存中…')
    await vi.advanceTimersByTimeAsync(80)
    expect(p.visible.value).toBe(false)

    resolve()
    await running
    await vi.advanceTimersByTimeAsync(500)
    expect(p.visible.value).toBe(false)
    expect(p.active.value).toBe(false)
  })

  it('超过 delayMs 才出现，且一旦出现至少停留 minVisibleMs', async () => {
    const p = usePending({ delayMs: 150, minVisibleMs: 300 })
    let resolve!: () => void
    const task = new Promise<void>((r) => (resolve = r))
    const running = p.run('解锁中…', () => task)

    await vi.advanceTimersByTimeAsync(200)
    expect(p.visible.value).toBe(true)

    resolve() // 从"开始显示"起只过了 50ms
    await running
    expect(p.active.value).toBe(false)
    expect(p.visible.value).toBe(true) // 还不能消失

    await vi.advanceTimersByTimeAsync(300)
    expect(p.visible.value).toBe(false)
  })

  it('显示时长已足够时，结束立即隐藏（不额外拖时间）', async () => {
    const p = usePending({ delayMs: 150, minVisibleMs: 300 })
    let resolve!: () => void
    const task = new Promise<void>((r) => (resolve = r))
    const running = p.run('正在写入…', () => task)

    await vi.advanceTimersByTimeAsync(600) // 150 开始显示，已显示约 450ms
    expect(p.visible.value).toBe(true)

    resolve()
    await running
    expect(p.visible.value).toBe(false)
  })

  it('任务抛错也会收起 loading，并把错误抛给调用方', async () => {
    const p = usePending({ delayMs: 0, minVisibleMs: 0 })
    await expect(
      p.run('失败…', async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    await vi.advanceTimersByTimeAsync(10)
    expect(p.active.value).toBe(false)
    expect(p.visible.value).toBe(false)
  })
})
