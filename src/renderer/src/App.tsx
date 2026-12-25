import { useCallback, useEffect, useRef, useState } from 'react'
import type { AskRequest, Attachment, BgTask, ChatMessage, ConfirmRequest, ConversationMeta, ConversationPatch, Project, Settings } from '@shared/types'
import Chat, { type QueuedInterjection } from './Chat'
import ConfirmDialog, { type ConfirmAnswer } from './ConfirmDialog'
import ContextMenu, { type MenuEntry } from './ContextMenu'
import { PlusIcon, SearchIcon } from './icons'
import MemoryDialog from './MemoryDialog'
import MenuBar, { AboutDialog } from './MenuBar'
import ProjectDialog from './ProjectDialog'
import SearchDialog from './SearchDialog'
import SettingsDialog, { applyTheme } from './SettingsDialog'
import SidePanel, { type PanelTab } from './SidePanel'

// 随系统变化的界面文案
const { platform } = window.api
const FILE_MANAGER = platform === 'win32' ? '文件资源管理器' : platform === 'darwin' ? '访达' : '文件管理器'
const TERMINAL = platform === 'win32' ? 'Windows Terminal' : '终端'
const SEARCH_SHORTCUT = platform === 'darwin' ? '⌘ K' : 'Ctrl K'

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [convs, setConvs] = useState<ConversationMeta[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [streaming, setStreaming] = useState('')
  const [thinking, setThinking] = useState('')
  const [status, setStatus] = useState('')
  const [compactUpto, setCompactUpto] = useState(0)
  const [running, setRunning] = useState<Set<string>>(new Set())
  const [error, setError] = useState('')
  // 已插话、还没交给模型的消息（按会话）
  const [queued, setQueued] = useState<Record<string, QueuedInterjection[]>>({})
  const [confirms, setConfirms] = useState<{ convId: string; req: ConfirmRequest }[]>([])
  const [asks, setAsks] = useState<{ convId: string; req: AskRequest }[]>([])
  const [showSettings, setShowSettings] = useState(false)
  const [browserConvs, setBrowserConvs] = useState<Set<string>>(new Set())
  const [panelTab, setPanelTab] = useState<PanelTab>('browser')
  const [tasks, setTasks] = useState<BgTask[]>([])
  // 未发送消息的新会话也需要一个 ID（用于绑定浏览器标签页），首次发送后正式成为该会话的 ID
  const [draftId, setDraftId] = useState(() => crypto.randomUUID())
  const [projects, setProjects] = useState<Project[]>([])
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [projectDialog, setProjectDialog] = useState<{ project?: Project } | null>(null)
  const [showMemory, setShowMemory] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number; conv: ConversationMeta } | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  const [showAbout, setShowAbout] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const activeRef = useRef<string | null>(null)
  activeRef.current = activeId
  const restoredRef = useRef(false)

  // 置顶的排在前面，其余保持按更新时间倒序（sort 是稳定的）
  const refreshConvs = useCallback(
    () => window.api.listConversations().then((cs) => setConvs(cs.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned)))),
    []
  )
  const refreshProjects = useCallback(() => window.api.listProjects().then(setProjects), [])

  useEffect(() => {
    window.api.getSettings().then((s) => {
      setSettings(s)
      applyTheme(s.theme ?? 'dark')
      if (!s.providers.some((p) => p.apiKey)) setShowSettings(true)
    })
    refreshConvs()
    window.api.listProjects().then(async (ps) => {
      setProjects(ps)
      // 恢复上次打开的会话 / 项目
      const lastConvId = localStorage.getItem('lastConvId')
      const conv = lastConvId ? await window.api.getConversation(lastConvId) : null
      restoredRef.current = true
      if (conv) {
        const pid = conv.projectId && ps.some((p) => p.id === conv.projectId) ? conv.projectId : null
        setActiveProjectId(pid)
        setActiveId(conv.id)
        setMessages(conv.messages)
        setCompactUpto(conv.compact?.upto ?? 0)
        return
      }
      const lastProjectId = localStorage.getItem('lastProjectId')
      const p = ps.find((x) => x.id === lastProjectId) ?? ps[0]
      if (p) setActiveProjectId(p.id)
    })
    const offEvent = window.api.onEvent((convId, e) => {
      const isActive = convId === activeRef.current
      if (e.type === 'text') {
        if (isActive) {
          setStatus('')
          setStreaming((s) => s + e.delta)
        }
      } else if (e.type === 'thinking') {
        if (isActive) {
          setStatus('')
          setThinking((s) => s + e.delta)
        }
      } else if (e.type === 'message') {
        if (e.message.role === 'user' && e.message.interjected) setQueued((q) => ({ ...q, [convId]: q[convId]?.slice(1) ?? [] }))
        if (isActive) {
          setMessages((m) => [...m, e.message])
          if (e.message.role === 'assistant') {
            setStreaming('')
            setThinking('')
          }
        }
      } else if (e.type === 'status') {
        if (isActive) {
          setStatus(e.text)
          if (e.resetStream) {
            setStreaming('')
            setThinking('')
          }
        }
      } else if (e.type === 'compacted') {
        if (isActive) {
          setStatus('')
          setCompactUpto(e.compact.upto)
        }
      } else {
        if (isActive) setStatus('')
        setQueued((q) => ({ ...q, [convId]: [] }))
        setRunning((r) => {
          const n = new Set(r)
          n.delete(convId)
          return n
        })
        if (isActive) {
          setStreaming('')
          setThinking('')
          if (e.type === 'error') setError(e.error)
        }
        refreshConvs()
      }
    })
    const offConfirm = window.api.onConfirm((convId, req) => setConfirms((c) => [...c, { convId, req }]))
    const offAsk = window.api.onAsk((convId, req) => setAsks((a) => [...a, { convId, req }]))
    const offAskDone = window.api.onAskDone((rid) => setAsks((a) => a.filter((x) => x.req.requestId !== rid)))
    const offShow = window.api.browser.onShow((convId) => {
      setBrowserConvs((s) => new Set(s).add(convId))
      if (convId === activeRef.current) setPanelTab('browser')
    })
    return () => {
      offEvent()
      offConfirm()
      offAsk()
      offAskDone()
      offShow()
    }
  }, [refreshConvs, refreshProjects])

  const openConv = async (id: string | null, projectId?: string | null) => {
    if (projectId !== undefined) setActiveProjectId(projectId)
    setActiveId(id)
    setStreaming('')
    setThinking('')
    setStatus('')
    setError('')
    const conv = id ? await window.api.getConversation(id) : null
    setMessages(conv?.messages ?? [])
    setCompactUpto(conv?.compact?.upto ?? 0)
  }

  const send = async (text: string, attachments: Attachment[]) => {
    // 会话正在运行：插话，排队等当前这一步结束。恰好刚结束（返回 false）则照常发送
    const interjectionId = crypto.randomUUID()
    if (activeId && running.has(activeId) && (await window.api.interject(activeId, interjectionId, text, attachments))) {
      const label = text || attachments.map((a) => a.name).join('、')
      setQueued((q) => ({ ...q, [activeId]: [...(q[activeId] ?? []), { id: interjectionId, label }] }))
      return
    }
    let id = activeId
    if (!id) {
      id = draftId
      activeRef.current = id
      setActiveId(id)
      setDraftId(crypto.randomUUID())
      setMessages([])
      setCompactUpto(0)
    }
    setError('')
    setStatus('')
    // 在已归档的会话里继续对话，自动取消归档
    if (convs.find((c) => c.id === id)?.archived) await window.api.updateConversation(id, { archived: false })
    setRunning((r) => new Set(r).add(id!))
    await window.api.send(id, activeProjectId ?? undefined, text, attachments.length ? attachments : undefined)
    setTimeout(refreshConvs, 300)
  }

  const cancelQueued = async (id: string) => {
    if (!activeId || !(await window.api.cancelInterjection(activeId, id))) return
    setQueued((q) => ({ ...q, [activeId]: (q[activeId] ?? []).filter((x) => x.id !== id) }))
  }

  const saveProject = async (p: Project) => {
    await window.api.saveProject(p)
    setProjectDialog(null)
    await refreshProjects()
    if (!projectDialog?.project) openConv(null, p.id)
  }

  const removeProject = async (p: Project) => {
    if (!confirm(`删除项目「${p.name}」及其下所有会话和记忆？（不会删除项目目录里的文件）`)) return
    await window.api.deleteProject(p.id)
    if (activeProjectId === p.id) openConv(null, null)
    refreshProjects()
    refreshConvs()
  }

  const toggleCollapse = (id: string) =>
    setCollapsed((c) => {
      const n = new Set(c)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  const projectIds = new Set(projects.map((p) => p.id))
  const liveConvs = convs.filter((c) => !c.archived)
  const archivedConvs = convs.filter((c) => c.archived)
  const orphanConvs = liveConvs.filter((c) => !c.projectId || !projectIds.has(c.projectId))
  const activeProject = projects.find((p) => p.id === activeProjectId)
  const convKey = activeId ?? draftId
  const browserOpen = browserConvs.has(convKey)

  useEffect(() => {
    window.api.browser.setConv(convKey)
  }, [convKey])

  // 当前会话的后台任务
  useEffect(() => {
    let alive = true
    const load = () => window.api.tasks.list(convKey).then((l) => alive && setTasks(l))
    load()
    const off = window.api.tasks.onChanged((id) => id === convKey && load())
    return () => {
      alive = false
      off()
    }
  }, [convKey])

  useEffect(() => {
    if (!restoredRef.current) return
    if (activeId) localStorage.setItem('lastConvId', activeId)
    else localStorage.removeItem('lastConvId')
    if (activeProjectId) localStorage.setItem('lastProjectId', activeProjectId)
    else localStorage.removeItem('lastProjectId')
  }, [activeId, activeProjectId])

  // Ctrl+K 打开搜索
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setShowSearch(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const toggleBrowser = () =>
    setBrowserConvs((s) => {
      const n = new Set(s)
      if (n.has(convKey)) n.delete(convKey)
      else n.add(convKey)
      return n
    })

  /** 打开/切换右侧面板的某个标签；已在该标签上则收起 */
  const togglePanel = (t: PanelTab) => {
    if (browserOpen && panelTab === t) return toggleBrowser()
    setPanelTab(t)
    if (!browserOpen) toggleBrowser()
  }

  const renderConv = (c: ConversationMeta) => (
    <div
      key={c.id}
      onClick={() => openConv(c.id, c.projectId && projectIds.has(c.projectId) ? c.projectId : null)}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenu({ x: e.clientX, y: e.clientY, conv: c })
      }}
      className={`group flex items-center rounded-lg pl-7 pr-2 py-1.5 cursor-pointer transition-colors ${
        c.id === activeId ? 'bg-hover text-fg' : 'text-sub hover:bg-card hover:text-fg'
      }`}
    >
      {renamingId === c.id ? (
        <input
          autoFocus
          defaultValue={c.title}
          onFocus={(e) => e.target.select()}
          onClick={(e) => e.stopPropagation()}
          onBlur={(e) => renameConv(c, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') setRenamingId(null)
          }}
          className="flex-1 min-w-0 bg-bg border border-accent rounded px-1.5 -my-0.5 text-[13px] text-fg outline-none"
        />
      ) : (
        <span className="flex-1 truncate text-[13px]">{c.title || '新对话'}</span>
      )}
      {c.pinned && !running.has(c.id) && (
        <span className="shrink-0 ml-2 text-mute group-hover:hidden" title="已置顶">
          <PinIcon />
        </span>
      )}
      {running.has(c.id) && <Spinner />}
      <button
        className="hidden group-hover:block text-mute hover:text-danger ml-2 text-xs"
        onClick={(e) => {
          e.stopPropagation()
          removeConv(c.id)
        }}
      >
        ✕
      </button>
    </div>
  )

  const renderGroup = (key: string, label: string, list: ConversationMeta[], project?: Project) => {
    const isCollapsed = collapsed.has(key)
    const isActive = project ? activeProjectId === project.id : !activeProjectId
    return (
      <div key={key} className="mb-1">
        <div
          className={`group flex items-center rounded-lg px-2 py-1.5 cursor-pointer transition-colors hover:bg-card ${
            isActive && !activeId ? 'bg-hover' : ''
          }`}
          onClick={() => toggleCollapse(key)}
          title={project?.dirs.join('\n')}
        >
          <span className={`w-4 text-mute text-[9px] transition-transform ${isCollapsed ? '' : 'rotate-90'}`}>▶</span>
          <span className={`flex-1 truncate text-[13px] font-medium ${isActive ? 'text-fg' : 'text-sub'}`}>{label}</span>
          {/* 折叠时，组内有会话在运行也要能看到 */}
          {isCollapsed && list.some((c) => running.has(c.id)) && <Spinner />}
          <span className="hidden group-hover:flex items-center gap-1.5 text-mute">
            <button
              className="flex items-center hover:text-accent"
              title="新会话"
              onClick={(e) => {
                e.stopPropagation()
                setCollapsed((c) => {
                  const n = new Set(c)
                  n.delete(key)
                  return n
                })
                openConv(null, project?.id ?? null)
              }}
            >
              <PlusIcon size={13} />
            </button>
            {project && (
              <>
                <button
                  className="hover:text-accent"
                  title="编辑项目"
                  onClick={(e) => {
                    e.stopPropagation()
                    setProjectDialog({ project })
                  }}
                >
                  ⚙
                </button>
                <button
                  className="hover:text-danger"
                  title="删除项目"
                  onClick={(e) => {
                    e.stopPropagation()
                    removeProject(project)
                  }}
                >
                  ✕
                </button>
              </>
            )}
          </span>
        </div>
        {!isCollapsed && (
          <div className="space-y-0.5">
            {list.map(renderConv)}
            {!list.length && <div className="pl-7 py-1 text-[12px] text-mute">暂无会话</div>}
          </div>
        )}
      </div>
    )
  }

  const removeConv = async (id: string) => {
    if (!confirm('删除该会话？')) return
    await window.api.deleteConversation(id)
    if (id === activeId) openConv(null)
    refreshConvs()
  }

  const renameConv = async (c: ConversationMeta, title: string) => {
    setRenamingId(null)
    title = title.trim()
    if (!title || title === c.title) return
    await window.api.updateConversation(c.id, { title })
    refreshConvs()
  }

  const patchConv = async (c: ConversationMeta, patch: ConversationPatch) => {
    await window.api.updateConversation(c.id, patch)
    refreshConvs()
  }

  // 会话主目录：项目会话取项目第一个目录，未归类会话取全局工作目录
  const convDir = (c: ConversationMeta) => {
    const project = projects.find((p) => p.id === c.projectId)
    const dir = project ? project.dirs[0] : settings?.allowedDirs[0]
    if (!dir) alert('该会话没有配置工作目录')
    return dir
  }

  const openConvDir = async (c: ConversationMeta, how: 'explorer' | 'terminal') => {
    const dir = convDir(c)
    if (!dir) return
    const err = how === 'explorer' ? await window.api.openPath(dir) : await window.api.openTerminal(dir)
    if (err) alert(`打开失败：${err}`)
  }

  const moveConv = async (c: ConversationMeta, projectId: string | null) => {
    await patchConv(c, { projectId: projectId ?? undefined })
    // 当前会话跟着切到新项目
    if (c.id === activeId) setActiveProjectId(projectId)
  }

  const archiveConv = async (c: ConversationMeta, archived: boolean) => {
    await patchConv(c, { archived, pinned: archived ? false : c.pinned })
    if (archived && c.id === activeId) openConv(null, c.projectId && projectIds.has(c.projectId) ? c.projectId : null)
  }

  const convMenu = (c: ConversationMeta): MenuEntry[] => {
    const busy = running.has(c.id)
    const inProject = c.projectId && projectIds.has(c.projectId) ? c.projectId : null
    if (c.archived)
      return [
        { label: '取消归档', shortcut: 'a', onClick: () => archiveConv(c, false) },
        { label: '重命名', shortcut: 'r', onClick: () => setRenamingId(c.id) },
        'separator',
        { label: '删除', shortcut: 'Backspace', danger: true, onClick: () => removeConv(c.id) }
      ]
    return [
      {
        label: '打开方式',
        submenu: [
          { label: FILE_MANAGER, onClick: () => openConvDir(c, 'explorer') },
          { label: TERMINAL, onClick: () => openConvDir(c, 'terminal') }
        ]
      },
      { label: c.pinned ? '取消置顶' : '置顶', shortcut: 'p', onClick: () => patchConv(c, { pinned: !c.pinned }) },
      { label: '重命名', shortcut: 'r', onClick: () => setRenamingId(c.id) },
      'separator',
      {
        label: '移动',
        // 运行中切换项目会改变可访问目录，等结束后再移动
        disabled: busy,
        submenu: [
          ...projects.map((p) => ({ label: p.name, checked: inProject === p.id, disabled: inProject === p.id, onClick: () => moveConv(c, p.id) })),
          ...(projects.length ? ['separator' as const] : []),
          { label: '未归类会话', checked: !inProject, disabled: !inProject, onClick: () => moveConv(c, null) }
        ]
      },
      'separator',
      { label: '归档', shortcut: 'a', disabled: busy, onClick: () => archiveConv(c, true) },
      { label: '删除', shortcut: 'Backspace', danger: true, onClick: () => removeConv(c.id) }
    ]
  }

  const saveSettings = async (s: Settings) => {
    await window.api.saveSettings(s)
    setSettings(s)
  }

  const answerConfirm = async (a: ConfirmAnswer) => {
    const cur = confirms[0]
    if (!cur) return
    if (a === 'all') {
      // 一键放行：保存设置并批准所有排队中的请求
      await saveSettings({ ...settings!, autoApprove: true })
      await Promise.all(confirms.map((c) => window.api.confirm(c.req.requestId, true)))
      setConfirms([])
      return
    }
    if (a === 'tool') await saveSettings({ ...settings!, toolPermissions: { ...settings!.toolPermissions, [cur.req.tool]: 'auto' } })
    await window.api.confirm(cur.req.requestId, a !== 'deny')
    setConfirms((c) => c.slice(1))
  }

  if (!settings) return null

  return (
    <div className="flex flex-col h-full">
      <MenuBar onSettings={() => setShowSettings(true)} onAbout={() => setShowAbout(true)} onMenuOpen={setMenuOpen} />
      <div className="flex flex-1 min-h-0">
      <aside className="w-64 shrink-0 bg-panel border-r border-line flex flex-col">
        <div className="px-2 pt-2">
          <button
            className="w-full flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] text-fg hover:bg-card transition-colors"
            onClick={() => setProjectDialog({})}
          >
            <span className="w-5 h-5 rounded-full bg-accent text-white flex items-center justify-center">
              <PlusIcon size={12} stroke={2.5} />
            </span>
            新建项目
          </button>
          <button
            className="mt-0.5 w-full flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] text-sub hover:bg-card hover:text-fg transition-colors"
            onClick={() => setShowSearch(true)}
          >
            <span className="w-5 flex justify-center">
              <SearchIcon size={15} />
            </span>
            <span className="flex-1 text-left">搜索</span>
            <span className="text-[11px] text-mute">{SEARCH_SHORTCUT}</span>
          </button>
        </div>
        <div className="px-4 mt-4 mb-1 text-[11px] text-mute">项目</div>
        <div className="flex-1 overflow-y-auto px-2">
          {projects.map((p) =>
            renderGroup(
              p.id,
              p.name,
              liveConvs.filter((c) => c.projectId === p.id),
              p
            )
          )}
          {(orphanConvs.length > 0 || !projects.length) && renderGroup('__none__', '未归类会话', orphanConvs)}
          {archivedConvs.length > 0 && (
            <div className="mt-3 mb-2">
              <div
                className="flex items-center rounded-lg px-2 py-1.5 cursor-pointer text-mute hover:bg-card hover:text-sub transition-colors"
                onClick={() => setShowArchived((v) => !v)}
              >
                <span className={`w-4 text-[9px] transition-transform ${showArchived ? 'rotate-90' : ''}`}>▶</span>
                <span className="flex-1 text-[12px]">已归档 · {archivedConvs.length}</span>
              </div>
              {showArchived && <div className="space-y-0.5 opacity-70">{archivedConvs.map(renderConv)}</div>}
            </div>
          )}
        </div>
      </aside>

      <Chat
        settings={settings}
        project={activeProject}
        onEditProject={() => activeProject && setProjectDialog({ project: activeProject })}
        onOpenMemory={() => setShowMemory(true)}
        onSettingsChange={saveSettings}
        messages={messages}
        streaming={streaming}
        thinking={thinking}
        status={status}
        compactUpto={compactUpto}
        running={!!activeId && running.has(activeId)}
        error={error}
        onSend={send}
        queued={(activeId && queued[activeId]) || []}
        onCancelQueued={cancelQueued}
        onStop={() => activeId && window.api.stop(activeId)}
        browserOpen={browserOpen && panelTab === 'browser'}
        onToggleBrowser={() => togglePanel('browser')}
        tasksOpen={browserOpen && panelTab === 'tasks'}
        ask={asks.find((a) => a.convId === activeId)?.req}
        tasks={tasks}
        onToggleTasks={() => togglePanel('tasks')}
      />

      {browserOpen && (
        <SidePanel
          convId={convKey}
          tab={panelTab}
          onTab={setPanelTab}
          tasks={tasks}
          hidden={!!confirms[0] || showSettings || !!projectDialog || showMemory || showSearch || showAbout || menuOpen}
          onClose={toggleBrowser}
        />
      )}
      </div>

      {showSearch && (
        <SearchDialog
          convs={convs}
          projects={projects}
          onClose={() => setShowSearch(false)}
          onOpen={(c) => {
            setShowSearch(false)
            openConv(c.id, c.projectId && projectIds.has(c.projectId) ? c.projectId : null)
          }}
        />
      )}

      {confirms[0] && <ConfirmDialog req={confirms[0].req} onAnswer={answerConfirm} />}
      {projectDialog && (
        <ProjectDialog project={projectDialog.project} onSave={saveProject} onClose={() => setProjectDialog(null)} />
      )}
      {showMemory && activeProject && (
        <MemoryDialog
          project={activeProject}
          enabled={settings.autoMemory}
          onToggle={(autoMemory) => saveSettings({ ...settings, autoMemory })}
          onClose={() => setShowMemory(false)}
        />
      )}
      {showSettings && <SettingsDialog settings={settings} onSave={saveSettings} onClose={() => setShowSettings(false)} />}
      {showAbout && <AboutDialog onClose={() => setShowAbout(false)} />}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={convMenu(menu.conv)}
        />
      )}
    </div>
  )
}

function PinIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 17v5M9 3h6l-1 6 4 4H6l4-4-1-6z" />
    </svg>
  )
}

function Spinner() {
  return (
    <span
      title="运行中"
      className="shrink-0 ml-2 w-3.5 h-3.5 rounded-full border-2 border-accent/25 border-t-accent animate-spin"
    />
  )
}
