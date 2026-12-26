import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', async () => {
  const { rm } = await import('fs/promises')
  return { app: { getPath: () => h.userData }, shell: { trashItem: (p: string) => rm(p) } }
})
vi.mock('../src/main/mcp', () => ({ mcpTools: () => [] }))
vi.mock('../src/main/tasks', () => ({}))
vi.mock('../src/main/browser', () => ({}))
vi.mock('../src/main/computer', () => ({ geometry: () => ({}) }))
vi.mock('../src/main/memory', () => ({}))
vi.mock('../src/main/platform', () => ({ OS_NAME: 'test', SHELL_NAME: 'sh', isWin: false, isMac: false }))
vi.mock('../src/main/tools/ssh', () => ({ sshTools: [] }))
vi.mock('../src/main/tools/browser', () => ({ browserTools: [] }))
vi.mock('../src/main/tools/computer', () => ({ computerTools: [] }))
vi.mock('../src/main/tools/shell', () => ({ shellTools: [] }))
vi.mock('../src/main/tools/memory', () => ({ memoryTools: [] }))
vi.mock('../src/main/tools/ask', () => ({ askTools: [] }))

const { findTool } = await import('../src/main/tools')
const { removeBackups } = await import('../src/main/tools/backup')

let base: string
let work: string
const ctx = (convId = 'c') => ({ settings: { allowedDirs: [work] }, signal: new AbortController().signal, convId }) as never
const run = (name: string, args: Record<string, unknown>, convId?: string) => findTool(name)!.run(args, ctx(convId)) as Promise<string>
const read = (p: string) => readFile(p, 'utf8')
const exists = (p: string) => stat(p).then(() => true, () => false)

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'backup-'))
  work = join(base, 'work')
  h.userData = join(base, 'userData')
  await writeFile(join(base, 'placeholder'), '')
  await (await import('fs/promises')).mkdir(work)
})
afterEach(() => rm(base, { recursive: true, force: true }))

describe('fs_undo', () => {
  it('steps back through the edits of a file, one at a time', async () => {
    const p = join(work, 'a.txt')
    await writeFile(p, 'v1')
    await run('fs_edit', { path: p, old_str: 'v1', new_str: 'v2' })
    await run('fs_write', { path: p, content: 'v3' })
    expect(await read(p)).toBe('v3')
    expect(await run('fs_undo', { path: p })).toContain('fs_write 之前')
    expect(await read(p)).toBe('v2')
    await run('fs_undo', { path: p })
    expect(await read(p)).toBe('v1')
    await expect(run('fs_undo', { path: p })).rejects.toThrow('没有这个文件可以撤销的修改')
  })

  it('removes a file that the edit created', async () => {
    const p = join(work, 'new/b.txt')
    await run('fs_write', { path: p, content: 'x' })
    expect(await run('fs_undo', { path: p })).toContain('新建的')
    expect(await exists(p)).toBe(false)
  })

  it('keeps no snapshot of an edit that failed', async () => {
    const p = join(work, 'a.txt')
    await writeFile(p, 'v1')
    await expect(run('fs_edit', { path: p, old_str: 'nope', new_str: 'x' })).rejects.toThrow('未找到')
    await expect(run('fs_undo', { path: p })).rejects.toThrow('没有这个文件可以撤销的修改')
  })

  it('only undoes edits made in the same conversation', async () => {
    const p = join(work, 'a.txt')
    await writeFile(p, 'v1')
    await run('fs_write', { path: p, content: 'v2' }, 'other')
    await expect(run('fs_undo', { path: p })).rejects.toThrow('没有这个文件')
  })

  it('still reports a path outside the allowed directories as the tool would', async () => {
    await expect(run('fs_write', { path: join(base, 'outside.txt'), content: 'x' })).rejects.toThrow('不在允许')
    expect(await exists(join(h.userData, 'backups'))).toBe(false)
  })

  it('drops the oldest snapshots once a conversation holds more than 100 MB of them', async () => {
    const p = join(work, 'big.txt')
    const big = 'x'.repeat(9 * 1024 * 1024)
    for (let i = 0; i < 14; i++) await run('fs_write', { path: p, content: big + i })
    const kept = (await readdir(join(h.userData, 'backups/c'))).filter((f) => f.endsWith('.bak'))
    expect(kept.length).toBeLessThanOrEqual(11)
    expect(kept).toContain('14.bak')
    expect(kept).not.toContain('1.bak')
  })

  it('removes the snapshots with the conversation', async () => {
    const p = join(work, 'a.txt')
    await writeFile(p, 'v1')
    await run('fs_write', { path: p, content: 'v2' })
    expect(await readdir(join(h.userData, 'backups/c'))).toEqual(['1.bak', 'index.json'])
    await removeBackups('c')
    expect(await exists(join(h.userData, 'backups/c'))).toBe(false)
  })
})
