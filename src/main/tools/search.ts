import { promises as fs } from 'fs'
import { join, relative, sep } from 'path'
import { runInNewContext } from 'vm'
import { checkPath, IGNORED } from './fs'
import { truncate, type ToolDef } from './types'

// 搜索工具：不靠 shell_exec 跑 grep / find（那要逐次确认，Windows 上命令还不一样），只读、不用确认。

/** 单个文件超过这个大小就不搜内容（多半是生成物或数据） */
const MAX_FILE = 2 * 1024 * 1024
/** 一次最多走过多少个目录项，防止在很大的目录树里跑太久 */
const MAX_ENTRIES = 50_000
/** 一行只匹配、只返回前这么多字符（压缩过的单行文件） */
const MAX_LINE = 2000
/** 一个文件最多匹配这么久。正则是模型写的，(a+)+ 这类写法碰上不匹配的长行会回溯到天荒地老 */
const MATCH_TIMEOUT_MS = 1000

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** glob → 正则：* 不跨目录，** 跨目录，? 一个字符，{a,b} 多选一。匹配用 / 分隔的相对路径 */
export function globToRegExp(glob: string): RegExp {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '?') re += '[^/]'
    else if (c === '*') {
      if (glob[i + 1] !== '*') re += '[^/]*'
      else if (glob[i + 2] === '/') {
        re += '(?:.*/)?'
        i += 2
      } else {
        re += '.*'
        i++
      }
    } else if (c === '{' && glob.includes('}', i)) {
      const end = glob.indexOf('}', i)
      re += `(?:${glob.slice(i + 1, end).split(',').map(escape).join('|')})`
      i = end
    } else re += escape(c)
  }
  return new RegExp(`^${re}$`, process.platform === 'win32' ? 'i' : '')
}

/** 不带 / 的 glob 只看文件名（*.ts 匹配任何目录下的 ts 文件），带 / 的看整个相对路径 */
export function globMatcher(glob: string | undefined): (rel: string) => boolean {
  if (!glob) return () => true
  const re = globToRegExp(glob)
  return glob.includes('/') ? (rel) => re.test(rel) : (rel) => re.test(rel.slice(rel.lastIndexOf('/') + 1))
}

/**
 * lines 里匹配 re 的行号（从 0 开始）。
 * 放在 vm 里执行是为了能超时：搜索在主进程里同步跑，正则卡住时整个应用都会没有响应，而 vm 的 timeout 能打断正在回溯的正则。
 */
export function matchingLines(re: RegExp, lines: string[]): number[] {
  try {
    return runInNewContext('lines.flatMap((line, i) => (re.test(line) ? [i] : []))', { re, lines }, { timeout: MATCH_TIMEOUT_MS })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new Error('这个正则太慢，已中止。多半是括号里外都有重复（如 (a+)+），请写得更具体')
    throw e
  }
}

interface Walk {
  /** 找到的文件：相对 root 的路径，用 / 分隔 */
  files: AsyncGenerator<{ abs: string; rel: string }>
  /** 因为目录项太多而提前停下 */
  cutOff: () => boolean
}

/** 逐个给出 root 下的文件。跳过 node_modules 等目录，也不跟符号链接走（它可能指到允许的目录之外） */
function walk(root: string, signal: AbortSignal): Walk {
  let seen = 0
  let cut = false
  async function* visit(dir: string): AsyncGenerator<{ abs: string; rel: string }> {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    // 只为了每次结果顺序一致，不需要按语言习惯排
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const e of entries) {
      if (signal.aborted) throw new Error('已停止')
      if (cut || ++seen > MAX_ENTRIES) {
        cut = true
        return
      }
      const abs = join(dir, e.name)
      if (e.isDirectory()) {
        if (!IGNORED.has(e.name)) yield* visit(abs)
      } else if (e.isFile()) yield { abs, rel: relative(root, abs).split(sep).join('/') }
    }
  }
  return { files: visit(root), cutOff: () => cut }
}

/** 文本文件的内容；太大、读不了或是二进制时返回 undefined */
async function readText(abs: string): Promise<string | undefined> {
  try {
    if ((await fs.stat(abs)).size > MAX_FILE) return
    const buf = await fs.readFile(abs)
    return buf.subarray(0, 8192).includes(0) ? undefined : buf.toString('utf8')
  } catch {
    return
  }
}

