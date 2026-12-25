import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import type { AskRequest, Attachment, BgTask, ChatMessage, Project, Settings, ThinkingEffort } from '@shared/types'
import AskCard from './AskCard'
import logo from './assets/logo.svg'
import { fmtSize, readAttachment } from './attachments'
import { PlusIcon } from './icons'

const EFFORTS: { value: ThinkingEffort; label: string }[] = [
  { value: 'off', label: '不思考' },
  { value: 'low', label: '思考：低' },
  { value: 'medium', label: '思考：中' },
  { value: 'high', label: '思考：高' }
]

export interface QueuedInterjection {
  id: string
  /** 显示用：消息文字，或附件名 */
  label: string
}

interface Props {
  settings: Settings
  project?: Project
  onEditProject: () => void
  onOpenMemory: () => void
  onSettingsChange: (s: Settings) => void
  messages: ChatMessage[]
  streaming: string
  /** 正在流式输出的思考过程 */
  thinking: string
  /** 重试 / 压缩等进度提示 */
  status: string
  /** messages[0, compactUpto) 已被压缩为摘要 */
  compactUpto: number
  running: boolean
  error: string
  /** 运行中调用就是插话 */
  onSend: (text: string, attachments: Attachment[]) => void
  /** 已插话、等当前这一步结束后才交给模型的消息 */
  queued: QueuedInterjection[]
  onCancelQueued: (id: string) => void
  onStop: () => void
  browserOpen: boolean
  onToggleBrowser: () => void
  tasksOpen: boolean
  /** 当前会话的后台任务 */
  tasks: BgTask[]
  onToggleTasks: () => void
  /** 模型通过 ask_user 提出、等待回答的问题 */
  ask?: AskRequest
}

function ChromeIcon() {
  return (
    <svg viewBox="0 0 48 48" className="w-[18px] h-[18px]">
      <path fill="#db4437" d="M24 24L6.68 14A20 20 0 0 1 41.32 14Z" />
      <path fill="#f4b400" d="M24 24L41.32 14A20 20 0 0 1 24 44Z" />
      <path fill="#0f9d58" d="M24 24L24 44A20 20 0 0 1 6.68 14Z" />
      <circle cx="24" cy="24" r="9" fill="#fff" />
      <circle cx="24" cy="24" r="7" fill="#4285f4" />
    </svg>
  )
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}>
        {text}
      </ReactMarkdown>
    </div>
  )
}

interface TaskInfo {
  input: number
  output: number
  cacheRead: number
  calls: number
  startTs?: number
  endTs?: number
  /** 本次任务所有回复文本，用于复制 */
  texts: string[]
}

/** 一次任务 = 一条用户消息及其后到下一条用户消息之前的所有消息；key 为任务最后一条消息的下标 */
function taskInfos(messages: ChatMessage[]): Map<number, TaskInfo> {
  const out = new Map<number, TaskInfo>()
  let cur: TaskInfo | null = null
  messages.forEach((m, i) => {
    if (m.role === 'user') {
      cur = { input: 0, output: 0, cacheRead: 0, calls: 0, startTs: m.ts, texts: [] }
      return
    }
    if (!cur) return
    cur.endTs = m.ts
    if (m.role === 'assistant') {
      if (m.content.trim()) cur.texts.push(m.content.trim())
      if (m.usage) {
        cur.input += m.usage.inputTokens
        cur.output += m.usage.outputTokens
        cur.cacheRead += m.usage.cacheReadTokens ?? 0
        cur.calls++
      }
    }
    const next = messages[i + 1]
    if (!next || next.role === 'user') out.set(i, cur)
  })
  return out
}

const fmt = (n: number) => n.toLocaleString('en-US')

function fmtTime(ts: number) {
  const d = new Date(ts)
  const now = new Date()
  const hm = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return hm
  const md = `${d.getMonth() + 1}月${d.getDate()}日`
  return d.getFullYear() === now.getFullYear() ? `${md} ${hm}` : `${d.getFullYear()}年${md} ${hm}`
}

