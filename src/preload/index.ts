import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { AgentEvent, AskAnswer, AskRequest, Attachment, BrowserState, ConfirmRequest, MemoryInput, Project, ProviderConfig, Rect, Settings } from '@shared/types'

const api = {
  platform: process.platform,
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (s: Settings) => ipcRenderer.invoke('settings:save', s),
  appInfo: () => ipcRenderer.invoke('app:info'),
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  setTheme: (theme: string) => ipcRenderer.invoke('win:theme', theme),
  listModels: (p: ProviderConfig) => ipcRenderer.invoke('provider:models', p),
  listTools: () => ipcRenderer.invoke('tools:list'),
  mcpStatus: () => ipcRenderer.invoke('mcp:status'),
  mcpReload: () => ipcRenderer.invoke('mcp:reload'),
  listConversations: () => ipcRenderer.invoke('conv:list'),
  searchConversations: (q: string) => ipcRenderer.invoke('conv:search', q),
  getConversation: (id: string) => ipcRenderer.invoke('conv:get', id),
  deleteConversation: (id: string) => ipcRenderer.invoke('conv:delete', id),
  updateConversation: (id: string, patch: unknown) => ipcRenderer.invoke('conv:update', id, patch),
  openPath: (path: string) => ipcRenderer.invoke('shell:openPath', path),
  openTerminal: (dir: string) => ipcRenderer.invoke('shell:openTerminal', dir),
  listProjects: () => ipcRenderer.invoke('project:list'),
  saveProject: (p: Project) => ipcRenderer.invoke('project:save', p),
  deleteProject: (id: string) => ipcRenderer.invoke('project:delete', id),
  send: (convId: string, projectId: string | undefined, text: string, attachments?: Attachment[]) =>
    ipcRenderer.invoke('agent:send', convId, projectId, text, attachments),
  interject: (convId: string, id: string, text: string, attachments?: Attachment[]): Promise<boolean> =>
    ipcRenderer.invoke('agent:interject', convId, id, text, attachments),
  cancelInterjection: (convId: string, id: string): Promise<boolean> => ipcRenderer.invoke('agent:cancel-interjection', convId, id),
  stop: (convId: string) => ipcRenderer.invoke('agent:stop', convId),
  confirm: (requestId: string, ok: boolean) => ipcRenderer.invoke('agent:confirm-response', requestId, ok),
  answer: (requestId: string, answer: AskAnswer) => ipcRenderer.invoke('agent:ask-response', requestId, answer),
  onAsk: (cb: (convId: string, r: AskRequest) => void) => {
    const h = (_: IpcRendererEvent, convId: string, r: AskRequest) => cb(convId, r)
    ipcRenderer.on('agent:ask', h)
    return () => ipcRenderer.removeListener('agent:ask', h)
  },
  onAskDone: (cb: (requestId: string) => void) => {
    const h = (_: IpcRendererEvent, requestId: string) => cb(requestId)
    ipcRenderer.on('agent:ask-done', h)
    return () => ipcRenderer.removeListener('agent:ask-done', h)
  },
  pickDir: () => ipcRenderer.invoke('dialog:pickDir'),
  pickFile: () => ipcRenderer.invoke('dialog:pickFile'),
  browser: {
    getState: (convId: string) => ipcRenderer.invoke('browser:state', convId),
    setBounds: (r: Rect | null) => ipcRenderer.invoke('browser:bounds', r),
    setConv: (convId: string | null) => ipcRenderer.invoke('browser:setConv', convId),
    newTab: (convId: string, url?: string) => ipcRenderer.invoke('browser:new', convId, url),
    closeTab: (id: number) => ipcRenderer.invoke('browser:close', id),
    activate: (id: number) => ipcRenderer.invoke('browser:activate', id),
    navigate: (id: number, url: string) => ipcRenderer.invoke('browser:navigate', id, url),
    nav: (id: number, action: string) => ipcRenderer.invoke('browser:nav', id, action),
    onState: (cb: (s: BrowserState) => void) => {
      const h = (_: IpcRendererEvent, s: BrowserState) => cb(s)
      ipcRenderer.on('browser:state', h)
      return () => ipcRenderer.removeListener('browser:state', h)
    },
    onShow: (cb: (convId: string) => void) => {
      const h = (_: IpcRendererEvent, convId: string) => cb(convId)
      ipcRenderer.on('browser:show', h)
      return () => ipcRenderer.removeListener('browser:show', h)
    }
  },
  tasks: {
    list: (convId: string) => ipcRenderer.invoke('tasks:list', convId),
    output: (id: string) => ipcRenderer.invoke('tasks:output', id),
    kill: (id: string) => ipcRenderer.invoke('tasks:kill', id),
    killAll: (convId: string) => ipcRenderer.invoke('tasks:killAll', convId),
    onChanged: (cb: (convId: string) => void) => {
      const h = (_: IpcRendererEvent, convId: string) => cb(convId)
      ipcRenderer.on('tasks:changed', h)
      return () => ipcRenderer.removeListener('tasks:changed', h)
    }
  },
  memory: {
    list: (projectId: string) => ipcRenderer.invoke('memory:list', projectId),
    save: (projectId: string, m: MemoryInput) => ipcRenderer.invoke('memory:save', projectId, m),
    remove: (projectId: string, name: string) => ipcRenderer.invoke('memory:delete', projectId, name),
    onChanged: (cb: (projectId: string) => void) => {
      const h = (_: IpcRendererEvent, projectId: string) => cb(projectId)
      ipcRenderer.on('memory:changed', h)
      return () => ipcRenderer.removeListener('memory:changed', h)
    }
  },
  onEvent: (cb: (convId: string, e: AgentEvent) => void) => {
    const h = (_: IpcRendererEvent, convId: string, e: AgentEvent) => cb(convId, e)
    ipcRenderer.on('agent:event', h)
    return () => ipcRenderer.removeListener('agent:event', h)
  },
  onConfirm: (cb: (convId: string, r: ConfirmRequest) => void) => {
    const h = (_: IpcRendererEvent, convId: string, r: ConfirmRequest) => cb(convId, r)
    ipcRenderer.on('agent:confirm', h)
    return () => ipcRenderer.removeListener('agent:confirm', h)
  }
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)
