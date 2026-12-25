import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ shell: {} }))
import { checkPath } from '../src/main/tools/fs'

let base: string
let allowed: string
let outside: string
const check = (p: string) => checkPath(p, { allowedDirs: [allowed] } as never)

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'checkpath-'))
  allowed = join(base, 'work')
  outside = join(base, 'secret')
  await mkdir(allowed)
  await mkdir(outside)
  await writeFile(join(outside, 'key.txt'), 'k')
})
afterEach(() => rm(base, { recursive: true, force: true }))

describe('checkPath', () => {
  it('allows files inside, existing or not yet created', async () => {
    await writeFile(join(allowed, 'a.txt'), '')
    expect(check(join(allowed, 'a.txt'))).toBe(join(allowed, 'a.txt'))
    expect(check(join(allowed, 'new/deep/b.txt'))).toBe(join(allowed, 'new/deep/b.txt'))
    expect(check(allowed)).toBe(allowed)
  })

  it('rejects paths outside and sibling directories sharing a prefix', () => {
    expect(() => check(join(outside, 'key.txt'))).toThrow('不在允许')
    expect(() => check(allowed + '2/x')).toThrow('不在允许')
    expect(() => check(join(allowed, '../secret/key.txt'))).toThrow('不在允许')
  })

  it('rejects a link inside that points to a file or directory outside', async () => {
    await symlink(join(outside, 'key.txt'), join(allowed, 'link.txt'))
    await symlink(outside, join(allowed, 'dir'))
    expect(() => check(join(allowed, 'link.txt'))).toThrow('不在允许')
    expect(() => check(join(allowed, 'dir/key.txt'))).toThrow('不在允许')
    expect(() => check(join(allowed, 'dir/new.txt'))).toThrow('不在允许')
  })

  it('rejects a dangling link whose target would be created outside', async () => {
    await symlink(join(outside, 'not-yet.txt'), join(allowed, 'dangling'))
    expect(() => check(join(allowed, 'dangling'))).toThrow('不在允许')
  })

  it('allows links that stay inside, and an allowed directory that is itself a link', async () => {
    await writeFile(join(allowed, 'a.txt'), '')
    await symlink(join(allowed, 'a.txt'), join(allowed, 'alias'))
    expect(check(join(allowed, 'alias'))).toBe(join(allowed, 'alias'))
    const viaLink = join(base, 'worklink')
    await symlink(allowed, viaLink)
    expect(checkPath(join(viaLink, 'a.txt'), { allowedDirs: [viaLink] } as never)).toBe(join(viaLink, 'a.txt'))
    // 白名单写的是链接、访问用真实路径，也应放行
    expect(checkPath(join(await realpath(allowed), 'a.txt'), { allowedDirs: [viaLink] } as never)).toContain('a.txt')
  })

  it('skips an allowed directory that cannot be resolved', async () => {
    await symlink(join(base, 'loop-b'), join(base, 'loop-a'))
    await symlink(join(base, 'loop-a'), join(base, 'loop-b'))
    await writeFile(join(allowed, 'a.txt'), '')
    expect(checkPath(join(allowed, 'a.txt'), { allowedDirs: [join(base, 'loop-a'), allowed] } as never)).toBe(join(allowed, 'a.txt'))
  })

  it('stops on a link loop instead of recursing forever', async () => {
    await symlink(join(allowed, 'b'), join(allowed, 'a'))
    await symlink(join(allowed, 'a'), join(allowed, 'b'))
    expect(() => check(join(allowed, 'a'))).toThrow()
  })
})
