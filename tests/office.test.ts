// @vitest-environment jsdom
import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { extractOffice } from '../src/renderer/src/office'

/** 最小的 zip 写入器：只写提取代码会读的字段（不算 CRC） */
function zip(files: Record<string, string>, compress = true): ArrayBuffer {
  const enc = new TextEncoder()
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = enc.encode(name)
    const raw = enc.encode(content)
    const data = compress ? new Uint8Array(deflateRawSync(raw)) : raw
    const local = new Uint8Array(30 + nameBytes.length + data.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    local.set(data, 30 + nameBytes.length)
    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(10, compress ? 8 : 0, true)
    cv.setUint32(20, data.length, true)
    cv.setUint32(24, raw.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    locals.push(local)
    centrals.push(central)
    offset += local.length
  }
  const centralSize = centrals.reduce((n, c) => n + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(10, centrals.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)
  const out = new Uint8Array(offset + centralSize + 22)
  let p = 0
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, p)
    p += part.length
  }
  return out.buffer
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const P =
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const RELS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"'
const para = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`
const slide = (t: string) => `<p:sld ${P}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`

describe('extractOffice', () => {
  it('reads docx paragraphs and tables', async () => {
    const doc = `<w:document ${W}><w:body>${para('标题')}<w:p><w:r><w:t>第一</w:t></w:r><w:r><w:tab/><w:t>段</w:t></w:r></w:p><w:tbl><w:tr><w:tc>${para('甲')}</w:tc><w:tc>${para('乙')}</w:tc></w:tr></w:tbl></w:body></w:document>`
    expect(await extractOffice(zip({ 'word/document.xml': doc }))).toBe('标题\n第一\t段\n| 甲 | 乙 |')
  })

  it('reads stored (uncompressed) entries too', async () => {
    const doc = `<w:document ${W}><w:body>${para('plain')}</w:body></w:document>`
    expect(await extractOffice(zip({ 'word/document.xml': doc }, false))).toBe('plain')
  })

  it('reads xlsx sheets, shared strings, column gaps and dates', async () => {
    const text = await extractOffice(
      zip({
        'xl/workbook.xml': `<workbook ${S}><sheets><sheet name="销售" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': `<Relationships ${RELS}><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
        'xl/sharedStrings.xml': `<sst ${S}><si><t>产品</t></si><si><r><t>熊</t></r><r><t>猫</t></r></si></sst>`,
        'xl/styles.xml': `<styleSheet ${S}><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
        'xl/worksheets/sheet1.xml': `<worksheet ${S}><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row><c r="A2"><v>12.5</v></c><c r="C2" s="1"><v>45657</v></c></row></sheetData></worksheet>`
      })
    )
    expect(text).toBe('## 工作表：销售\n产品\t\t熊猫\n12.5\t\t2024-12-31')
  })

  it('orders pptx slides by the presentation, not by file name, and includes notes', async () => {
    const text = await extractOffice(
      zip({
        'ppt/presentation.xml': `<p:presentation ${P}><p:sldIdLst><p:sldId id="1" r:id="rId2"/><p:sldId id="2" r:id="rId1"/></p:sldIdLst></p:presentation>`,
        'ppt/_rels/presentation.xml.rels': `<Relationships ${RELS}><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>`,
        'ppt/slides/slide1.xml': slide('文件一'),
        'ppt/slides/slide2.xml': slide('文件二'),
        'ppt/slides/_rels/slide2.xml.rels': `<Relationships ${RELS}><Relationship Id="rId1" Target="../notesSlides/notesSlide2.xml"/></Relationships>`,
        'ppt/notesSlides/notesSlide2.xml': `<p:notes ${P}><a:p><a:r><a:t>讲稿</a:t></a:r></a:p></p:notes>`
      })
    )
    expect(text).toBe('## 幻灯片 1\n文件二\n\n备注：\n讲稿\n\n## 幻灯片 2\n文件一')
  })

  it('rejects files that are not Office documents', async () => {
    await expect(extractOffice(new TextEncoder().encode('not a zip at all, just text').buffer as ArrayBuffer)).rejects.toThrow('不是有效的 Office 文档')
    await expect(extractOffice(zip({ 'readme.txt': 'hi' }))).rejects.toThrow('不是有效的 Office 文档')
  })
})
