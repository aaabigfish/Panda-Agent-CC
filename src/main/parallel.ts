import type { ToolCall } from '@shared/types'
import type { ToolDef } from './tools/types'

// 模型一步里常常一次读好几个文件。只读、互不影响的工具调用（ToolDef.parallel）不必一个等一个：
// 连续的几个这样的调用一起开跑，主循环仍按原顺序取结果、逐条写进对话。
// 只合并“连续”的：读调用前面排着一个会改文件的调用时，它必须等那个调用执行完，否则会读到修改前的内容。

type Result = ReturnType<ToolDef['run']>

/**
 * 返回 take(i)：主循环走到第 i 个调用时来取它的结果。
 * 第 i 个调用是一段连续的可并行调用（至少两个）的开头时，这一段在这时一起启动；
 * 不属于这样一段的调用返回 undefined，由主循环照常执行。
 */
export function parallelRuns(calls: ToolCall[], eligible: (call: ToolCall, i: number) => boolean, run: (call: ToolCall) => Result): (i: number) => Result | undefined {
  const started = new Map<number, Result>()
  const ok = (i: number) => i < calls.length && eligible(calls[i], i)
  return (i) => {
    if (!started.has(i)) {
      let end = i
      while (ok(end)) end++
      if (end - i < 2) return undefined
      for (let k = i; k < end; k++) {
        const result = Promise.resolve().then(() => run(calls[k]))
        // 结果要等主循环走到这个调用时才取；在那之前失败不能算“没人处理的拒绝”
        result.catch(() => {})
        started.set(k, result)
      }
    }
    return started.get(i)
  }
}
