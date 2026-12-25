import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, Conversation } from '../src/shared/types'

const userData = mkdtempSync(join(tmpdir(), 'store-test-'))
vi.mock('electron', () => ({ app: { getPath: () => userData } }))
const { deleteConversation, getConversation, listConversations, saveConversation, searchConversations, updateConversation } = await import('../src/main/store')

afterAll(() => rmSync(userData, { recursive: true, force: true }))

const image = 'A'.repeat(5000)
const longText = '文件正文'.repeat(1000)
const conv = (id: string): Conversation => ({
  id,
  title: 't',
  createdAt: 1,
  updatedAt: 2,
  messages: [
    {
      role: 'user',
      content: 'hi',
      attachments: [
        { name: 'big.txt', kind: 'text', mediaType: 'text/plain', data: longText, size: 12000 },
        { name: 'small.txt', kind: 'text', mediaType: 'text/plain', data: 'tiny', size: 4 }
      ]
    },
    { role: 'assistant', content: 'ok' },
    { role: 'tool', toolCallId: 'c1', name: 'shot', content: 'done', images: [{ mediaType: 'image/png', data: image }] }
  ]
})
const rawFile = (id: string) => readFileSync(join(userData, 'conversations', `${id}.json`), 'utf8')
const blobs = (id: string) => readdirSync(join(userData, 'attachments', id))

