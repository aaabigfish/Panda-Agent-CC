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
    const stream = new Response(raw).body!.pipeThrough(new DecompressionStream('deflate-raw'))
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

/** 某个部件的关系文件：xl/workbook.xml -> xl/_rels/workbook.xml.rels */
const relsPath = (part: string) => part.replace(/[^/]+$/, '_rels/$&.rels')

/** 一条关系：id、类型（一个 URI，最后一段是 officeDocument、sharedStrings 之类）、目标部件在包内的完整路径 */
interface Rel {
  id: string
  type: string
  target: string
}

/** 解析 .rels（Target 相对于 _rels 的上级目录）；文件不存在时返回空列表 */
async function rels(zip: Zip, path: string): Promise<Rel[]> {
  const base = path.slice(0, path.indexOf('_rels/'))
  const doc = await zip.xml(path)
  return (doc ? all(doc, 'Relationship') : []).map((r) => {
    const target = r.getAttribute('Target') ?? ''
    return { id: r.getAttribute('Id') ?? '', type: r.getAttribute('Type') ?? '', target: normalize(target.startsWith('/') ? target.slice(1) : base + target) }
  })
}
const byId = (list: Rel[], id: string) => list.find((r) => r.id === id)?.target
/** kind：类型 URI 的最后一段 */
const byType = (list: Rel[], kind: string) => list.find((r) => r.type.endsWith(`/${kind}`))?.target

/** r:id 属性的命名空间：通常的过渡版，和“Strict Open XML”另存出来的 Strict 版 */
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const STRICT_REL_NS = 'http://purl.oclc.org/ooxml/officeDocument/relationships'
const relId = (e: Element) => e.getAttributeNS(REL_NS, 'id') || e.getAttributeNS(STRICT_REL_NS, 'id') || ''

/** 段落列表拼成正文：连续空行压成一行 */
const joinBlocks = (lines: string[]) => lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()

// ---------------- Word ----------------

/** Word 用来包住内容的透明容器：内容控件、自定义 XML、智能标记 */
const WRAPPERS = new Set(['sdt', 'sdtContent', 'customXml', 'smartTag'])

/** n 下面名为 name 的元素，穿过包装层：“重复节”等内容控件会把表格的行、单元格包在里面 */
const through = (n: Element, name: string): Element[] =>
  [...n.children].flatMap((c) => (c.localName === name ? [c] : WRAPPERS.has(c.localName) ? through(c, name) : []))

function docxPara(p: Element): string {
  let s = ''
  // 文本框、形状里的段落：各占一行，不和宿主段落的文字粘在一起
  const nested: string[] = []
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
        case 'p':
          nested.push(docxPara(c))
          break
        // 兼容回退内容与正文重复；修订里删掉的、移走的文字不算正文
        case 'Fallback':
        case 'del':
        case 'moveFrom':
        case 'pPr':
        case 'rPr':
          break
        default:
          walk(c)
      }
    }
  }
  walk(p)
  return [s, ...nested].filter(Boolean).join('\n')
}

