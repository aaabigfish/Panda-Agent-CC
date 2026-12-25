import { memo } from 'react'
import type { ChatMessage } from '@shared/types'

/**
 * 粗估一条消息的 token 数。和主进程 agent.ts 的 estimate 是同一套算法（那边用它决定何时压缩），
 * 两边要一起改；渲染进程不能引用 src/main，所以这里有一份副本。
 */
function estimate(m: ChatMessage): number {
  let chars = m.content.length
  let media = 0
  if (m.role === 'user')
    for (const a of m.attachments ?? []) {
      // PDF 提取出的文字层（text 字段，由“PDF 文字提取”那个改动加入）有的话按文字算，和主进程一致；那个改动没合并时这个字段不存在
      const text = a.kind === 'text' ? a.data : (a as { text?: string }).text
      if (text !== undefined) chars += text.length
      else media += a.kind === 'pdf' ? a.data.length / 400 : 1600
    }
  if (m.role === 'assistant') chars += JSON.stringify(m.toolCalls ?? []).length
  if (m.role === 'tool') media += (m.images?.length ?? 0) * 1600
  return Math.ceil(chars / 2) + media
}

/**
 * 当前上下文的大致 token 数：最近一次模型调用的真实用量 + 之后新增消息的粗估，只看压缩点 from 之后的消息。
 * 没算压缩摘要本身；刚压缩完时沿用的还是压缩前的用量，下一次模型回复后校正。
 */
export function contextTokens(messages: ChatMessage[], from: number): number {
  let later = 0
  for (let i = messages.length - 1; i >= from; i--) {
    const m = messages[i]
    if (m.role === 'assistant' && m.usage) return later + m.usage.inputTokens + m.usage.outputTokens
    later += estimate(m)
  }
  return later
}

const fmtK = (n: number) => n.toLocaleString('en-US', { notation: 'compact' })

/**
 * 电池样式的会话长度指示：填充越满，离自动压缩越近。
 * memo：聊天区每来一个流式片段、每敲一下键盘都会重渲染，消息没变就不必重新估算
 * （接口不返回用量时，估算要把整个会话的工具调用参数都过一遍）。
 */
export default memo(function ContextBattery({ messages, compactUpto, limit }: { messages: ChatMessage[]; compactUpto: number; limit: number }) {
  // 上限为 0 表示不自动压缩，没有“满”的概念
  if (limit <= 0) return null
  const used = contextTokens(messages, compactUpto)
  const ratio = Math.min(1, used / limit)
  const pct = Math.round(ratio * 100)
  const color = ratio >= 0.9 ? 'text-danger' : ratio >= 0.7 ? 'text-warning' : 'text-mute'
  return (
    <div
      className={`h-8 px-1.5 shrink-0 flex items-center gap-1 text-xs tabular-nums ${color}`}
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
})
