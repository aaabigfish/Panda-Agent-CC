import { describe, expect, it } from 'vitest'
import { decodeText } from '../src/renderer/src/textDecode'

const bytes = (...b: number[]) => new Uint8Array(b).buffer

describe('decodeText', () => {
  it('reads UTF-8', () => {
    expect(decodeText(new TextEncoder().encode('token.abc 你好').buffer as ArrayBuffer)).toBe('token.abc 你好')
  })

  it('returns an empty string for an empty file', () => {
    expect(decodeText(bytes())).toBe('')
  })

  it('reads UTF-16 with a byte order mark', () => {
    expect(decodeText(bytes(0xff, 0xfe, 0x68, 0x00, 0x69, 0x00))).toBe('hi')
    expect(decodeText(bytes(0xfe, 0xff, 0x00, 0x68, 0x00, 0x69))).toBe('hi')
  })

  it('reads GBK text that is not valid UTF-8', () => {
    // “你好” in GBK
    expect(decodeText(bytes(0xc4, 0xe3, 0xba, 0xc3))).toBe('你好')
  })

  it('falls back to windows-1252 for other single-byte text', () => {
    // “café au” in Latin-1: E9 20 is neither valid UTF-8 nor valid GB18030
    expect(decodeText(bytes(0x63, 0x61, 0x66, 0xe9, 0x20, 0x61, 0x75))).toBe('café au')
  })

  it('rejects data containing NUL bytes', () => {
    expect(decodeText(bytes(0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x08))).toBeNull()
  })

  it('rejects data that decodes but is mostly control characters', () => {
    expect(decodeText(bytes(0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x41, 0x42))).toBeNull()
  })
})
