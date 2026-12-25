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

export function truncate(s: string, max = MAX_OUTPUT): string {
  if (s.length <= max) return s
  const half = Math.floor(max / 2)
  return `${s.slice(0, half)}\n\n...[已截断 ${s.length - max} 字符]...\n\n${s.slice(-half)}`
}

/**
 * 边收边截的输出缓冲：只留开头和结尾，内存占用有上限（命令疯狂打日志时不会把全部输出攒在内存里）。
 * toString() 与对完整输出调用 truncate() 的结果相同。
 */
export class OutputBuffer {
  private head = ''
  private rest = ''
  private total = 0
  constructor(private readonly max = MAX_OUTPUT) {}

  push(s: string) {
    this.total += s.length
    const room = Math.floor(this.max / 2) - this.head.length
    if (room > 0) {
      this.head += s.slice(0, room)
      s = s.slice(room)
    }
    this.rest += s
    // 攒到两倍再裁，避免每来一块数据就复制一次
    if (this.rest.length > this.max * 2) this.rest = this.rest.slice(-this.max)
  }

  toString() {
    if (this.total <= this.max) return this.head + this.rest
    return `${this.head}\n\n...[已截断 ${this.total - this.max} 字符]...\n\n${this.rest.slice(-Math.floor(this.max / 2))}`
  }
}
