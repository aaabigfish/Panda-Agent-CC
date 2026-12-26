import { describe, expect, it } from 'vitest'
import { retryDelay } from '../src/main/llm/retry'

const withHeaders = (headers: unknown) => ({ status: 429, headers })

describe('retryDelay', () => {
  it('backs off exponentially up to 30 s without a server hint', () => {
    expect([1, 2, 3, 6, 10].map((n) => retryDelay({ status: 500 }, n))).toEqual([1000, 2000, 4000, 30000, 30000])
    expect(retryDelay(new Error('network'), 1)).toBe(1000)
  })

  it('waits as long as the server asks, from a Headers object or a plain one', () => {
    expect(retryDelay(withHeaders(new Headers({ 'retry-after': '20' })), 1)).toBe(20000)
    expect(retryDelay(withHeaders({ 'retry-after': '20' }), 1)).toBe(20000)
    expect(retryDelay(withHeaders({ 'retry-after-ms': '1500', 'retry-after': '20' }), 1)).toBe(1500)
  })

  it('understands an HTTP date', () => {
    const now = Date.parse('2026-12-26T00:00:00Z')
    expect(retryDelay(withHeaders({ 'retry-after': 'Sat, 26 Dec 2026 00:00:45 GMT' }), 1, now)).toBe(45000)
    expect(retryDelay(withHeaders({ 'retry-after': 'Sat, 26 Dec 2026 00:00:00 GMT' }), 2, now)).toBe(2000) // 已经过了
  })

  it('never waits less than the backoff or more than two minutes', () => {
    expect(retryDelay(withHeaders({ 'retry-after': '1' }), 4)).toBe(8000)
    expect(retryDelay(withHeaders({ 'retry-after': '3600' }), 1)).toBe(120000)
  })

  it('ignores a hint it cannot read', () => {
    for (const v of ['soon', '-5', '0', '']) expect(retryDelay(withHeaders({ 'retry-after': v }), 3)).toBe(4000)
  })
})
