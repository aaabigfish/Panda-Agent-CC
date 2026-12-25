import { describe, expect, it } from 'vitest'
import { restoreGlyphs } from '../src/renderer/src/glyphs'

describe('restoreGlyphs', () => {
  it('restores the radical forms macOS-generated PDFs use for common characters', () => {
    expect(restoreGlyphs('⻓⻔⻋⻅⻢⻛⻚⻉⻰⻬⻥⻦⻨⻩⻮⻜⻝⻘⻣⻤⺠')).toBe('长门车见马风页贝龙齐鱼鸟麦黄齿飞食青骨鬼民')
  })

  it('restores Kangxi radicals and ligatures', () => {
    expect(restoreGlyphs('第⼀段 ⼈⽇⽉ ﬁnal oﬃce')).toBe('第一段 人日月 final office')
  })

  it('maps every code point of the supplement block, including those outside the BMP', () => {
    expect(restoreGlyphs('\u2e87')).toBe('\u{20628}')
    expect(restoreGlyphs('\u2ef3')).toBe('龟')
    // no equivalent character: left as it is
    expect(restoreGlyphs('\u2e80')).toBe('\u2e80')
  })

  it('leaves ordinary text alone', () => {
    expect(restoreGlyphs('长期合同 2024 ok')).toBe('长期合同 2024 ok')
  })
})
