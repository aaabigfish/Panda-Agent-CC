import type { ToolCall } from '@shared/types'

// 防止模型原地打转：同一个工具调用（名字和参数都一样）连续失败 MAX_REPEATS 次，这次运行就该停下来等用户。
// 最大步数默认不限，没有这道检查时这种循环会一直跑下去、一直花钱。

export const MAX_REPEATS = 3

/** 每次运行各自计数；用运行的中止信号当 key，运行结束后随它一起被回收 */
const streaks = new WeakMap<AbortSignal, { key: string; count: number }>()

/** 记下一次工具调用的结果；返回 true 表示同一个调用已经连续失败了 MAX_REPEATS 次 */
export function repeatedFailure(run: AbortSignal, call: ToolCall, failed: boolean): boolean {
  if (!failed) {
    streaks.delete(run)
    return false
  }
  const key = `${call.name}\n${JSON.stringify(call.args)}`
  const streak = streaks.get(run)
  const count = streak?.key === key ? streak.count + 1 : 1
  streaks.set(run, { key, count })
  return count >= MAX_REPEATS
}
