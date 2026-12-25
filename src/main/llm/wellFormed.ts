/** 落单的代理项：一对代理项（emoji 等 BMP 之外的字符）被从中间切开后剩下的半个 */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

/**
 * 把 value 里所有字符串中落单的代理项换成 �（深入数组和对象，返回副本）。
 *
 * 工具输出、附件文本、网页内容在各处按长度截断时，可能正好切开一个 emoji。含半个字符的请求会被模型接口
 * 当成非法 JSON 拒绝，而这条消息留在对话历史里，之后每次请求都会失败。
 * 所以在发出去之前统一处理，而不是在每个截断的地方各修一次。
 */
export function wellFormed<T>(value: T): T {
  if (typeof value === 'string') return value.replace(LONE_SURROGATE, '\ufffd') as T
  if (Array.isArray(value)) return value.map(wellFormed) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, wellFormed(v)])) as T
  return value
}
