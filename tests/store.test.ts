import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Conversation } from '../src/shared/types'

const userData = mkdtempSync(join(tmpdir(), 'store-test-'))
vi.mock('electron', () => ({ app: { getPath: () => userData } }))
const { deleteConversation, getConversation, getConversationMeta, saveConversation, updateConversation } = await import('../src/main/store')

afterAll(() => rmSync(userData, { recursive: true, force: true }))

const image = 'A'.repeat(5000)
const conv = (id: string): Conversation => ({
  id,
  title: 't',
  createdAt: 1,
  updatedAt: 2,
  messages: [
    { role: 'user', content: 'hi', attachments: [{ name: 'a.txt', kind: 'text', mediaType: 'text/plain', data: '文件正文', size: 12 }] },
    { role: 'assistant', content: 'ok' },
    { role: 'tool', toolCallId: 'c1', name: 'shot', content: 'done', images: [{ mediaType: 'image/png', data: image }] }
  ]
})
const rawFile = (id: string) => readFileSync(join(userData, 'conversations', `${id}.json`), 'utf8')

describe('conversation store', () => {
  it('keeps attachment and screenshot content out of the conversation file', async () => {
    await saveConversation(conv('c1'))
    expect(rawFile('c1')).not.toContain(image)
    expect(rawFile('c1')).not.toContain('文件正文')
    expect(readdirSync(join(userData, 'attachments', 'c1'))).toHaveLength(2)
  })

  it('gives the content back when the conversation is loaded', async () => {
    expect(await getConversation('c1')).toEqual(conv('c1'))
  })

  it('does not write the same content twice', async () => {
    const c = conv('c2')
    c.messages.push({ role: 'tool', toolCallId: 'c2', name: 'shot', content: 'again', images: [{ mediaType: 'image/png', data: image }] })
    await saveConversation(c)
    await saveConversation(c)
    expect(readdirSync(join(userData, 'attachments', 'c2'))).toHaveLength(2)
  })

  it('survives a save → load → save round trip', async () => {
    const loaded = (await getConversation('c1'))!
    loaded.messages.push({ role: 'user', content: 'more' })
    await saveConversation(loaded)
    expect((await getConversation('c1'))!.messages).toHaveLength(4)
    expect((await getConversation('c1'))!.messages[2]).toEqual(conv('c1').messages[2])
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

  it('reads and patches metadata without touching attachments', async () => {
    await updateConversation('c1', { title: 'renamed', pinned: true })
    expect(await getConversationMeta('c1')).toMatchObject({ id: 'c1', title: 'renamed', pinned: true })
    expect((await getConversation('c1'))!.messages[0]).toEqual(conv('c1').messages[0])
  })

  it('leaves a missing attachment file empty instead of failing', async () => {
    await saveConversation(conv('c3'))
    for (const f of readdirSync(join(userData, 'attachments', 'c3'))) rmSync(join(userData, 'attachments', 'c3', f))
    const loaded = (await getConversation('c3'))!
    expect(loaded.messages[1]).toEqual({ role: 'assistant', content: 'ok' })
    expect((loaded.messages[0] as { attachments: { data: string }[] }).attachments[0].data).toBe('')
  })

  it('removes the attachments with the conversation', async () => {
    await deleteConversation('c1')
    expect(await getConversation('c1')).toBeNull()
    expect(existsSync(join(userData, 'attachments', 'c1'))).toBe(false)
  })
})
