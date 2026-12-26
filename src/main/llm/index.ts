import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import { net } from 'electron'
import type { Attachment, ChatMessage, ImageBlock, ProviderConfig, ThinkingBlock, ThinkingEffort, ToolCall, Usage } from '@shared/types'
import type { ToolDef } from '../tools/types'

// 用 Chromium 网络栈发请求，自动走系统代理（Node 自带的 fetch 不读系统代理）。
// Chromium 不允许手动设置 content-length 等头，否则报 ERR_INVALID_ARGUMENT，需剔除。
const FORBIDDEN_HEADERS = ['content-length', 'connection', 'host', 'transfer-encoding', 'keep-alive']
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const proxyFetch = ((url: any, init: any = {}) => {
  const headers = new Headers(init.headers)
  for (const h of FORBIDDEN_HEADERS) headers.delete(h)
  return net.fetch(typeof url === 'string' ? url : url.toString(), { ...init, headers })
}) as any

/** 从 Provider 的 /models 接口拉取可用模型 ID（Anthropic 与 OpenAI 兼容接口都支持） */
export async function listModels(p: ProviderConfig): Promise<string[]> {
  const ids: string[] = []
  if (p.type === 'anthropic') {
    const client = new Anthropic({ apiKey: p.apiKey, baseURL: p.baseURL || undefined, fetch: proxyFetch, maxRetries: 1 })
    for await (const m of client.models.list({ limit: 100 })) ids.push(m.id)
    return ids // 官方按发布时间倒序，最新在前
  }
  const client = new OpenAI({ apiKey: p.apiKey, baseURL: p.baseURL || undefined, fetch: proxyFetch, maxRetries: 1 })
  for await (const m of client.models.list()) ids.push(m.id)
  return ids.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
}

export interface LLMRequest {
  provider: ProviderConfig
  model: string
  system: string
  messages: ChatMessage[]
  tools: ToolDef[]
  maxTokens: number
  /** 思考强度，默认 off */
  thinking?: ThinkingEffort
  signal: AbortSignal
  onText: (delta: string) => void
  onThinking?: (delta: string) => void
  /** 即将重试时回调（attempt 从 1 开始） */
  onRetry?: (attempt: number, max: number, error: string) => void
}

export interface LLMResult {
  content: string
  thinking?: ThinkingBlock[]
  toolCalls: ToolCall[]
  /** 输出达到 max_tokens 被截断；此时最后一个工具调用的参数可能不完整 */
  truncated?: boolean
  usage?: Usage
}

/** 单次调用内部参数：historyThinking = 是否把历史里的思考内容回传给 API */
type CallReq = LLMRequest & { historyThinking: boolean }

const MAX_RETRIES = 10
/** 各模型实际允许的最大输出 token（从 API 报错中学到），key = providerId::model */
const outputCaps = new Map<string, number>()
/** 不支持思考参数的模型（从 API 报错中学到） */
const noThinking = new Set<string>()

const statusOf = (e: unknown) => (e as { status?: number }).status
const msgOf = (e: unknown) => (e as Error)?.message ?? String(e)
const isThinkingError = (e: unknown) => statusOf(e) === 400 && /thinking|reasoning|signature|budget/i.test(msgOf(e))

// OpenAI 接口限制输出长度的参数有两个名字：老的 max_tokens，和推理模型（o 系列、GPT-5 系列）要求的 max_completion_tokens。
// 用错了直接 400。兼容接口（DeepSeek、通义、本地模型等）大多只认 max_tokens，所以不能一刀切。
type OutputLimitParam = 'max_tokens' | 'max_completion_tokens'

/** 按模型名猜；带服务商前缀的名字（openai/o3、azure/gpt-5）先去掉前缀 */
export function guessOutputLimitParam(model: string): OutputLimitParam {
  return /^(o\d|gpt-5)/i.test(model.slice(model.lastIndexOf('/') + 1)) ? 'max_completion_tokens' : 'max_tokens'
}

/** 报错说的是这个参数名不被接受（而不是数值太大）：该换另一个名字 */
const isOutputLimitParamError = (message: string) =>
  /max_(completion_)?tokens/.test(message) && /unsupported|not supported|unrecognized|unknown|not permitted|unexpected/i.test(message)

/** 按模型名猜错了的模型，实际该用哪个（从 API 报错中学到），key = providerId::model */
const outputLimitParams = new Map<string, OutputLimitParam>()
const outputLimitParamOf = (req: LLMRequest) => outputLimitParams.get(`${req.provider.id}::${req.model}`) ?? guessOutputLimitParam(req.model)

/** 上下文超长（需要压缩后再发） */
export function isContextOverflow(e: unknown) {
  return statusOf(e) === 400 && /context.?length|context.?window|prompt is too long|too many tokens|maximum context|input.*too long/i.test(msgOf(e))
}

