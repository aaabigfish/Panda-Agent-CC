import { describe, expect, it } from 'vitest'
import { withCache } from '../src/main/llm/cache'

const mark = { cache_control: { type: 'ephemeral' } }

describe('withCache', () => {
  it('marks the system prompt and the last block of the last message', () => {
    const out = withCache({
      system: 'sys',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'x', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'a' }, { type: 'tool_result', tool_use_id: 'u', content: 'b' }] }
      ]
    })
    expect(out.system).toEqual([{ type: 'text', text: 'sys', ...mark }])
    expect(out.messages[0]).toEqual({ role: 'user', content: 'hi' })
    expect(out.messages[2].content).toEqual([
      { type: 'tool_result', tool_use_id: 't', content: 'a' },
      { type: 'tool_result', tool_use_id: 'u', content: 'b', ...mark }
    ])
  })

  it('turns a plain-string last message into a marked text block', () => {
    const out = withCache({ system: 's', messages: [{ role: 'user', content: 'hello' }] })
    expect(out.messages[0].content).toEqual([{ type: 'text', text: 'hello', ...mark }])
  })

  it('uses at most two breakpoints and does not mutate its input', () => {
    const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'a' }] }]
    const input = { system: 's', messages }
    const out = withCache(input)
    expect(JSON.stringify(out).match(/cache_control/g)).toHaveLength(2)
    expect(JSON.stringify(input)).not.toContain('cache_control')
  })

  it('leaves an empty system prompt and an empty message list alone', () => {
    expect(withCache({ system: '', messages: [] })).toEqual({ system: '', messages: [] })
  })
})
