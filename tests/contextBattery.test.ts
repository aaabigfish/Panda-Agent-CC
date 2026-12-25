import { describe, expect, it } from 'vitest'
import { contextTokens } from '../src/renderer/src/ContextBattery'
import type { ChatMessage } from '../src/shared/types'

const user = (content: string): ChatMessage => ({ role: 'user', content })
const reply = (inputTokens: number, outputTokens: number): ChatMessage => ({ role: 'assistant', content: 'ok', usage: { inputTokens, outputTokens } })

describe('contextTokens', () => {
  it('is zero for an empty conversation', () => {
    expect(contextTokens([], 0)).toBe(0)
  })

  it('uses the real usage of the latest model call', () => {
    expect(contextTokens([user('a'), reply(100, 5), user('b'), reply(4000, 20)], 0)).toBe(4020)
  })

  it('adds an estimate for messages after that call', () => {
    expect(contextTokens([user('a'), reply(1000, 10), user('x'.repeat(200))], 0)).toBe(1110)
  })

  it('counts text attachments and tool-call arguments in the estimate', () => {
    const withFile: ChatMessage = { role: 'user', content: '', attachments: [{ name: 'a.txt', kind: 'text', mediaType: 'text/plain', data: 'y'.repeat(1000), size: 1000 }] }
    expect(contextTokens([withFile], 0)).toBe(500)
    const call: ChatMessage = { role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'fs_read', args: { path: 'p'.repeat(100) } }] }
    expect(contextTokens([call], 0)).toBeGreaterThan(50)
  })

  it('counts a PDF by its extracted text when it has one, else by its size', () => {
    const pdf = { name: 'a.pdf', kind: 'pdf' as const, mediaType: 'application/pdf', data: 'x'.repeat(4000), size: 3000 }
    expect(contextTokens([{ role: 'user', content: '', attachments: [pdf] }], 0)).toBe(10)
    const withText = { ...pdf, text: 'y'.repeat(600) } as typeof pdf
    expect(contextTokens([{ role: 'user', content: '', attachments: [withText] }], 0)).toBe(300)
  })

  it('ignores everything before the compaction point', () => {
    expect(contextTokens([user('a'), reply(90000, 10), user('x'.repeat(100))], 2)).toBe(50)
  })
})
