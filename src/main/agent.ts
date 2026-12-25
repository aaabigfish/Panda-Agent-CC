import type { BrowserWindow } from 'electron'
import { randomUUID } from 'crypto'
import type { AgentEvent, Attachment, ChatMessage, Conversation, ImageBlock, Language } from '@shared/types'
import { getState as getBrowserState } from './browser'
import { geometry } from './computer'
import { callLLM, isContextOverflow, type LLMRequest } from './llm'
import { mcpStatus } from './mcp'
import { memoryPrompt } from './memory'
import { OS_NAME, SHELL_NAME } from './platform'
import { getSettings } from './settings'
import { deleteConversation, getConversation, getProject, saveConversation } from './store'
import { findTool, getTools, isMemoryTool, permissionOf } from './tools'
import { truncate } from './tools/types'
import { notifyIfHidden, refreshTray } from './tray'

type UserMessage = Extract<ChatMessage, { role: 'user' }>
const userMessage = (text: string, attachments?: Attachment[]): UserMessage => ({ role: 'user', content: text, attachments: attachments?.length ? attachments : undefined })

/**
 * 等着写进对话的用户消息。运行期间发来的带 id（界面生成）：用来撤回，写进对话时随 message 事件带回去，
 * 界面据此去掉“排队中”的提示。直接发送、没排过队的消息没有 id。
 */
interface Queued {
  message: UserMessage
  id?: string
}

interface Run {
  ac: AbortController
  /** 会话已被删除：这次运行不能再把会话文件写回去 */
  deleted: boolean
  /** 用户在运行途中插话的消息，等当前这一步结束后再交给模型 */
  interjections: Queued[]
  /** 点了停止之后才发来的消息：不是对被停掉的任务的补充，这次运行收尾完用它们接着开始下一次 */
  afterStop: Queued[]
}
const runs = new Map<string, Run>()
const pendingConfirms = new Map<string, (ok: boolean) => void>()

export const isRunning = (convId: string) => runs.has(convId)

export const runningCount = () => runs.size

/** 退出应用时调用：结束正在执行的命令，避免留下孤儿进程 */
export function stopAllAgents() {
  for (const r of runs.values()) r.ac.abort()
}

/**
 * 插话：会话正在运行时，把用户的新消息排进队列，模型在当前这一步（含它的工具调用）结束后就能看到。
 * 会话没有在运行时返回 false，调用方应改为正常发送。
 * 已点停止、还在收尾的运行（比如在等一个中断不了的工具返回）也照收，但那是新的指令：收尾完会用它开始下一次运行。
 */
export function interject(convId: string, id: string, text: string, attachments?: Attachment[]): boolean {
  const run = runs.get(convId)
  if (!run) return false
  if (run.ac.signal.aborted) run.afterStop.push({ id, message: userMessage(text, attachments) })
  else run.interjections.push({ id, message: { ...userMessage(text, attachments), interjected: true } })
  return true
}

/** 撤回一条还在排队的消息；已经交给模型（或运行已结束）时返回 false */
export function cancelInterjection(convId: string, id: string): boolean {
  const run = runs.get(convId)
  if (!run) return false
  for (const queue of [run.interjections, run.afterStop]) {
    const i = queue.findIndex((q) => q.id === id)
    if (i < 0) continue
    queue.splice(i, 1)
    return true
  }
  return false
}

export function stopAgent(convId: string) {
  runs.get(convId)?.ac.abort()
}

/** 删除会话前调用：停止它的运行，并保证之后不会再写盘 */
export function discardAgent(convId: string) {
  const run = runs.get(convId)
  if (!run) return
  run.deleted = true
  run.ac.abort()
}

export function resolveConfirm(requestId: string, ok: boolean) {
  pendingConfirms.get(requestId)?.(ok)
  pendingConfirms.delete(requestId)
}

