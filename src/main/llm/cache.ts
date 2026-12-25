import type Anthropic from '@anthropic-ai/sdk'

// Anthropic 的 prompt 缓存按前缀匹配，顺序是 tools → system → messages。
// 放两个断点：system 末尾（连同工具定义一起缓存）和最后一条消息的最后一块（整段历史）。
// 工具循环里每一步只多出上一步的回答和工具结果，之前的部分按缓存价（约一折）计费。
// 前缀里任何一处变化都会让它之后的缓存失效，所以系统提示里不能放每次都变的内容（见 agent.ts 里的当前时间）。

const EPHEMERAL = { type: 'ephemeral' as const }

export function withCache<T extends Pick<Anthropic.MessageCreateParams, 'system' | 'messages'>>(params: T, enabled = true): T {
  if (!enabled) return params
  const messages = params.messages.slice()
  const last = messages[messages.length - 1]
  if (last) {
    const blocks: Anthropic.ContentBlockParam[] = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content.slice()
    const tail = blocks[blocks.length - 1]
    // 思考块不能带断点；最后一条总是用户消息或工具结果，这里只是防御
    if (tail && tail.type !== 'thinking' && tail.type !== 'redacted_thinking') {
      blocks[blocks.length - 1] = { ...tail, cache_control: EPHEMERAL }
      messages[messages.length - 1] = { ...last, content: blocks }
    }
  }
  const system = typeof params.system === 'string' && params.system ? [{ type: 'text' as const, text: params.system, cache_control: EPHEMERAL }] : params.system
  return { ...params, system, messages }
}
