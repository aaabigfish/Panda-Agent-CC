import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ respond: (_p: Record<string, unknown>): void => {}, sent: [] as Record<string, unknown>[] }))
vi.mock('electron', () => ({ net: { fetch: () => {} } }))
vi.mock('@anthropic-ai/sdk', () => ({ default: class {} }))
vi.mock('openai', () => ({
  default: class {
    chat = {
      completions: {
        create: async (params: Record<string, unknown>) => {
          h.sent.push(params)
          h.respond(params)
          return (async function* () {
            yield { choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: 'stop' }] }
          })()
        }
      }
    }
  }
}))

const { callLLM, guessOutputLimitParam } = await import('../src/main/llm')

// SDK 抛出的错误信息以状态码开头
const bad = (message: string) => Object.assign(new Error(`400 ${message}`), { status: 400 })
let provider = 0
const call = (model: string) =>
  callLLM({
    provider: { id: `p${provider}`, name: 'P', type: 'openai', apiKey: 'k', models: [model] },
    model,
    system: 's',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    maxTokens: 4000,
    signal: new AbortController().signal,
    onText: () => {}
  })
const limits = () => h.sent.map((p) => ('max_completion_tokens' in p ? `max_completion_tokens=${p.max_completion_tokens}` : `max_tokens=${p.max_tokens}`))

beforeEach(() => {
  h.sent = []
  h.respond = () => {}
  provider++
})

describe('guessOutputLimitParam', () => {
  it.each([
    ['gpt-5', 'max_completion_tokens'],
    ['gpt-5-mini', 'max_completion_tokens'],
    ['o3', 'max_completion_tokens'],
    ['o4-mini', 'max_completion_tokens'],
    ['openai/o3-pro', 'max_completion_tokens'],
    ['gpt-4o', 'max_tokens'],
    ['gpt-4.1', 'max_tokens'],
    ['deepseek-chat', 'max_tokens'],
    ['qwen-max', 'max_tokens'],
    ['ollama/llama3', 'max_tokens']
  ])('%s → %s', (model, param) => expect(guessOutputLimitParam(model)).toBe(param))
})

describe('the output limit sent to an OpenAI-compatible API', () => {
  it('uses the name the model family expects, never both', async () => {
    await call('gpt-5')
    await call('deepseek-chat')
    expect(limits()).toEqual(['max_completion_tokens=4000', 'max_tokens=4000'])
    expect(h.sent[0]).not.toHaveProperty('max_tokens')
    expect(h.sent[1]).not.toHaveProperty('max_completion_tokens')
  })

  it('switches name when the API rejects the guess, and remembers it', async () => {
    h.respond = (p) => {
      if ('max_tokens' in p) throw bad("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.")
    }
    const res = await call('my-new-model')
    expect(res.content).toBe('hi')
    await call('my-new-model')
    expect(limits()).toEqual(['max_tokens=4000', 'max_completion_tokens=4000', 'max_completion_tokens=4000'])
  })

  it('switches back for a compatible server that does not know the new name', async () => {
    h.respond = (p) => {
      if ('max_completion_tokens' in p) throw bad('Unrecognized request argument supplied: max_completion_tokens')
    }
    await call('o3-compatible-clone')
    expect(limits()).toEqual(['max_completion_tokens=4000', 'max_tokens=4000'])
  })

  it('gives up after one switch instead of flipping forever', async () => {
    h.respond = () => {
      throw bad('max_tokens and max_completion_tokens are both unsupported here')
    }
    await expect(call('weird')).rejects.toThrow('both unsupported')
    expect(h.sent).toHaveLength(2)
    provider-- // 同一个服务商和模型再来一次：还是先用按名字猜的那个
    provider++
    await expect(call('weird')).rejects.toThrow('both unsupported')
    expect(limits()).toEqual(['max_tokens=4000', 'max_completion_tokens=4000', 'max_tokens=4000', 'max_completion_tokens=4000'])
  })

  it('still lowers the value when the API says it is too large', async () => {
    h.respond = (p) => {
      if ((p.max_completion_tokens as number) > 2048) throw bad('max_completion_tokens is too large: 4000. This model supports at most 2048 completion tokens.')
    }
    await call('gpt-5')
    expect(limits()).toEqual(['max_completion_tokens=4000', 'max_completion_tokens=2048'])
  })
})