/** 保证每个 tool call 都有对应结果（中断后历史可能不完整，API 会报错） */
function sanitize(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    out.push(m)
    if (m.role !== 'assistant' || !m.toolCalls?.length) continue
    const answered = new Set<string>()
    let j = i + 1
    for (; j < messages.length && messages[j].role === 'tool'; j++) {
      const t = messages[j] as Extract<ChatMessage, { role: 'tool' }>
      answered.add(t.toolCallId)
      out.push(t)
    }
    for (const tc of m.toolCalls) {
      if (!answered.has(tc.id)) out.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: '(已取消)', isError: true })
    }
    i = j - 1
  }
  return out
}

/** 截图很占 token：只把最近几张图片发给 LLM，更早的替换为文字占位 */
const MAX_IMAGES = 3
function keepRecentImages(messages: ChatMessage[]): ChatMessage[] {
  let kept = 0
  return messages
    .slice()
    .reverse()
    .map((m) => {
      if (m.role !== 'tool' || !m.images?.length) return m
      if (kept < MAX_IMAGES) {
        kept += m.images.length
        return m
      }
      return { ...m, images: undefined, content: `${m.content}\n(较早的截图已省略)` }
    })
    .reverse()
}

// ---------------- 上下文压缩 ----------------
// 上下文超过 settings.contextLimit 时，把较早的消息交给 LLM 总结成摘要；
// 之后只发送「摘要 + 最近的消息」。界面上仍完整显示全部历史。

/** 粗略估算 token（中文约 1 字 1 token，英文约 4 字符 1 token，取折中） */
function estimate(m: ChatMessage): number {
  let chars = m.content.length
  let media = 0
  if (m.role === 'user') for (const a of m.attachments ?? []) a.kind === 'text' ? (chars += a.data.length) : (media += a.kind === 'pdf' ? a.data.length / 400 : 1600)
  if (m.role === 'assistant') chars += JSON.stringify(m.toolCalls ?? []).length
  if (m.role === 'tool') media += (m.images?.length ?? 0) * 1600
  return Math.ceil(chars / 2) + media
}

/** 当前上下文大小：最近一次 LLM 调用的真实用量 + 之后新增消息的估算 */
function contextSize(conv: Conversation): number {
  const from = conv.compact?.upto ?? 0
  let total = 0
  for (let i = conv.messages.length - 1; i >= from; i--) {
    const m = conv.messages[i]
    if (m.role === 'assistant' && m.usage) return total + m.usage.inputTokens + m.usage.outputTokens
    total += estimate(m)
  }
  return total + (conv.compact ? estimate({ role: 'user', content: conv.compact.summary }) : 0)
}

