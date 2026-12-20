import type { ConfirmRequest } from '@shared/types'

interface Props {
  req: ConfirmRequest
  onAnswer: (ok: boolean, always?: boolean) => void
}

export default function ConfirmDialog({ req, onAnswer }: Props) {
  const { content, ...rest } = req.args as Record<string, unknown>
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
          <button className="btn mr-auto text-mute" onClick={() => onAnswer(true, true)}>
            始终允许此工具
          </button>
          <button className="btn" onClick={() => onAnswer(false)}>
            拒绝
          </button>
          <button className="btn btn-primary" onClick={() => onAnswer(true)} autoFocus>
            允许
          </button>
        </div>
      </div>
    </div>
  )
}
