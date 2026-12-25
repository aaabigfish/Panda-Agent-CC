import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: {} }))
import { fsTools } from '../src/main/tools/fs'

const edit = fsTools.find((t) => t.name === 'fs_edit')!
let dir: string
const ctx = () => ({ settings: { allowedDirs: [dir] }, signal: new AbortController().signal, convId: 'c' }) as never

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fsedit-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('fs_edit on CRLF files', () => {
  it('matches a multi-line old_str written with \\n and keeps CRLF in the result', async () => {
    const p = join(dir, 'a.txt')
    await writeFile(p, 'one\r\ntwo\r\nthree\r\n')
    await edit.run({ path: p, old_str: 'one\ntwo', new_str: 'ONE\nTWO\nextra' }, ctx())
    expect(await readFile(p, 'utf8')).toBe('ONE\r\nTWO\r\nextra\r\nthree\r\n')
  })

  it('writes new lines as CRLF even when old_str is a single line', async () => {
    const p = join(dir, 'd.txt')
    await writeFile(p, 'a\r\nb\r\n')
    await edit.run({ path: p, old_str: 'a', new_str: 'a\nx' }, ctx())
    expect(await readFile(p, 'utf8')).toBe('a\r\nx\r\nb\r\n')
  })

  it('does not convert in a file that mixes line endings', async () => {
    const p = join(dir, 'e.txt')
    await writeFile(p, 'a\r\nb\nc\n')
    await edit.run({ path: p, old_str: 'c', new_str: 'c\nd' }, ctx())
    expect(await readFile(p, 'utf8')).toBe('a\r\nb\nc\nd\n')
  })

  it('leaves LF files and exact matches alone', async () => {
    const p = join(dir, 'b.txt')
    await writeFile(p, 'one\ntwo\n')
    await edit.run({ path: p, old_str: 'one\ntwo', new_str: 'x\ny' }, ctx())
    expect(await readFile(p, 'utf8')).toBe('x\ny\n')
  })

  it('still reports a missing old_str', async () => {
    const p = join(dir, 'c.txt')
    await writeFile(p, 'one\r\ntwo\r\n')
    await expect(edit.run({ path: p, old_str: 'nope\nnope', new_str: '' }, ctx())).rejects.toThrow('未找到')
  })
})