/** 实际发给 LLM 的消息：摘要 + 未压缩部分 */
function toSend(conv: Conversation): ChatMessage[] {
  const msgs = conv.messages.slice(conv.compact?.upto ?? 0)
  if (conv.compact) {
    const head = `<earlier_conversation_summary>\n${conv.compact.summary}\n</earlier_conversation_summary>\n（以上是更早对话的摘要，原文已省略。）`
    if (msgs[0]?.role === 'user') msgs[0] = { ...msgs[0], content: `${head}\n\n${msgs[0].content}` }
    else msgs.unshift({ role: 'user', content: head })
  }
  return keepRecentImages(sanitize(msgs))
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…(省略 ${s.length - n} 字符)` : s)

function transcript(messages: ChatMessage[], maxResult: number): string {
  return messages
    .map((m) => {
      if (m.role === 'user') {
        const files = m.attachments?.map((a) => a.name).join(', ')
        return `【用户】${files ? `(附件: ${files}) ` : ''}${m.content}`
      }
      if (m.role === 'assistant') {
        const calls = (m.toolCalls ?? []).map((tc) => `[调用 ${tc.name} ${clip(JSON.stringify(tc.args), 600)}]`).join('\n')
        return `【助手】${m.content}${calls ? `\n${calls}` : ''}`
      }
      // 保留首尾：命令输出的报错通常在末尾
      return `【工具结果 ${m.name}${m.isError ? ' 失败' : ''}】${truncate(m.content, maxResult)}`
    })
    .join('\n\n')
}

const SUMMARY_PROMPT = `你负责压缩一段 AI 助手与用户的工作对话，摘要会替代原文供助手继续工作。请用中文输出，保留：
1. 用户的目标、要求和偏好（尽量保留原话）
2. 已完成的工作与关键结论
3. 涉及的文件路径、命令、配置、报错信息等具体细节
4. 尚未完成的事项和下一步计划
较长的工具结果在记录里只保留了首尾（中间标有“已截断”）。读过的文件要写明路径和看到了哪些部分，没看到的部分不要写成已知内容。
只输出摘要本身，不要寒暄。`

/** 压缩成功返回 true；没有可压缩的内容（如只有一条超长消息）返回 false */
async function compactConversation(conv: Conversation, req: Omit<LLMRequest, 'system' | 'messages' | 'tools' | 'onText'>, limit: number) {
  const from = conv.compact?.upto ?? 0
  // 从后往前保留约 30% 预算的最近消息；切点不能落在 tool 消息上（会和对应的 tool call 分开）
  let kept = 0
  let cut = conv.messages.length
  for (let i = conv.messages.length - 1; i > from; i--) {
    kept += estimate(conv.messages[i])
    if (kept > limit * 0.3) break
    if (conv.messages[i].role !== 'tool') cut = i
  }
  if (cut === conv.messages.length) {
    // 最后一段本身就很大：至少保留最后一个非 tool 消息起的内容
    for (let i = conv.messages.length - 1; i > from; i--) if (conv.messages[i].role !== 'tool') { cut = i; break }
  }
  if (cut <= from) return false
  const prev = conv.compact ? `【更早对话的摘要】\n${conv.compact.summary}\n\n` : ''
  const summarize = (maxResult: number) =>
    callLLM({
      ...req,
      maxTokens: Math.min(req.maxTokens, 8000),
      thinking: 'off',
      system: SUMMARY_PROMPT,
      messages: [
        { role: 'user', content: `<conversation>\n${clip(prev + transcript(conv.messages.slice(from, cut), maxResult), 400000)}\n</conversation>\n\n请输出摘要。` }
      ],
      tools: [],
      onText: () => {}
    })
  // 摘要请求自身超出模型窗口时（一步里输出很多，或本次压缩就是由超限触发的），收紧每条工具结果的上限再试一次
  const res = await summarize(8000).catch((e) => {
    if (!isContextOverflow(e)) throw e
    return summarize(1500)
  })
  conv.compact = { upto: cut, summary: res.content.trim() }
  return true
}

function browserContext(convId: string): string {
  const s = getBrowserState(convId)
  if (!s.tabs.length) return '(未打开任何标签页)'
  return s.tabs.map((t) => `${t.id === s.activeId ? '[当前] ' : ''}#${t.id} ${t.title} — ${t.url}`).join('\n  ')
}

function systemPrompt(convId: string, base: string, language: Language, allowedDirs: string[], hosts: string[], projectName?: string, memory?: string) {
  const project = projectName
    ? `- 当前项目: ${projectName}，项目主目录: ${allowedDirs[0] ?? '(未设置)'}（用户提到的相对路径、"项目里的文件"默认指这里；执行命令时 cwd 默认用它）\n`
    : ''
  return `${base}

# 环境
- 操作系统: ${OS_NAME}（本地命令使用 ${SHELL_NAME}）
- 当前时间: ${new Date().toLocaleString('zh-CN')}
${project}- 允许访问的本地目录: ${allowedDirs.join(', ') || '(无)'}
- 可用 SSH 主机: ${hosts.join(', ') || '(无)'}
- 内置浏览器标签页（本会话专属；用户说"我打开的页面/这个网页"时指的就是这里，用 browser_read / browser_screenshot 查看）:
  ${browserContext(convId)}
- 本机桌面（computer_* 工具，主显示器）: 截图坐标系 ${screenSize()}。用于操作内置浏览器之外的桌面程序；网页任务优先用 browser_* 工具。先 computer_screenshot 看清界面再操作，坐标取截图上目标元素的中心；操作后核对返回的截图确认结果。
- MCP 服务器: ${mcpContext()}

# 交互
- 需要用户在几个方案里选择、确认偏好或澄清需求时，调用 ask_user 工具给出可点击的选项（支持多选），不要在正文里列出 A/B/C 让用户手动输入。
${memory ? `\n${memory}\n` : ''}
${LANGUAGE_RULE[language]}`
}

