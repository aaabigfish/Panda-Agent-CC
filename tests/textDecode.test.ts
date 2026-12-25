import { describe, expect, it } from 'vitest'
import { decodeText } from '../src/renderer/src/textDecode'

const bytes = (...b: number[]) => new Uint8Array(b).buffer
const utf8 = (s: string) => new TextEncoder().encode(s)
const buffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

describe('decodeText', () => {
  it('reads UTF-8', () => {
    expect(decodeText(buffer(utf8('token.abc 你好')))).toBe('token.abc 你好')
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

  it('reads western single-byte text as windows-1252, not as Chinese', () => {
    // “café au” in Latin-1: E9 20 is neither valid UTF-8 nor valid GB18030
    expect(decodeText(bytes(0x63, 0x61, 0x66, 0xe9, 0x20, 0x61, 0x75))).toBe('café au')
    // “Müller,Jürgen”: FC 6C and FC 72 are valid GBK pairs, which would give M黮ler,J黵gen
    expect(decodeText(bytes(0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x2c, 0x4a, 0xfc, 0x72, 0x67, 0x65, 0x6e))).toBe('Müller,Jürgen')
  })

  describe('UTF-8 with a few bad bytes', () => {
    const log = '2024-12-31 08:30:00 [错误] 数据库连接失败：密码错误\n'.repeat(40)

    it('keeps a file that was cut in the middle of a character, at either end', () => {
      const whole = utf8(log)
      // “2024-…[” is 21 bytes, so byte 22 is the second byte of 错
      const tail = whole.subarray(22)
      expect(decodeText(buffer(tail))).toBe(log.slice(22))
      // the last character before the newline is 误 (3 bytes): drop its last byte and the newline
      const head = whole.subarray(0, whole.length - 2)
      expect(decodeText(buffer(head))).toBe(log.slice(0, -2))
    })

    it('keeps a short file that was cut in the middle of its only non-ASCII character', () => {
      // “He said ” + the first two bytes of a curly quote (E2 80 9C)
      expect(decodeText(bytes(0x48, 0x65, 0x20, 0x73, 0x61, 0x69, 0x64, 0x20, 0xe2, 0x80))).toBe('He said ')
    })

    it('does not take a lone high byte at the edge of a single-byte file for half a character', () => {
      // “£100,total”, “menu: café” and “© 2024 Foo” in windows-1252
      expect(decodeText(bytes(0xa3, 0x31, 0x30, 0x30, 0x2c, 0x74, 0x6f, 0x74, 0x61, 0x6c))).toBe('£100,total')
      expect(decodeText(bytes(0x6d, 0x65, 0x6e, 0x75, 0x3a, 0x20, 0x63, 0x61, 0x66, 0xe9))).toBe('menu: café')
      expect(decodeText(bytes(0xa9, 0x20, 0x32, 0x30, 0x32, 0x34, 0x20, 0x46, 0x6f, 0x6f))).toBe('© 2024 Foo')
    })

    it('keeps the text when one stray byte sits in the middle', () => {
      const whole = utf8(log)
      // between the first and the second line, so no character is split
      const at = utf8(log.slice(0, log.indexOf('\n') + 1)).length
      const broken = new Uint8Array(whole.length + 1)
      broken.set(whole.subarray(0, at))
      broken[at] = 0xff
      broken.set(whole.subarray(at), at + 1)
      expect(decodeText(buffer(broken))).toBe(log.slice(0, log.indexOf('\n') + 1) + '\ufffd' + log.slice(log.indexOf('\n') + 1))
    })
  })

  describe('binary data', () => {
    it('is rejected when it contains NUL bytes, wherever they are', () => {
      expect(decodeText(bytes(0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x08))).toBeNull()
      const padded = new Uint8Array(100_000)
      padded.fill(0x61, 0, 90_000)
      expect(decodeText(buffer(padded))).toBeNull()
    })

    it('is rejected when it decodes but is mostly control characters', () => {
      expect(decodeText(bytes(0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x41, 0x42))).toBeNull()
    })

    it('is rejected when it only looks like UTF-16 because of its first two bytes', () => {
      // FF FE followed by two unpaired high surrogates
      expect(decodeText(bytes(0xff, 0xfe, 0x00, 0xd8, 0x00, 0xd8))).toBeNull()
      // UTF-32LE: FF FE 00 00 reads as UTF-16 with a NUL after every character
      expect(decodeText(bytes(0xff, 0xfe, 0x00, 0x00, 0x68, 0x00, 0x00, 0x00))).toBeNull()
    })
  })
})
