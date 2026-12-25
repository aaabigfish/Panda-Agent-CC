import { describe, expect, it } from 'vitest'
import { fmtSize } from '../src/renderer/src/attachments'

describe('fmtSize', () => {
  it('picks a unit by magnitude', () => {
    expect(fmtSize(512)).toBe('512 B')
    expect(fmtSize(1536)).toBe('1.5 KB')
    expect(fmtSize(5 * 1024 * 1024)).toBe('5.0 MB')
  })
})
