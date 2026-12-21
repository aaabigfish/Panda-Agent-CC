import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BrowserState } from '@shared/types'

const b = () => window.api.browser

interface Props {
  /** 当前会话，标签页按会话隔离 */
  convId: string
  /** 有弹窗时隐藏原生网页视图（WebContentsView 总是盖在 DOM 之上） */
  hidden: boolean
  onClose: () => void
}

export default function BrowserPanel({ convId, hidden, onClose }: Props) {
  const [state, setState] = useState<BrowserState>({ convId, tabs: [], activeId: null })
  const [width, setWidth] = useState(() => Number(localStorage.getItem('browserWidth')) || 640)
  const [dragging, setDragging] = useState(false)
  const [addr, setAddr] = useState('')
  const [editing, setEditing] = useState(false)
  const hostRef = useRef<HTMLDivElement>(null)

  const active = state.convId === convId ? state.tabs.find((t) => t.id === state.activeId) : undefined

  useEffect(() => {
    b().getState(convId).then(setState)
    return b().onState((s) => s.convId === convId && setState(s))
  }, [convId])

  useEffect(() => {
    if (!editing) setAddr(active?.url ?? '')
  }, [active?.url, editing])

  // 把占位区域的位置同步给主进程，让 WebContentsView 贴合
  const showView = !hidden && !dragging && !!active
  useLayoutEffect(() => {
    const el = hostRef.current
    if (!el || !showView) {
      b().setBounds(null)
      return
    }
    const sync = () => {
      const r = el.getBoundingClientRect()
      b().setBounds({ x: r.x, y: r.y, width: r.width, height: r.height })
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    window.addEventListener('resize', sync)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [showView, width])

  useEffect(() => () => void b().setBounds(null), [])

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

  const go = async () => {
    setEditing(false)
    if (!addr.trim()) return
    try {
      if (active) await b().navigate(active.id, addr)
      else await b().newTab(convId, addr)
    } catch (e) {
      alert((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  return (
    <section className="relative shrink-0 flex flex-col border-l border-line bg-panel" style={{ width }}>
      <div className="absolute left-0 top-0 bottom-0 w-1.5 -ml-0.5 cursor-col-resize hover:bg-accent/50 z-10" onMouseDown={startDrag} />

      {/* 标签栏 */}
      <div className="drag h-10 shrink-0 flex items-end gap-1 pl-2 pr-2 pt-1.5 overflow-x-auto">
        {(state.convId === convId ? state.tabs : []).map((t) => (
          <div
            key={t.id}
            onClick={() => b().activate(t.id)}
            title={t.url}
            className={`no-drag group flex items-center gap-1.5 h-full max-w-48 min-w-24 px-2.5 rounded-t-md text-xs cursor-pointer ${
              t.id === state.activeId ? 'bg-card text-fg' : 'text-mute hover:bg-card/50'
            }`}
          >
            {t.loading && <span className="text-accent animate-pulse">●</span>}
            <span className="flex-1 truncate">{t.title || t.url || '新标签页'}</span>
            <button
              className="opacity-0 group-hover:opacity-100 hover:text-danger"
              onClick={(e) => {
                e.stopPropagation()
                b().closeTab(t.id)
              }}
            >
              ✕
            </button>
          </div>
        ))}
        <button className="h-full px-2 text-mute hover:text-fg" title="新标签页" onClick={() => b().newTab(convId)}>
          +
        </button>
        <div className="flex-1" />
        <button className="h-full px-2 text-mute hover:text-fg" title="收起浏览器" onClick={onClose}>
          »
        </button>
      </div>

      {/* 地址栏 */}
      <div className="h-10 shrink-0 flex items-center gap-1 px-2 bg-card border-b border-line">
        <NavBtn label="←" disabled={!active?.canGoBack} onClick={() => active && b().nav(active.id, 'back')} />
        <NavBtn label="→" disabled={!active?.canGoForward} onClick={() => active && b().nav(active.id, 'forward')} />
        <NavBtn
          label={active?.loading ? '✕' : '↻'}
          disabled={!active}
          onClick={() => active && b().nav(active.id, active.loading ? 'stop' : 'reload')}
        />
        <input
          className="input !py-1 text-[13px] flex-1"
          value={addr}
          placeholder="输入网址或搜索"
          onFocus={(e) => {
            setEditing(true)
            e.target.select()
          }}
          onBlur={() => setEditing(false)}
          onChange={(e) => setAddr(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              go()
              e.currentTarget.blur()
            } else if (e.key === 'Escape') e.currentTarget.blur()
          }}
        />
      </div>

      {/* 网页视图占位区，原生视图会被定位到这里 */}
      <div ref={hostRef} className="flex-1 min-h-0 bg-bg">
        {!active && (
          <div className="h-full flex flex-col items-center justify-center gap-3 text-mute text-sm">
            <div>没有打开的网页</div>
            <button className="btn" onClick={() => b().newTab(convId)}>
              新建标签页
            </button>
          </div>
        )}
        {active && !showView && <div className="h-full flex items-center justify-center text-mute text-sm">{active.title}</div>}
      </div>
    </section>
  )
}

function NavBtn({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      className="w-7 h-7 rounded-md text-mute hover:bg-hover hover:text-fg transition-colors disabled:opacity-30 disabled:hover:bg-transparent"
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </button>
  )
}
