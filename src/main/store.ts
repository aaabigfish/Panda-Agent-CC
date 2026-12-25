import { createHash, randomUUID } from 'crypto'
import { app } from 'electron'
import { promises as fs } from 'fs'
import { join } from 'path'
import type { ChatMessage, Conversation, ConversationMeta, ConversationPatch, Project } from '@shared/types'

const dir = () => join(app.getPath('userData'), 'conversations')
const projectsFile = () => join(app.getPath('userData'), 'projects.json')
const fileOf = (id: string) => join(dir(), `${id}.json`)

/**
 * 同一个会话的读、写、删排队执行。运行中每一步都在保存会话，同时用户可能在改名、置顶、删除，界面在读取：
 * 不排队的话，两次写会交错成一个坏文件，改名会被随后的保存盖掉，读到写了一半的文件会以为会话不存在。
 */
const queues = new Map<string, Promise<unknown>>()
function locked<T>(id: string, task: () => Promise<T>): Promise<T> {
  const result = (queues.get(id) ?? Promise.resolve()).then(task)
  const tail = result.catch(() => {})
  queues.set(id, tail)
  void tail.then(() => queues.get(id) === tail && queues.delete(id))
  return result
}

/** 会话文件的原样内容（附件的大字段还是 refs，见下文）；读不出来返回 null */
async function readRaw(id: string): Promise<Conversation | null> {
  try {
    return JSON.parse(await fs.readFile(fileOf(id), 'utf8'))
  } catch {
    return null
  }
}

const writeRaw = (c: Conversation) => fs.writeFile(fileOf(c.id), JSON.stringify(c), 'utf8')

/** 列表、搜索用：读一个会话文件的原样内容，排在这个会话的其他读写后面；读不出来时抛错 */
async function readFile(name: string): Promise<Conversation> {
  const id = name.slice(0, -'.json'.length)
  const c = await locked(id, () => readRaw(id))
  if (!c) throw new Error(`unreadable conversation file: ${name}`)
  return c
}

