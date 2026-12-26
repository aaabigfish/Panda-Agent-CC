import { mkdir, mkdtemp, rm, symlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: {} }))
import { globMatcher, searchTools } from '../src/main/tools/search'

const tool = (name: string) => searchTools.find((t) => t.name === name)!
let dir: string
const ctx = (signal = new AbortController().signal) => ({ settings: { allowedDirs: [dir] }, signal, convId: 'c' }) as never
const search = (args: Record<string, unknown>) => tool('fs_search').run({ path: dir, ...args }, ctx()) as Promise<string>
const find = (args: Record<string, unknown>) => tool('fs_find').run({ path: dir, ...args }, ctx()) as Promise<string>

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'search-'))
  await mkdir(join(dir, 'src/util'), { recursive: true })
  await mkdir(join(dir, 'node_modules/pkg'), { recursive: true })
  await writeFile(join(dir, 'src/a.ts'), 'export function alpha() {}\r\nconst x = 1\r\n// 调用 alpha()\r\n')
  await writeFile(join(dir, 'src/util/b.tsx'), 'import { alpha } from "../a"\nexport const Beta = () => alpha()\n')
  await writeFile(join(dir, 'README.md'), '# Alpha project\n')
  await writeFile(join(dir, 'node_modules/pkg/index.js'), 'function alpha() {}\n')
  await writeFile(join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0, 0, 0x61, 0x6c, 0x70, 0x68, 0x61]))
  await writeFile(join(dir, 'big.txt'), 'alpha\n' + 'x'.repeat(2 * 1024 * 1024))
  await symlink(join(dir, 'src'), join(dir, 'link'))
})
afterAll(() => rm(dir, { recursive: true, force: true }))

describe('globMatcher', () => {
  it.each([
    ['*.ts', 'src/a.ts', true],
    ['*.ts', 'src/util/b.tsx', false],
    ['*.{ts,tsx}', 'src/util/b.tsx', true],
    ['src/*.ts', 'src/util/c.ts', false],
    ['src/**/*.tsx', 'src/util/b.tsx', true],
    ['**/*.ts', 'a.ts', true],
    ['README*', 'docs/README.md', true],
    ['a?.ts', 'ab.ts', true],
    ['a.b', 'axb', false]
  ])('%s vs %s → %s', (glob, rel, expected) => expect(globMatcher(glob)(rel)).toBe(expected))
})

describe('fs_search', () => {
  it('lists matching lines with path and line number, skipping ignored dirs, binaries, big files and links', async () => {
    expect((await search({ pattern: 'alpha' })).split('\n')).toEqual([
      'src/a.ts:1: export function alpha() {}',
      'src/a.ts:3: // 调用 alpha()',
      'src/util/b.tsx:1: import { alpha } from "../a"',
      'src/util/b.tsx:2: export const Beta = () => alpha()'
    ])
  })

  it('supports regex, case-insensitive search and a glob filter', async () => {
    expect(await search({ pattern: 'function\\s+\\w+', glob: '*.ts' })).toBe('src/a.ts:1: export function alpha() {}')
    expect(await search({ pattern: 'ALPHA', ignoreCase: true, glob: '*.md' })).toBe('README.md:1: # Alpha project')
  })

  it('searches literally when the pattern is not a valid regex', async () => {
    expect(await search({ pattern: 'alpha(' })).toContain('src/a.ts:1')
  })

  it('gives up on a regex that backtracks forever instead of hanging the app', async () => {
    await writeFile(join(dir, 'src/evil.txt'), 'a'.repeat(40) + 'b\n')
    const t0 = Date.now()
    await expect(search({ pattern: '(a+)+$', glob: 'evil.txt' })).rejects.toThrow('太慢')
    expect(Date.now() - t0).toBeLessThan(5000)
    await rm(join(dir, 'src/evil.txt'))
    // 看起来像、其实没问题的写法照常工作
    expect(await search({ pattern: '(alpha)+\\(\\) \\{' })).toContain('src/a.ts:1')
  })

  it('says so when nothing matches or when there is more than the limit', async () => {
    expect(await search({ pattern: 'no-such-thing' })).toBe('(没有匹配)')
    const out = await search({ pattern: 'alpha', maxResults: 2 })
    expect(out.split('\n').slice(0, 2)).toHaveLength(2)
    expect(out).toContain('只列出前 2 行')
  })

  it('accepts a single file as the path', async () => {
    expect(await search({ pattern: 'const', path: join(dir, 'src/a.ts') })).toContain(':2: const x = 1')
  })

  it('refuses a path outside the allowed directories', async () => {
    await expect(search({ pattern: 'x', path: tmpdir() })).rejects.toThrow('不在允许')
  })
})

describe('fs_find', () => {
  it('finds files by name or by relative path', async () => {
    expect(await find({ pattern: '*.ts*' })).toBe('src/a.ts\nsrc/util/b.tsx')
    expect(await find({ pattern: 'src/*/*.tsx' })).toBe('src/util/b.tsx')
    expect(await find({ pattern: '*.js' })).toBe('(没有匹配的文件)')
  })

  it('stops when the run is stopped', async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(tool('fs_find').run({ path: dir, pattern: '*' }, ctx(ac.signal))).rejects.toThrow('已停止')
  })
})
