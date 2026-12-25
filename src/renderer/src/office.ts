// 从 Office 文档（docx / xlsx / pptx / odt / ods / odp）里提取文本。
// 这些格式都是 zip 包着 XML，在渲染进程里直接解包解析，不依赖第三方库。

/** 提取结果的字符上限，超出部分截断（避免一个文件撑爆上下文） */
const MAX_CHARS = 1_000_000
/** 单个 XML 解压后的上限：整份要一次性解析成 DOM，再大会卡死界面 */
const MAX_ENTRY_BYTES = 50 * 1024 * 1024

// ---------------- ZIP（Office 文档容器） ----------------

interface ZipEntry {
  method: number
  compSize: number
  size: number
  offset: number
}

class Zip {
  private entries = new Map<string, ZipEntry>()
  private view: DataView

  constructor(private buf: ArrayBuffer) {
    this.view = new DataView(buf)
    const v = this.view
    let eocd = -1
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 22 - 65535); i--) {
      if (v.getUint32(i, true) === 0x06054b50) {
        eocd = i
        break
      }
    }
    if (eocd < 0) throw new Error('不是有效的 Office 文档')
    const count = v.getUint16(eocd + 10, true)
    let p = v.getUint32(eocd + 16, true)
    const dec = new TextDecoder()
    for (let n = 0; n < count && p + 46 <= buf.byteLength; n++) {
      if (v.getUint32(p, true) !== 0x02014b50) break
      const nameLen = v.getUint16(p + 28, true)
      const name = dec.decode(new Uint8Array(buf, p + 46, nameLen))
      this.entries.set(name, {
        method: v.getUint16(p + 10, true),
        compSize: v.getUint32(p + 20, true),
        size: v.getUint32(p + 24, true),
        offset: v.getUint32(p + 42, true)
      })
      p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true)
    }
  }

  names(): string[] {
    return [...this.entries.keys()]
  }

  has(name: string): boolean {
    return this.entries.has(name)
  }

  async text(name: string): Promise<string | null> {
    const e = this.entries.get(name)
    if (!e) return null
    if (e.size > MAX_ENTRY_BYTES) throw new Error('文档内容过大，无法读取')
    const v = this.view
    const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true)
    const raw = new Uint8Array(this.buf, start, e.compSize)
    if (e.method === 0) return new TextDecoder().decode(raw)
    if (e.method !== 8) throw new Error('文档使用了不支持的压缩方式')
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    return new Response(stream).text()
  }

  async xml(name: string): Promise<Document | null> {
    const t = await this.text(name)
    return t == null ? null : new DOMParser().parseFromString(t, 'application/xml')
  }
}

const kids = (n: Element, name: string) => [...n.children].filter((c) => c.localName === name)
const all = (n: Element | Document, name: string) => [...n.getElementsByTagNameNS('*', name)]

/** 消掉路径里的 ../ */
function normalize(path: string): string {
  const parts: string[] = []
  for (const seg of path.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

/** 解析 .rels：Id -> Target（包内完整路径；Target 相对于 _rels 的上级目录） */
async function rels(zip: Zip, path: string): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  const base = path.slice(0, path.indexOf('_rels/'))
  const doc = await zip.xml(path)
  if (!doc) return map
  for (const r of all(doc, 'Relationship')) {
    const target = r.getAttribute('Target') ?? ''
    map.set(r.getAttribute('Id') ?? '', normalize(target.startsWith('/') ? target.slice(1) : base + target))
  }
  return map
}

const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/** 段落列表拼成正文：连续空行压成一行 */
const joinBlocks = (lines: string[]) => lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()

// ---------------- Word ----------------

function docxPara(p: Element): string {
  let s = ''
  const walk = (n: Element) => {
    for (const c of n.children) {
      switch (c.localName) {
        case 't':
          s += c.textContent ?? ''
          break
        case 'tab':
          s += '\t'
          break
        case 'br':
        case 'cr':
          s += '\n'
          break
        // 兼容回退内容与正文重复；删除线修订不算正文
        case 'Fallback':
        case 'del':
        case 'pPr':
        case 'rPr':
          break
        default:
          walk(c)
      }
    }
  }
  walk(p)
  return s
}

function docxBlocks(parent: Element, out: string[]) {
  for (const c of parent.children) {
    if (c.localName === 'p') out.push(docxPara(c))
    else if (c.localName === 'tbl') {
      for (const tr of kids(c, 'tr')) {
        const cells = kids(tr, 'tc').map((tc) => {
          const inner: string[] = []
          docxBlocks(tc, inner)
          return inner.filter(Boolean).join(' ').replace(/\s*\n\s*/g, ' ')
        })
        out.push('| ' + cells.join(' | ') + ' |')
      }
      out.push('')
    } else if (c.localName !== 'sectPr') docxBlocks(c, out)
  }
}

async function docxText(zip: Zip): Promise<string> {
  const doc = await zip.xml('word/document.xml')
  const body = doc && all(doc, 'body')[0]
  if (!body) throw new Error('文档里没有找到正文')
  const out: string[] = []
  docxBlocks(body, out)
  return joinBlocks(out)
}

// ---------------- Excel ----------------

const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58])

