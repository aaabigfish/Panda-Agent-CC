import { describe, expect, it } from 'vitest'
import { diffLines } from '../src/renderer/src/EditDiff'

const show = (a: string, b: string) => diffLines(a, b).map((l) => `${{ same: ' ', del: '-', add: '+' }[l.kind]}${l.text}`)

describe('diffLines', () => {
  it('keeps shared leading and trailing lines as context', () => {
    expect(show('a\nb\nc', 'a\nB\nc')).toEqual([' a', '-b', '+B', ' c'])
  })

  it('handles pure insertion and pure deletion', () => {
    expect(show('a\nc', 'a\nb\nc')).toEqual([' a', '+b', ' c'])
    expect(show('a\nb\nc', 'a\nc')).toEqual([' a', '-b', ' c'])
  })

  it('does not count a repeated line as both head and tail', () => {
    expect(show('x', 'x\nx')).toEqual([' x', '+x'])
    expect(show('x\nx', 'x')).toEqual([' x', '-x'])
  })

  it('shows a full replacement and identical text', () => {
    expect(show('old', 'new')).toEqual(['-old', '+new'])
    expect(show('same', 'same')).toEqual([' same'])
  })
})
