import { useEffect, useRef, useState } from 'react'
import type { ConversationMeta, Project } from '@shared/types'
import { SearchIcon } from './icons'

interface Props {
  convs: ConversationMeta[]
  projects: Project[]
  onOpen: (c: ConversationMeta) => void
  onClose: () => void
}

function fmtDate(ts: number) {
  const d = new Date(ts)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  const md = `${d.getMonth() + 1}月${d.getDate()}日`
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}年${md}`
}

export default function SearchDialog({ convs, projects, onOpen, onClose }: Props) {
  const [query, setQuery] = useState('')
  // 会话 ID -> 内容片段；null 表示未输入关键词，显示最近会话
  const [hits, setHits] = useState<Map<string, string> | null>(null)
  const [sel, setSel] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setHits(null)
      return
    }
    const t = setTimeout(
      () => window.api.searchConversations(q).then((r) => setHits(new Map(r.map((h) => [h.id, h.snippet])))),
      150
    )
    return () => clearTimeout(t)
  }, [query])

  const list = hits ? convs.filter((c) => hits.has(c.id)) : convs.filter((c) => !c.archived).slice(0, 20)

  useEffect(() => setSel(0), [hits])
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose()
    else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSel((i) => Math.min(i + 1, list.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSel((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter' && list[sel]) onOpen(list[sel])
  }

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px] z-40 flex items-start justify-center pt-[12vh]" onClick={onClose}>
      <div
        className="bg-bg border border-line rounded-2xl w-[600px] max-h-[70vh] flex flex-col shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 h-14 border-b border-line text-mute">
          <SearchIcon size={18} />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="搜索会话标题和内容…"
            className="flex-1 min-w-0 bg-transparent outline-none text-[15px] text-fg placeholder:text-mute"
          />
          <kbd className="text-[11px] border border-line rounded px-1.5 py-0.5">Esc</kbd>
        </div>
        <div ref={listRef} className="flex-1 overflow-y-auto p-2">
          <div className="px-2 pt-1 pb-1.5 text-[11px] text-mute">{hits ? `搜索结果 · ${list.length}` : '最近会话'}</div>
          {list.map((c, i) => {
            const project = projects.find((p) => p.id === c.projectId)
            const snippet = hits?.get(c.id)
            return (
              <div
                key={c.id}
                data-i={i}
                onMouseMove={() => setSel(i)}
                onClick={() => onOpen(c)}
                className={`rounded-lg px-3 py-2 cursor-pointer ${i === sel ? 'bg-hover' : ''}`}
              >
                <div className="flex items-center gap-3">
                  <span className="flex-1 truncate text-[14px] text-fg">{c.title || '新对话'}</span>
                  <span className="shrink-0 text-[11px] text-mute">{fmtDate(c.updatedAt)}</span>
                </div>
                <div className="truncate text-[12px] text-mute mt-0.5">
                  {project?.name ?? '未归类'}
                  {c.archived && ' · 已归档'}
                  {snippet && ` · ${snippet}`}
                </div>
              </div>
            )
          })}
          {!list.length && <div className="px-3 py-6 text-center text-[13px] text-mute">{hits ? '没有匹配的会话' : '暂无会话'}</div>}
        </div>
      </div>
    </div>
  )
}