/** 自定义数字格式是否是日期/时间（去掉引号、方括号内容后仍含 y m d h s） */
const isDateFormat = (code: string) => /[ymdhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').replace(/general/gi, ''))

/** 每个单元格样式（cellXfs 下标）是否为日期 */
async function xlsxDateStyles(zip: Zip): Promise<boolean[]> {
  const doc = await zip.xml('xl/styles.xml')
  if (!doc) return []
  const custom = new Map<number, string>()
  for (const f of all(doc, 'numFmt')) custom.set(Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode') ?? '')
  const xfs = all(doc, 'cellXfs')[0]
  if (!xfs) return []
  return kids(xfs, 'xf').map((xf) => {
    const id = Number(xf.getAttribute('numFmtId') ?? 0)
    return custom.has(id) ? isDateFormat(custom.get(id)!) : BUILTIN_DATE_FMTS.has(id)
  })
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Excel 日期序列号 -> 2024-01-31 / 2024-01-31 08:30:00 / 08:30:00 */
function serialToDate(serial: number, date1904: boolean): string {
  const ms = Math.round((serial + (date1904 ? 1462 : 0) - 25569) * 86400 * 1000)
  const d = new Date(ms)
  if (isNaN(d.getTime())) return String(serial)
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  if (serial < 1) return time
  return Number.isInteger(serial) ? date : `${date} ${time}`
}

function colIndex(ref: string): number {
  let n = 0
  for (const ch of ref) {
    const c = ch.charCodeAt(0)
    if (c < 65 || c > 90) break
    n = n * 26 + (c - 64)
  }
  return n - 1
}

/** 富文本里的注音（rPh）不算正文 */
const plainT = (n: Element) =>
  all(n, 't')
    .filter((t) => !t.closest('rPh'))
    .map((t) => t.textContent ?? '')
    .join('')

async function xlsxText(zip: Zip): Promise<string> {
  const wb = await zip.xml('xl/workbook.xml')
  if (!wb) throw new Error('表格里没有找到工作簿')
  const relMap = await rels(zip, 'xl/_rels/workbook.xml.rels')
  const sst = await zip.xml('xl/sharedStrings.xml')
  const shared = sst ? all(sst, 'si').map(plainT) : []
  const dateStyles = await xlsxDateStyles(zip)
  const date1904 = all(wb, 'workbookPr')[0]?.getAttribute('date1904') === '1'

  const out: string[] = []
  let total = 0
  for (const s of all(wb, 'sheet')) {
    const rid = s.getAttributeNS(REL_NS, 'id') ?? ''
    const path = relMap.get(rid)
    const doc = path ? await zip.xml(path) : null
    if (!doc) continue // 图表工作表等
    const lines: string[] = []
    for (const row of all(doc, 'row')) {
      const cells: string[] = []
      let next = 0
      for (const c of kids(row, 'c')) {
        const ref = c.getAttribute('r')
        const col = ref ? colIndex(ref) : next
        next = col + 1
        const t = c.getAttribute('t')
        const v = kids(c, 'v')[0]?.textContent ?? ''
        let val = v
        if (t === 's') val = shared[Number(v)] ?? ''
        else if (t === 'inlineStr') val = plainT(c)
        else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE'
        else if (v && !t && dateStyles[Number(c.getAttribute('s') ?? 0)] && !isNaN(Number(v))) val = serialToDate(Number(v), date1904)
        if (val && col >= 0) cells[col] = val.replace(/\t/g, ' ').replace(/\r?\n/g, ' ')
      }
      if (!cells.length) continue
      const line = Array.from(cells, (x) => x ?? '').join('\t')
      lines.push(line)
      total += line.length + 1
      if (total > MAX_CHARS) break
    }
    out.push(`## 工作表：${s.getAttribute('name') ?? ''}\n${lines.length ? lines.join('\n') : '（空）'}`)
    if (total > MAX_CHARS) break
  }
  return out.join('\n\n')
}

// ---------------- PowerPoint ----------------

const slideParas = (doc: Document) =>
  all(doc, 'p')
    .map((p) =>
      [...p.querySelectorAll('*')]
        .map((n) => (n.localName === 't' ? (n.textContent ?? '') : n.localName === 'br' ? '\n' : ''))
        .join('')
    )
    .filter((x) => x.trim())

/** 幻灯片按演示顺序排列：调整顺序只改 presentation.xml 的 sldIdLst，不改文件名 */
async function slideOrder(zip: Zip): Promise<string[]> {
  const pres = await zip.xml('ppt/presentation.xml')
  const relMap = await rels(zip, 'ppt/_rels/presentation.xml.rels')
  const listed = (pres ? all(pres, 'sldId') : [])
    .map((s) => relMap.get(s.getAttributeNS(REL_NS, 'id') ?? ''))
    .filter((p): p is string => !!p && zip.has(p))
  if (listed.length) return listed
  // 清单缺失或损坏时退回按文件编号
  return zip
    .names()
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

async function pptxText(zip: Zip): Promise<string> {
  const slides = await slideOrder(zip)
  if (!slides.length) throw new Error('演示文稿里没有找到幻灯片')
  const out: string[] = []
  let total = 0
  for (const [i, path] of slides.entries()) {
    if (total > MAX_CHARS) break
    const doc = await zip.xml(path)
    const body = doc ? slideParas(doc) : []
    // 演讲者备注
    const rel = await rels(zip, path.replace('slides/', 'slides/_rels/') + '.rels')
    const notePath = [...rel.values()].find((t) => /notesSlides\//.test(t))
    const noteDoc = notePath ? await zip.xml(notePath) : null
    const notes = noteDoc ? slideParas(noteDoc).filter((x) => !/^\d+$/.test(x.trim())) : []
    out.push(`## 幻灯片 ${i + 1}\n${body.join('\n') || '（无文字）'}${notes.length ? `\n\n备注：\n${notes.join('\n')}` : ''}`)
    total += out[i].length
  }
  return out.join('\n\n')
}

// ---------------- OpenDocument（odt / ods / odp） ----------------

async function odfText(zip: Zip): Promise<string> {
  const doc = await zip.xml('content.xml')
  if (!doc) throw new Error('文档里没有找到正文')
  const out: string[] = []
  const para = (p: Element): string =>
    [...p.childNodes]
      .map((n) => {
        if (n.nodeType === 3) return n.textContent ?? ''
        const e = n as Element
        if (e.localName === 'tab') return '\t'
        if (e.localName === 'line-break') return '\n'
        if (e.localName === 's') return ' '.repeat(Number(e.getAttribute('text:c') ?? 1))
        return n.nodeType === 1 ? para(e) : ''
      })
      .join('')
  const walk = (n: Element) => {
    for (const c of n.children) {
      if (c.localName === 'p' || c.localName === 'h') out.push(para(c))
      else if (c.localName === 'table-row') {
        const cells = kids(c, 'table-cell').map((cell) => all(cell, 'p').map(para).join(' '))
        while (cells.length && !cells[cells.length - 1]) cells.pop()
        if (cells.length) out.push(cells.join('\t'))
      } else walk(c)
    }
  }
  walk(doc.documentElement)
  return joinBlocks(out)
}

// ---------------- 入口 ----------------

/** 支持的格式：包内的标志文件 -> 提取函数（扩展名可能不准，以包内实际内容为准） */
const FORMATS = [
  { marker: 'word/document.xml', extract: docxText },
  { marker: 'xl/workbook.xml', extract: xlsxText },
  { marker: 'ppt/presentation.xml', extract: pptxText },
  { marker: 'content.xml', extract: odfText }
]

export async function extractOffice(buf: ArrayBuffer): Promise<string> {
  const zip = new Zip(buf)
  const format = FORMATS.find((f) => zip.has(f.marker))
  if (!format) throw new Error('不是有效的 Office 文档')
  const text = await format.extract(zip)
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n\n…（内容过长，已截断，仅保留前 ${MAX_CHARS} 个字符）` : text
}