function docxBlocks(parent: Element, out: string[]) {
  for (const c of parent.children) {
    if (c.localName === 'p') out.push(docxPara(c))
    else if (c.localName === 'tbl') {
      for (const tr of through(c, 'tr')) {
        const cells = through(tr, 'tc').map((tc) => {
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

async function docxText(zip: Zip, part: string): Promise<string> {
  const doc = await zip.xml(part)
  const body = doc && all(doc, 'body')[0]
  if (!body) throw new Error('文档里没有找到正文')
  const out: string[] = []
  docxBlocks(body, out)
  return joinBlocks(out)
}

// ---------------- Excel ----------------

/** 内置的日期 / 时间格式。其中没有 46：那是 [h]:mm:ss，累计时长 */
const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58])

/** 数字单元格按格式分三类：日期 / 时间、累计时长、普通数字（undefined） */
type NumberKind = 'date' | 'elapsed' | undefined

function formatKind(code: string): NumberKind {
  if (/\[(h+|m+|s+)\]/i.test(code)) return 'elapsed'
  // 去掉不是格式指令的部分再看有没有 y m d h s：引号里的文字、[方括号]、\x 转义、_x 占位、*x 填充
  return /[ymdhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\.|_.|\*./g, '')) ? 'date' : undefined
}

/** 每个单元格样式（cellXfs 下标）属于哪一类 */
async function xlsxNumberKinds(zip: Zip, stylesPart: string): Promise<NumberKind[]> {
  const doc = await zip.xml(stylesPart)
  if (!doc) return []
  const custom = new Map<number, string>()
  for (const f of all(doc, 'numFmt')) custom.set(Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode') ?? '')
  const xfs = all(doc, 'cellXfs')[0]
  if (!xfs) return []
  return kids(xfs, 'xf').map((xf) => {
    const id = Number(xf.getAttribute('numFmtId') ?? 0)
    const code = custom.get(id)
    if (code !== undefined) return formatKind(code)
    return id === 46 ? 'elapsed' : BUILTIN_DATE_FMTS.has(id) ? 'date' : undefined
  })
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Excel 日期序列号 -> 2024-01-31 / 2024-01-31 08:30:00 / 08:30:00 */
function serialToDate(serial: number, date1904: boolean): string {
  // 1900 日期系统把不存在的 1900-02-29 也算成一天（序列号 60），它之前的日期要补回这一天
  const days = serial + (date1904 ? 1462 : serial < 60 ? 1 : 0)
  const d = new Date(Math.round((days - 25569) * 86400 * 1000))
  if (isNaN(d.getTime())) return String(serial)
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  if (serial < 1) return time
  return Number.isInteger(serial) ? date : `${date} ${time}`
}

/** 累计时长（[h]:mm:ss）：1.5 天 -> 36:00:00 */
function elapsed(days: number): string {
  const total = Math.round(Math.abs(days) * 86400)
  return `${days < 0 ? '-' : ''}${Math.floor(total / 3600)}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`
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

/** 字符串里的文字。富文本的注音（rPh）不算正文；_xHHHH_ 是 XML 里放不下的字符的转义（常见的是 _x000D_ 回车） */
const plainT = (n: Element) =>
  all(n, 't')
    .filter((t) => !t.closest('rPh'))
    .map((t) => t.textContent ?? '')
    .join('')
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))

interface Workbook {
  shared: string[]
  kinds: NumberKind[]
  date1904: boolean
}

/** 一个单元格显示出来的文字 */
function cellText(c: Element, book: Workbook): string {
  const t = c.getAttribute('t')
  if (t === 'inlineStr') return plainT(c)
  const v = kids(c, 'v')[0]?.textContent ?? ''
  if (!v) return ''
  if (t === 's') return book.shared[Number(v)] ?? ''
  if (t === 'b') return v === '1' ? 'TRUE' : 'FALSE'
  // str（公式算出的文本）、e（错误值）、d（ISO 日期）原样输出；没写 t 或写了 n 的是数字
  if (t && t !== 'n') return v
  const n = Number(v)
  if (!Number.isFinite(n)) return v
  const kind = book.kinds[Number(c.getAttribute('s') ?? 0)]
  // 普通数字过一遍 Number：Excel 按 17 位有效数字存浮点数，19.99 在文件里是 19.989999999999998
  return kind === 'date' ? serialToDate(n, book.date1904) : kind === 'elapsed' ? elapsed(n) : String(n)
}

async function xlsxText(zip: Zip, part: string): Promise<string> {
  const wb = await zip.xml(part)
  if (!wb) throw new Error('表格里没有找到工作簿')
  const dir = part.slice(0, part.lastIndexOf('/') + 1)
  // 共享字符串、样式也按关系类型找，找不到再用默认名
  const parts = await rels(zip, relsPath(part))
  const sst = await zip.xml(byType(parts, 'sharedStrings') ?? `${dir}sharedStrings.xml`)
  const book: Workbook = {
    shared: sst ? all(sst, 'si').map(plainT) : [],
    kinds: await xlsxNumberKinds(zip, byType(parts, 'styles') ?? `${dir}styles.xml`),
    date1904: ['1', 'true'].includes(all(wb, 'workbookPr')[0]?.getAttribute('date1904') ?? '')
  }

  const out: string[] = []
  let total = 0
  for (const s of all(wb, 'sheet')) {
    const path = byId(parts, relId(s))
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
        const val = cellText(c, book)
        if (val && col >= 0) cells[col] = val.replace(/[\t\r\n]+/g, ' ')
      }
      if (!cells.length) continue
      const line = cells.join('\t')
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

/** 幻灯片按演示顺序排列：调整顺序只改演示文稿主部件里的 sldIdLst，不改文件名 */
async function slideOrder(zip: Zip, part: string): Promise<string[]> {
  const pres = await zip.xml(part)
  const parts = await rels(zip, relsPath(part))
  const listed = (pres ? all(pres, 'sldId') : []).map((s) => byId(parts, relId(s))).filter((p): p is string => !!p && zip.has(p))
  if (listed.length) return listed
  // 清单缺失或损坏时退回按文件编号
  return zip
    .names()
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

async function pptxText(zip: Zip, part: string): Promise<string> {
  const slides = await slideOrder(zip, part)
  if (!slides.length) throw new Error('演示文稿里没有找到幻灯片')
  const out: string[] = []
  let total = 0
  for (const [i, path] of slides.entries()) {
    if (total > MAX_CHARS) break
    const doc = await zip.xml(path)
    const body = doc ? slideParas(doc) : []
    // 演讲者备注
    const notePath = byType(await rels(zip, relsPath(path)), 'notesSlide')
    const noteDoc = notePath ? await zip.xml(notePath) : null
    const notes = noteDoc ? slideParas(noteDoc).filter((x) => !/^\d+$/.test(x.trim())) : []
    out.push(`## 幻灯片 ${i + 1}\n${body.join('\n') || '（无文字）'}${notes.length ? `\n\n备注：\n${notes.join('\n')}` : ''}`)
    total += out[i].length
  }
  return out.join('\n\n')
}

// ---------------- OpenDocument（odt / ods / odp） ----------------

/** 重复的单元格 / 行最多展开这么多份：再多只会撑大上下文 */
const MAX_REPEAT = 1000

async function odfText(zip: Zip): Promise<string> {
  const doc = await zip.xml('content.xml')
  if (!doc) throw new Error('文档里没有找到正文')
  const out: string[] = []
  const para = (p: Element): string =>
    [...p.childNodes]
      .map((n) => {
        if (n.nodeType === 3) return n.textContent ?? ''
        if (n.nodeType !== 1) return ''
        const e = n as Element
        if (e.localName === 'tab') return '\t'
        if (e.localName === 'line-break') return '\n'
        if (e.localName === 's') return ' '.repeat(Number(e.getAttribute('text:c') ?? 1))
        // 批注（作者、时间、内容）不是正文
        return e.localName === 'annotation' ? '' : para(e)
      })
      .join('')
  /** 重复次数：表格把相邻的相同 / 空单元格、相同的行只存一份，再写上重复几次 */
  const repeats = (e: Element, attr: string) => Number(e.getAttribute(attr)) || 1
  let total = 0
  const emit = (line: string) => {
    out.push(line)
    total += line.length + 1
  }
  const walk = (n: Element) => {
    for (const c of n.children) {
      if (total > MAX_CHARS) return
      // 修订记录里存着已经删掉的内容
      if (c.localName === 'tracked-changes') continue
      if (c.localName === 'p' || c.localName === 'h') emit(para(c))
      else if (c.localName === 'table-row') {
        const cells: string[] = []
        // 还没写出去的空单元格：后面有内容才补上，行尾的（常常是“一直到最后一列”）直接不要
        let blanks = 0
        for (const cell of c.children) {
          // covered-table-cell 是被合并单元格盖住的位置，也占一列
          if (cell.localName !== 'table-cell' && cell.localName !== 'covered-table-cell') continue
          const text = all(cell, 'p')
            .filter((p) => !p.closest('annotation'))
            .map(para)
            .join(' ')
          const count = repeats(cell, 'table:number-columns-repeated')
          if (!text) blanks += count
          else {
            for (; blanks > 0; blanks--) cells.push('')
            for (let i = Math.min(count, MAX_REPEAT); i > 0; i--) cells.push(text)
          }
        }
        if (!cells.length) continue
        const line = cells.join('\t')
        for (let i = Math.min(repeats(c, 'table:number-rows-repeated'), MAX_REPEAT); i > 0 && total <= MAX_CHARS; i--) emit(line)
      } else walk(c)
    }
  }
  walk(doc.documentElement)
  return joinBlocks(out)
}

// ---------------- 入口 ----------------

/** OOXML 的三种文档：主部件所在目录、没有 .rels 时的默认主部件、提取函数 */
const OOXML = [
  { dir: 'word/', main: 'word/document.xml', extract: docxText },
  { dir: 'xl/', main: 'xl/workbook.xml', extract: xlsxText },
  { dir: 'ppt/', main: 'ppt/presentation.xml', extract: pptxText }
]

/**
 * 主部件（正文所在的那个 XML）的路径。按规范要从 _rels/.rels 的 officeDocument 关系里找，
 * 不能假定固定文件名（有的生成器写成 word/document2.xml）；找不到时才用默认名。
 */
async function mainPart(zip: Zip): Promise<string | undefined> {
  const declared = byType(await rels(zip, '_rels/.rels'), 'officeDocument')
  return [declared, ...OOXML.map((f) => f.main)].find((p) => p && zip.has(p))
}

export async function extractOffice(buf: ArrayBuffer): Promise<string> {
  const zip = new Zip(buf)
  let text: string
  // 扩展名可能不准，以包内实际内容为准。OpenDocument 的正文固定在根目录的 content.xml
  if (zip.has('content.xml')) text = await odfText(zip)
  else {
    const part = await mainPart(zip)
    const format = OOXML.find((f) => part?.startsWith(f.dir))
    if (!part || !format) throw new Error('不是有效的 Office 文档')
    text = await format.extract(zip, part)
  }
  if (text.length <= MAX_CHARS) return text
  // 不把代理对（emoji 等）切成两半：落单的半个字符发给模型接口会被当成非法 JSON 拒绝
  return `${text.slice(0, MAX_CHARS).replace(/[\ud800-\udbff]$/, '')}\n\n…（内容过长，已截断，仅保留前 ${MAX_CHARS} 个字符）`
}
