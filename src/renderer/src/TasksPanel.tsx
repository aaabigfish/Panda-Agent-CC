import { useEffect, useRef, useState } from 'react'
import type { BgTask } from '@shared/types'

const t = () => window.api.tasks

function fmtDur(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h) return `${h}小时 ${m}分钟`
  if (m) return `${m}分钟 ${s % 60}秒`
  return `${s}秒`
}

const PAGE = 20

export default function TasksPanel({ convId, tasks }: { convId: string; tasks: BgTask[] }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(true)
  const [limit, setLimit] = useState(PAGE)
  const [, tick] = useState(0)

  const running = tasks.filter((x) => x.status === 'running').sort((a, b) => b.startedAt - a.startedAt)
  const done = tasks.filter((x) => x.status !== 'running').sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))

  // 运行中的任务每秒刷新时长
  useEffect(() => {
    if (!running.length) return
    const h = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(h)
  }, [running.length])

  useEffect(() => setOpenId(null), [convId])

  if (!tasks.length)
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 text-mute text-sm px-6 text-center">
        <div>暂无后台任务</div>
        <div className="text-xs">让 Agent 运行 dev server、SSH 隧道、长时间测试等命令时，会在这里显示</div>
      </div>
    )

  const row = (x: BgTask) => {
    const open = openId === x.id
    const right =
      x.status === 'running' ? (
        <>
          <span className="text-xs text-mute tabular-nums">{fmtDur(Date.now() - x.startedAt)}</span>
          <button
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-hover"
            title="停止"
            onClick={(e) => {
              e.stopPropagation()
              t().kill(x.id)
            }}
          >
            <span className="w-2.5 h-2.5 rounded-[2px] bg-fg" />
          </button>
        </>
      ) : x.status === 'done' ? (
        <span className="text-xs text-mute tabular-nums">{fmtDur((x.endedAt ?? 0) - x.startedAt)}</span>
      ) : (
        <span className="text-xs text-danger">{x.status === 'killed' ? '已停止' : '失败'}</span>
      )
    return (
      <div key={x.id} className="rounded-lg bg-card">
        <div className="flex items-center gap-2 px-3 h-10 cursor-pointer select-none" onClick={() => setOpenId(open ? null : x.id)} title={x.command}>
          <span className="truncate text-[13px] text-fg">{x.title}</span>
          <span className={`text-mute text-xs transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
          <div className="flex-1" />
          {right}
        </div>
        {open && <TaskOutput task={x} />}
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-4">
      {running.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center text-xs text-mute px-1">
            <span>运行中 {running.length}</span>
            <div className="flex-1" />
            <button className="hover:text-fg" onClick={() => t().killAll(convId)}>
              停止所有任务
            </button>
          </div>
          {running.map(row)}
        </div>
      )}
      {done.length > 0 && (
        <div className="space-y-1.5">
          <button className="flex items-center gap-1 text-xs text-mute px-1 hover:text-fg" onClick={() => setShowDone((v) => !v)}>
            已完成 {done.length}
            <span className={`transition-transform ${showDone ? '' : '-rotate-90'}`}>⌄</span>
          </button>
          {showDone && done.slice(0, limit).map(row)}
          {showDone && done.length > limit && (
            <button className="text-xs text-mute px-1 hover:text-fg" onClick={() => setLimit((l) => l + PAGE)}>
              显示更多
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** 展开后显示任务输出；运行中每秒刷新，贴底时自动滚动 */
function TaskOutput({ task }: { task: BgTask }) {
  const [out, setOut] = useState('')
  const ref = useRef<HTMLPreElement>(null)
  const live = task.status === 'running'

  useEffect(() => {
    let alive = true
    const load = () =>
      t()
        .output(task.id)
        .then((s) => {
          if (!alive) return
          const el = ref.current
          const atBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 30
          setOut(s)
          if (atBottom) requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight))
        })
    load()
    const h = live ? setInterval(load, 1000) : undefined
    return () => {
      alive = false
      clearInterval(h)
    }
  }, [task.id, live])

  return (
    <div className="px-3 pb-3 space-y-1.5">
      <div className="text-[11px] text-mute font-mono break-all">
        $ {task.command}
        <span className="ml-2 opacity-70">({task.cwd})</span>
        {task.endedAt && task.exitCode != null && <span className="ml-2">exit {task.exitCode}</span>}
      </div>
      <pre ref={ref} className="max-h-80 overflow-auto rounded-md bg-bg border border-line p-2 text-[11.5px] leading-relaxed font-mono whitespace-pre-wrap break-all text-sub">
        {out || '(暂无输出)'}
      </pre>
    </div>
  )
}
