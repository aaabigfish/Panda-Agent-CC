import type { Attachment } from '@shared/types'
import { decodeText } from './textDecode'

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/png' // 经 canvas 转 png
}

const MAX_TEXT = 1024 * 1024
const MAX_PDF = 20 * 1024 * 1024
const MAX_IMAGE_RAW = 20 * 1024 * 1024
const IMAGE_MAX_SIDE = 2048
const IMAGE_MAX_BYTES = 3.5 * 1024 * 1024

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
  if (e === 'pdf' || file.type === 'application/pdf') {
    if (file.size > MAX_PDF) throw new Error(`${file.name} 过大（PDF 上限 20MB）`)
    return { name: file.name, kind: 'pdf', mediaType: 'application/pdf', data: toBase64(await file.arrayBuffer()), size: file.size }
  }
  // 其余文件不看扩展名，只看内容：能解码成文本的（.jwt / .pem / 无扩展名的配置等）都按文本读取
  if (file.size > MAX_TEXT) throw new Error(`${file.name} 过大，无法按文本读取（上限 1MB）`)
  const buf = await file.arrayBuffer().catch(() => {
    // 拖进来的是文件夹（或读不了的占位文件）时浏览器只给一句不带文件名的英文报错
    throw new Error(`${file.name} 无法读取（文件夹不能直接上传，请选择里面的文件）`)
  })
  const text = decodeText(buf)
  if (text == null) throw new Error(`${file.name} 不是文本文件，无法读取内容`)
  return { name: file.name, kind: 'text', mediaType: file.type || 'text/plain', data: text, size: file.size }
}
