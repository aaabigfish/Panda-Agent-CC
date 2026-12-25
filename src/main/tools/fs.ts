import { shell } from 'electron'
import { promises as fs } from 'fs'
import { dirname, join, relative, resolve, sep } from 'path'
import type { Settings } from '@shared/types'
import { truncate, type ToolDef } from './types'

const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)

/** 校验路径是否在白名单目录内，返回绝对路径 */
export function checkPath(p: string, settings: Settings): string {
  if (!p) throw new Error('缺少 path 参数')
  const abs = resolve(p)
  const ok = settings.allowedDirs.some((d) => {
    const root = norm(resolve(d))
    const target = norm(abs)
    return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep)
  })
  if (!ok) {
    throw new Error(`路径不在允许的工作目录内: ${abs}\n允许的目录: ${settings.allowedDirs.join(', ') || '(未配置，请在设置中添加)'}`)
  }
  return abs
}

const MAX_READ = 20 * 1024 * 1024

/** 读文本文件：太大或是二进制时报错并提示换用命令，不把整个文件读进内存再切行 */
export async function readText(abs: string): Promise<string> {
  const { size } = await fs.stat(abs)
  if (size > MAX_READ)
    throw new Error(`文件有 ${(size / 1024 / 1024).toFixed(1)} MB，超过 ${MAX_READ / 1024 / 1024} MB 上限。请用 shell_exec 查看需要的部分（如 head、tail、grep、sed -n）`)
  const buf = await fs.readFile(abs)
  // UTF-16 文本里本来就有 NUL，按 BOM 放行
  const utf16 = (buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)
  if (!utf16 && buf.subarray(0, 8192).includes(0)) throw new Error('这是二进制文件，不是文本。需要查看时请用 shell_exec（如 file、xxd、strings）')
  return buf.toString('utf8')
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
      const lines = (await readText(abs)).split(/\r?\n/)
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
      const src = await readText(abs)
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
