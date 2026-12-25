import { commandPrefix } from '@shared/commands'
import type { ConfirmRequest } from '@shared/types'

export type ConfirmAnswer = 'deny' | 'once' | 'tool' | 'command' | 'all'

interface Props {
  req: ConfirmRequest
  /** prefix：选「始终允许某前缀的命令」时要放行的前缀 */
  onAnswer: (a: ConfirmAnswer, prefix?: string) => void
}

export default function ConfirmDialog({ req, onAnswer }: Props) {
  const { content, ...rest } = req.args as Record<string, unknown>
  // 只有 shell_exec 的简单命令能按前缀放行；带管道、串联的命令没有这个按钮
  const prefix = req.tool === 'shell_exec' && typeof rest.command === 'string' ? commandPrefix(rest.command) : undefined
  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px] flex items-center justify-center z-50">
      <div className="bg-bg border border-line rounded-2xl w-[640px] max-h-[80vh] flex flex-col shadow-2xl">
        <div className="px-5 py-3 border-b border-line font-semibold">
          需要确认：<span className="font-mono text-accent">{req.tool}</span>
        </div>
        <div className="p-5 overflow-auto space-y-3">
          <pre className="font-mono text-xs whitespace-pre-wrap bg-panel rounded p-3">{JSON.stringify(rest, null, 2)}</pre>
          {typeof content === 'string' && (
            <>
              <div className="text-mute text-xs">写入内容：</div>
              <pre className="font-mono text-xs whitespace-pre-wrap bg-panel rounded p-3 max-h-80 overflow-auto">{content}</pre>
            </>
          )}
        </div>
        <div className="px-5 py-3 border-t border-line flex justify-end gap-2">
          <button className="btn text-mute" onClick={() => onAnswer('tool')}>
            始终允许此工具
          </button>
          {prefix && (
            <button
              className="btn text-mute min-w-0 truncate"
              onClick={() => onAnswer('command', prefix)}
              title={`以后以 ${prefix} 开头的单条命令直接执行；带管道、分号等的命令仍会询问。可在 设置 → 工具权限 中修改`}
            >
              始终允许 <span className="font-mono">{prefix}</span> 命令
            </button>
          )}
          <span className="mr-auto" />
          <button className="btn" onClick={() => onAnswer('deny')}>
            拒绝
          </button>
          <button className="btn" onClick={() => onAnswer('once')}>
            仅本次
          </button>
          <button className="btn btn-primary" onClick={() => onAnswer('all')} autoFocus title="之后所有工具都直接执行，可在 设置 → 工具权限 中关闭">
            全部允许，不再询问
          </button>
        </div>
      </div>
    </div>
  )
}
