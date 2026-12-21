import { useState } from 'react'
import type { BgTask } from '@shared/types'
import BrowserPanel from './BrowserPanel'
import TasksPanel from './TasksPanel'

export type PanelTab = 'browser' | 'tasks'

interface Props {
  convId: string
  tab: PanelTab
  onTab: (t: PanelTab) => void
  tasks: BgTask[]
  /** 有弹窗时隐藏原生网页视图 */
  hidden: boolean
  onClose: () => void
}

/** 右侧面板：浏览器 / 后台任务 两个标签页 */
export default function SidePanel({ convId, tab, onTab, tasks, hidden, onClose }: Props) {
  const [width, setWidth] = useState(() => Number(localStorage.getItem('browserWidth')) || 640)
  const [dragging, setDragging] = useState(false)
  const running = tasks.filter((t) => t.status === 'running').length

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    setDragging(true)
    let w = width
    const move = (ev: MouseEvent) => {
      w = Math.min(Math.max(window.innerWidth - ev.clientX, 360), window.innerWidth - 560)
      setWidth(w)
    }
    const up = () => {
      setDragging(false)
      localStorage.setItem('browserWidth', String(w))
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const tabBtn = (t: PanelTab, label: React.ReactNode) => (
    <button
      className={`no-drag h-7 px-3 rounded-md text-xs flex items-center gap-1.5 transition-colors ${
        tab === t ? 'bg-card text-fg' : 'text-mute hover:text-fg hover:bg-card/50'
      }`}
      onClick={() => onTab(t)}
    >
      {label}
    </button>
  )

  return (
    <section className="relative shrink-0 flex flex-col border-l border-line bg-panel" style={{ width }}>
      <div className="absolute left-0 top-0 bottom-0 w-1.5 -ml-0.5 cursor-col-resize hover:bg-accent/50 z-10" onMouseDown={startDrag} />

      <div className="drag h-10 shrink-0 flex items-center gap-1 px-2 border-b border-line">
        {tabBtn('browser', '浏览器')}
        {tabBtn(
          'tasks',
          <>
            后台任务
            {running > 0 && <span className="min-w-4 h-4 px-1 rounded-full bg-accent text-white text-[10px] leading-4 text-center">{running}</span>}
          </>
        )}
        <div className="flex-1" />
        <button className="no-drag h-7 px-2 text-mute hover:text-fg" title="收起面板" onClick={onClose}>
          »
        </button>
      </div>

      {tab === 'browser' ? <BrowserPanel convId={convId} hidden={hidden || dragging} /> : <TasksPanel convId={convId} tasks={tasks} />}
    </section>
  )
}