/** 从 "max_tokens 超出上限" 的报错里解析出模型上限 */
function parseOutputCap(e: unknown, requested: number): number | undefined {
  if (statusOf(e) !== 400 || !/max_tokens|max_completion_tokens|output tokens|completion tokens/i.test(msgOf(e))) return
  // SDK 的报错信息以状态码开头（"400 Unsupported parameter…"），那个 400 不是上限
  const nums = (msgOf(e).replace(/^\d{3}\b/, '').match(/\d+/g) ?? []).map(Number).filter((n) => n >= 256 && n < requested)
  return nums.length ? Math.max(...nums) : undefined
}

/** 网络错误、限流、服务端错误可重试；参数错误、鉴权错误不重试 */
function retryable(e: unknown) {
  const s = statusOf(e)
  return s === undefined || s === 408 || s === 409 || s === 429 || s >= 500
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'))
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(t), reject(new Error('aborted'))), { once: true })
  })
}

export async function callLLM(req: LLMRequest): Promise<LLMResult> {
  if (!req.provider.apiKey) throw new Error(`Provider "${req.provider.name}" 未配置 API Key，请在设置中填写`)
  const key = `${req.provider.id}::${req.model}`
  let limitParamFlipped = false
  // 思考相关报错的降级：0 正常；1 不回传历史思考内容；2 本次关闭思考
  let fallback = 0
  for (let attempt = 0; ; ) {
    const maxTokens = Math.min(req.maxTokens, outputCaps.get(key) ?? Infinity)
    const thinkingOn = !!req.thinking && req.thinking !== 'off' && fallback < 2 && !noThinking.has(key)
    try {
      const r: CallReq = {
        ...req,
        maxTokens,
        thinking: thinkingOn ? req.thinking : 'off',
        // Anthropic 仅在开启思考时回传思考块；OpenAI 兼容接口（DeepSeek 等）工具循环中需回传 reasoning_content
        historyThinking: fallback === 0 && (req.provider.type !== 'anthropic' || thinkingOn)
      }
      return await (req.provider.type === 'anthropic' ? callAnthropic(r) : callOpenAI(r))
    } catch (e) {
      if (req.signal.aborted) throw e
      const cap = parseOutputCap(e, maxTokens)
      if (cap) {
        outputCaps.set(key, cap)
        continue
      }
      if (isThinkingError(e)) {
        if (fallback === 0 && req.messages.some((m) => m.role === 'assistant' && m.thinking?.length)) {
          fallback = 1
          continue
        }
        if (fallback < 2 && thinkingOn) {
          fallback = 2
          noThinking.add(key)
          continue
        }
      }
      // OpenAI 接口：输出长度的参数名不对，换另一个再试一次
      if (statusOf(e) === 400 && req.provider.type !== 'anthropic' && isOutputLimitParamError(msgOf(e))) {
        if (!limitParamFlipped) {
          limitParamFlipped = true
          outputLimitParams.set(key, outputLimitParamOf(req) === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens')
          continue
        }
        // 两个名字都不行：别把换过去的那个记下来
        outputLimitParams.delete(key)
      }
      if (!retryable(e) || attempt >= MAX_RETRIES) throw e
      attempt++
      req.onRetry?.(attempt, MAX_RETRIES, msgOf(e))
      await sleep(Math.min(1000 * 2 ** (attempt - 1), 30000), req.signal)
    }
  }
}

// ---------------- 附件 ----------------

const fileText = (a: Attachment) => `<file name="${a.name}">\n${a.data}\n</file>`

/** 文本附件拼进正文；图片 / PDF 单独返回 */
function splitAttachments(m: Extract<ChatMessage, { role: 'user' }>) {
  const atts = m.attachments ?? []
  const texts = atts.filter((a) => a.kind === 'text').map(fileText)
  const text = [...texts, m.content].filter(Boolean).join('\n\n') || '(见附件)'
  return { text, binaries: atts.filter((a) => a.kind !== 'text') }
}

// ---------------- Anthropic ----------------

function toAnthropic(messages: ChatMessage[], withThinking: boolean): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = []
  // 仅保留最后一条用户消息之后（本轮工具循环内）的思考块；更早的由 API 自动忽略，回传它们只会触发签名不匹配
  let lastUser = -1
  messages.forEach((m, i) => m.role === 'user' && (lastUser = i))
  for (const [i, m] of messages.entries()) {
    if (m.role === 'user') {
      const { text, binaries } = splitAttachments(m)
      if (!binaries.length) {
        out.push({ role: 'user', content: text })
        continue
      }
      const blocks: Anthropic.ContentBlockParam[] = binaries.map((a) =>
        a.kind === 'pdf'
          ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.data }, title: a.name }
          : { type: 'image', source: { type: 'base64', media_type: a.mediaType as ImageBlock['mediaType'], data: a.data } }
      )
      blocks.push({ type: 'text', text })
      out.push({ role: 'user', content: blocks })
    } else if (m.role === 'assistant') {
      const blocks: Anthropic.ContentBlockParam[] = []
      const thinking = m.thinking ?? []
      // 块必须完整且带签名，缺任何一块（如流式中断）都整体丢弃，否则会报 "preceding thinking block is missing"
      const complete = thinking.every((t) => t.redacted || t.signature)
      if (withThinking && i > lastUser && complete)
        for (const t of thinking) {
          if (t.redacted) blocks.push({ type: 'redacted_thinking', data: t.redacted })
          else blocks.push({ type: 'thinking', thinking: t.text, signature: t.signature! })
        }
      if (m.content) blocks.push({ type: 'text', text: m.content })
      for (const tc of m.toolCalls ?? []) blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args })
      if (!blocks.length) blocks.push({ type: 'text', text: '(空)' })
      out.push({ role: 'assistant', content: blocks })
    } else {
      const text = m.content || '(无输出)'
      const block: Anthropic.ToolResultBlockParam = {
        type: 'tool_result',
        tool_use_id: m.toolCallId,
        content: m.images?.length
          ? [
              { type: 'text', text },
              ...m.images.map((img) => ({
                type: 'image' as const,
                source: { type: 'base64' as const, media_type: img.mediaType, data: img.data }
              }))
            ]
          : text,
        is_error: m.isError
      }
      const last = out[out.length - 1]
      if (last?.role === 'user' && Array.isArray(last.content) && last.content[0]?.type === 'tool_result') {
        last.content.push(block)
      } else {
        out.push({ role: 'user', content: [block] })
      }
    }
  }
  return out
}