function fmtDuration(ms: number) {
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${Math.round(s % 60)}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      className="w-6 h-6 rounded-md flex items-center justify-center text-mute hover:text-fg hover:bg-hover transition-colors"
      title={done ? '已复制' : '复制'}
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1500)
      }}
    >
      {done ? (
        <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 text-success" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 12l5 5L20 7" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path d="M5 15V5a2 2 0 0 1 2-2h10" />
        </svg>
      )}
    </button>
  )
}

/** 鼠标悬停到所在 group 上才显示 */
const hoverShow = 'opacity-0 group-hover:opacity-100 transition-opacity'

function greeting() {
  const h = new Date().getHours()
  if (h < 6) return '夜深了，还在忙？'
  if (h < 12) return '早上好'
  if (h < 14) return '中午好'
  if (h < 18) return '下午好'
  return '晚上好'
}

function TaskFooter({ t }: { t: TaskInfo }) {
  const text = t.texts.join('\n\n')
  const dur = t.startTs && t.endTs ? t.endTs - t.startTs : 0
  if (!t.calls && !text && !dur) return null
  return (
    <div className="mt-1.5 h-6 flex items-center gap-2.5 text-xs text-mute font-mono">
      {t.calls > 0 && (
        <span>
          ↑ {fmt(t.input)}
          {t.cacheRead > 0 && ` (缓存 ${fmt(t.cacheRead)})`} · ↓ {fmt(t.output)} · 共 {fmt(t.input + t.output)} tokens
          {t.calls > 1 && ` · ${t.calls} 次调用`}
        </span>
      )}
      {(text || dur > 0) && (
        <span className={`flex items-center gap-1.5 ${hoverShow}`}>
          {dur > 0 && <span title="本次任务耗时">耗时 {fmtDuration(dur)}</span>}
          {text && <CopyButton text={text} />}
        </span>
      )}
    </div>
  )
}

function AttachmentChip({ a, onRemove }: { a: Attachment; onRemove?: () => void }) {
  if (a.kind === 'image')
    return (
      <div className="relative group" title={`${a.name} · ${fmtSize(a.size)}`}>
        <img src={`data:${a.mediaType};base64,${a.data}`} className="h-16 max-w-40 object-cover rounded-lg border border-line" />
        {onRemove && (
          <button
            className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-panel border border-line text-xs leading-none text-mute hover:text-fg"
            onClick={onRemove}
          >
            ✕
          </button>
        )}
      </div>
    )
  return (
    <div className="flex items-center gap-2 h-10 px-3 rounded-lg border border-line bg-panel text-xs max-w-56" title={a.name}>
      <span className="font-mono text-accent">{a.kind === 'pdf' ? 'PDF' : a.name.split('.').pop()?.toUpperCase().slice(0, 4) || 'TXT'}</span>
      <span className="truncate flex-1">{a.name}</span>
      <span className="text-mute shrink-0">{fmtSize(a.size)}</span>
      {onRemove && (
        <button className="text-mute hover:text-fg" onClick={onRemove}>
          ✕
        </button>
      )}
    </div>
  )
}

/** active 期间每秒刷新，返回已持续的秒数 */
function useElapsed(active: boolean) {
  const start = useRef(0)
  const [now, setNow] = useState(Date.now)
  if (!active) start.current = 0
  else if (!start.current) start.current = Date.now()
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  return active ? Math.max(0, Math.floor((now - start.current) / 1000)) : 0
}

function fmtDur(s: number) {
  s = Math.round(s)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}

function ThinkingCard({ text, live, ms }: { text: string; live?: boolean; ms?: number }) {
  const [open, setOpen] = useState(false)
  const elapsed = useElapsed(!!live)
  if (!text) return null
  const label = live ? `思考中… ${fmtDur(elapsed)}` : ms != null ? `思考了 ${fmtDur(Math.max(1, ms / 1000))}` : '思考过程'
  return (
    <div className="my-2 text-[13px]">
      <button className="flex items-center gap-1.5 text-mute hover:text-sub transition-colors" onClick={() => setOpen(!open)}>
        <span className={`tabular-nums ${live ? 'animate-pulse' : ''}`}>{label}</span>
        <span className={`text-[10px] transition-transform ${open ? 'rotate-90' : ''}`}>▶</span>
      </button>
      {(open || live) && (
        <div
          className={`mt-1.5 border-l-2 border-line pl-3 text-mute whitespace-pre-wrap leading-relaxed overflow-auto ${open ? 'max-h-96' : 'max-h-24 flex flex-col-reverse'}`}
        >
          <div>{text}</div>
        </div>
      )}
    </div>
  )
}

