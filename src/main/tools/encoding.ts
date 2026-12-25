import { promises as fs } from 'fs'

/** fs 工具能原样读写的编码；其余文件只能读，不能改 */
export type Encoding = 'utf8' | 'utf16le' | 'utf16be' | 'gb18030'

export interface TextFile {
  text: string
  /** 识别不出编码（二进制或其他编码）时为空，text 是按 UTF-8 宽松解码的结果 */
  encoding?: Encoding
  /** 文件开头带 BOM（text 里已去掉） */
  bom: boolean
}

const strict = (label: string, buf: Uint8Array) => {
  try {
    return new TextDecoder(label, { fatal: true, ignoreBOM: true }).decode(buf)
  } catch {
    return undefined
  }
}

/** writable：调用方打算把内容写回去。只有这时才验证 GBK 文件能原样写回（要把整份内容编码一遍，只读时不必） */
export function decodeFile(buf: Buffer, writable = false): TextFile {
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.subarray(2).toString('utf16le'), encoding: 'utf16le', bom: true }
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: Buffer.from(buf.subarray(2)).swap16().toString('utf16le'), encoding: 'utf16be', bom: true }
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
  const utf8 = strict('utf-8', bom ? buf.subarray(3) : buf)
  if (utf8 !== undefined) return { text: utf8, encoding: 'utf8', bom }
  const lossy = buf.toString('utf8')
  // 只坏了个别字节的 UTF-8（按字节截断的日志等）：UTF-8 中文的字节多半也能凑成合法的 GBK，不拦会整份变乱码
  let bad = 0
  let good = 0
  for (const ch of lossy) {
    if (ch === '\ufffd') bad++
    else if (ch > '\x7f') good++
  }
  if (good >= bad * 20) return { text: lossy, bom: false }
  // 含 NUL 的不是 GBK 文本（GB18030 解码器对二进制很宽容，不拦会把二进制当成中文）
  const gb = buf.includes(0) ? undefined : strict('gb18030', buf)
  if (gb === undefined) return { text: lossy, bom: false }
  // 只有整份内容能原样编码回原字节时才允许改：四字节字符、同一个字符的另一种编码都写不回去
  return { text: gb, encoding: !writable || gbRoundTrips(gb, buf) ? 'gb18030' : undefined, bom: false }
}

function gbRoundTrips(text: string, buf: Buffer) {
  try {
    return gbEncode(text).equals(buf)
  } catch {
    return false
  }
}

/** Node 没有 GBK 编码器：把所有双字节序列解码一遍，反过来得到 字符 → 字节 的表（下标是 UTF-16 码元，0 表示没有） */
let gbTable: Uint16Array | undefined
function gbEncode(text: string): Buffer {
  if (!gbTable) {
    gbTable = new Uint16Array(0x10000)
    const dec = new TextDecoder('gb18030', { fatal: true })
    const pair = new Uint8Array(2)
    for (let hi = 0x81; hi <= 0xfe; hi++)
      for (let lo = 0x40; lo <= 0xfe; lo++) {
        if (lo === 0x7f) continue
        pair[0] = hi
        pair[1] = lo
        try {
          const ch = dec.decode(pair)
          // 双字节字符都在基本平面内；同一个字符有两种编码时留第一种
          if (ch.length === 1 && !gbTable[ch.charCodeAt(0)]) gbTable[ch.charCodeAt(0)] = (hi << 8) | lo
        } catch {
          // 未定义的码位
        }
      }
  }
  const out = Buffer.allocUnsafe(text.length * 2)
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x80) {
      out[n++] = c
      continue
    }
    const code = gbTable[c]
    if (!code) throw new Error(`文件是 GBK 编码，新内容里的「${String.fromCodePoint(text.codePointAt(i)!)}」无法用 GBK 表示`)
    out[n++] = code >> 8
    out[n++] = code & 0xff
  }
  return out.subarray(0, n)
}

export function encodeFile(text: string, encoding: Encoding, bom: boolean): Buffer {
  if (encoding === 'gb18030') return gbEncode(text)
  const s = bom ? '\ufeff' + text : text
  if (encoding === 'utf8') return Buffer.from(s, 'utf8')
  const le = Buffer.from(s, 'utf16le')
  return encoding === 'utf16be' ? le.swap16() : le
}

export const readTextFile = async (path: string, writable = false) => decodeFile(await fs.readFile(path), writable)
