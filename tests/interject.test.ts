import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent, ChatMessage } from '../src/shared/types'

// agent.ts 的依赖全部换成假的：会话存在内存里，模型和工具的行为由每个用例编排
const h = vi.hoisted(() => ({
  disk: new Map<string, unknown>(),
  llm: (_req: { messages: unknown[] }): Promise<unknown> => Promise.reject(new Error('no llm script')),
  tool: (): Promise<string> => Promise.resolve('')
}))
vi.mock('../src/main/store', () => ({
  getConversation: async (id: string) => (h.disk.has(id) ? structuredClone(h.disk.get(id)) : null),
  saveConversation: async (c: { id: string }) => void h.disk.set(c.id, structuredClone(c)),
  deleteConversation: async (id: string) => void h.disk.delete(id),
  getProject: async () => undefined
}))
vi.mock('../src/main/settings', () => ({
  getSettings: async () => ({
    providers: [{ id: 'p', name: 'P', type: 'openai', apiKey: 'k', models: ['m'] }],
    activeProviderId: 'p',
    activeModel: 'm',
    systemPrompt: '',
    maxTokens: 1000,
    contextLimit: 0,
    maxSteps: 0,
    thinkingEffort: 'off',
    allowedDirs: [],
    sshHosts: [],
    toolPermissions: {},
    autoApprove: true,
    autoMemory: false,
    language: 'zh'
  })
}))
vi.mock('../src/main/llm', () => ({ callLLM: (req: { messages: unknown[] }) => h.llm(req), isContextOverflow: () => false }))
const slow = { name: 'slow', description: '', schema: {}, run: () => h.tool() }
vi.mock('../src/main/tools', () => ({
  getTools: () => [slow],
  findTool: (name: string) => (name === slow.name ? slow : undefined),
  isMemoryTool: () => false,
  permissionOf: () => 'auto'
}))
vi.mock('../src/main/tray', () => ({ notifyIfHidden: () => {}, refreshTray: () => {} }))
vi.mock('../src/main/browser', () => ({ getState: () => ({ tabs: [], activeId: null }) }))
vi.mock('../src/main/computer', () => ({ geometry: () => ({ width: 1, height: 1, physW: 1, physH: 1 }) }))
vi.mock('../src/main/mcp', () => ({ mcpStatus: () => [] }))
vi.mock('../src/main/memory', () => ({ memoryPrompt: async () => '' }))
vi.mock('../src/main/platform', () => ({ OS_NAME: 'test', SHELL_NAME: 'sh' }))

const { cancelInterjection, interject, runAgent, stopAgent } = await import('../src/main/agent')

function deferred<T = void>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
const usage = { inputTokens: 1, outputTokens: 1 }
const say = (content: string) => ({ content, toolCalls: [], usage })
const callSlow = () => ({ content: '', toolCalls: [{ id: 't1', name: 'slow', args: {} }], usage })
/** 一条消息的简写：角色:内容，插话加 * */
const brief = (m: ChatMessage) => `${m.role}${m.role === 'user' && m.interjected ? '*' : ''}:${m.content}`

let events: AgentEvent[]
/** 每次模型调用收到的消息 */
let requests: string[][]
let replies: (() => unknown)[]
const win = { isDestroyed: () => false, webContents: { send: (_channel: string, _convId: string, e: AgentEvent) => events.push(e) } } as never
const conversation = () => (h.disk.get('c') as { messages: ChatMessage[] }).messages.map(brief)
const count = (type: AgentEvent['type']) => events.filter((e) => e.type === type).length
/** 写进对话时带着排队 id 的消息：界面靠它去掉“排队中”的提示 */
const dequeued = () => events.flatMap((e) => (e.type === 'message' && e.queuedId ? [`${e.queuedId}:${e.message.content}`] : []))

/** 一个不理会中止信号的工具：开始后一直等到 release，点了停止运行也得等它返回才能收尾 */
function stuckTool() {
  const started = deferred()
  const release = deferred()
  h.tool = async () => {
    started.resolve()
    await release.promise
    return 'tool done'
  }
  return { started, release }
}

beforeEach(() => {
  h.disk.clear()
  events = []
  requests = []
  replies = []
  h.llm = async (req) => {
    requests.push((req.messages as ChatMessage[]).map(brief))
    return replies.shift()!()
  }
  h.tool = async () => 'tool done'
})

