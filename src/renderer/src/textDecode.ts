// 把上传文件的字节解码成文本，并判断它到底是不是文本文件。

/**
 * 把字节解码为文本；不是文本（二进制）时返回 null。
 * 依次尝试 BOM、UTF-8、GB18030（兼容 GBK / GB2312 的中文旧文件），
 * 都不是时按 windows-1252 兜底（不会失败），保证其他编码的文本至少读得进来。
 */
export function decodeText(buf: ArrayBuffer): string | null {
  const b = new Uint8Array(buf)
  if (!b.length) return ''
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b)
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b)
  // 含 NUL 字节的基本都是二进制
  const head = b.subarray(0, 64 * 1024)
  if (head.includes(0)) return null
  // windows-1252 能解码任何字节，放最后兜底
  for (const enc of ['utf-8', 'gb18030', 'windows-1252']) {
    try {
      const text = new TextDecoder(enc, { fatal: true }).decode(b)
      if (looksLikeText(text)) return text
    } catch {
      /* 换下一种编码 */
    }
  }
  return null
}

/** 控制字符占比过高说明是被“碰巧解码成功”的二进制 */
function looksLikeText(text: string): boolean {
  const sample = text.slice(0, 20000)
  let bad = 0
  for (let i = 0; i < sample.length; i++) {
    const c = sample.charCodeAt(i)
    if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d && c !== 0x0c && c !== 0x1b) bad++
  }
  return bad <= sample.length * 0.02
}