export default function Chat({ settings, project, onEditProject, onOpenMemory, onSettingsChange, messages, streaming, thinking, status, compactUpto, running, error, onSend, queued, onCancelQueued, onStop, browserOpen, onToggleBrowser, tasksOpen, tasks: bgTasks, onToggleTasks, ask }: Props) {
  const [input, setInput] = useState('')
  const [atts, setAtts] = useState<Attachment[]>([])
  const [attError, setAttError] = useState('')
  const [dragging, setDragging] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const addFiles = async (files: Iterable<File>) => {
    const errs: string[] = []
    const added: Attachment[] = []
    for (const f of files) {
      try {
        added.push(await readAttachment(f))
      } catch (e) {
        errs.push((e as Error).message)
      }
    }
    if (added.length) setAtts((a) => [...a, ...added])
    setAttError(errs.join('\n'))
  }

  const tasks = useMemo(() => taskInfos(messages), [messages])
  const runElapsed = useElapsed(running)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages, streaming, thinking])

  const submit = () => {
    const t = input.trim()
    if (!t && !atts.length) return
    setInput('')
    setAtts([])
    setAttError('')
    onSend(t, atts)
  }

  const modelOptions = settings.providers.flatMap((p) => p.models.map((m) => ({ value: `${p.id}::${m}`, label: `${p.name} / ${m}` })))

  return (
    <main
      className="flex-1 flex flex-col min-w-0 relative"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        addFiles(Array.from(e.dataTransfer.files))
      }}
    >
      {dragging && (
        <div className="absolute inset-0 z-10 m-3 rounded-2xl border-2 border-dashed border-accent bg-bg/70 flex items-center justify-center text-accent pointer-events-none">
          松开以添加文件
        </div>
      )}
      <header className={`drag h-10 shrink-0 border-b border-line/60 flex items-center px-5 gap-3`}>
        {project ? (
          <>
            <span className="text-sm font-medium shrink-0">{project.name}</span>
            <span className="text-mute text-xs truncate" title={project.dirs.join('\n')}>
              {project.dirs.join(' · ')}
            </span>
            <button className="text-mute hover:text-fg text-xs shrink-0 rounded-md px-2 py-1 hover:bg-card transition-colors" onClick={onEditProject}>
              编辑项目
            </button>
            <button
              className="-ml-2 text-mute hover:text-fg text-xs shrink-0 rounded-md px-2 py-1 hover:bg-card transition-colors"
              title="查看和管理本项目的记忆"
              onClick={onOpenMemory}
            >
              记忆
            </button>
          </>
        ) : (
          <span className="text-mute text-xs truncate">
            未归类会话 · 全局工作目录: {settings.allowedDirs.join(' · ') || '未配置'}
          </span>
        )}
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-6 py-8 space-y-6">
          {messages.length === 0 && !streaming && (
            <div className="text-center mt-[22vh]">
              <div className="font-serif text-[34px] text-fg flex items-center justify-center gap-3">
                <img src={logo} alt="" className="w-9 h-9" draggable={false} />
                {greeting()}
              </div>
              <div className="text-mute mt-3 text-[13px]">本地文件 · Shell · SSH · 浏览器 · 电脑操控 · MCP</div>
            </div>
          )}
          {messages.map((m, i) => {
            const t = tasks.get(i)
            const footer = t && !(running && i === messages.length - 1) ? <TaskFooter t={t} /> : null
            const divider =
              compactUpto > 0 && i === compactUpto ? (
                <div className="flex items-center gap-3 text-[11px] text-mute" title="发送给模型时，以上内容以摘要代替；界面仍保留完整记录">
                  <div className="flex-1 h-px bg-line" />
                  以上较早的对话已压缩为摘要
                  <div className="flex-1 h-px bg-line" />
                </div>
              ) : null
            let body
            if (m.role === 'user')
              body = (
                <div className="group flex flex-col items-end gap-2">
                  {!!m.attachments?.length && (
                    <div className="flex flex-wrap justify-end gap-2 max-w-[85%]">
                      {m.attachments.map((a, j) => (
                        <AttachmentChip key={j} a={a} />
                      ))}
                    </div>
                  )}
                  {m.content && (
                    <div className="bg-bubble rounded-2xl px-4 py-2.5 max-w-[85%] whitespace-pre-wrap leading-relaxed text-[14.5px]">
                      {m.content}
                    </div>
                  )}
                  <div className={`-mt-1 h-6 flex items-center gap-1.5 text-xs text-mute ${hoverShow}`}>
                    {m.interjected && <span title="任务执行途中补充的消息">插话</span>}
                    {m.ts && <span title={new Date(m.ts).toLocaleString('zh-CN')}>{fmtTime(m.ts)}</span>}
                    {m.content && <CopyButton text={m.content} />}
                  </div>
                </div>
              )
            else if (m.role === 'assistant') {
              // 工具调用不展示，只展示思考过程和回复
              const thought = m.thinking?.some((t) => t.text) ? m.thinking.map((t) => t.text).join('\n\n') : ''
              body = (thought || m.content || footer) && (
                <div className="group">
                  {thought && <ThinkingCard text={thought} ms={m.thinkingMs} />}
                  {m.content && <Markdown text={m.content} />}
                  {footer}
                </div>
              )
            } else if (m.name === 'ask_user' && m.content.startsWith('用户的回答'))
              body = (
                <div className="flex justify-end">
                  <div className="rounded-xl border border-line px-3.5 py-2 text-[13px] text-sub whitespace-pre-wrap max-w-[85%]">
                    {m.content.split('\n').slice(1).join('\n')}
                  </div>
                </div>
              )
            else if ((m.name === 'memory_save' || m.name === 'memory_delete') && !m.isError)
              body = (
                <div className="group">
                  <button className="block max-w-full truncate text-xs text-mute hover:text-fg transition-colors" title="查看项目记忆" onClick={onOpenMemory}>
                    {m.content}
                  </button>
                  {footer}
                </div>
              )
            else body = footer && <div className="group">{footer}</div>
            if (!body && !divider) return null
            return (
              <div key={i} className={divider ? 'space-y-6' : undefined}>
                {divider}
                {body}
              </div>
            )
          })}
          {thinking && <ThinkingCard text={thinking} live={!streaming} />}
          {streaming && <Markdown text={streaming} />}
          {running && !streaming && !thinking && !ask && (
            <div className="flex items-center gap-2 text-mute text-[13px]">
              <img src={logo} alt="" className="shrink-0 w-4 h-4 animate-spin [animation-duration:2.5s]" />
              <span className="min-w-0 truncate" title={status || undefined}>
                {status || '思考中…'}
              </span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">· 已运行 {fmtDur(runElapsed)}</span>
            </div>
          )}
          {error && <div className="rounded-xl border border-danger/40 bg-danger/10 text-danger px-4 py-2.5 whitespace-pre-wrap text-[13px]">{error}</div>}
          <div ref={bottomRef} />
        </div>
      </div>

      <div className="max-w-3xl w-full mx-auto px-6 pb-5">
        {attError && <div className="mb-2 text-xs text-danger whitespace-pre-wrap">{attError}</div>}
        {ask && <AskCard req={ask} />}
        {queued.length > 0 && (
          <div className="mb-2 px-1 text-xs text-mute">
            {queued.map((q) => (
              <div key={q.id} className="flex items-center gap-2">
                <span className="truncate">
                  {/* 模型在等提问的答复时，这一步不会自己结束 */}
                  {ask ? '已插话，回答上方的问题后才会交给模型：' : '已插话，等待当前步骤结束：'}
                  {q.label}
                </span>
                <button className="shrink-0 hover:text-fg" title="撤回这条插话" onClick={() => onCancelQueued(q.id)}>
                  撤回
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="rounded-2xl border border-line bg-card px-3.5 pt-3 pb-2.5 shadow-[0_4px_20px_rgba(0,0,0,0.12)] focus-within:border-scroll transition-colors">
          {atts.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-2">
              {atts.map((a, i) => (
                <AttachmentChip key={i} a={a} onRemove={() => setAtts((x) => x.filter((_, j) => j !== i))} />
              ))}
            </div>
          )}
          <textarea
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files)
              if (!files.length) return
              e.preventDefault()
              addFiles(files)
            }}
            className="w-full bg-transparent resize-none outline-none max-h-60 px-1 text-[14.5px] leading-relaxed placeholder:text-mute"
            rows={2}
            placeholder={running ? '任务执行中，可以直接补充或修改要求。Enter 插话，Shift+Enter 换行' : '有什么可以帮你的？Enter 发送，Shift+Enter 换行'}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit()
              }
            }}
          />
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) addFiles(Array.from(e.target.files))
                e.target.value = ''
              }}
            />
            <button
              className="w-8 h-8 shrink-0 rounded-lg border border-line text-sub hover:text-fg hover:bg-hover flex items-center justify-center transition-colors"
              title="添加附件（也可拖拽或粘贴）"
              onClick={() => fileRef.current?.click()}
            >
              <PlusIcon size={16} />
            </button>
            <button
              className={`w-8 h-8 shrink-0 rounded-lg border flex items-center justify-center transition-colors ${
                browserOpen ? 'border-accent/60 bg-accent/15' : 'border-line hover:bg-hover'
              }`}
              title={browserOpen ? '收起本会话的浏览器' : '打开本会话的浏览器'}
              onClick={onToggleBrowser}
            >
              <ChromeIcon />
            </button>
            {bgTasks.length > 0 && (
              <button
                className={`h-8 shrink-0 px-2.5 rounded-lg border flex items-center gap-1.5 text-xs transition-colors ${
                  tasksOpen ? 'border-accent/60 bg-accent/15 text-fg' : 'border-line text-sub hover:text-fg hover:bg-hover'
                }`}
                title="后台任务"
                onClick={onToggleTasks}
              >
                {bgTasks.some((t) => t.status === 'running') && <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />}
                后台任务 {bgTasks.filter((t) => t.status === 'running').length || bgTasks.length}
              </button>
            )}
            <select
              className="h-8 max-w-64 truncate rounded-lg bg-transparent px-2 text-xs text-mute hover:text-fg hover:bg-hover outline-none cursor-pointer transition-colors"
              value={`${settings.activeProviderId}::${settings.activeModel}`}
              onChange={(e) => {
                const [pid, model] = e.target.value.split('::')
                onSettingsChange({ ...settings, activeProviderId: pid, activeModel: model })
              }}
            >
              {modelOptions.map((o) => (
                <option key={o.value} value={o.value} className="bg-card text-fg">
                  {o.label}
                </option>
              ))}
            </select>
            <select
              className="h-8 rounded-lg bg-transparent px-2 text-xs text-mute hover:text-fg hover:bg-hover outline-none cursor-pointer transition-colors"
              title="思考强度（模型不支持时自动关闭）"
              value={settings.thinkingEffort ?? 'off'}
              onChange={(e) => onSettingsChange({ ...settings, thinkingEffort: e.target.value as ThinkingEffort })}
            >
              {EFFORTS.map((o) => (
                <option key={o.value} value={o.value} className="bg-card text-fg">
                  {o.label}
                </option>
              ))}
            </select>
            <div className="flex-1" />
            {running && (
              <button
                className="w-8 h-8 rounded-lg border border-line flex items-center justify-center hover:bg-hover transition-colors"
                title="停止"
                onClick={onStop}
              >
                <span className="w-3 h-3 rounded-[3px] bg-fg" />
              </button>
            )}
            {(!running || !!input.trim() || atts.length > 0) && (
              <button
                className="w-8 h-8 rounded-lg bg-accent hover:bg-accent-hover text-white flex items-center justify-center transition-colors disabled:opacity-40 disabled:hover:bg-accent"
                title="发送"
                onClick={submit}
                disabled={!input.trim() && !atts.length}
              >
                <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 19V5M5 12l7-7 7 7" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </main>
  )
}