describe('interjections', () => {
  it('reach the model after the tool results of the step that was running', async () => {
    const { started, release } = stuckTool()
    replies = [callSlow, () => say('好的，改了')]
    const run = runAgent(win, 'c', undefined, '开始')
    await started.promise
    expect(interject('c', 'i1', '改成 B 方案')).toBe(true)
    release.resolve()
    await run
    expect(requests[1]).toEqual(['user:开始', 'assistant:', 'tool:tool done', 'user*:改成 B 方案'])
    expect(conversation()).toEqual([...requests[1], 'assistant:好的，改了'])
    expect(dequeued()).toEqual(['i1:改成 B 方案'])
    expect(count('done')).toBe(1)
  })

  it('are answered even when they arrive while the model is giving its final answer', async () => {
    const answering = deferred()
    const release = deferred()
    replies = [
      async () => {
        answering.resolve()
        await release.promise
        return say('做完了')
      },
      () => say('补充也处理了')
    ]
    const run = runAgent(win, 'c', undefined, '开始')
    await answering.promise
    interject('c', 'i1', '再加一条')
    release.resolve()
    await run
    expect(requests[1]).toEqual(['user:开始', 'assistant:做完了', 'user*:再加一条'])
    expect(count('done')).toBe(1)
  })

  it('can be withdrawn until the model has them', async () => {
    const { started, release } = stuckTool()
    replies = [callSlow, () => say('ok')]
    const run = runAgent(win, 'c', undefined, '开始')
    await started.promise
    interject('c', 'i1', '要撤回的')
    interject('c', 'i2', '保留的')
    expect(cancelInterjection('c', 'i1')).toBe(true)
    expect(cancelInterjection('c', 'i1')).toBe(false)
    release.resolve()
    await run
    expect(requests[1]).toEqual(['user:开始', 'assistant:', 'tool:tool done', 'user*:保留的'])
    expect(cancelInterjection('c', 'i2')).toBe(false)
  })

  it('are refused when the conversation is not running, so the caller sends normally', () => {
    expect(interject('c', 'i1', 'hello')).toBe(false)
  })
})

describe('stopping', () => {
  it('keeps interjections queued before Stop in the conversation, unanswered', async () => {
    const { started, release } = stuckTool()
    replies = [callSlow]
    const run = runAgent(win, 'c', undefined, '开始')
    await started.promise
    interject('c', 'i1', '停之前说的')
    stopAgent('c')
    release.resolve()
    await run
    expect(requests).toHaveLength(1)
    expect(conversation()).toEqual(['user:开始', 'assistant:', 'tool:tool done', 'user*:停之前说的'])
    expect(count('done')).toBe(1)
    expect(count('error')).toBe(0)
  })

  it('starts a new run with messages sent after Stop, once the stopped run has wound down', async () => {
    const { started, release } = stuckTool()
    replies = [callSlow, () => say('按新指令做了')]
    const run = runAgent(win, 'c', undefined, '开始')
    await started.promise
    stopAgent('c')
    expect(interject('c', 'i1', '别删了，改成备份')).toBe(true)
    // 被停掉的运行还没收尾：不会有第二次模型调用，也还没有 done
    expect(requests).toHaveLength(1)
    release.resolve()
    await run
    // 这是一条新的指令，不标成插话
    expect(requests[1]).toEqual(['user:开始', 'assistant:', 'tool:tool done', 'user:别删了，改成备份'])
    expect(conversation()).toEqual([...requests[1], 'assistant:按新指令做了'])
    expect(dequeued()).toEqual(['i1:别删了，改成备份'])
    // 两次运行之间没有 done：界面一直是运行中
    expect(count('done')).toBe(1)
    expect(events.at(-1)).toEqual({ type: 'done' })
    expect(count('error')).toBe(0)
  })

  it('does not start a new run when the message sent after Stop is withdrawn', async () => {
    const { started, release } = stuckTool()
    replies = [callSlow]
    const run = runAgent(win, 'c', undefined, '开始')
    await started.promise
    stopAgent('c')
    interject('c', 'i1', '算了')
    expect(cancelInterjection('c', 'i1')).toBe(true)
    release.resolve()
    await run
    expect(requests).toHaveLength(1)
    expect(count('done')).toBe(1)
  })
})
