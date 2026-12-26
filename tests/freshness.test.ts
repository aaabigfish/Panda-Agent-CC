import { mkdtemp, readFile, rm, utimes, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: {} }))
vi.mock('../src/main/mcp', () => ({ mcpTools: () => [] }))
vi.mock('../src/main/tools/ssh', () => ({ sshTools: [] }))
vi.mock('../src/main/tools/browser', () => ({ browserTools: [] }))
vi.mock('../src/main/tools/computer', () => ({ computerTools: [] }))
vi.mock('../src/main/tools/shell', () => ({ shellTools: [] }))
vi.mock('../src/main/tools/memory', () => ({ memoryTools: [] }))
vi.mock('../src/main/tools/ask', () => ({ askTools: [] }))

const { findTool } = await import('../src/main/tools')

let dir: string
let file: string
const ctx = (convId = 'c') => ({ settings: { allowedDirs: [dir] }, signal: new AbortController().signal, convId }) as never
const run = (name: string, args: Record<string, unknown>, convId?: string) => findTool(name)!.run(args, ctx(convId)) as Promise<string>
/** 别人改了文件：内容变了，修改时间也往后走 */
async function changedByOthers(content: string) {
  await writeFile(file, content)
  const later = new Date(Date.now() + 60_000)
  await utimes(file, later, later)
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fresh-'))
  file = join(dir, 'a.txt')
  await writeFile(file, 'one')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('editing a file the model has read', () => {
  it('is refused when the file changed after the read, until it is read again', async () => {
    await run('fs_read', { path: file })
    await changedByOthers('one, edited by the user')
    await expect(run('fs_edit', { path: file, old_str: 'one', new_str: 'two' })).rejects.toThrow('被改过')
    await expect(run('fs_write', { path: file, content: 'mine' })).rejects.toThrow('被改过')
    expect(await readFile(file, 'utf8')).toBe('one, edited by the user')
    await run('fs_read', { path: file })
    await run('fs_edit', { path: file, old_str: 'one', new_str: 'two' })
    expect(await readFile(file, 'utf8')).toBe('two, edited by the user')
  })

  it('allows consecutive edits by the model itself', async () => {
    await run('fs_read', { path: file })
    await run('fs_edit', { path: file, old_str: 'one', new_str: 'two' })
    await run('fs_edit', { path: file, old_str: 'two', new_str: 'three' })
    await run('fs_write', { path: file, content: 'four' })
    expect(await readFile(file, 'utf8')).toBe('four')
  })

  it('does not check files the model never read, or reads made in another conversation', async () => {
    await changedByOthers('one!')
    await run('fs_edit', { path: file, old_str: 'one', new_str: 'two' })
    await run('fs_read', { path: file }, 'other')
    await changedByOthers('two!!')
    await run('fs_edit', { path: file, old_str: 'two', new_str: 'three' }, 'third')
    expect(await readFile(file, 'utf8')).toBe('three!!')
  })

  it('lets the tool report its own errors', async () => {
    await expect(run('fs_write', { path: join(tmpdir(), 'outside.txt'), content: 'x' })).rejects.toThrow('不在允许')
    await run('fs_write', { path: join(dir, 'new.txt'), content: 'x' })
  })
})