const LANGUAGE_RULE: Record<Language, string> = {
  zh: '# 语言\n始终使用简体中文回复和思考，无论用户消息、文件或工具输出使用什么语言（代码、命令、专有名词保持原样）。此规则优先于上文任何语言要求。',
  en: '# Language\nAlways think and respond in English, regardless of the language used in user messages, files, or tool outputs (keep code, commands, and proper nouns as-is). This rule overrides any other language instruction above.'
}

function screenSize() {
  const g = geometry()
  return `${g.width}x${g.height}（实际分辨率 ${g.physW}x${g.physH}）`
}

function mcpContext() {
  const list = mcpStatus().filter((s) => s.state === 'connected')
  return list.length ? list.map((s) => `${s.name}（工具前缀 mcp__${s.name.replace(/[^a-zA-Z0-9_-]/g, '_')}__，${s.tools.length} 个工具）`).join('；') : '(无)'
}

export async function runAgent(win: BrowserWindow, convId: string, projectId: string | undefined, userText: string, attachments?: Attachment[]) {
  // 运行被停掉之后用户又发了消息的话，收尾完接着处理它们，直到没有后续。
  // 上一次运行整个结束（它占的内存可以释放）之后才开始下一次；中间只隔着微任务，别的请求插不进来
  let pending: Queued[] = [{ message: userMessage(userText, attachments) }]
  while (pending.length) pending = await startRun(win, convId, projectId, pending)
}

/**
 * 一次运行。first：这次要处理的用户消息，通常一条；接着被停掉的运行继续时，是停止之后发来的那几条。
 * 返回这次运行结束后还要接着处理的消息（见 Run.afterStop）。
 */
