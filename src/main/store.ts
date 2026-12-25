import { createHash } from 'crypto'
import { app } from 'electron'
import { promises as fs } from 'fs'
import { join } from 'path'
import type { ChatMessage, Conversation, ConversationMeta, ConversationPatch, Project } from '@shared/types'

const dir = () => join(app.getPath('userData'), 'conversations')
const projectsFile = () => join(app.getPath('userData'), 'projects.json')

export async function listConversations(): Promise<ConversationMeta[]> {
  await fs.mkdir(dir(), { recursive: true })
  const files = (await fs.readdir(dir())).filter((f) => f.endsWith('.json'))
  const metas = await Promise.all(
    files.map(async (f): Promise<ConversationMeta | null> => {
      try {
        const c = JSON.parse(await fs.readFile(join(dir(), f), 'utf8')) as Conversation
        return { id: c.id, projectId: c.projectId, title: c.title, pinned: c.pinned, archived: c.archived, updatedAt: c.updatedAt }
      } catch {
        return null
      }
    })
  )
  return metas.filter((m): m is ConversationMeta => !!m).sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 按标题和消息内容搜索会话，返回命中的会话 ID 及内容片段（标题命中时片段为空） */
export async function searchConversations(query: string): Promise<{ id: string; snippet: string }[]> {
  const q = query.trim().toLowerCase()
  if (!q) return []
  await fs.mkdir(dir(), { recursive: true })
  const files = (await fs.readdir(dir())).filter((f) => f.endsWith('.json'))
  const hits = await Promise.all(
    files.map(async (f) => {
      try {
        const c = JSON.parse(await fs.readFile(join(dir(), f), 'utf8')) as Conversation
        if (c.title?.toLowerCase().includes(q)) return { id: c.id, snippet: '' }
        for (const m of c.messages) {
          if (m.role === 'tool' || !m.content) continue
          const i = m.content.toLowerCase().indexOf(q)
          if (i < 0) continue
          const start = Math.max(0, i - 20)
          const text = m.content.slice(start, i + q.length + 60).replace(/\s+/g, ' ')
          return { id: c.id, snippet: (start > 0 ? '…' : '') + text }
        }
      } catch {
        /* 跳过损坏的文件 */
      }
      return null
    })
  )
  return hits.filter((h): h is { id: string; snippet: string } => !!h)
}

// ---------------- 附件 / 截图单独存放 ----------------
// 附件和工具截图（base64，动辄几 MB）不写进会话 JSON，而是按内容哈希存成
// userData/attachments/{会话 ID}/{哈希}，JSON 里只留 ref。
// 运行中每推进一步都要重写会话文件，这样每步读写的只有文字部分。
// 旧版会话文件里内联的 data 照常读取，下次保存时自动拆出去。

const blobDir = (convId: string) => join(app.getPath('userData'), 'attachments', convId)

/** 带大块内容的对象：用户附件（data 为 base64 或文本）和工具截图（data 为 base64） */
type Blob = { data?: string; ref?: string }
const blobsOf = (m: ChatMessage): Blob[] => (m.role === 'user' ? (m.attachments ?? []) : m.role === 'tool' ? (m.images ?? []) : [])
const withBlobs = (m: ChatMessage, blobs: Blob[]): ChatMessage =>
  m.role === 'user' ? { ...m, attachments: blobs as typeof m.attachments } : m.role === 'tool' ? { ...m, images: blobs as typeof m.images } : m

/** 已写盘的内容：同一个对象在一次运行里会被保存很多遍，哈希和写盘都只做一次 */
const stored = new WeakMap<Blob, string>()

async function storeBlob(convId: string, b: Blob): Promise<string> {
  let ref = stored.get(b)
  if (!ref) {
    const data = b.data ?? ''
    ref = createHash('sha256').update(data).digest('hex').slice(0, 32)
    await fs.mkdir(blobDir(convId), { recursive: true })
    await fs.writeFile(join(blobDir(convId), ref), data, 'utf8')
    stored.set(b, ref)
  }
  return ref
}

/** 会话文件原样内容：附件可能是 ref，也可能是旧版内联的 data */
async function readRaw(id: string): Promise<Conversation | null> {
  try {
    return JSON.parse(await fs.readFile(join(dir(), `${id}.json`), 'utf8'))
  } catch {
    return null
  }
}

const writeRaw = (c: Conversation) => fs.writeFile(join(dir(), `${c.id}.json`), JSON.stringify(c), 'utf8')

/** 只读标题、置顶、归档等信息，不加载附件 */
export async function getConversationMeta(id: string): Promise<ConversationMeta | null> {
  const c = await readRaw(id)
  return c && { id: c.id, projectId: c.projectId, title: c.title, pinned: c.pinned, archived: c.archived, updatedAt: c.updatedAt }
}

/** 完整会话，附件和截图的内容已读回 */
export async function getConversation(id: string): Promise<Conversation | null> {
  const c = await readRaw(id)
  if (!c) return null
  await Promise.all(
    c.messages.flatMap(blobsOf).map(async (b) => {
      if (!b.ref) return
      // 文件丢失（如手动清理过目录）时留空，不影响会话其余部分
      b.data = await fs.readFile(join(blobDir(id), b.ref), 'utf8').catch(() => '')
      stored.set(b, b.ref)
      delete b.ref
    })
  )
  return c
}

export async function saveConversation(c: Conversation): Promise<void> {
  await fs.mkdir(dir(), { recursive: true })
  const messages: ChatMessage[] = []
  for (const m of c.messages) {
    const blobs = blobsOf(m)
    if (!blobs.length) messages.push(m)
    else messages.push(withBlobs(m, await Promise.all(blobs.map(async ({ data: _, ...rest }, i) => ({ ...rest, ref: await storeBlob(c.id, blobs[i]) })))))
  }
  await writeRaw({ ...c, messages })
}

export async function updateConversation(id: string, patch: ConversationPatch): Promise<void> {
  const c = await readRaw(id)
  if (c) await writeRaw({ ...c, ...patch })
}

export async function deleteConversation(id: string): Promise<void> {
  await fs.rm(join(dir(), `${id}.json`), { force: true })
  await fs.rm(blobDir(id), { recursive: true, force: true })
}

export async function listProjects(): Promise<Project[]> {
  try {
    return JSON.parse(await fs.readFile(projectsFile(), 'utf8'))
  } catch {
    return []
  }
}

export async function getProject(id: string): Promise<Project | undefined> {
  return (await listProjects()).find((p) => p.id === id)
}

export async function saveProject(p: Project): Promise<void> {
  const list = await listProjects()
  const i = list.findIndex((x) => x.id === p.id)
  if (i >= 0) list[i] = p
  else list.push(p)
  await fs.writeFile(projectsFile(), JSON.stringify(list, null, 2), 'utf8')
}

/** 删除项目及其下所有会话 */
export async function deleteProject(id: string): Promise<string[]> {
  const list = (await listProjects()).filter((p) => p.id !== id)
  await fs.writeFile(projectsFile(), JSON.stringify(list, null, 2), 'utf8')
  const removed: string[] = []
  for (const c of await listConversations())
    if (c.projectId === id) {
      await deleteConversation(c.id)
      removed.push(c.id)
    }
  return removed
}
