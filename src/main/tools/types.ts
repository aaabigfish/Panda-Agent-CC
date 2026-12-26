import type { ImageBlock, Settings } from '@shared/types'

export interface ToolContext {
  settings: Settings
  signal: AbortSignal
  /** 当前会话 ID（浏览器标签页按会话隔离） */
  convId: string
  /** 会话所属项目；未归类会话为空 */
  projectId?: string
}

/** 需要返回图片（如截图）的工具使用该结构 */
export interface ToolOutput {
  content: string
  images?: ImageBlock[]
}

export interface ToolDef {
  name: string
  description: string
  schema: Record<string, unknown>
  /** dangerous 工具默认需要用户确认 */
  dangerous: boolean
  /** 只读、与其他调用互不影响：同一步里有多个这样的调用时可以同时执行 */
  parallel?: boolean
  run(args: any, ctx: ToolContext): Promise<string | ToolOutput>
}

const MAX_OUTPUT = 30000

export function truncate(s: string, max = MAX_OUTPUT): string {
  if (s.length <= max) return s
  const half = Math.floor(max / 2)
  return `${s.slice(0, half)}\n\n...[已截断 ${s.length - max} 字符]...\n\n${s.slice(-half)}`
}