async function startRun(win: BrowserWindow, convId: string, projectId: string | undefined, first: Queued[]): Promise<Queued[]> {
  if (runs.has(convId)) throw new Error('该会话正在运行中')
  const run: Run = { ac: new AbortController(), deleted: false, interjections: [], afterStop: [] }
  const ac = run.ac
  runs.set(convId, run)
  refreshTray()
  const emit = (e: AgentEvent) => !win.isDestroyed() && win.webContents.send('agent:event', convId, e)

  const now = Date.now()
  const conv: Conversation = (await getConversation(convId)) ?? {
    id: convId,
    projectId,
    title: (first[0].message.content || first[0].message.attachments?.[0]?.name || '新会话').slice(0, 40).replace(/\s+/g, ' '),
    createdAt: now,
    updatedAt: now,
    messages: []
  }
  const globalSettings = await getSettings()
  const project = conv.projectId ? await getProject(conv.projectId) : undefined
  // 项目会话只能访问项目目录；旧会话（无项目）沿用全局工作目录
  const settings = project ? { ...globalSettings, allowedDirs: project.dirs } : globalSettings
  const save = async () => {
    if (run.deleted) return
    // 运行期间用户可能重命名/置顶/归档，以磁盘上的为准，避免被覆盖
    const disk = await getConversation(convId)
    if (disk) {
      conv.title = disk.title
      conv.pinned = disk.pinned
      conv.archived = disk.archived
    }
    await saveConversation(conv)
    // 删除可能正好发生在这次写盘的途中，这时文件会被写回来，补删一次
    if (run.deleted) await deleteConversation(convId)
  }
  /** queuedId：这条消息排过队时，它在队列里的 id（见 Queued） */
  const push = async (m: ChatMessage, queuedId?: string) => {
    m.ts = Date.now()
    conv.messages.push(m)
    conv.updatedAt = Date.now()
    emit({ type: 'message', message: m, queuedId })
    await save()
  }
  const pushQueued = (q: Queued) => push(q.message, q.id)

  /** 把排队的插话写进对话。只能在一步结束后调用：用户消息不能夹在工具调用和它的结果之间 */
  const takeInterjections = async () => {
    // 逐条取：写盘期间新到的插话也能在这一轮带上
    while (run.interjections.length) await pushQueued(run.interjections.shift()!)
  }

  /**
   * 运行正常结束或被停止时调用，返回接下来要处理的消息（见 Run.afterStop）。
   * 有后续消息就不发 done：界面保持“运行中”，由下一次运行接手。
   */
  const end = (): Queued[] => {
    const next = run.deleted ? [] : run.afterStop
    if (!next.length) emit({ type: 'done' })
    return next
  }

  let partial = ''
  try {
    for (const q of first) await pushQueued(q)
    const provider = settings.providers.find((p) => p.id === settings.activeProviderId)
    if (!provider) throw new Error('未选择 LLM Provider，请在设置中配置')
    // 只有项目会话有记忆；关闭自动记忆后既不注入索引，也不提供 memory_* 工具
    const useMemory = !!project && settings.autoMemory
    const memory = useMemory ? await memoryPrompt(project.id) : undefined
    const system = systemPrompt(convId, settings.systemPrompt, settings.language ?? 'zh', settings.allowedDirs, settings.sshHosts.map((h) => h.name), project?.name, memory)
    const activeTools = getTools().filter((t) => permissionOf(t.name, settings) !== 'deny' && (useMemory || !isMemoryTool(t.name)))
    const base = {
      provider,
      model: settings.activeModel,
      maxTokens: settings.maxTokens,
      thinking: settings.thinkingEffort,
      signal: ac.signal,
      onRetry: (attempt: number, max: number, err: string) => {
        partial = ''
        emit({ type: 'status', text: `请求失败，正在重试（${attempt}/${max}）：${err.slice(0, 120)}`, resetStream: true })
      }
    }
    const compact = async () => {
      emit({ type: 'status', text: '上下文较长，正在压缩较早的对话…' })
      const ok = await compactConversation(conv, base, settings.contextLimit || 100000)
      if (ok) {
        await save()
        emit({ type: 'compacted', compact: conv.compact! })
      }
      return ok
    }

    const maxSteps = settings.maxSteps > 0 ? settings.maxSteps : Infinity
    for (let step = 0; step < maxSteps; step++) {
      partial = ''
      // 已点停止：不再往下走，省得白做一次压缩和请求（没处理的插话在下面的收尾里写进对话）
      if (ac.signal.aborted) throw new Error('aborted')
      await takeInterjections()
      if (settings.contextLimit > 0 && contextSize(conv) > settings.contextLimit) await compact()
      let thinkStart = 0
      let thinkEnd = 0
      const call = () =>
        callLLM({
          ...base,
          system,
          messages: toSend(conv),
          tools: activeTools,
          onText: (d) => {
            partial += d
            emit({ type: 'text', delta: d })
          },
          onThinking: (d) => {
            if (!thinkStart) thinkStart = Date.now()
            thinkEnd = Date.now()
            emit({ type: 'thinking', delta: d })
          }
        })
      let res
      try {
        res = await call()
      } catch (e) {
        // 超出模型上下文窗口：强制压缩一次再试
        if (!isContextOverflow(e) || !(await compact())) throw e
        partial = ''
        res = await call()
      }
      partial = ''
      await push({
        role: 'assistant',
        content: res.content,
        thinking: res.thinking,
        thinkingMs: thinkStart ? thinkEnd - thinkStart : undefined,
        toolCalls: res.toolCalls.length ? res.toolCalls : undefined,
        usage: res.usage
      })
      // 模型说完了就结束；但用户在它说话时插了话的话，接着回应
      if (!res.toolCalls.length && !run.interjections.length) break

      for (const [i, tc] of res.toolCalls.entries()) {
        if (ac.signal.aborted) throw new Error('aborted')
        const tool = findTool(tc.name)
        let content: string
        let images: ImageBlock[] | undefined
        let isError = false
        try {
          // 输出被截断时最后一个调用的参数不完整（Anthropic SDK 会把半截 JSON 容错解析成缺字段、数字变短的对象），不能执行
          if (res.truncated && i === res.toolCalls.length - 1)
            throw new Error('输出达到 max_tokens 上限被截断，这个工具调用的参数不完整，没有执行。请拆成更小的步骤重试（例如分多次写入）')
          if (!tool) throw new Error(`未知工具: ${tc.name}`)
          // 运行中用户可能点了"始终允许/全部允许"，读最新设置
          const latest = await getSettings()
          const mode = permissionOf(tc.name, latest)
          if (mode === 'deny') throw new Error('该工具已被用户禁用')
          if (mode === 'ask' && !latest.autoApprove) {
            const requestId = randomUUID()
            const ok = await new Promise<boolean>((resolve) => {
              pendingConfirms.set(requestId, resolve)
              ac.signal.addEventListener('abort', () => resolve(false), { once: true })
              win.webContents.send('agent:confirm', convId, { requestId, tool: tc.name, args: tc.args })
              notifyIfHidden('等待你的确认', `「${conv.title}」要执行 ${tc.name}`)
            })
            pendingConfirms.delete(requestId)
            if (!ok) throw new Error('用户拒绝执行该操作')
          }
          // 状态行说明正在做什么（content 是整段文件内容，不放进去）
          const { content: _, ...shown } = tc.args ?? {}
          // 命令类工具只显示命令本身；其他参数显示 JSON，路径里转义的双反斜杠还原成单个
          const detail = typeof shown.command === 'string' ? shown.command : JSON.stringify(shown).replaceAll('\\\\', '\\')
          emit({ type: 'status', text: `正在执行 ${tc.name} ${detail.slice(0, 120)}` })
          const out = await tool.run(tc.args, { settings, signal: ac.signal, convId, projectId: useMemory ? project.id : undefined })
          if (typeof out === 'string') content = out
          else ({ content, images } = out)
        } catch (e) {
          isError = true
          content = `错误: ${(e as Error).message}`
        }
        await push({ role: 'tool', toolCallId: tc.id, name: tc.name, content, isError, images })
        emit({ type: 'status', text: '' })
      }
      if (step === maxSteps - 1)
        emit({ type: 'error', error: `已达到最大步数 ${maxSteps}，已暂停。发送"继续"可接着执行，或在设置里调大/设为 0 不限` })
    }
    // 达到最大步数时还没处理的插话：留在对话里，下次继续时模型能看到
    await takeInterjections()
    const next = end()
    if (!next.length) notifyIfHidden('任务已结束', conv.title)
    return next
  } catch (e) {
    if (ac.signal.aborted && partial) await push({ role: 'assistant', content: partial + '\n\n*[已中断]*' })
    // 没来得及处理的插话留在对话里，不丢
    await takeInterjections().catch(() => {})
    if (ac.signal.aborted) return end()
    emit({ type: 'error', error: (e as Error).message })
    notifyIfHidden('任务出错', `「${conv.title}」${(e as Error).message}`)
    return []
  } finally {
    runs.delete(convId)
    refreshTray()
  }
}
