import type { ThinkingEffort } from '@shared/types'

// Anthropic 接口开启思考有两种写法，模型只认其中一种，写错直接 400：
//   budget   —— thinking: { type: 'enabled', budget_tokens }           旧模型（Claude 4.5 及更早）
//   adaptive —— thinking: { type: 'adaptive' } + output_config.effort   Opus / Sonnet 4.6 起，Haiku 5 起，Fable / Mythos
// 新模型不接受 budget_tokens，而且默认不返回思考内容，要用 display: 'summarized' 要回摘要，界面上才有东西可看。

export type ThinkingStyle = 'adaptive' | 'budget'

/** 从模型名里读出系列和版本：claude-opus-5-5、claude-sonnet-4.6、us.anthropic.claude-haiku-4-5-20251001-v1:0 …… 版本号是一到两位数字，八位的是日期 */
function parse(model: string): { family: string; major: number; minor: number } | undefined {
  const m = /(opus|sonnet|haiku)-(\d{1,2})(?!\d)(?:[-.](\d{1,2})(?!\d))?/.exec(model.toLowerCase())
  return m ? { family: m[1], major: Number(m[2]), minor: Number(m[3] ?? 0) } : undefined
}

/** 按模型名猜它认哪种写法；认不出来的（第三方中转自己起的名字）按旧写法，猜错时由调用方换另一种再试 */
export function guessThinkingStyle(model: string): ThinkingStyle {
  if (/fable|mythos/i.test(model)) return 'adaptive'
  const v = parse(model)
  if (!v) return 'budget'
  // Haiku 从 5.0 起，Opus / Sonnet 从 4.6 起
  return v.major * 100 + v.minor >= (v.family === 'haiku' ? 500 : 406) ? 'adaptive' : 'budget'
}

/** 要不要带 display: 'summarized'。这个字段是 4.7 才有的；4.6 本来就默认返回摘要，带上反而可能被拒 */
export function wantsSummarizedDisplay(model: string): boolean {
  const v = parse(model)
  return !(v && v.family !== 'haiku' && v.major === 4 && v.minor === 6)
}

/** 报错说的是思考参数的写法不对（而不是历史里的思考块有问题）：该换另一种写法 */
export const isThinkingStyleError = (message: string) => /budget_tokens|adaptive|output_config|effort|thinking\.type/i.test(message) && !/signature/i.test(message)

/**
 * 请求里与思考有关的字段。effort 为 off 时什么都不带，由模型按自己的默认来（新模型默认就会思考，而且关不掉）。
 * budget：旧写法用的 token 预算，0 表示 max_tokens 太小放不下。display：是否要求返回思考摘要。
 */
export function thinkingFields(style: ThinkingStyle, effort: ThinkingEffort | undefined, budget: number, display: boolean): Record<string, unknown> {
  if (!effort || effort === 'off') return {}
  if (style === 'adaptive') return { thinking: { type: 'adaptive', ...(display ? { display: 'summarized' } : {}) }, output_config: { effort } }
  return budget ? { thinking: { type: 'enabled', budget_tokens: budget } } : {}
}
