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
  run(args: any, ctx: ToolContext): Promise<string | ToolOutput>
}

const MAX_OUTPUT = 30000

/**
 * 取开头 / 结尾的 n 个字符，不留下半个代理对（emoji 等）：
 * 落单的半个字符写进请求里，模型接口会当成非法 JSON 拒绝，而且之后每次都失败。
 */
export const cutHead = (s: string, n: number) => s.slice(0, n).replace(/[\ud800-\udbff]$/, '')
const cutTail = (s: string, n: number) => s.slice(-n).replace(/^[\udc00-\udfff]/, '')

export function truncate(s: string, max = MAX_OUTPUT): string {
  if (s.length <= max) return s
  const half = Math.floor(max / 2)
  return `${cutHead(s, half)}\n\n...[已截断 ${s.length - max} 字符]...\n\n${cutTail(s, half)}`
}