/** Anthropic 思考预算；必须小于 max_tokens，且不少于 1024 */
const BUDGET: Record<ThinkingEffort, number> = { off: 0, low: 2048, medium: 8192, high: 24576 }
function thinkingBudget(effort: ThinkingEffort | undefined, maxTokens: number) {
  const b = Math.min(BUDGET[effort ?? 'off'], maxTokens - 1024)
  return b >= 1024 ? b : 0
}

async function callAnthropic(req: CallReq): Promise<LLMResult> {
  const client = new Anthropic({ apiKey: req.provider.apiKey, baseURL: req.provider.baseURL || undefined, fetch: proxyFetch, maxRetries: 0 })
  const budget = thinkingBudget(req.thinking, req.maxTokens)
  const stream = client.messages.stream(
    {
      model: req.model,
      max_tokens: req.maxTokens,
      ...(budget ? { thinking: { type: 'enabled' as const, budget_tokens: budget } } : {}),
      system: req.system,
      messages: toAnthropic(req.messages, req.historyThinking),
      tools: req.tools.length
        ? req.tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.schema as Anthropic.Tool.InputSchema
          }))
        : undefined
    },
    { signal: req.signal }
  )
  stream.on('text', req.onText)
  if (req.onThinking) stream.on('thinking', req.onThinking)
  const msg = await stream.finalMessage()
  let content = ''
  const thinking: ThinkingBlock[] = []
  const toolCalls: ToolCall[] = []
  for (const b of msg.content) {
    if (b.type === 'text') content += b.text
    else if (b.type === 'thinking') thinking.push({ text: b.thinking, signature: b.signature })
    else if (b.type === 'redacted_thinking') thinking.push({ text: '', redacted: b.data })
    else if (b.type === 'tool_use') toolCalls.push({ id: b.id, name: b.name, args: (b.input ?? {}) as Record<string, unknown> })
  }
  const u = msg.usage
  const cacheRead = u.cache_read_input_tokens ?? 0
  const usage: Usage = {
    inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + cacheRead,
    outputTokens: u.output_tokens,
    cacheReadTokens: cacheRead || undefined
  }
  return { content, thinking: thinking.length ? thinking : undefined, toolCalls, truncated: msg.stop_reason === 'max_tokens', usage }
}

// ---------------- OpenAI 兼容（OpenAI / DeepSeek / 其他） ----------------

