import { app, shell } from 'electron'
import { constants, promises as fs } from 'fs'
import { join } from 'path'
import { checkPath } from './fs'
import type { ToolDef } from './types'

// 改文件前留一份快照，fs_undo 用它把文件恢复成修改前的样子。
// 快照按会话存在 userData/backups/{convId}/：index.json 记每次修改，{n}.bak 是修改前的内容。
// 注意快照是被改文件的明文副本（包括 .env 这类文件），留到会话被删除或被更新的快照挤掉为止。

/** 超过这个大小的文件不留快照（这种文件也不该用 fs_write / fs_edit 改） */
const MAX_SIZE = 10 * 1024 * 1024
/** 每个会话最多留多少份、总共多大，超出丢最早的 */
const MAX_ENTRIES = 200
const MAX_TOTAL = 100 * 1024 * 1024

interface Entry {
  n: number
  path: string
  /** 修改前文件是否存在；不存在时没有 .bak，撤销就是把新建的文件移走 */
  existed: boolean
  /** 快照文件的大小 */
  size: number
  tool: string
  ts: number
}

const dirOf = (convId: string) => join(app.getPath('userData'), 'backups', convId)
const bakOf = (convId: string, n: number) => join(dirOf(convId), `${n}.bak`)

async function readIndex(convId: string): Promise<Entry[]> {
  try {
    return JSON.parse(await fs.readFile(join(dirOf(convId), 'index.json'), 'utf8'))
  } catch {
    return []
  }
}
const writeIndex = (convId: string, entries: Entry[]) => fs.writeFile(join(dirOf(convId), 'index.json'), JSON.stringify(entries), 'utf8')

/** 记下 abs 现在的样子；目录、太大的文件不记，返回 undefined */
async function snapshot(convId: string, abs: string, tool: string): Promise<Entry | undefined> {
  const stat = await fs.stat(abs).catch(() => undefined)
  if (stat && (!stat.isFile() || stat.size > MAX_SIZE)) return
  await fs.mkdir(dirOf(convId), { recursive: true })
  const entries = await readIndex(convId)
  const entry: Entry = { n: (entries.at(-1)?.n ?? 0) + 1, path: abs, existed: !!stat, size: stat?.size ?? 0, tool, ts: Date.now() }
  // 文件系统支持时（APFS、btrfs、ReFS）只做写时复制的克隆，不真的拷一遍
  if (stat) await fs.copyFile(abs, bakOf(convId, entry.n), constants.COPYFILE_FICLONE)
  entries.push(entry)
  let total = entries.reduce((sum, e) => sum + e.size, 0)
  while (entries.length > 1 && (entries.length > MAX_ENTRIES || total > MAX_TOTAL)) {
    const old = entries.shift()!
    total -= old.size
    await fs.rm(bakOf(convId, old.n), { force: true })
  }
  await writeIndex(convId, entries)
  return entry
}

/** 去掉一份快照（那次修改没有发生，或已经被撤销） */
async function discard(convId: string, entry: Entry) {
  await writeIndex(convId, (await readIndex(convId)).filter((e) => e.n !== entry.n))
  await fs.rm(bakOf(convId, entry.n), { force: true })
}

/** 包住一个改文件的工具的 run：先留快照再执行；执行失败说明文件没被改，快照作废 */
export function withBackup(run: ToolDef['run'], tool: string): ToolDef['run'] {
  return async (args, ctx) => {
    let entry: Entry | undefined
    try {
      entry = await snapshot(ctx.convId, checkPath(args?.path, ctx.settings), tool)
    } catch {
      // 路径不合法时让工具自己报错；留快照出问题也不该挡住修改
    }
    try {
      return await run(args, ctx)
    } catch (e) {
      if (entry) await discard(ctx.convId, entry).catch(() => {})
      throw e
    }
  }
}

/** 删除会话时调用 */
export const removeBackups = (convId: string) => fs.rm(dirOf(convId), { recursive: true, force: true }).catch(() => {})

export const backupTools: ToolDef[] = [
  {
    name: 'fs_undo',
    description:
      '撤销本会话里对某个文件最近一次的 fs_write / fs_edit：把它恢复成那次修改前的内容（那次修改新建的文件会被移入回收站）。可以连续调用，一次往回撤一步。用户说“撤销刚才的修改”“改回去”时用它，不要凭记忆重写。',
    dangerous: true,
    schema: {
      type: 'object',
      properties: { path: { type: 'string', description: '文件绝对路径' } },
      required: ['path']
    },
    async run({ path }, { settings, convId }) {
      const abs = checkPath(path, settings)
      const entry = (await readIndex(convId)).filter((e) => e.path === abs).pop()
      if (!entry) throw new Error('本会话里没有这个文件可以撤销的修改')
      const when = new Date(entry.ts).toLocaleTimeString('zh-CN')
      if (entry.existed) await fs.copyFile(bakOf(convId, entry.n), abs)
      else if (await fs.stat(abs).catch(() => undefined)) await shell.trashItem(abs)
      await discard(convId, entry)
      return entry.existed ? `已把 ${abs} 恢复成 ${when} 那次 ${entry.tool} 之前的内容` : `${abs} 是 ${when} 那次 ${entry.tool} 新建的，已移入回收站`
    }
  }
]
