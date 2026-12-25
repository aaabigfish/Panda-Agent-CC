import { describe, expect, it } from 'vitest'
import { truncate } from '../src/main/tools/types'

describe('truncate', () => {
  it('leaves short text alone', () => {
    expect(truncate('hello', 10)).toBe('hello')
  })

  it('keeps the head and the tail of long text', () => {
    const out = truncate('a'.repeat(50) + 'b'.repeat(50), 20)
    expect(out.startsWith('a'.repeat(10))).toBe(true)
    expect(out.endsWith('b'.repeat(10))).toBe(true)
    expect(out).toContain('已截断 80 字符')
  })
})
