import { promises as fs } from 'fs'
import { checkPath } from './fs'
import type { ToolDef } from './types'

// 模型读过一个文件之后，用户或某条命令可能又改了它。这时再按旧内容去改，要么匹配不上，
// 要么（fs_write）直接把别人的改动盖掉。这里记下模型最后一次看到文件时的修改时间，改之前对一下。

/** 会话 + 路径 → 模型最后一次读 / 写它时文件的样子 */
const seen = new Map<string, string>()
const MAX_SEEN = 5000
const keyOf = (convId: string, abs: string) => `${convId}\n${abs}`

/** 文件现在的样子：修改时间加大小（有的文件系统修改时间只精确到秒）；文件不存在时为 undefined */
const stampOf = (abs: string) => fs.stat(abs).then((s) => `${s.mtimeMs}:${s.size}`, () => undefined)

async function remember(convId: string, abs: string) {
  const key = keyOf(convId, abs)
  const stamp = await stampOf(abs)
  seen.delete(key) // 重新插到最后，最久没碰的排在最前
  if (stamp === undefined) return
  seen.set(key, stamp)
  if (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value!)
}

/** 包住读文件的工具：读完记下文件当时的修改时间 */
export function tracksRead(run: ToolDef['run']): ToolDef['run'] {
  return async (args, ctx) => {
    const out = await run(args, ctx)
    await remember(ctx.convId, checkPath(args.path, ctx.settings))
    return out
  }
}

/** 包住改文件的工具：模型读过这个文件、之后它又被别人改了，就不改，让模型先重新读 */
export function requiresFresh(run: ToolDef['run']): ToolDef['run'] {
  return async (args, ctx) => {
    let abs: string | undefined
    try {
      abs = checkPath(args?.path, ctx.settings)
    } catch {
      // 路径不合法时让工具自己报错
    }
    if (abs) {
      const last = seen.get(keyOf(ctx.convId, abs))
      const now = await stampOf(abs)
      if (last !== undefined && now !== undefined && now !== last)
        throw new Error('这个文件在你上次读取之后被改过（用户或某条命令改的）。先用 fs_read 重新读取，再基于最新内容修改')
    }
    const out = await run(args, ctx)
    if (abs) await remember(ctx.convId, abs)
    return out
  }
}
