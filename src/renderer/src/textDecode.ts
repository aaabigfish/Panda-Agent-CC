// 把上传文件的字节解码成文本，并判断它到底是不是文本文件。

/**
 * 把字节解码为文本；不是文本（二进制）时返回 null。
 * 依次尝试 UTF-16（有 BOM）、UTF-8、GB18030（兼容 GBK / GB2312 的中文旧文件），
 * 都不是时按 windows-1252 兜底（任何字节都能解），保证其他编码的文本至少读得进来。
 */
export function decodeText(buf: ArrayBuffer): string | null {
  const b = new Uint8Array(buf)
  if (!b.length) return ''
  const text = decode(b)
  return text !== null && looksLikeText(text) ? text : null
}

function decode(b: Uint8Array): string | null {
  if (b[0] === 0xff && b[1] === 0xfe) return strict('utf-16le', b)
  if (b[0] === 0xfe && b[1] === 0xff) return strict('utf-16be', b)
  return strict('utf-8', b) ?? damagedUtf8(b) ?? (looksSingleByte(b) ? null : strict('gb18030', b)) ?? new TextDecoder('windows-1252').decode(b)
}

/** 严格解码：有一个字节不合法就返回 null。stream 为 true 时末尾没写完的字符不算错，直接丢掉 */
function strict(encoding: string, b: Uint8Array, stream = false): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(b, { stream })
  } catch {
    return null
  }
}

/**
 * 不完全合法、但看得出是 UTF-8 的文件。两种常见情况：
 * - 按字节数截出来的（tail -c、按大小轮转的日志），头尾正好切在一个字中间；
 * - 中间夹了少量坏字节（比如混进一行别的编码的输出）。
 * 不处理的话整份文件会因为这一两个字节被当成别的编码，全部变成乱码。
 */
function damagedUtf8(b: Uint8Array): string | null {
  // 开头落单的续字节（前半个字被切掉了）跳过；末尾没写完的字符由解码器丢掉
  let start = 0
  while (start < 3 && start < b.length && (b[start] & 0xc0) === 0x80) start++
  const body = b.subarray(start)
  const cut = strict('utf-8', body, true)
  if (cut !== null) {
    // 西欧单字节编码的文件也可能恰好在开头 / 结尾有一个高位字节（£100、café），不能当成半个字删掉。
    // 所以要有它确实是 UTF-8 的证据：正文里有多字节字符，或者某一头被切掉的是多字节字符里的两三个字节
    // （正文全是 ASCII 时，字节数减字符数就是末尾丢掉的字节数）
    return /[^\x00-\x7f]/.test(cut) || start >= 2 || body.length - cut.length >= 2 ? cut : null
  }
  // 中间有坏字节：非 ASCII 字符绝大部分都合法时仍按 UTF-8 读，坏的地方显示为 �。
  // 真正的 GBK 文本按 UTF-8 解几乎全是坏字节，过不了这一关
  const text = new TextDecoder('utf-8').decode(body, { stream: true })
  let good = 0
  let bad = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 0xfffd) bad++
    else if (c >= 0x80) good++
  }
  return good >= bad * 20 ? text : null
}

/**
 * 高位字节后面大多跟着 ASCII：这是西欧的单字节编码（é 后面跟字母），不是中文的双字节编码。
 * 不先排除的话，GB18030 会把“高位字节 + 字母”当成一个汉字，Müller 变成 M黮ler。
 */
function looksSingleByte(b: Uint8Array): boolean {
  let single = 0
  let double = 0
  for (let i = 0; i < b.length; i++) {
    if (b[i] < 0x80) continue
    if (i + 1 < b.length && b[i + 1] >= 0x80) {
      double++
      i++
    } else single++
  }
  return single > double
}

/** 含 NUL，或控制字符占比过高：是被“碰巧解码成功”的二进制 */
function looksLikeText(text: string): boolean {
  if (text.includes('\0')) return false
  const sample = text.slice(0, 20000)
  let bad = 0
  for (let i = 0; i < sample.length; i++) {
    const c = sample.charCodeAt(i)
    if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d && c !== 0x0c && c !== 0x1b) bad++
  }
  return bad <= sample.length * 0.02
}