function needPattern(pattern: unknown): asserts pattern is string {
  if (typeof pattern !== 'string' || !pattern) throw new Error('缺少 pattern 参数')
}
const clampResults = (n: unknown, fallback: number) => Math.min(Math.max(1, Number(n) || fallback), 1000)
/** 结果加上“没列全”的说明；和其他工具一样受输出长度上限约束 */
const report = (out: string[], empty: string, notes: (string | false)[]) => {
  const shown = notes.filter(Boolean)
  return truncate((out.length ? out.join('\n') : empty) + (shown.length ? `\n\n[${shown.join('；')}]` : ''))
}

export const searchTools: ToolDef[] = [
  {
    name: 'fs_search',
    description:
      '在目录下的文本文件里按正则搜索内容，返回 路径:行号: 该行。找函数定义、引用、报错文字等都先用它，不要用 shell_exec 跑 grep。自动跳过 node_modules/.git 等目录、二进制文件和超过 2MB 的文件。',
    dangerous: false,
    schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '正则表达式（JavaScript 语法）；写错时按普通文字搜索' },
        path: { type: 'string', description: '要搜索的目录（或单个文件）的绝对路径' },
        glob: { type: 'string', description: '只搜文件名或相对路径匹配的文件，如 *.ts、src/**/*.{ts,tsx}' },
        ignoreCase: { type: 'boolean', description: '忽略大小写' },
        maxResults: { type: 'number', description: '最多返回多少行，默认 100' }
      },
      required: ['pattern', 'path']
    },
    async run({ pattern, path, glob, ignoreCase, maxResults }, { settings, signal }) {
      const root = checkPath(path, settings)
      needPattern(pattern)
      const flags = ignoreCase ? 'i' : ''
      let re: RegExp
      try {
        re = new RegExp(pattern, flags)
      } catch {
        re = new RegExp(escape(pattern), flags)
      }
      const limit = clampResults(maxResults, 100)
      const out: string[] = []
      let more = false
      const search = async (abs: string, rel: string) => {
        const text = await readText(abs)
        if (text === undefined) return
        const lines = text.split(/\r?\n/).map((l) => l.slice(0, MAX_LINE))
        for (const i of matchingLines(re, lines)) {
          if (out.length >= limit) {
            more = true
            return
          }
          out.push(`${rel}:${i + 1}: ${lines[i].length > 300 ? `${lines[i].slice(0, 300)}…` : lines[i].trim()}`)
        }
      }
      let cutOff = false
      if ((await fs.stat(root)).isFile()) await search(root, root)
      else {
        const wanted = globMatcher(glob)
        const w = walk(root, signal)
        for await (const f of w.files) {
          if (wanted(f.rel)) await search(f.abs, f.rel)
          if (more) break
        }
        cutOff = w.cutOff()
      }
      return report(out, '(没有匹配)', [more && `只列出前 ${limit} 行，还有更多：缩小 path / glob 或换更具体的 pattern`, cutOff && '目录太大，没有搜完：请缩小 path'])
    }
  },
  {
    name: 'fs_find',
    description: '按文件名找文件：列出目录下文件名或相对路径匹配 glob 的文件。自动跳过 node_modules/.git 等目录。',
    dangerous: false,
    schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'glob，如 *.test.ts、**/config/*.json、README*；不带 / 时只匹配文件名' },
        path: { type: 'string', description: '要查找的目录的绝对路径' },
        maxResults: { type: 'number', description: '最多返回多少个，默认 200' }
      },
      required: ['pattern', 'path']
    },
    async run({ pattern, path, maxResults }, { settings, signal }) {
      const root = checkPath(path, settings)
      needPattern(pattern)
      const limit = clampResults(maxResults, 200)
      const wanted = globMatcher(pattern)
      const out: string[] = []
      let more = false
      const w = walk(root, signal)
      for await (const f of w.files) {
        if (!wanted(f.rel)) continue
        if (out.length >= limit) {
          more = true
          break
        }
        out.push(f.rel)
      }
      return report(out, '(没有匹配的文件)', [more && `只列出前 ${limit} 个，还有更多`, w.cutOff() && '目录太大，没有找完：请缩小 path'])
    }
  }
]
