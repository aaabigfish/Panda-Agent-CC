import { mkdtemp, rm, truncate, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: {} }))
import { readText } from '../src/main/tools/fs'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fsread-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('readText', () => {
  it('reads ordinary text', async () => {
    const p = join(dir, 'a.txt')
    await writeFile(p, '中文\nabc')
    expect(await readText(p)).toBe('中文\nabc')
  })

  it('refuses a file over the size limit without reading it', async () => {
    const p = join(dir, 'big.log')
    await writeFile(p, '')
    await truncate(p, 21 * 1024 * 1024) // 稀疏文件，不占磁盘
    await expect(readText(p)).rejects.toThrow(/21\.0 MB/)
  })

  it('refuses binary files', async () => {
    const p = join(dir, 'a.png')
    await writeFile(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 13]))
    await expect(readText(p)).rejects.toThrow('二进制')
  })

  it('does not mistake UTF-16 text for binary', async () => {
    const p = join(dir, 'u16.txt')
    await writeFile(p, Buffer.from('\ufeffhello', 'utf16le'))
    await expect(readText(p)).resolves.toBeTypeOf('string')
  })
})