describe('conversation store', () => {
  it('keeps large attachment and screenshot content out of the conversation file', async () => {
    await saveConversation(conv('c1'))
    expect(rawFile('c1')).not.toContain(image)
    expect(rawFile('c1')).not.toContain(longText)
    expect(rawFile('c1')).toContain('tiny')
    expect(blobs('c1')).toHaveLength(2)
  })

  it('gives the content back when the conversation is loaded', async () => {
    expect(await getConversation('c1')).toEqual(conv('c1'))
  })

  it('moves every large field out, not only data', async () => {
    const c = conv('pdf')
    const text = 'PDF 的文字层'.repeat(500)
    c.messages = [{ role: 'user', content: '', attachments: [{ name: 'a.pdf', kind: 'pdf', mediaType: 'application/pdf', data: image, size: 1, text } as never] }]
    await saveConversation(c)
    expect(rawFile('pdf')).not.toContain(text)
    expect(blobs('pdf')).toHaveLength(2)
    expect((await getConversation('pdf'))!.messages).toEqual(c.messages)
  })

  it('writes the same content once, and does not touch the file again', async () => {
    const c = conv('c2')
    await saveConversation(c)
    const file = join(userData, 'attachments', 'c2', blobs('c2')[0])
    const written = statSync(file).mtimeMs
    await new Promise((r) => setTimeout(r, 20))
    c.messages.push({ role: 'tool', toolCallId: 'c2', name: 'shot', content: 'again', images: [{ mediaType: 'image/png', data: image }] })
    c.messages.push({ role: 'user', content: '', attachments: [{ name: 'again.txt', kind: 'text', mediaType: 'text/plain', data: longText, size: 1 }] })
    await saveConversation(c)
    expect(blobs('c2')).toHaveLength(2)
    expect(statSync(file).mtimeMs).toBe(written)
  })

  it('stores a payload again when the same object is saved under another conversation', async () => {
    const a = conv('twin-a')
    await saveConversation(a)
    await saveConversation({ ...a, id: 'twin-b' })
    expect(await getConversation('twin-b')).toEqual({ ...conv('twin-a'), id: 'twin-b' })
  })

  it('survives a save → load → save round trip', async () => {
    const loaded = (await getConversation('c1'))!
    loaded.messages.push({ role: 'user', content: 'more' })
    await saveConversation(loaded)
    const again = (await getConversation('c1'))!
    expect(again.messages).toHaveLength(4)
    expect(again.messages.slice(0, 3)).toEqual(conv('c1').messages)
  })

  it('still reads old files with inline content, and splits them on the next save', async () => {
    mkdirSync(join(userData, 'conversations'), { recursive: true })
    writeFileSync(join(userData, 'conversations', 'old.json'), JSON.stringify(conv('old')))
    const loaded = (await getConversation('old'))!
    expect(loaded).toEqual(conv('old'))
    await saveConversation(loaded)
    expect(rawFile('old')).not.toContain(image)
    expect(await getConversation('old')).toEqual(conv('old'))
  })

  it('lists and searches conversations without loading their attachments', async () => {
    expect((await listConversations()).map((c) => c.id)).toContain('c1')
    expect(await searchConversations('more')).toEqual([{ id: 'c1', snippet: 'more' }])
  })

  describe('when attachment files have gone missing', () => {
    it('drops the screenshot and replaces the attachment with a note, instead of handing out empty content', async () => {
      await saveConversation(conv('lost'))
      for (const f of blobs('lost')) rmSync(join(userData, 'attachments', 'lost', f))
      const [user, assistant, tool] = (await getConversation('lost'))!.messages as [ChatMessage & { role: 'user' }, ChatMessage, ChatMessage & { role: 'tool' }]
      expect(user.attachments!.map((a) => [a.name, a.kind, a.data])).toEqual([
        ['big.txt', 'text', '（这个附件的内容已丢失，无法读取）'],
        ['small.txt', 'text', 'tiny']
      ])
      expect(assistant).toEqual({ role: 'assistant', content: 'ok' })
      expect(tool.images).toEqual([])
    })

    it('treats any other read failure as an error, not as a lost attachment', async () => {
      await saveConversation(conv('unreadable'))
      const before = rawFile('unreadable')
      // 把附件文件换成同名目录：读它会失败，但不是“文件不存在”
      const file = join(userData, 'attachments', 'unreadable', blobs('unreadable')[0])
      rmSync(file)
      mkdirSync(file)
      await expect(getConversation('unreadable')).rejects.toThrow()
      expect(rawFile('unreadable')).toBe(before)
    })

    it('can still save the conversation afterwards', async () => {
      const loaded = (await getConversation('lost'))!
      await saveConversation(loaded)
      expect((await getConversation('lost'))!.messages).toEqual(loaded.messages)
    })
  })

  describe('a rename while a run is saving', () => {
    it('is not overwritten by the run, and reaches the run’s own copy', async () => {
      const running = conv('busy')
      await saveConversation(running)
      await updateConversation('busy', { title: 'renamed', pinned: true })
      running.messages.push({ role: 'user', content: 'next' })
      await saveConversation(running)
      expect(running.title).toBe('renamed')
      expect(await getConversation('busy')).toMatchObject({ title: 'renamed', pinned: true })
      expect((await getConversation('busy'))!.messages).toHaveLength(4)
    })

    it('never loses the rename or a message, and never corrupts the file, however the two interleave', async () => {
      const running = conv('race')
      await saveConversation(running)
      for (let i = 0; i < 40; i++) {
        running.messages.push({ role: 'assistant', content: `step ${i} ${'x'.repeat(2000)}` })
        await Promise.all([saveConversation(running), updateConversation('race', { title: `title ${i}` }), getConversation('race'), listConversations()])
        const disk = (await getConversation('race'))!
        expect(disk.title).toBe(`title ${i}`)
        expect(disk.messages).toHaveLength(running.messages.length)
      }
    })
  })

  it('removes the attachments with the conversation, also when a save is still in flight', async () => {
    const c = conv('gone')
    await saveConversation(c)
    c.messages.push({ role: 'tool', toolCallId: 'x', name: 'shot', content: '', images: [{ mediaType: 'image/png', data: 'B'.repeat(5000) }] })
    await Promise.all([saveConversation(c), deleteConversation('gone')])
    expect(await getConversation('gone')).toBeNull()
    expect(existsSync(join(userData, 'attachments', 'gone'))).toBe(false)
  })
})
