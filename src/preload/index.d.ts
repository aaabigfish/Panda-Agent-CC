import type { AgentEvent, AppInfo, AskAnswer, AskRequest, Attachment, BgTask, BrowserState, ConfirmRequest, Conversation, ConversationMeta, ConversationPatch, McpServerStatus, Memory, MemoryInput, Project, ProviderConfig, Rect, Settings, Theme, ToolInfo } from '../shared/types'

export interface BrowserApi {
  getState(convId: string): Promise<BrowserState>
  setBounds(r: Rect | null): Promise<void>
  /** 告诉主进程界面当前显示的会话，只显示该会话的标签页 */
  setConv(convId: string | null): Promise<void>
  newTab(convId: string, url?: string): Promise<number>
  closeTab(id: number): Promise<void>
  activate(id: number): Promise<void>
  navigate(id: number, url: string): Promise<void>
  nav(id: number, action: 'back' | 'forward' | 'reload' | 'stop'): Promise<void>
  onState(cb: (s: BrowserState) => void): () => void
  onShow(cb: (convId: string) => void): () => void
}

export interface TasksApi {
  list(convId: string): Promise<BgTask[]>
  output(id: string): Promise<string>
  kill(id: string): Promise<void>
  killAll(convId: string): Promise<void>
  /** 某个会话的任务列表发生变化 */
  onChanged(cb: (convId: string) => void): () => void
}

export interface Api {
  /** 运行平台：win32 / darwin / linux */
  platform: string
  getSettings(): Promise<Settings>
  saveSettings(s: Settings): Promise<void>
  appInfo(): Promise<AppInfo>
  /** 手动检查更新，结果由主进程弹系统对话框提示 */
  checkUpdate(): Promise<void>
  /** 应用主题：同步窗口背景色和右上角窗口按钮颜色。「跟随系统」由渲染层先换算成深色或浅色 */
  setTheme(theme: Exclude<Theme, 'system'>): Promise<void>
  /** 从 Provider 的 /models 接口拉取模型 ID 列表 */
  listModels(p: ProviderConfig): Promise<string[]>
  listTools(): Promise<ToolInfo[]>
  mcpStatus(): Promise<McpServerStatus[]>
  /** 按已保存的配置重连所有 MCP 服务器 */
  mcpReload(): Promise<void>
  listConversations(): Promise<ConversationMeta[]>
  searchConversations(query: string): Promise<{ id: string; snippet: string }[]>
  getConversation(id: string): Promise<Conversation | null>
  deleteConversation(id: string): Promise<void>
  updateConversation(id: string, patch: ConversationPatch): Promise<void>
  /** 用系统文件管理器打开目录，失败返回错误信息，成功返回空串 */
  openPath(path: string): Promise<string>
  /** 在目录中打开系统终端，失败返回错误信息 */
  openTerminal(dir: string): Promise<string>
  listProjects(): Promise<Project[]>
  saveProject(p: Project): Promise<void>
  /** 同时删除项目下所有会话和记忆 */
  deleteProject(id: string): Promise<void>
  send(convId: string, projectId: string | undefined, text: string, attachments?: Attachment[]): Promise<void>
  /** 会话运行中插话（id 由调用方生成，用于撤回）；返回 false 表示会话已不在运行，应改用 send */
  interject(convId: string, id: string, text: string, attachments?: Attachment[]): Promise<boolean>
  /** 撤回还在排队的插话；返回 false 表示已经交给模型 */
  cancelInterjection(convId: string, id: string): Promise<boolean>
  stop(convId: string): Promise<void>
  confirm(requestId: string, ok: boolean): Promise<void>
  /** 回答 ask_user 工具的提问；null 表示跳过 */
  answer(requestId: string, answer: AskAnswer): Promise<void>
  onAsk(cb: (convId: string, r: AskRequest) => void): () => void
  /** 提问已结束（已回答或运行被中止），界面应移除该卡片 */
  onAskDone(cb: (requestId: string) => void): () => void
  pickDir(): Promise<string | null>
  pickFile(): Promise<string | null>
  browser: BrowserApi
  tasks: TasksApi
  memory: MemoryApi
  onEvent(cb: (convId: string, e: AgentEvent) => void): () => void
  onConfirm(cb: (convId: string, r: ConfirmRequest) => void): () => void
}

export interface MemoryApi {
  /** 按更新时间倒序 */
  list(projectId: string): Promise<Memory[]>
  save(projectId: string, m: MemoryInput): Promise<void>
  /** 移入回收站 */
  remove(projectId: string, name: string): Promise<void>
  onChanged(cb: (projectId: string) => void): () => void
}

declare global {
  interface Window {
    api: Api
  }
}