export async function listConversations(): Promise<ConversationMeta[]> {
  await fs.mkdir(dir(), { recursive: true })
  const files = (await fs.readdir(dir())).filter((f) => f.endsWith('.json'))
  const metas = await Promise.all(
    files.map(async (f): Promise<ConversationMeta | null> => {
      try {
        const c = await readFile(f)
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
        const c = await readFile(f)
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
// 用户附件和工具截图的内容（base64，或从文档里提取出的长文本，动辄几 MB）不写进会话 JSON：
// 大字段按内容哈希存成 userData/attachments/{会话 ID}/{哈希}，JSON 里换成 refs: { 字段名: 哈希 }。
// 运行中每推进一步都要重写会话文件，这样每步读写的只有文字部分。
// 旧版会话文件里内联的内容照常读取，下次保存时自动拆出去。

const blobDir = (convId: string) => join(app.getPath('userData'), 'attachments', convId)

/** 超过这个长度的字符串字段才拆出去；短的（比如很小的文本附件）留在 JSON 里 */
const INLINE_MAX = 1024

/** 带大字段的对象：用户附件（data，PDF 还可能带提取出的文字）和工具截图（data） */
type Payload = Record<string, unknown> & { refs?: Record<string, string> }
const payloadsOf = (m: ChatMessage) => ((m.role === 'user' ? m.attachments : m.role === 'tool' ? m.images : undefined) ?? []) as unknown as Payload[]

/** 已经写过盘的对象 -> 写在哪个会话下、各个大字段的哈希。同一个对象在一次运行里会被保存很多遍，哈希和写盘只做一次 */
const stored = new WeakMap<Payload, { convId: string; refs: Record<string, string> }>()

/** 把一段内容存成文件，返回它的哈希。内容相同的文件已经在了就不再写；先写临时文件再改名，不会留下写了一半的文件 */
async function writeBlob(convId: string, content: string): Promise<string> {
  const ref = createHash('sha256').update(content).digest('hex').slice(0, 32)
  const file = join(blobDir(convId), ref)
  const exists = await fs.access(file).then(
    () => true,
    () => false
  )
  if (!exists) {
    await fs.mkdir(blobDir(convId), { recursive: true })
    const tmp = `${file}.${randomUUID()}.tmp`
    await fs.writeFile(tmp, content, 'utf8')
    await fs.rename(tmp, file)
  }
  return ref
}

/** p 写进 JSON 时的样子：大字段换成 refs */
async function slim(convId: string, p: Payload): Promise<Payload> {
  let hit = stored.get(p)
  if (hit?.convId !== convId) {
    const refs: Record<string, string> = {}
    for (const [key, value] of Object.entries(p)) if (typeof value === 'string' && value.length > INLINE_MAX) refs[key] = await writeBlob(convId, value)
    hit = { convId, refs }
    stored.set(p, hit)
  }
  const { refs } = hit
  if (!Object.keys(refs).length) return p
  return { ...Object.fromEntries(Object.entries(p).filter(([key]) => !(key in refs))), refs }
}

/** 把 p 的大字段读回来。有文件丢了（比如手动清理过 attachments 目录）返回 false */
async function fill(convId: string, p: Payload): Promise<boolean> {
  const { refs } = p
  if (!refs) return true
  delete p.refs
  const contents = await Promise.all(Object.values(refs).map((ref) => fs.readFile(join(blobDir(convId), ref), 'utf8').catch(() => null)))
  Object.keys(refs).forEach((key, i) => contents[i] !== null && (p[key] = contents[i]))
  if (contents.includes(null)) return false
  stored.set(p, { convId, refs })
  return true
}

const LOST = '（这个附件的内容已丢失，无法读取）'

/**
 * 读回一条消息的附件 / 截图。内容丢了的不能照样发给模型（空的图片块会被接口直接拒绝，这个会话就再也跑不动了）：
 * 截图去掉，附件换成一句说明。
 */
async function hydrate(convId: string, m: ChatMessage): Promise<void> {
  const ok = await Promise.all(payloadsOf(m).map((p) => fill(convId, p)))
  if (ok.every(Boolean)) return
  if (m.role === 'tool') m.images = m.images?.filter((_, i) => ok[i])
  if (m.role === 'user') m.attachments = m.attachments?.map((a, i) => (ok[i] ? a : { name: a.name, kind: 'text', mediaType: 'text/plain', data: LOST, size: a.size }))
}

/** 完整会话：附件和截图的内容已读回 */
export function getConversation(id: string): Promise<Conversation | null> {
  return locked(id, async () => {
    const c = await readRaw(id)
    if (c) await Promise.all(c.messages.map((m) => hydrate(id, m)))
    return c
  })
}

/**
 * 保存会话。标题、置顶、归档、所属项目以磁盘上的为准，并写回 c：
 * 运行期间用户可能改过它们（updateConversation），不能被这次保存盖掉。
 */
export function saveConversation(c: Conversation): Promise<void> {
  return locked(c.id, async () => {
    await fs.mkdir(dir(), { recursive: true })
    const disk = await readRaw(c.id)
    if (disk) Object.assign(c, { title: disk.title, pinned: disk.pinned, archived: disk.archived, projectId: disk.projectId })
    const messages: ChatMessage[] = []
    for (const m of c.messages) {
      const payloads = payloadsOf(m)
      if (!payloads.length) messages.push(m)
      else {
        const slimmed = await Promise.all(payloads.map((p) => slim(c.id, p)))
        messages.push((m.role === 'user' ? { ...m, attachments: slimmed } : { ...m, images: slimmed }) as unknown as ChatMessage)
      }
    }
    await writeRaw({ ...c, messages })
  })
}

export function updateConversation(id: string, patch: ConversationPatch): Promise<void> {
  return locked(id, async () => {
    const c = await readRaw(id)
    if (c) await writeRaw({ ...c, ...patch })
  })
}

export function deleteConversation(id: string): Promise<void> {
  return locked(id, async () => {
    await fs.rm(fileOf(id), { force: true })
    await fs.rm(blobDir(id), { recursive: true, force: true, maxRetries: 3 })
  })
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
