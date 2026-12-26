import { describe, expect, it } from 'vitest'
import { parallelRuns } from '../src/main/parallel'

const call = (id: string, name = 'fs_read') => ({ id, name, args: {} })
const readOnly = (c: { name: string }) => c.name === 'fs_read'

describe('parallelRuns', () => {
  it('starts a run of consecutive read-only calls together, when the loop reaches its first one', async () => {
    const started: string[] = []
    const release: Record<string, (v: string) => void> = {}
    const take = parallelRuns([call('a'), call('b'), call('c')], readOnly, (c) => {
      started.push(c.id)
      return new Promise((r) => (release[c.id] = r))
    })
    await Promise.resolve()
    expect(started).toEqual([]) // 主循环还没走到
    const a = take(0)
    await Promise.resolve()
    expect(started).toEqual(['a', 'b', 'c'])
    release.c('C')
    release.a('A')
    release.b('B')
    expect(await Promise.all([a, take(1), take(2)])).toEqual(['A', 'B', 'C'])
    expect(started).toHaveLength(3) // 取结果不会再启动一次
  })

  it('does not start a read before a write that precedes it in the step', async () => {
    const started: string[] = []
    const take = parallelRuns([call('r0'), call('w', 'fs_edit'), call('r1'), call('r2')], readOnly, async (c) => (started.push(c.id), c.id))
    expect(take(0)).toBeUndefined() // 单独一个，照常执行
    expect(take(1)).toBeUndefined() // 写操作
    await Promise.resolve()
    expect(started).toEqual([])
    expect(await take(2)).toBe('r1')
    expect(started).toEqual(['r1', 'r2'])
    expect(await take(3)).toBe('r2')
  })

  it('leaves a single read-only call to the normal path', () => {
    let ran = 0
    const take = parallelRuns([call('a'), call('w', 'fs_write')], readOnly, async () => `${++ran}`)
    expect(take(0)).toBeUndefined()
    expect(ran).toBe(0)
  })

  it('lets the caller exclude a call by its position', async () => {
    const started: string[] = []
    const take = parallelRuns([call('a'), call('b'), call('c')], (c, i) => i < 2 && readOnly(c), async (c) => (started.push(c.id), c.id))
    await take(0)
    expect(started).toEqual(['a', 'b'])
    expect(take(2)).toBeUndefined()
  })

  it('keeps a failure for whoever awaits it, including a synchronous throw', async () => {
    const take = parallelRuns([call('a'), call('b')], readOnly, (c) => {
      if (c.id === 'a') throw new Error('boom')
      return Promise.reject(new Error('later'))
    })
    await expect(take(0)).rejects.toThrow('boom')
    await expect(take(1)).rejects.toThrow('later')
  })

  it('tells two calls with the same id apart', async () => {
    const take = parallelRuns([{ id: 'x', name: 'fs_read', args: { n: 1 } }, { id: 'x', name: 'fs_read', args: { n: 2 } }], readOnly, async (c) => String(c.args.n))
    expect(await take(0)).toBe('1')
    expect(await take(1)).toBe('2')
  })
})
