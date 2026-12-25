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

/** 等 p 完成；期间用户点了停止就立刻以“已停止”结束，不再等（p 本身不会被取消） */
export function orAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error('已停止'))
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

const MAX_OUTPUT = 30000

export function truncate(s: string, max = MAX_OUTPUT): string {
  if (s.length <= max) return s
  const half = Math.floor(max / 2)
  return `${s.slice(0, half)}\n\n...[已截断 ${s.length - max} 字符]...\n\n${s.slice(-half)}`
}
