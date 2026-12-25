import { describe, expect, it } from 'vitest'
import { orAbort } from '../src/main/tools/types'

describe('orAbort', () => {
  it('passes the result and the rejection through', async () => {
    const ac = new AbortController()
    await expect(orAbort(Promise.resolve(1), ac.signal)).resolves.toBe(1)
    await expect(orAbort(Promise.reject(new Error('x')), ac.signal)).rejects.toThrow('x')
  })

  it('ends at once when stopped while waiting', async () => {
    const ac = new AbortController()
    const never = new Promise<void>(() => {})
    const p = orAbort(never, ac.signal)
    ac.abort()
    await expect(p).rejects.toThrow('已停止')
  })

  it('does not wait at all when already stopped', async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(orAbort(new Promise<void>(() => {}), ac.signal)).rejects.toThrow('已停止')
  })
})
