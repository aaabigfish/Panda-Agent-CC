import { describe, expect, it } from 'vitest'
import { cutHead, truncate } from '../src/main/tools/types'

const wellFormed = (s: string) => !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s)

describe('cutting strings that contain surrogate pairs', () => {
  it('cutHead drops a high surrogate left alone at the end', () => {
    expect(cutHead('ab😀cd', 3)).toBe('ab')
    expect(cutHead('ab😀cd', 4)).toBe('ab😀')
  })

  it('truncate never leaves half an emoji at either cut', () => {
    for (let pad = 0; pad < 4; pad++) {
      const out = truncate('x'.repeat(pad) + '好的😀'.repeat(6000), 8000)
      expect(wellFormed(out)).toBe(true)
      expect(out).toContain('已截断')
    }
  })
})
