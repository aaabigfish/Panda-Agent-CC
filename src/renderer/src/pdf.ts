// 提取 PDF 的文字层（pdf.js），让不支持原生 PDF 的模型 / 接口也能读到内容。
// 本模块体积大（pdf.js + CMap 表），只在真的上传 PDF 时才动态加载。

import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { restoreGlyphs } from './glyphs'

GlobalWorkerOptions.workerSrc = workerUrl

const MAX_CHARS = 1_000_000
/** 平均每页少于这么多字的 PDF 视为扫描件（文字层只有页码、水印之类），只能靠模型自己看 */
const MIN_CHARS_PER_PAGE = 20

// CJK 的 PDF 常依赖预定义 CMap 才能把字形还原成文字；让打包器把它们当静态资源带上
const cmapUrls = import.meta.glob('../../../node_modules/pdfjs-dist/cmaps/*.bcmap', { query: '?url', import: 'default', eager: true }) as Record<string, string>
const cmapByName = new Map(Object.entries(cmapUrls).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1, -'.bcmap'.length), url]))

function loadBytes(url: string): Promise<Uint8Array> {
  if (url.startsWith('data:')) {
    const bin = atob(url.slice(url.indexOf(',') + 1))
    return Promise.resolve(Uint8Array.from(bin, (c) => c.charCodeAt(0)))
  }
  // 打包后页面走 file://，用 XHR 比 fetch 更稳
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', url)
    xhr.responseType = 'arraybuffer'
    xhr.onload = () => (xhr.response ? resolve(new Uint8Array(xhr.response as ArrayBuffer)) : reject(new Error('empty')))
    xhr.onerror = () => reject(new Error('load failed'))
    xhr.send()
  })
}

class CMapReader {
  async fetch({ name }: { name: string }) {
    const url = cmapByName.get(name)
    if (!url) throw new Error(`Unknown CMap: ${name}`)
    return { cMapData: await loadBytes(url), isCompressed: true }
  }
}

/** 提取 PDF 的文字层；扫描件（纯图片，或文字层只有零星几个字）返回空字符串 */
export async function extractPdf(buf: ArrayBuffer): Promise<string> {
  // pdf.js 会把缓冲区转移给 worker，调用后 buf 不能再用
  const task = getDocument({ data: new Uint8Array(buf), CMapReaderFactory: CMapReader, useSystemFonts: true, verbosity: 0 })
  try {
    const pdf = await task.promise
    const out: string[] = []
    let total = 0
    let pages = 0
    for (let n = 1; n <= pdf.numPages && total <= MAX_CHARS; n++) {
      pages = n
      const page = await pdf.getPage(n)
      const content = await page.getTextContent()
      let text = ''
      for (const item of content.items) {
        if (!('str' in item)) continue
        text += item.str
        if (item.hasEOL) text += '\n'
      }
      page.cleanup()
      text = restoreGlyphs(text)
        .replace(/[ \t]+\n/g, '\n')
        .trim()
      if (text) {
        out.push(`[第 ${n} 页]\n${text}`)
        total += text.length
      }
    }
    if (total < pages * MIN_CHARS_PER_PAGE) return ''
    const text = out.join('\n\n')
    if (text.length <= MAX_CHARS) return text
    // 不把代理对（emoji 等）切成两半：落单的半个字符发给模型接口会被当成非法 JSON 拒绝
    return `${text.slice(0, MAX_CHARS).replace(/[\ud800-\udbff]$/, '')}\n\n…（内容过长，已截断）`
  } finally {
    // 加载失败（带密码、文件损坏）时也要销毁，否则这次的 worker 线程和它占的内存会一直留着
    await task.destroy()
  }
}
