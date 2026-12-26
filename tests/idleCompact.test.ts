import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, Conversation } from '../src/shared/types'

// agent.ts 的依赖全部换成假的：会话存在内存里，模型的行为由每个用例编排
const h = vi.hoisted(() => ({
  disk: new Map<string, unknown>(),
  settings: {} as Record<string, unknown>,
  llm: (_req: { system: string; signal: AbortSignal }): Promise<unknown> => Promise.reject(new Error('no llm script')),
  /** 写盘前要等的东西：用来让一次写盘停在半路 */
  beforeSave: undefined as Promise<void> | undefined
}))
vi.mock('../src/main/store', () => ({
  getConversation: async (id: string) => (h.disk.has(id) ? structuredClone(h.disk.get(id)) : null),
  saveConversation: async (c: { id: string }) => {
    await h.beforeSave
    h.disk.set(c.id, structuredClone(c))
  },
  deleteConversation: async (id: string) => void h.disk.delete(id),
  getProject: async () => undefined
}))
vi.mock('../src/main/settings', () => ({ getSettings: async () => h.settings }))
vi.mock('../src/main/llm', () => ({ callLLM: (req: { system: string; signal: AbortSignal }) => h.llm(req), isContextOverflow: () => false }))
vi.mock('../src/main/tools', () => ({ getTools: () => [], findTool: () => undefined, isMemoryTool: () => false, permissionOf: () => 'auto' }))
vi.mock('../src/main/tray', () => ({ notifyIfHidden: () => {}, refreshTray: () => {} }))
vi.mock('../src/main/browser', () => ({ getState: () => ({ tabs: [], activeId: null }) }))
vi.mock('../src/main/computer', () => ({ geometry: () => ({ width: 1, height: 1, physW: 1, physH: 1 }) }))
vi.mock('../src/main/mcp', () => ({ mcpStatus: () => [] }))
vi.mock('../src/main/memory', () => ({ memoryPrompt: async () => '' }))
vi.mock('../src/main/platform', () => ({ OS_NAME: 'test', SHELL_NAME: 'sh' }))

const { discardAgent, runAgent } = await import('../src/main/agent')

const IDLE = 30 * 60_000
let events: AgentEvent[]
/** 每次模型调用是普通回答还是压缩摘要 */
let calls: ('answer' | 'summary')[]
/** 普通回答报告的输入 token 数（决定上下文“有多大”） */
let inputTokens: number
/** 摘要请求怎么回应；默认立刻返回 */
let summarize: (signal: AbortSignal) => Promise<unknown>
const win = { isDestroyed: () => false, webContents: { send: (_c: string, _id: string, e: AgentEvent) => events.push(e) } } as never
const conv = () => h.disk.get('c') as Conversation | undefined
const send = (text: string) => runAgent(win, 'c', undefined, text)
const untilAborted = (signal: AbortSignal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))

beforeEach(() => {
  vi.useFakeTimers()
  h.disk.clear()
  h.beforeSave = undefined
  events = []
  calls = []
  inputTokens = 900
  summarize = async () => ({ content: '摘要', toolCalls: [] })
  h.settings = {
    providers: [{ id: 'p', name: 'P', type: 'openai', apiKey: 'k', models: ['m'] }],
    activeProviderId: 'p',
    activeModel: 'm',
    systemPrompt: '',
    maxTokens: 1000,
    contextLimit: 1000,
    idleCompact: true,
    maxSteps: 0,
    thinkingEffort: 'off',
    allowedDirs: [],
    sshHosts: [],
    toolPermissions: {},
    autoApprove: true,
    autoMemory: false,
    language: 'zh'
  }
  h.llm = (req) => {
    const summary = req.system.startsWith('你负责压缩')
    calls.push(summary ? 'summary' : 'answer')
    return summary ? summarize(req.signal) : Promise.resolve({ content: '好', toolCalls: [], usage: { inputTokens, outputTokens: 1 } })
  }
})
afterEach(async () => {
  // 清掉留下的定时器，不带进下一个用例
  discardAgent('c')
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
})

describe('idle compaction', () => {
  it('compacts in the background once the conversation has been idle for half an hour', async () => {
    await send('你好')
    await vi.advanceTimersByTimeAsync(IDLE - 1000)
    expect(calls).toEqual(['answer'])
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toEqual(['answer', 'summary'])
    expect(conv()!.compact).toMatchObject({ upto: 1, summary: '摘要' })
    expect(conv()!.messages).toHaveLength(2) // 历史原样保留，只是不再发给模型
    expect(events.at(-1)).toMatchObject({ type: 'compacted', compact: { upto: 1 } })
  })

  it('leaves a conversation alone when it is not close to the limit', async () => {
    inputTokens = 700
    await send('你好')
    await vi.advanceTimersByTimeAsync(IDLE * 2)
    expect(calls).toEqual(['answer'])
    expect(conv()!.compact).toBeUndefined()
  })

  it('does nothing when turned off or when compaction is disabled', async () => {
    h.settings.idleCompact = false
    await send('你好')
    await vi.advanceTimersByTimeAsync(IDLE)
    h.settings.idleCompact = true
    h.settings.contextLimit = 0
    await send('再来')
    await vi.advanceTimersByTimeAsync(IDLE)
    expect(calls).toEqual(['answer', 'answer'])
  })

  it('starts counting again when the user sends another message', async () => {
    await send('你好')
    await vi.advanceTimersByTimeAsync(IDLE - 1000)
    await send('再来')
    await vi.advanceTimersByTimeAsync(IDLE - 1000)
    expect(calls).toEqual(['answer', 'answer'])
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toEqual(['answer', 'answer', 'summary'])
  })

  it('gives way to a message sent while it is compacting', async () => {
    summarize = untilAborted
    await send('你好')
    await vi.advanceTimersByTimeAsync(IDLE)
    expect(calls).toEqual(['answer', 'summary'])
    await send('再来')
    expect(conv()!.compact).toBeUndefined()
    expect(conv()!.messages.map((m) => m.content)).toEqual(['你好', '好', '再来', '好'])
    expect(events.some((e) => e.type === 'error')).toBe(false)
  })

  it('does not bring back a conversation deleted while it is compacting', async () => {
    summarize = untilAborted
    await send('你好')
    await vi.advanceTimersByTimeAsync(IDLE)
    discardAgent('c')
    h.disk.delete('c')
    await vi.advanceTimersByTimeAsync(1000)
    expect(conv()).toBeUndefined()
  })

  it('removes the file again when the conversation is deleted while the summary is being saved', async () => {
    await send('你好')
    let release!: () => void
    h.beforeSave = new Promise((r) => (release = r))
    await vi.advanceTimersByTimeAsync(IDLE) // 压缩完成，停在写盘
    discardAgent('c')
    h.disk.delete('c')
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toEqual(['answer', 'summary'])
    expect(conv()).toBeUndefined()
  })

  it('does not compact again on the next message just because the old usage figure was large', async () => {
    inputTokens = 990
    await send('你好')
    await vi.advanceTimersByTimeAsync(IDLE)
    expect(calls).toEqual(['answer', 'summary'])
    inputTokens = 100
    await send('再来')
    expect(calls).toEqual(['answer', 'summary', 'answer'])
  })
})
