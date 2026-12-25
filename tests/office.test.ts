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

const xlsx = (cells: string, extra: Record<string, string> = {}) =>
  zip({
    'xl/workbook.xml': `<workbook ${S}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships ${RELS}><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<worksheet ${S}><sheetData><row>${cells}</row></sheetData></worksheet>`,
    ...extra
  })
/** 样式 0 普通数字，1 日期（内置 14），2 及以后依次是传入的自定义格式 */
const styles = (...formats: string[]) => ({
  'xl/styles.xml': `<styleSheet ${S}><numFmts>${formats.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${f}"/>`).join('')}</numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/>${formats.map((_, i) => `<xf numFmtId="${164 + i}"/>`).join('')}</cellXfs></styleSheet>`
})
const row = async (cells: string, extra?: Record<string, string>) => (await extractOffice(xlsx(cells, extra))).split('\n')[1]

describe('extractOffice', () => {
  describe('xlsx cell values', () => {
    it('converts date cells that carry an explicit t="n", as openpyxl and pandas write them', async () => {
      expect(await row('<c r="A1" s="1" t="n"><v>45657.35416666666</v></c>', styles())).toBe('2024-12-31 08:30:00')
    })

    it('prints numbers the way Excel shows them, not with the 17 digits it stores', async () => {
      expect(await row('<c r="A1"><v>19.989999999999998</v></c><c r="B1"><v>0.14999999999999999</v></c><c r="C1"><v>42</v></c>')).toBe('19.99\t0.15\t42')
    })

    it('prints elapsed-time formats as a duration, not as a calendar date', async () => {
      expect(await row('<c r="A1" s="2"><v>1.5</v></c><c r="B1" s="3"><v>0.5</v></c>', styles('[h]:mm:ss', 'h:mm'))).toBe('36:00:00\t12:00:00')
    })

    it('does not mistake padding and fill characters in a number format for date codes', async () => {
      expect(await row('<c r="A1" s="2"><v>1234.5</v></c><c r="B1" s="3"><v>7</v></c>', styles('_-* #,##0.00\\ _D_M_-', '*d0'))).toBe('1234.5\t7')
    })

    it('gets dates before March 1900 right', async () => {
      expect(await row('<c r="A1" s="1"><v>1</v></c><c r="B1" s="1"><v>59</v></c><c r="C1" s="1"><v>61</v></c>', styles())).toBe('1900-01-01\t1900-02-28\t1900-03-01')
    })

    it('unescapes _xHHHH_ sequences in strings', async () => {
      expect(await row('<c r="A1" t="inlineStr"><is><t>a_x000D_b</t></is></c><c r="B1" t="inlineStr"><is><t>c_x005F_x000D_</t></is></c>')).toBe('a b\tc_x000D_')
    })

    it('finds shared strings and styles through the workbook relationships, whatever they are called', async () => {
      const type = (kind: string) => `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}"`
      const text = await extractOffice(
        zip({
          'xl/workbook.xml': `<workbook ${S}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
          'xl/_rels/workbook.xml.rels': `<Relationships ${RELS}><Relationship Id="rId1" ${type('worksheet')} Target="worksheets/sheet1.xml"/><Relationship Id="rId2" ${type('sharedStrings')} Target="strings2.xml"/><Relationship Id="rId3" ${type('styles')} Target="styles2.xml"/></Relationships>`,
          'xl/strings2.xml': `<sst ${S}><si><t>名称</t></si></sst>`,
          'xl/styles2.xml': `<styleSheet ${S}><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
          'xl/worksheets/sheet1.xml': `<worksheet ${S}><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" s="1"><v>45657</v></c></row></sheetData></worksheet>`
        })
      )
      expect(text).toBe('## 工作表：S\n名称\t2024-12-31')
    })

    it('reads workbooks saved as Strict Open XML', async () => {
      const strict = 'xmlns="http://purl.oclc.org/ooxml/spreadsheetml/main" xmlns:r="http://purl.oclc.org/ooxml/officeDocument/relationships"'
      const text = await extractOffice(
        zip({
          'xl/workbook.xml': `<workbook ${strict}><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
          'xl/_rels/workbook.xml.rels': `<Relationships ${RELS}><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
          'xl/worksheets/sheet1.xml': `<worksheet ${strict}><sheetData><row><c r="A1"><v>7</v></c></row></sheetData></worksheet>`
        })
      )
      expect(text).toBe('## 工作表：S\n7')
    })
  })

  describe('docx structure', () => {
    const body = (xml: string) => extractOffice(zip({ 'word/document.xml': `<w:document ${W} xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>${xml}</w:body></w:document>` }))
    const tc = (t: string) => `<w:tc>${para(t)}</w:tc>`

    it('keeps table rows and cells that sit inside content controls', async () => {
      const text = await body(
        `<w:tbl><w:tr>${tc('H1')}${tc('H2')}</w:tr><w:sdt><w:sdtContent><w:tr>${tc('张三')}${tc('100')}</w:tr></w:sdtContent></w:sdt><w:tr>${tc('A')}<w:sdt><w:sdtContent>${tc('B')}</w:sdtContent></w:sdt></w:tr><w:customXml><w:tr>${tc('X')}${tc('Y')}</w:tr></w:customXml></w:tbl>`
      )
      expect(text).toBe('| H1 | H2 |\n| 张三 | 100 |\n| A | B |\n| X | Y |')
    })

    it('puts text-box paragraphs on their own lines and reads them once', async () => {
      const box = `<w:r><mc:AlternateContent><mc:Choice><w:drawing><w:txbxContent>${para('Start')}${para('End')}</w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent>${para('Start')}${para('End')}</w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r>`
      expect(await body(`<w:p>${box}<w:r><w:t>Figure 1</w:t></w:r></w:p>`)).toBe('Figure 1\nStart\nEnd')
    })

    it('leaves out text that tracked changes deleted or moved away', async () => {
      expect(await body(`<w:p><w:del><w:r><w:delText>gone</w:delText></w:r></w:del><w:moveFrom><w:r><w:t>moved</w:t></w:r></w:moveFrom><w:r><w:t>kept</w:t></w:r></w:p><w:p><w:moveTo><w:r><w:t>moved</w:t></w:r></w:moveTo></w:p>`)).toBe('kept\nmoved')
    })

    it('finds the main part through _rels/.rels, whatever it is called', async () => {
      const text = await extractOffice(
        zip({
          '_rels/.rels': `<Relationships ${RELS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document2.xml"/></Relationships>`,
          'word/document2.xml': `<w:document ${W}><w:body>${para('second')}</w:body></w:document>`
        })
      )
      expect(text).toBe('second')
    })

    it('does not cut an emoji in half when it truncates', async () => {
      const text = await body(para('a'.repeat(999_999) + '😀' + 'b'.repeat(50)))
      expect(text.startsWith('a'.repeat(999_999) + '\n\n…')).toBe(true)
    })
  })

  describe('OpenDocument', () => {
    const ODF =
      'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"'
    const content = (xml: string) => extractOffice(zip({ mimetype: 'x', 'content.xml': `<office:document-content ${ODF}><office:body>${xml}</office:body></office:document-content>` }))
    const cell = (t: string, attrs = '') => `<table:table-cell${attrs}>${t ? `<text:p>${t}</text:p>` : ''}</table:table-cell>`

    it('expands repeated cells and rows, and keeps the column of cells after a merged one', async () => {
      const text = await content(
        `<office:spreadsheet><table:table>` +
          `<table:table-row>${cell('a')}${cell('', ' table:number-columns-repeated="2"')}${cell('7')}${cell('', ' table:number-columns-repeated="16380"')}</table:table-row>` +
          `<table:table-row table:number-rows-repeated="2">${cell('5', ' table:number-columns-repeated="3"')}${cell('x')}</table:table-row>` +
          `<table:table-row>${cell('merged', ' table:number-columns-spanned="2"')}<table:covered-table-cell/>${cell('c3')}</table:table-row>` +
          `<table:table-row table:number-rows-repeated="1048570">${cell('', ' table:number-columns-repeated="16384"')}</table:table-row>` +
          `</table:table></office:spreadsheet>`
      )
      expect(text).toBe('a\t\t\t7\n5\t5\t5\tx\n5\t5\t5\tx\nmerged\t\tc3')
    })

    it('leaves out deleted text kept for change tracking, and comments', async () => {
      const text = await content(
        `<office:text><text:tracked-changes><text:changed-region><text:deletion><text:p>secret</text:p></text:deletion></text:changed-region></text:tracked-changes>` +
          `<text:p>kept<office:annotation><dc:creator>Bob</dc:creator><text:p>note</text:p></office:annotation> text</text:p></office:text>`
      )
      expect(text).toBe('kept text')
    })
  })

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
        'ppt/slides/_rels/slide2.xml.rels': `<Relationships ${RELS}><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide2.xml"/></Relationships>`,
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
