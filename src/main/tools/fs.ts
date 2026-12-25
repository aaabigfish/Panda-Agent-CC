import { shell } from 'electron'
import { promises as fs, readlinkSync, realpathSync } from 'fs'
import { basename, dirname, join, relative, resolve, sep } from 'path'
import type { Settings } from '@shared/types'
import { truncate, type ToolDef } from './types'

const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)

/**
 * 路径实际指向哪里：解析沿途的符号链接。路径还不存在（要新建的文件）时解析到最近的已存在祖先，再接上剩下的部分；
 * 指向不存在目标的链接也要跟过去，否则写入时会顺着它在白名单外建文件。
 */
function realPath(p: string, hops = 0): string {
  try {
    return realpathSync.native(p)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  if (hops > 40) throw new Error(`符号链接层数过多: ${p}`)
  let link: string | undefined
  try {
    link = readlinkSync(p)
  } catch {
    // 不是链接，或路径本身不存在
  }
  if (link !== undefined) return realPath(resolve(dirname(p), link), hops + 1)
  const parent = dirname(p)
  return parent === p ? p : join(realPath(parent, hops + 1), basename(p))
}

/** 校验路径是否在白名单目录内（按解析符号链接后的实际位置判断），返回绝对路径 */
export function checkPath(p: string, settings: Settings): string {
  if (!p) throw new Error('缺少 path 参数')
  const abs = resolve(p)
  const target = norm(realPath(abs))
  const ok = settings.allowedDirs.some((d) => {
    let root: string
    try {
      root = norm(realPath(resolve(d)))
    } catch {
      // 这个目录现在解析不了（没权限、链接成环）：当它不存在，不影响其他目录
      return false
    }
    return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep)
  })
  if (!ok) {
    throw new Error(`路径不在允许的工作目录内: ${abs}\n允许的目录: ${settings.allowedDirs.join(', ') || '(未配置，请在设置中添加)'}`)
  }
  return abs
}

const IGNORED = new Set(['node_modules', '.git', 'out', 'dist', '.next', 'target', 'cache', 'artifacts'])

async function walk(root: string, cur: string, depth: number, out: string[], limit: number) {
  if (out.length >= limit) return
  const entries = await fs.readdir(cur, { withFileTypes: true })
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
  for (const e of entries) {
    if (out.length >= limit) return
    const full = join(cur, e.name)
    const rel = relative(root, full)
    if (e.isDirectory()) {
      out.push(rel + '/')
      if (depth > 1 && !IGNORED.has(e.name)) await walk(root, full, depth - 1, out, limit)
    } else {
      out.push(rel)
    }
  }
}

export const fsTools: ToolDef[] = [
  {
    name: 'fs_list',
    description: '列出目录内容。depth>1 时递归（自动跳过 node_modules/.git 等）。目录以 / 结尾。',
    dangerous: false,
    schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目录绝对路径' },
        depth: { type: 'number', description: '递归深度，默认 1' }
      },
      required: ['path']
    },
    async run({ path, depth = 1 }, { settings }) {
      const abs = checkPath(path, settings)
      const out: string[] = []
      await walk(abs, abs, Math.min(depth, 6), out, 1000)
      return out.length ? out.join('\n') : '(空目录)'
    }
  },
  {
    name: 'fs_read',
    description: '读取文本文件内容，返回带行号的内容。大文件可用 offset/limit 分段读取（按行）。',
    dangerous: false,
    schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件绝对路径' },
        offset: { type: 'number', description: '起始行（从 1 开始）' },
        limit: { type: 'number', description: '读取行数，默认 2000' }
      },
      required: ['path']
    },
    async run({ path, offset = 1, limit = 2000 }, { settings }) {
      const abs = checkPath(path, settings)
      const lines = (await fs.readFile(abs, 'utf8')).split(/\r?\n/)
      const start = Math.max(1, offset)
      const slice = lines.slice(start - 1, start - 1 + limit)
      const body = slice.map((l, i) => `${String(start + i).padStart(5)}| ${l}`).join('\n')
      const more = start - 1 + limit < lines.length ? `\n...(共 ${lines.length} 行，还有更多)` : ''
      return truncate(body + more)
    }
  },
  {
    name: 'fs_write',
    description: '写入文件（不存在则创建，存在则整体覆盖）。自动创建父目录。',
    dangerous: true,
    schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件绝对路径' },
        content: { type: 'string', description: '完整文件内容' }
      },
      required: ['path', 'content']
    },
    async run({ path, content }, { settings }) {
      const abs = checkPath(path, settings)
      await fs.mkdir(dirname(abs), { recursive: true })
      await fs.writeFile(abs, content, 'utf8')
      return `已写入 ${abs}（${Buffer.byteLength(content)} 字节）`
    }
  },
  {
    name: 'fs_edit',
    description: '在文件中把 old_str 精确替换为 new_str。old_str 必须在文件中唯一出现。适合小范围修改。',
    dangerous: true,
    schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_str: { type: 'string', description: '要被替换的原文（需唯一）' },
        new_str: { type: 'string', description: '替换后的内容' }
      },
      required: ['path', 'old_str', 'new_str']
    },
    async run({ path, old_str, new_str }, { settings }) {
      const abs = checkPath(path, settings)
      const src = await fs.readFile(abs, 'utf8')
      const count = src.split(old_str).length - 1
      if (count === 0) throw new Error('old_str 在文件中未找到')
      if (count > 1) throw new Error(`old_str 出现了 ${count} 次，请提供更多上下文使其唯一`)
      await fs.writeFile(abs, src.replace(old_str, () => new_str), 'utf8')
      return `已修改 ${abs}`
    }
  },
  {
    name: 'fs_delete',
    description: '删除文件或目录（移入系统回收站，可恢复）。',
    dangerous: true,
    schema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path']
    },
    async run({ path }, { settings }) {
      const abs = checkPath(path, settings)
      if (settings.allowedDirs.some((d) => norm(resolve(d)) === norm(abs))) throw new Error('不能删除工作目录根')
      await shell.trashItem(abs)
      return `已移入回收站: ${abs}`
    }
  }
]
