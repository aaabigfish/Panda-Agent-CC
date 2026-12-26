import { describe, expect, it } from 'vitest'
import { repeatedFailure } from '../src/main/repeatGuard'

const call = (name: string, args: Record<string, unknown> = {}) => ({ id: Math.random().toString(), name, args })
const run = () => new AbortController().signal

describe('repeatedFailure', () => {
  it('trips on the third consecutive failure of the same call', () => {
    const r = run()
    expect(repeatedFailure(r, call('fs_edit', { path: 'a' }), true)).toBe(false)
    expect(repeatedFailure(r, call('fs_edit', { path: 'a' }), true)).toBe(false)
    expect(repeatedFailure(r, call('fs_edit', { path: 'a' }), true)).toBe(true)
  })

  it('starts over after a success or a different call', () => {
    const r = run()
    repeatedFailure(r, call('x', { a: 1 }), true)
    repeatedFailure(r, call('x', { a: 1 }), true)
    expect(repeatedFailure(r, call('x', { a: 1 }), false)).toBe(false)
    repeatedFailure(r, call('x', { a: 1 }), true)
    repeatedFailure(r, call('x', { a: 1 }), true)
    expect(repeatedFailure(r, call('x', { a: 2 }), true)).toBe(false) // 参数不同
    expect(repeatedFailure(r, call('y', { a: 2 }), true)).toBe(false) // 工具不同
  })

  it('counts each run separately', () => {
    const a = run()
    const b = run()
    repeatedFailure(a, call('x'), true)
    repeatedFailure(a, call('x'), true)
    expect(repeatedFailure(b, call('x'), true)).toBe(false)
    expect(repeatedFailure(a, call('x'), true)).toBe(true)
  })
})