function toOpenAI(system: string, messages: ChatMessage[], withReasoning: boolean): OpenAI.ChatCompletionMessageParam[] {
  const out: OpenAI.ChatCompletionMessageParam[] = [{ role: 'system', content: system }]
  // DeepSeek 等思考模型：本轮工具循环中（最后一条用户消息之后）需回传 reasoning_content
  let lastUser = -1
  messages.forEach((m, i) => m.role === 'user' && (lastUser = i))
  // OpenAI 的 tool 消息不支持图片：在这批 tool 消息之后补一条带图片的 user 消息
  let pendingImages: OpenAI.ChatCompletionContentPartImage[] = []
  const flush = () => {
    if (!pendingImages.length) return
    out.push({ role: 'user', content: [{ type: 'text', text: '（以上工具返回的截图）' }, ...pendingImages] })
    pendingImages = []
  }
  for (const [i, m] of messages.entries()) {
    if (m.role !== 'tool') flush()
    if (m.role === 'user') {
      // 纯文本时用字符串，兼容不支持多模态数组的接口（如 DeepSeek）
      const { text, binaries } = splitAttachments(m)
      if (!binaries.length) out.push({ role: 'user', content: text })
      else
        out.push({
          role: 'user',
          content: [
            ...binaries.map((a): OpenAI.ChatCompletionContentPart =>
              a.kind === 'pdf'
                ? ({ type: 'file', file: { filename: a.name, file_data: `data:application/pdf;base64,${a.data}` } } as unknown as OpenAI.ChatCompletionContentPart)
                : { type: 'image_url', image_url: { url: `data:${a.mediaType};base64,${a.data}` } }
            ),
            { type: 'text', text }
          ]
        })
    } else if (m.role === 'assistant') {
      const reasoning = withReasoning && i > lastUser && m.toolCalls?.length ? m.thinking?.map((t) => t.text).join('') : ''
      out.push({
        role: 'assistant',
        content: m.content || null,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map((tc) => ({
                id: tc.id,
                type: 'function' as const,
                function: { name: tc.name, arguments: JSON.stringify(tc.args) }
              }))
            }
          : {})
      })
    } else {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content || '(无输出)' })
      for (const img of m.images ?? []) {
        pendingImages.push({ type: 'image_url', image_url: { url: `data:${img.mediaType};base64,${img.data}` } })
      }
    }
  }
  flush()
  return out
}

async function callOpenAI(req: CallReq): Promise<LLMResult> {
  const client = new OpenAI({ apiKey: req.provider.apiKey, baseURL: req.provider.baseURL || undefined, fetch: proxyFetch, maxRetries: 0 })
  const stream = await client.chat.completions.create(
    {
      model: req.model,
      [outputLimitParamOf(req)]: req.maxTokens,
      ...(req.thinking && req.thinking !== 'off' ? { reasoning_effort: req.thinking } : {}),
      stream: true,
      stream_options: { include_usage: true },
      messages: toOpenAI(req.system, req.messages, req.historyThinking),
      tools: req.tools.length
        ? req.tools.map((t) => ({
            type: 'function' as const,
            function: { name: t.name, description: t.description, parameters: t.schema }
          }))
        : undefined
    },
    { signal: req.signal }
  )
  let content = ''
  let reasoning = ''
  const partial: { id: string; name: string; args: string }[] = []
  let usage: Usage | undefined
  let truncated = false
  for await (const chunk of stream) {
    // 开启 include_usage 后，最后一个 chunk 的 choices 为空、只带 usage
    if (chunk.usage) {
      const cached = (chunk.usage as { prompt_tokens_details?: { cached_tokens?: number } }).prompt_tokens_details?.cached_tokens
      usage = {
        inputTokens: chunk.usage.prompt_tokens,
        outputTokens: chunk.usage.completion_tokens,
        cacheReadTokens: cached || undefined
      }
    }
    if (chunk.choices[0]?.finish_reason === 'length') truncated = true
    const delta = chunk.choices[0]?.delta
    if (!delta) continue
    // DeepSeek / Qwen 等返回 reasoning_content，OpenRouter 等返回 reasoning
    const r = (delta as { reasoning_content?: string; reasoning?: string }).reasoning_content ?? (delta as { reasoning?: string }).reasoning
    if (typeof r === 'string' && r) {
      reasoning += r
      req.onThinking?.(r)
    }
    if (delta.content) {
      content += delta.content
      req.onText(delta.content)
    }
    for (const tc of delta.tool_calls ?? []) {
      const p = (partial[tc.index] ??= { id: '', name: '', args: '' })
      if (tc.id) p.id = tc.id
      if (tc.function?.name) p.name += tc.function.name
      if (tc.function?.arguments) p.args += tc.function.arguments
    }
  }
  const toolCalls: ToolCall[] = partial.filter(Boolean).map((p, i) => {
    let args: Record<string, unknown>
    try {
      args = p.args ? JSON.parse(p.args) : {}
    } catch {
      args = { _invalid_json: p.args }
    }
    return { id: p.id || `call_${Date.now()}_${i}`, name: p.name, args }
  })
  return { content, thinking: reasoning ? [{ text: reasoning }] : undefined, toolCalls, truncated, usage }
}
