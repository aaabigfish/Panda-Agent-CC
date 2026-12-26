import { beforeEach, describe, expect, it, vi } from 'vitest'

// 假的 Anthropic SDK：记下每次请求的参数，按用例给的函数回应
const h = vi.hoisted(() => ({ respond: (_params: Record<string, unknown>): unknown => ({}) , sent: [] as Record<string, unknown>[] }))
vi.mock('electron', () => ({ net: { fetch: () => {} } }))
vi.mock('openai', () => ({ default: class {} }))
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = {
      stream: (params: Record<string, unknown>) => {
        h.sent.push(params)
        return { on() {}, finalMessage: async () => h.respond(params) }
      }
    }
  }
}))

const { callLLM } = await import('../src/main/llm')
const { guessThinkingStyle, thinkingFields } = await import('../src/main/llm/thinking')

const ok = { content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
const bad = (message: string) => Object.assign(new Error(message), { status: 400 })
let n = 0
const call = (model: string, thinking: 'off' | 'low' | 'medium' | 'high') =>
  callLLM({
    provider: { id: `p${n}`, name: 'P', type: 'anthropic', apiKey: 'k', models: [model] },
    model,
    system: 's',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    maxTokens: 32000,
    thinking,
    signal: new AbortController().signal,
    onText: () => {}
  })

beforeEach(() => {
  h.sent = []
  h.respond = () => ok
  n++ // 每个用例用不同的 provider id，互不影响学到的结果
})

describe('guessThinkingStyle', () => {
  it.each([
    ['claude-sonnet-5-5', 'adaptive'],
    ['claude-opus-4-6', 'adaptive'],
    ['claude-opus-4-7', 'adaptive'],
    ['claude-haiku-5-5', 'adaptive'],
    ['claude-fable-5-2', 'adaptive'],
    ['us.anthropic.claude-opus-5-5', 'adaptive'],
    ['claude-sonnet-5', 'adaptive'],
    ['anthropic/claude-opus-4.6', 'adaptive'],
    ['claude-sonnet-4.5', 'budget'],
    ['claude-haiku-4-5', 'budget'],
    ['claude-haiku-4-5-20251001', 'budget'],
    ['claude-sonnet-4-5-20250929', 'budget'],
    ['claude-opus-4-1-20250805', 'budget'],
    ['claude-sonnet-4-20250514', 'budget'],
    ['claude-3-7-sonnet-20250219', 'budget'],
    ['my-proxy-model', 'budget']
  ])('%s → %s', (model, style) => expect(guessThinkingStyle(model)).toBe(style))
})

describe('thinkingFields', () => {
  it('sends nothing when thinking is off', () => {
    expect(thinkingFields('adaptive', 'off', 8192, true)).toEqual({})
    expect(thinkingFields('budget', undefined, 8192, true)).toEqual({})
  })
})

describe('the thinking parameter sent to Anthropic', () => {
  it('is adaptive with an effort level and summarized display on current models', async () => {
    await call('claude-sonnet-5-5', 'medium')
    expect(h.sent[0].thinking).toEqual({ type: 'adaptive', display: 'summarized' })
    expect(h.sent[0].output_config).toEqual({ effort: 'medium' })
  })

  it('leaves out the display field on 4.6, which predates it, and drops it when an API rejects it', async () => {
    await call('claude-sonnet-4-6', 'low')
    expect(h.sent[0].thinking).toEqual({ type: 'adaptive' })
    expect(h.sent[0].output_config).toEqual({ effort: 'low' })
    h.respond = (p) => {
      if ((p.thinking as { display?: string }).display) throw bad('thinking.display: Extra inputs are not permitted')
      return ok
    }
    await call('claude-opus-4-7', 'low')
    expect(h.sent.slice(1).map((p) => p.thinking)).toEqual([{ type: 'adaptive', display: 'summarized' }, { type: 'adaptive' }])
  })

  it('is a token budget on older models', async () => {
    await call('claude-haiku-4-5', 'medium')
    expect(h.sent[0].thinking).toEqual({ type: 'enabled', budget_tokens: 8192 })
    expect(h.sent[0].output_config).toBeUndefined()
  })

  it('is left out when thinking is off', async () => {
    await call('claude-sonnet-5-5', 'off')
    expect(h.sent[0]).not.toHaveProperty('thinking')
    expect(h.sent[0]).not.toHaveProperty('output_config')
  })

  it('switches to the other form when the API rejects the guess, and remembers it', async () => {
    h.respond = (p) => {
      if ((p.thinking as { type: string }).type === 'enabled') throw bad('thinking.enabled.budget_tokens is not supported on this model; use adaptive thinking')
      return ok
    }
    const model = 'some-alias-of-a-new-model'
    const provider = n
    await call(model, 'high')
    expect(h.sent.map((p) => (p.thinking as { type: string }).type)).toEqual(['enabled', 'adaptive'])
    expect(h.sent[1].output_config).toEqual({ effort: 'high' })
    n = provider // 同一个服务商和模型的下一次请求
    await call(model, 'high')
    expect((h.sent[2].thinking as { type: string }).type).toBe('adaptive')
  })

  it('still turns thinking off when neither form is accepted', async () => {
    h.respond = (p) => {
      if (p.thinking) throw bad('thinking: adaptive and budget_tokens are not supported')
      return ok
    }
    const res = await call('claude-sonnet-5-5', 'low')
    expect(res.content).toBe('hi')
    expect(h.sent.map((p) => (p.thinking as { type?: string } | undefined)?.type)).toEqual(['adaptive', 'enabled', undefined])
  })
})
