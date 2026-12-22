import { useEffect, useState } from 'react'
import type { Memory, MemoryType, Project } from '@shared/types'
import { Markdown } from './Chat'

interface Props {
  project: Project
  enabled: boolean
  onToggle: (enabled: boolean) => void
  onClose: () => void
}

const TYPE_LABEL: Record<MemoryType, string> = { user: '用户', feedback: '反馈', project: '项目', reference: '资料' }

function ago(ts: number) {
  const min = Math.floor((Date.now() - ts) / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  if (min < 1440) return `${Math.floor(min / 60)} 小时前`
  return `${Math.floor(min / 1440)} 天前`
}

// ipcRenderer.invoke 的报错带有固定前缀，只显示后面的原因
const reason = (e: unknown) => String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')

export default function MemoryDialog({ project, enabled, onToggle, onClose }: Props) {
  const [list, setList] = useState<Memory[] | null>(null)
  const [name, setName] = useState<string | null>(null)
  const [draft, setDraft] = useState<{ description: string; content: string } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    const load = () =>
      window.api.memory
        .list(project.id)
        .then((l) => alive && setList(l))
        .catch((e) => alive && setError(reason(e)))
    load()
    const off = window.api.memory.onChanged((id) => id === project.id && load())
    return () => {
      alive = false
      off()
    }
  }, [project.id])

  // 编辑中的那条若被别的会话删除，保留草稿，保存时会重新创建
  const cur = list?.find((m) => m.name === name) ?? (draft ? undefined : list?.[0])
  const [editing, setEditing] = useState<Memory | null>(null)
  const shown = editing ?? cur

  const stopEdit = () => {
    setDraft(null)
    setEditing(null)
    setError('')
  }
  const discard = () => !draft || (draft.description === editing?.description && draft.content === editing?.content) || confirm('放弃未保存的修改？')
  const close = () => discard() && onClose()

  const save = async () => {
    if (!editing || !draft) return
    try {
      await window.api.memory.save(project.id, { name: editing.name, type: editing.type, ...draft })
      setName(editing.name)
      stopEdit()
    } catch (e) {
      setError(reason(e))
    }
  }

  const remove = async (m: Memory) => {
    if (!confirm(`删除记忆「${m.description}」？（移入回收站）`)) return
    try {
      await window.api.memory.remove(project.id, m.name)
      setName(null)
      setError('')
    } catch (e) {
      setError(reason(e))
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px] z-40 flex items-center justify-center" onClick={close}>
      <div
        className="bg-bg border border-line rounded-2xl w-[900px] max-w-[92vw] h-[560px] max-h-[86vh] p-6 flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start">
          <div className="flex-1 min-w-0">
            <div className="font-serif text-lg">记忆</div>
            <div className="text-xs text-mute mt-0.5 truncate">「{project.name}」的所有会话共享，Agent 会在对话中自动保存和更新。</div>
          </div>
          <button className="text-mute hover:text-fg px-1" title="关闭" onClick={close}>
            ✕
          </button>
        </div>

        <div className="flex flex-1 min-h-0 mt-4">
          <div className="w-64 shrink-0 flex flex-col border-r border-line pr-3">
            <div className="flex-1 overflow-y-auto space-y-0.5">
              {list?.map((m) => (
                <button
                  key={m.name}
                  title={m.description}
                  className={`w-full text-left truncate rounded-lg px-2.5 py-2 text-[13px] transition-colors ${
                    m.name === shown?.name ? 'bg-hover text-fg' : 'text-sub hover:bg-card hover:text-fg'
                  }`}
                  onClick={() => {
                    if (m.name === shown?.name || !discard()) return
                    stopEdit()
                    setName(m.name)
                  }}
                >
                  {m.description}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 pt-3 mt-2 border-t border-line text-xs text-mute cursor-pointer" title="关闭后，会话不再读取或保存记忆，已有记忆会保留。对所有项目生效。">
              <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} />
              自动记忆（所有项目）
            </label>
          </div>

          <div className="flex-1 min-w-0 pl-5 flex flex-col">
            {shown ? (
              <>
                {draft ? (
                  <input
                    className="input"
                    value={draft.description}
                    maxLength={200}
                    placeholder="一句话摘要"
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  />
                ) : (
                  <div className="font-medium text-[14.5px] break-words">{shown.description}</div>
                )}
                <div className="font-mono text-[11px] text-mute mt-1.5 break-all select-text">{shown.path}</div>
                <div className="text-xs text-mute mt-1">
                  {TYPE_LABEL[shown.type]} · {ago(shown.updatedAt)}保存
                </div>
                <div className="flex gap-2 mt-3">
                  {draft ? (
                    <>
                      <button className="btn btn-primary" disabled={!draft.description.trim() || !draft.content.trim()} onClick={save}>
                        保存
                      </button>
                      <button className="btn" onClick={stopEdit}>
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="btn"
                        onClick={() => {
                          setError('')
                          setEditing(shown)
                          setDraft({ description: shown.description, content: shown.content })
                        }}
                      >
                        编辑
                      </button>
                      <button className="btn btn-danger" onClick={() => remove(shown)}>
                        删除
                      </button>
                    </>
                  )}
                </div>
                {error && <div className="text-danger text-xs mt-2 break-words">{error}</div>}
                {draft ? (
                  <textarea
                    className="input flex-1 min-h-0 mt-3 resize-none font-mono !text-[13px] leading-relaxed"
                    value={draft.content}
                    onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                  />
                ) : (
                  <div className="flex-1 min-h-0 mt-3 overflow-y-auto rounded-xl border border-line bg-panel px-4 py-3 text-[13px] select-text">
                    <Markdown text={shown.content} />
                  </div>
                )}
              </>
            ) : (
              <div className="m-auto text-center text-mute text-[13px] leading-relaxed">
                {error || (list ? (enabled ? '还没有记忆。对话中出现偏好、决定等内容时会自动保存，也可以直接让 Agent "记住…"。' : '还没有记忆，自动记忆已关闭。') : '')}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
