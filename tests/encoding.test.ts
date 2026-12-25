import { describe, expect, it } from 'vitest'
import { decodeFile, encodeFile } from '../src/main/tools/encoding'

const GBK_NIHAO = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0d, 0x0a, 0x61]) // 你好\r\na

describe('decodeFile / encodeFile', () => {
  it('round-trips a GBK file byte for byte', () => {
    const f = decodeFile(GBK_NIHAO)
    expect(f).toEqual({ text: '你好\r\na', encoding: 'gb18030', bom: false })
    expect(encodeFile(f.text, f.encoding!, f.bom)).toEqual(GBK_NIHAO)
  })

  it('encodes every two-byte GBK character back to the bytes it came from', () => {
    const bytes: number[] = []
    for (let hi = 0xb0; hi <= 0xf7; hi++) for (let lo = 0xa1; lo <= 0xfe; lo++) bytes.push(hi, lo)
    const buf = Buffer.from(bytes)
    const f = decodeFile(buf)
    expect(f.encoding).toBe('gb18030')
    expect(encodeFile(f.text, 'gb18030', false)).toEqual(buf)
  })

  it('refuses to write a character GBK cannot hold instead of corrupting it', () => {
    expect(() => encodeFile('好😀', 'gb18030', false)).toThrow(/😀/)
  })

  it('keeps a UTF-8 BOM and strips it from the text', () => {
    const buf = Buffer.from('\ufeff中文', 'utf8')
    const f = decodeFile(buf)
    expect(f).toEqual({ text: '中文', encoding: 'utf8', bom: true })
    expect(encodeFile(f.text, 'utf8', true)).toEqual(buf)
  })

  it('round-trips UTF-16 in both byte orders', () => {
    const le = Buffer.from('\ufeff中a', 'utf16le')
    const be = Buffer.from(le).swap16()
    for (const buf of [le, be]) {
      const f = decodeFile(buf)
      expect(f.text).toBe('中a')
      expect(encodeFile(f.text, f.encoding!, f.bom)).toEqual(buf)
    }
  })

  it('keeps a UTF-8 file with a stray bad byte readable instead of decoding it as GBK', () => {
    const text = '日志第一行：服务启动成功\n第二行：处理请求'
    const cut = Buffer.from(text, 'utf8').subarray(0, -1) // 末尾半个字符
    const f = decodeFile(cut)
    expect(f.encoding).toBeUndefined()
    expect(f.text.startsWith('日志第一行：服务启动成功')).toBe(true)
  })

  it('treats a GBK file it could not write back byte for byte as read-only', () => {
    // A3 A0 与 A1 A1 解码成同一个字符（全角空格），写回只能得到 A1 A1
    const dup = Buffer.from([0xc4, 0xe3, 0xa3, 0xa0, 0xba, 0xc3])
    expect(decodeFile(dup, true)).toEqual({ text: '你\u3000好', encoding: undefined, bom: false })
    // 四字节 GB18030 字符不在表里
    const four = Buffer.from([0xc4, 0xe3, 0x81, 0x30, 0x81, 0x30])
    expect(decodeFile(four, true).encoding).toBeUndefined()
  })

  it('reports no encoding for binary data', () => {
    expect(decodeFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0xff, 0xfe])).encoding).toBeUndefined()
  })

  it('treats plain ASCII and valid UTF-8 as UTF-8', () => {
    expect(decodeFile(Buffer.from('héllo 中文')).encoding).toBe('utf8')
  })
})
