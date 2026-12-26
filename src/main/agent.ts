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
import type { Settings } from '@shared/types'
import { deleteConversation, getConversation, getProject, saveConversation } from './store'
import { findTool, getTools, isMemoryTool, permissionOf } from './tools'
import { truncate } from './tools/types'
import { notifyIfHidden, refreshTray } from './tray'

interface Run {
  ac: AbortController
  /** 会话已被删除：这次运行不能再把会话文件写回去 */
  deleted: boolean
}
const runs = new Map<string, Run>()
const pendingConfirms = new Map<string, (ok: boolean) => void>()

export const isRunning = (convId: string) => runs.has(convId)

export const runningCount = () => runs.size

/** 退出应用时调用：结束正在执行的命令，避免留下孤儿进程 */
export function stopAllAgents() {
  for (const r of runs.values()) r.ac.abort()
  for (const id of idleJobs.keys()) void cancelIdleCompact(id)
}

export function stopAgent(convId: string) {
  runs.get(convId)?.ac.abort()
}

/** 删除会话前调用：停止它的运行，并保证之后不会再写盘 */
export function discardAgent(convId: string) {
  void cancelIdleCompact(convId, true)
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
    // 压缩时已经在的消息，它记下的用量说的是压缩前的大小，不能再用
    if (m.role === 'assistant' && m.usage && i >= (conv.compact?.usageFrom ?? 0)) return total + m.usage.inputTokens + m.usage.outputTokens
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

// ---------------- 空闲压缩 ----------------
// 一次运行结束后会话闲置满 IDLE_MS、且上下文已接近压缩阈值（超过 IDLE_RATIO）时，在后台先压缩好。
// 闲置这么久之后服务端的 prompt 缓存已经过期，下一条消息本来就要按原价重发整段历史；
// 提前压缩，下一条消息发得更小，也不用等到撞上阈值时在任务中途停下来压缩。

const IDLE_MS = 30 * 60_000
// 压缩是有损的，所以只提前压缩本来很快就要压缩的会话，不把可用的上下文缩小太多
const IDLE_RATIO = 0.8

const nearLimit = (conv: Conversation, settings: Settings) =>
  settings.idleCompact && settings.contextLimit > 0 && contextSize(conv) > settings.contextLimit * IDLE_RATIO

interface IdleJob {
  /** 中止它：还在等的不再开始，已经开始的停掉 */
  ac: AbortController
  /** 等待和压缩（含写盘）全部结束的时刻 */
  done: Promise<void>
  /** 会话已被删除：不能再把会话文件写回去 */
  deleted?: boolean
}
const idleJobs = new Map<string, IdleJob>()

function scheduleIdleCompact(win: BrowserWindow, convId: string) {
  const ac = new AbortController()
  const idle = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, IDLE_MS)
    ac.signal.addEventListener('abort', () => (clearTimeout(timer), reject(new Error('aborted'))), { once: true })
  })
  const job: IdleJob = {
    ac,
    done: idle
      .then(() => idleCompact(win, convId, job))
      .catch(() => {}) // 被取消，或后台压缩失败：不打扰用户，下次运行撞上阈值时照常压缩
      .finally(() => {
        if (idleJobs.get(convId) === job) idleJobs.delete(convId)
      })
  }
  idleJobs.set(convId, job)
}

/** 取消空闲压缩，并等它收尾（已经在写盘的话要等写完，之后才能安全地读写这个会话） */
async function cancelIdleCompact(convId: string, deleted = false) {
  const job = idleJobs.get(convId)
  if (!job) return
  idleJobs.delete(convId)
  job.deleted = deleted
  job.ac.abort()
  await job.done
}

async function idleCompact(win: BrowserWindow, convId: string, job: IdleJob) {
  // 等的这段时间里设置可能改了，重新判断一次
  const settings = await getSettings()
  const conv = await getConversation(convId)
  if (!conv || !nearLimit(conv, settings)) return
  const provider = settings.providers.find((p) => p.id === settings.activeProviderId)
  if (!provider) return
  const req = { provider, model: settings.activeModel, maxTokens: settings.maxTokens, thinking: settings.thinkingEffort, signal: job.ac.signal }
  if (!(await compactConversation(conv, req, settings.contextLimit)) || job.ac.signal.aborted) return
  // 压缩期间用户可能重命名 / 置顶 / 归档了会话：只把摘要写进磁盘上的那份
  const disk = await getConversation(convId)
  if (!disk) return
  await saveConversation({ ...disk, compact: conv.compact })
  // 删除可能正好发生在这次写盘的途中，这时文件会被写回来，补删一次
  if (job.deleted) await deleteConversation(convId)
  else if (!win.isDestroyed()) win.webContents.send('agent:event', convId, { type: 'compacted', compact: conv.compact! } satisfies AgentEvent)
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
  conv.compact = { upto: cut, summary: res.content.trim(), usageFrom: conv.messages.length }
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

export async function runAgent(
  win: BrowserWindow,
  convId: string,
  projectId: string | undefined,
  userText: string,
  attachments?: Attachment[]
) {
  if (runs.has(convId)) throw new Error('该会话正在运行中')
  const run: Run = { ac: new AbortController(), deleted: false }
  const ac = run.ac
  runs.set(convId, run)
  refreshTray()
  // 后台的空闲压缩正在改这个会话的话，等它停下再读
  await cancelIdleCompact(convId)
  const emit = (e: AgentEvent) => !win.isDestroyed() && win.webContents.send('agent:event', convId, e)

  const now = Date.now()
  const conv: Conversation = (await getConversation(convId)) ?? {
    id: convId,
    projectId,
    title: (userText || attachments?.[0]?.name || '新会话').slice(0, 40).replace(/\s+/g, ' '),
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
  const push = async (m: ChatMessage) => {
    m.ts = Date.now()
    conv.messages.push(m)
    conv.updatedAt = Date.now()
    emit({ type: 'message', message: m })
    await save()
  }

  let partial = ''
  try {
    await push({ role: 'user', content: userText, attachments: attachments?.length ? attachments : undefined })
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
      if (!res.toolCalls.length) break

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
    emit({ type: 'done' })
    notifyIfHidden('任务已结束', conv.title)
  } catch (e) {
    if (ac.signal.aborted) {
      if (partial) await push({ role: 'assistant', content: partial + '\n\n*[已中断]*' })
      emit({ type: 'done' })
    } else {
      emit({ type: 'error', error: (e as Error).message })
      notifyIfHidden('任务出错', `「${conv.title}」${(e as Error).message}`)
    }
  } finally {
    runs.delete(convId)
    refreshTray()
    if (!run.deleted && nearLimit(conv, settings)) scheduleIdleCompact(win, convId)
  }
}
