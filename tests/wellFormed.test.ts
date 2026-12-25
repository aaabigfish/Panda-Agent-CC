import { describe, expect, it } from 'vitest'
import { wellFormed } from '../src/main/llm/wellFormed'

const half = '😀'.slice(0, 1)
const otherHalf = '😀'.slice(1)

describe('wellFormed', () => {
  it('replaces half a surrogate pair, wherever it sits', () => {
    expect(wellFormed(`ab${half}`)).toBe('ab\ufffd')
    expect(wellFormed(`${otherHalf}cd`)).toBe('\ufffdcd')
    expect(wellFormed(`a${half}b${otherHalf}c`)).toBe('a\ufffdb\ufffdc')
  })

  it('leaves complete characters alone', () => {
    const text = '好的😀 ok 𠘨'
    expect(wellFormed(text)).toBe(text)
  })

  it('reaches into arrays and objects, and keeps everything else as it is', () => {
    const run = () => 'x'
    const request = { system: `s${half}`, messages: [{ role: 'tool', content: `out${half}`, isError: false, images: [{ data: 'QUJD' }] }], tools: [{ name: 't', run, schema: { n: 1, nothing: null } }] }
    expect(wellFormed(request)).toEqual({
      system: 's\ufffd',
      messages: [{ role: 'tool', content: 'out\ufffd', isError: false, images: [{ data: 'QUJD' }] }],
      tools: [{ name: 't', run, schema: { n: 1, nothing: null } }]
    })
  })

  it('makes the request serialise to JSON a strict parser accepts', () => {
    const body = JSON.stringify(wellFormed({ text: `${'好的😀'.repeat(3)}`.slice(0, 7) }))
    expect(body).not.toMatch(/\\ud[89ab]/i)
  })
})
