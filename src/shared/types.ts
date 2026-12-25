export type ProviderType = 'anthropic' | 'openai'

export interface ProviderConfig {
  id: string
  name: string
  type: ProviderType
  baseURL?: string
  apiKey: string
  models: string[]
  /** PDF 附件怎么发给这个接口：native 发原文件，text 发提取出的文字；不填则按域名判断（官方接口发原文件） */
  pdf?: 'native' | 'text'
}

export interface SshHost {
  id: string
  name: string
  host: string
  port: number
  username: string
  authType: 'key' | 'password'
  privateKeyPath?: string
  passphrase?: string
  password?: string
}

export type PermissionMode = 'auto' | 'ask' | 'deny'

export type Language = 'zh' | 'en'

/** system：跟随操作系统的深浅色 */
export type Theme = 'dark' | 'light' | 'system'

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  dataDir: string
}

export type ThinkingEffort = 'off' | 'low' | 'medium' | 'high'

/** 模型的思考过程；signature / redacted 为 Anthropic 回传所需 */
export interface ThinkingBlock {
  text: string
  signature?: string
  redacted?: string
}

export interface Settings {
  providers: ProviderConfig[]
  activeProviderId: string
  activeModel: string
  systemPrompt: string
  /** 单次回复最大输出 token；超过模型上限时自动降到模型上限 */
  maxTokens: number
  /** 上下文超过该 token 数时自动压缩较早的对话；0 = 不压缩 */
  contextLimit: number
  /** 单次任务最多调用模型的轮数；0 = 不限 */
  maxSteps: number
  /** 思考强度；模型不支持时自动关闭 */
  thinkingEffort: ThinkingEffort
  allowedDirs: string[]
  sshHosts: SshHost[]
  toolPermissions: Record<string, PermissionMode>
  /** 为 true 时"询问"类工具也直接执行（"禁止"仍生效） */
  autoApprove: boolean
  /** 项目会话自动读取和保存项目记忆 */
  autoMemory: boolean
  /** 模型回复使用的语言，自动注入系统提示词 */
  language: Language
  theme: Theme
  /** MCP 配置 JSON 文本，格式同 Claude Desktop：{ "mcpServers": { ... } } */
  mcpConfig: string
}

export interface McpServerStatus {
  name: string
  state: 'connecting' | 'connected' | 'error' | 'disabled'
  error?: string
  tools: string[]
}

export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

/** 单次 LLM 调用的 token 用量；inputTokens 已包含缓存读写部分 */
export interface Usage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
}

export interface ImageBlock {
  mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'
  /** base64，不含 data: 前缀 */
  data: string
}

/** 用户上传的附件 */
export interface Attachment {
  name: string
  kind: 'image' | 'pdf' | 'text'
  mediaType: string
  /** image / pdf 为 base64（不含 data: 前缀）；text 为文件原文 */
  data: string
  size: number
  /** 仅 pdf：提取出的文字层（扫描件没有）。模型或接口不支持原生 PDF 时改发这段文本 */
  text?: string
}

/** ts: 消息产生时间（毫秒时间戳），旧消息可能没有 */
export type ChatMessage =
  | { role: 'user'; content: string; attachments?: Attachment[]; ts?: number }
  | { role: 'assistant'; content: string; thinking?: ThinkingBlock[]; thinkingMs?: number; toolCalls?: ToolCall[]; usage?: Usage; ts?: number }
  | { role: 'tool'; toolCallId: string; name: string; content: string; isError?: boolean; images?: ImageBlock[]; ts?: number }

/** 上下文压缩：messages[0, upto) 已被 summary 替代，不再发给 LLM（界面仍完整显示） */
export interface CompactInfo {
  upto: number
  summary: string
}

export interface BrowserTab {
  id: number
  title: string
  url: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
}

export interface BrowserState {
  /** 浏览器标签页按会话隔离，state 只包含该会话的标签页 */
  convId: string
  tabs: BrowserTab[]
  activeId: number | null
}

/** 后台任务（只保存在内存里，按会话隔离） */
export interface BgTask {
  id: string
  convId: string
  title: string
  command: string
  cwd: string
  startedAt: number
  endedAt?: number
  exitCode?: number | null
  status: 'running' | 'done' | 'failed' | 'killed'
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Project {
  id: string
  name: string
  /** 项目工作目录，第一个为主目录；Agent 只能访问这些目录 */
  dirs: string[]
  createdAt: number
}

/** user：用户的情况和偏好；feedback：对做事方式的反馈；project：目标、决定、约束；reference：外部资源位置 */
export type MemoryType = 'user' | 'feedback' | 'project' | 'reference'

/** 项目记忆：同项目的所有会话共享 */
export interface MemoryInput {
  /** 文件名（不含 .md），小写字母、数字、连字符 */
  name: string
  /** 一句话摘要，注入系统提示词的索引 */
  description: string
  type: MemoryType
  content: string
}

export interface Memory extends MemoryInput {
  path: string
  updatedAt: number
}

export interface Conversation {
  id: string
  /** 无 projectId 的旧会话使用设置里的全局工作目录 */
  projectId?: string
  title: string
  /** 置顶：在所属分组内排在最前 */
  pinned?: boolean
  /** 归档：从项目列表移到侧栏底部的“已归档” */
  archived?: boolean
  createdAt: number
  updatedAt: number
  messages: ChatMessage[]
  compact?: CompactInfo
}

export interface ConversationMeta {
  id: string
  projectId?: string
  title: string
  pinned?: boolean
  archived?: boolean
  updatedAt: number
}

export type ConversationPatch = Partial<Pick<Conversation, 'title' | 'pinned' | 'archived' | 'projectId'>>

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'thinking'; delta: string }
  | { type: 'message'; message: ChatMessage }
  | { type: 'done' }
  | { type: 'error'; error: string }
  /** 重试 / 压缩等进度提示；resetStream 表示丢弃已流式输出的半截内容 */
  | { type: 'status'; text: string; resetStream?: boolean }
  | { type: 'compacted'; compact: CompactInfo }

export interface ConfirmRequest {
  requestId: string
  tool: string
  args: Record<string, unknown>
}

/** ask_user 工具：模型向用户提的选择题 */
export interface AskQuestion {
  question: string
  /** 短标签，如"方案" */
  header?: string
  options: { label: string; description?: string }[]
  multiSelect?: boolean
}

export interface AskRequest {
  requestId: string
  questions: AskQuestion[]
}

/** 每题选中的选项（含"其他"里填写的内容）；null 表示用户跳过 */
export type AskAnswer = string[][] | null

export interface ToolInfo {
  name: string
  description: string
  dangerous: boolean
  /** 来源分组，如 "内置"、"MCP: github" */
  group: string
}
