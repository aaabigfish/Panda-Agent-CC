import type { Attachment } from '@shared/types'

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/png' // 经 canvas 转 png
}

const TEXT_EXTS = new Set(
  (
    'md markdown txt log csv tsv json jsonc yaml yml toml ini cfg conf env xml html htm css scss less ' +
    'js jsx ts tsx mjs cjs vue svelte py rb go rs java kt swift c h cpp hpp cc cs php sh bash zsh ps1 bat cmd ' +
    'sql graphql proto lua r dart scala sol gitignore dockerfile makefile'
  ).split(' ')
)

const MAX_TEXT = 1024 * 1024
const MAX_PDF = 20 * 1024 * 1024
const MAX_IMAGE_RAW = 20 * 1024 * 1024
const IMAGE_MAX_SIDE = 2048
const IMAGE_MAX_BYTES = 3.5 * 1024 * 1024
const MAX_OFFICE = 30 * 1024 * 1024
const OFFICE_EXT = /^(doc[xm]|dot[xm]|xls[xm]|xlt[xm]|ppt[xm]|ppsx|potx|od[tsp])$/
/** 旧版二进制 Office 格式：读不了，提示用户另存 */
const LEGACY_OFFICE: Record<string, string> = { doc: 'docx', xls: 'xlsx', ppt: 'pptx', wps: 'docx', et: 'xlsx', dps: 'pptx' }
/** 旧版 Office 文件（含 WPS）都是 OLE 复合文档，以这 8 个字节开头 */
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
/** 只认内容不认扩展名：不少系统导出的“.xls”其实是 HTML 表格或 CSV，那种按它实际的内容处理 */
const isOle = async (file: File) => {
  const head = new Uint8Array(await file.slice(0, OLE_MAGIC.length).arrayBuffer().catch(() => new ArrayBuffer(0)))
  return OLE_MAGIC.every((b, i) => head[i] === b)
}

const ext = (name: string) => {
  const i = name.lastIndexOf('.')
  return (i >= 0 ? name.slice(i + 1) : name).toLowerCase()
}

const toBase64 = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export const fmtSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`

/** Word / Excel / PPT：提取出文本，按文本附件发送。解析模块按需加载 */
async function readOffice(file: File): Promise<Attachment> {
  if (file.size > MAX_OFFICE) throw new Error(`${file.name} 过大（文档上限 30MB）`)
  const buf = await file.arrayBuffer()
  const text = await import('./office')
    .then((m) => m.extractOffice(buf))
    .catch((err: Error) => {
      throw new Error(`${file.name} 读取失败：${err.message}`)
    })
  if (!text.trim()) throw new Error(`${file.name} 里没有可读取的文字内容`)
  return { name: file.name, kind: 'text', mediaType: file.type || 'application/octet-stream', data: text, size: file.size }
}

/** 过大/过高分辨率的图片缩放并转 JPEG，其余原样 */
async function readImage(file: File, mediaType: string): Promise<Attachment> {
  const bmp = await createImageBitmap(file)
  const big = Math.max(bmp.width, bmp.height) > IMAGE_MAX_SIDE
  if (!big && file.size <= IMAGE_MAX_BYTES && mediaType === file.type) {
    bmp.close()
    return { name: file.name, kind: 'image', mediaType, data: toBase64(await file.arrayBuffer()), size: file.size }
  }
  const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(bmp.width, bmp.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bmp.width * scale)
  canvas.height = Math.round(bmp.height * scale)
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  bmp.close()
  const keepPng = mediaType === 'image/png' && !big && file.size <= IMAGE_MAX_BYTES
  const outType = keepPng ? 'image/png' : 'image/jpeg'
  const data = canvas.toDataURL(outType, 0.85).split(',')[1]
  return { name: file.name, kind: 'image', mediaType: outType, data, size: Math.floor((data.length * 3) / 4) }
}

export async function readAttachment(file: File): Promise<Attachment> {
  const e = ext(file.name)
  const imgType = IMAGE_TYPES[e] ?? (file.type in IMAGE_TYPES ? file.type : undefined)
  if (imgType || /^image\/(png|jpeg|gif|webp|bmp)$/.test(file.type)) {
    if (file.size > MAX_IMAGE_RAW) throw new Error(`${file.name} 过大（上限 20MB）`)
    return readImage(file, imgType ?? file.type)
  }
  if (OFFICE_EXT.test(e)) return readOffice(file)
  if (e in LEGACY_OFFICE && (await isOle(file))) throw new Error(`${file.name} 是旧版 Office 格式，请另存为 .${LEGACY_OFFICE[e]} 后再上传`)
  if (e === 'pdf' || file.type === 'application/pdf') {
    if (file.size > MAX_PDF) throw new Error(`${file.name} 过大（PDF 上限 20MB）`)
    return { name: file.name, kind: 'pdf', mediaType: 'application/pdf', data: toBase64(await file.arrayBuffer()), size: file.size }
  }
  if (TEXT_EXTS.has(e) || file.type.startsWith('text/') || file.type === 'application/json') {
    if (file.size > MAX_TEXT) throw new Error(`${file.name} 过大（文本上限 1MB）`)
    const text = await file.text()
    if (text.includes('\u0000')) throw new Error(`${file.name} 看起来不是文本文件`)
    return { name: file.name, kind: 'text', mediaType: file.type || 'text/plain', data: text, size: file.size }
  }
  throw new Error(`不支持的文件类型：${file.name}（支持图片、PDF、文本/代码文件）`)
}
