import type { ChatMessage } from '@shared/types'

/**
 * 当前上下文的大致 token 数：最近一次模型调用的真实用量 + 之后新增消息的粗估。
 * 与主进程 agent.ts 的 contextSize 同一思路（那边用它决定何时压缩），这里只用于显示，
 * 所以粗估只算正文，不算附件、工具调用参数和压缩摘要；下一次模型回复后就会被真实用量校正。
 */
function contextTokens(messages: ChatMessage[], from: number): number {
  let later = 0
  for (let i = messages.length - 1; i >= from; i--) {
    const m = messages[i]
    if (m.role === 'assistant' && m.usage) return later + m.usage.inputTokens + m.usage.outputTokens
    later += Math.ceil(m.content.length / 2)
  }
  return later
}

const fmtK = (n: number) => n.toLocaleString('en-US', { notation: 'compact' })

/** 电池样式的会话长度指示：填充越满，离自动压缩越近 */
export default function ContextBattery({ messages, compactUpto, limit }: { messages: ChatMessage[]; compactUpto: number; limit: number }) {
  // 上限为 0 表示不自动压缩，没有“满”的概念
  if (limit <= 0) return null
  const used = contextTokens(messages, compactUpto)
  const ratio = Math.min(1, used / limit)
  const pct = Math.round(ratio * 100)
  const color = ratio >= 0.9 ? 'text-danger' : ratio >= 0.7 ? 'text-warning' : 'text-mute'
  return (
    <div
      className={`h-8 px-1.5 flex items-center gap-1 text-xs tabular-nums ${color}`}
      title={`会话长度：约 ${fmtK(used)} / ${fmtK(limit)} tokens（${pct}%）\n用满后会自动把较早的对话压缩成摘要`}
    >
      <svg width="22" height="12" viewBox="0 0 22 12" fill="none" aria-hidden>
        <rect x="0.75" y="0.75" width="17.5" height="10.5" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
        <rect x="19.5" y="3.5" width="2" height="5" rx="1" fill="currentColor" />
        {ratio > 0 && <rect x="2.75" y="2.75" width={Math.max(1.5, 13.5 * ratio)} height="6.5" rx="1" fill="currentColor" />}
      </svg>
      {pct}%
    </div>
  )
}
