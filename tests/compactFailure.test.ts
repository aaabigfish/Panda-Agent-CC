import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, Conversation } from '../src/shared/types'

// agent.ts 的依赖全部换成假的：会话存在内存里，模型的行为由每个用例编排
const h = vi.hoisted(() => ({
  disk: new Map<string, unknown>(),
  settings: {} as Record<string, unknown>,
  llm: (_req: { system: string }): Promise<unknown> => Promise.reject(new Error('no llm script'))
}))
vi.mock('../src/main/store', () => ({
  getConversation: async (id: string) => (h.disk.has(id) ? structuredClone(h.disk.get(id)) : null),
  saveConversation: async (c: { id: string }) => void h.disk.set(c.id, structuredClone(c)),
  deleteConversation: async (id: string) => void h.disk.delete(id),
  getProject: async () => undefined
}))
vi.mock('../src/main/settings', () => ({ getSettings: async () => h.settings }))
vi.mock('../src/main/llm', () => ({ callLLM: (req: { system: string }) => h.llm(req), isContextOverflow: (e: { overflow?: boolean }) => !!e.overflow }))
vi.mock('../src/main/tools', () => ({ getTools: () => [], findTool: () => undefined, isMemoryTool: () => false, permissionOf: () => 'auto' }))
vi.mock('../src/main/tray', () => ({ notifyIfHidden: () => {}, refreshTray: () => {} }))
vi.mock('../src/main/browser', () => ({ getState: () => ({ tabs: [], activeId: null }) }))
vi.mock('../src/main/computer', () => ({ geometry: () => ({ width: 1, height: 1, physW: 1, physH: 1 }) }))
vi.mock('../src/main/mcp', () => ({ mcpStatus: () => [] }))
vi.mock('../src/main/memory', () => ({ memoryPrompt: async () => '' }))
vi.mock('../src/main/platform', () => ({ OS_NAME: 'test', SHELL_NAME: 'sh' }))

const { runAgent } = await import('../src/main/agent')

let events: AgentEvent[]
let calls: ('answer' | 'summary')[]
let answer: () => Promise<unknown>
const win = { isDestroyed: () => false, webContents: { send: (_c: string, _id: string, e: AgentEvent) => events.push(e) } } as never
const send = (text: string) => runAgent(win, 'c', undefined, text)
const messages = () => (h.disk.get('c') as Conversation).messages.map((m) => m.content)
const errors = () => events.flatMap((e) => (e.type === 'error' ? [e.error] : []))
const reply = async () => ({ content: '好', toolCalls: [], usage: { inputTokens: 900, outputTokens: 1 } })

beforeEach(() => {
  h.disk.clear()
  events = []
  calls = []
  answer = reply
  h.settings = {
    providers: [{ id: 'p', name: 'P', type: 'openai', apiKey: 'k', models: ['m'] }],
    activeProviderId: 'p',
    activeModel: 'm',
    systemPrompt: '',
    maxTokens: 1000,
    contextLimit: 500,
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
    return summary ? Promise.reject(Object.assign(new Error('503 overloaded'), { status: 503 })) : answer()
  }
})

describe('a failing summary request', () => {
  it('does not fail the task: the step is sent uncompacted', async () => {
    await send('第一条') // 回复报告用量 900，超过阈值 500
    await send('第二条') // 这一步先尝试压缩，摘要请求失败
    expect(calls).toEqual(['answer', 'summary', 'answer'])
    expect(messages()).toEqual(['第一条', '好', '第二条', '好'])
    expect(errors()).toEqual([])
    expect(events.some((e) => e.type === 'status' && e.text.includes('压缩对话失败'))).toBe(true)
  })

  it('is not retried on every step of the same run', async () => {
    await send('第一条')
    // 第二次运行有三步（两次工具调用后才回答），每一步上下文都超过阈值
    let step = 0
    answer = async () => (++step < 3 ? { content: '', toolCalls: [{ id: `t${step}`, name: 'nope', args: { step } }], usage: { inputTokens: 900, outputTokens: 1 } } : reply())
    await send('第二条')
    expect(calls).toEqual(['answer', 'summary', 'answer', 'answer', 'answer'])
    expect(errors()).toEqual([])
  })

  it('still ends with the overflow error when the request itself is too long', async () => {
    await send('第一条')
    answer = () => Promise.reject(Object.assign(new Error('prompt is too long'), { status: 400, overflow: true }))
    await send('第二条')
    expect(errors()).toEqual(['prompt is too long'])
  })
})
