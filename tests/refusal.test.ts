import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ anthropic: {} as unknown, events: [] as unknown[], openai: [] as unknown[] }))
vi.mock('electron', () => ({ net: { fetch: () => {} } }))
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = {
      stream: () => {
        const handlers: Record<string, (ev: unknown) => void> = {}
        return {
          on(name: string, fn: (ev: unknown) => void) {
            handlers[name] = fn
          },
          finalMessage: async () => {
            for (const ev of h.events) handlers.streamEvent?.(ev)
            return h.anthropic
          }
        }
      }
    }
  }
}))
vi.mock('openai', () => ({
  default: class {
    chat = {
      completions: {
        create: async () =>
          (async function* () {
            yield* h.openai
          })()
      }
    }
  }
}))

const { callLLM } = await import('../src/main/llm')

const call = (type: 'anthropic' | 'openai') =>
  callLLM({
    provider: { id: type, name: 'P', type, apiKey: 'k', models: ['m'] },
    model: 'm',
    system: 's',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    maxTokens: 1000,
    signal: new AbortController().signal,
    onText: () => {}
  })
const usage = { input_tokens: 5, output_tokens: 0 }

beforeEach(() => {
  h.openai = []
  h.events = []
})

describe('a refusal from Anthropic', () => {
  it('becomes a visible note with the category, not an empty answer', async () => {
    h.anthropic = { content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' }, usage }
    const res = await call('anthropic')
    expect(res.content).toContain('模型拒绝了这次请求（类别：cyber）')
    expect(res.toolCalls).toEqual([])
    expect(res.usage).toMatchObject({ inputTokens: 5 })
  })

  it('reads the category from the stream when the final message does not carry it', async () => {
    h.anthropic = { content: [], stop_reason: 'refusal', usage }
    h.events = [{ type: 'message_start' }, { type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'bio' } } }]
    expect((await call('anthropic')).content).toContain('（类别：bio）')
  })

  it('discards partial output and tool calls from a mid-stream refusal, and copes with missing details', async () => {
    h.anthropic = {
      content: [{ type: 'text', text: 'Here is how to' }, { type: 'tool_use', id: 't', name: 'shell_exec', input: { command: 'x' } }],
      stop_reason: 'refusal',
      stop_details: null,
      usage
    }
    const res = await call('anthropic')
    expect(res.content).not.toContain('Here is how to')
    expect(res.content).toContain('模型拒绝了这次请求。')
    expect(res.toolCalls).toEqual([])
    expect(res.thinking).toBeUndefined()
  })

  it('leaves ordinary answers alone', async () => {
    h.anthropic = { content: [{ type: 'text', text: 'hello' }], stop_reason: 'end_turn', usage }
    expect((await call('anthropic')).content).toBe('hello')
  })
})

describe('a content filter stop from an OpenAI-compatible API', () => {
  it('keeps what was said, adds the note and runs no tool call', async () => {
    h.openai = [
      { choices: [{ index: 0, delta: { content: '前半句' } }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'shell_exec', arguments: '{}' } }] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] }
    ]
    const res = await call('openai')
    expect(res.content.startsWith('前半句\n\n*[模型拒绝了这次请求。')).toBe(true)
    expect(res.toolCalls).toEqual([])
  })
})
