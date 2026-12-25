import { describe, expect, it } from 'vitest'
import { OutputBuffer, truncate } from '../src/main/tools/types'

/** 按随机大小的块喂进去，结果必须和一次性截断完全一样 */
function feed(text: string, max: number, chunk: number) {
  const b = new OutputBuffer(max)
  for (let i = 0; i < text.length; i += chunk) b.push(text.slice(i, i + chunk))
  return b.toString()
}

describe('OutputBuffer', () => {
  const line = (i: number) => `line ${i}\n`
  const make = (n: number) => Array.from({ length: n }, (_, i) => line(i)).join('')

  it('returns short output unchanged', () => {
    expect(feed('hello', 100, 2)).toBe('hello')
  })

  it.each([1, 7, 64, 1000, 5000])('matches truncate() on the whole output (chunk %i)', (chunk) => {
    for (const n of [5, 12, 13, 30, 500, 4000]) {
      const text = make(n)
      expect(feed(text, 100, chunk)).toBe(truncate(text, 100))
    }
  })

  it('keeps memory bounded however much is pushed', () => {
    const b = new OutputBuffer(1000)
    const block = 'x'.repeat(4096)
    for (let i = 0; i < 5000; i++) b.push(block)
    const held = (b as unknown as { head: string; rest: string }).head.length + (b as unknown as { rest: string }).rest.length
    expect(held).toBeLessThanOrEqual(500 + 2000 + 4096)
    expect(b.toString()).toContain(`已截断 ${5000 * 4096 - 1000} 字符`)
  })
})
