import { createHash } from 'crypto'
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
  void tail.then(() => {
    if (queues.get(id) === tail) queues.delete(id)
  })
  return result
}

/** 读文件；文件不存在返回 null。其他读取错误（句柄用完、没有权限之类的临时故障）照常抛出，不能当成“没有这个文件” */
const readOrNull = (file: string) =>
  fs.readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null
    throw e
  })

/** 会话文件的原样内容（附件的大字段还是 refs，见下文）；文件不存在或内容损坏返回 null */
async function readRaw(id: string): Promise<Conversation | null> {
  const text = await readOrNull(fileOf(id))
  try {
    return text === null ? null : JSON.parse(text)
  } catch {
    return null
  }
}

const writeRaw = (c: Conversation) => fs.writeFile(fileOf(c.id), JSON.stringify(c), 'utf8')

/** 所有会话的 ID */
async function conversationIds(): Promise<string[]> {
  await fs.mkdir(dir(), { recursive: true })
  return (await fs.readdir(dir())).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length))
}

/** 列表、搜索用：会话文件的原样内容，排在这个会话的其他读写后面；读不了的当作没有 */
const readQueued = (id: string) => locked(id, () => readRaw(id)).catch(() => null)

export async function listConversations(): Promise<ConversationMeta[]> {
  const all = await Promise.all((await conversationIds()).map(readQueued))
  return all
    .filter((c): c is Conversation => !!c)
    .map((c) => ({ id: c.id, projectId: c.projectId, title: c.title, pinned: c.pinned, archived: c.archived, updatedAt: c.updatedAt }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 按标题和消息内容搜索会话，返回命中的会话 ID 及内容片段（标题命中时片段为空） */
export async function searchConversations(query: string): Promise<{ id: string; snippet: string }[]> {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const hits = await Promise.all(
    (await conversationIds()).map(async (id) => {
      try {
        const c = await readQueued(id)
        if (!c) return null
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
        /* 跳过内容不合规的文件 */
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
function payloadsOf(m: ChatMessage): Payload[] {
  const list = m.role === 'user' ? m.attachments : m.role === 'tool' ? m.images : undefined
  return (list ?? []) as unknown as Payload[]
}

/** 已经写过盘的对象 -> 写在哪个会话下、各个大字段的哈希。同一个对象在一次运行里会被保存很多遍，哈希和写盘只做一次 */
const stored = new WeakMap<Payload, { convId: string; refs: Record<string, string> }>()

/**
 * 把一段内容存成文件，返回它的哈希。同样内容的文件已经完整地在那里就不再写；
 * 靠大小判断是否完整，上次写到一半崩溃留下的残缺文件会被重写。
 */
async function writeBlob(convId: string, content: string): Promise<string> {
  const ref = createHash('sha256').update(content).digest('hex').slice(0, 32)
  const file = join(blobDir(convId), ref)
  const size = (await fs.stat(file).catch(() => null))?.size
  if (size !== Buffer.byteLength(content)) {
    await fs.mkdir(blobDir(convId), { recursive: true })
    await fs.writeFile(file, content, 'utf8')
  }
  return ref
}

/** p 写进 JSON 时的样子：大字段换成 refs */
async function slim(convId: string, p: Payload): Promise<Payload> {
  let hit = stored.get(p)
  if (hit?.convId !== convId) {
    const refs: Record<string, string> = {}
    for (const [key, value] of Object.entries(p)) {
      if (typeof value === 'string' && value.length > INLINE_MAX) refs[key] = await writeBlob(convId, value)
    }
    hit = { convId, refs }
    stored.set(p, hit)
  }
  const keys = Object.keys(hit.refs)
  if (!keys.length) return p
  const out: Payload = { ...p, refs: hit.refs }
  for (const key of keys) delete out[key]
  return out
}

/** 一条消息写进 JSON 时的样子（hydrate 的反向） */
async function slimMessage(convId: string, m: ChatMessage): Promise<ChatMessage> {
  const payloads = payloadsOf(m)
  if (!payloads.length) return m
  const slimmed = await Promise.all(payloads.map((p) => slim(convId, p)))
  return (m.role === 'user' ? { ...m, attachments: slimmed } : { ...m, images: slimmed }) as unknown as ChatMessage
}

/** 把 p 的大字段读回来。有文件不在了（比如手动清理过 attachments 目录）返回 false，p 保持原样 */
async function fill(convId: string, p: Payload): Promise<boolean> {
  const { refs } = p
  if (!refs) return true
  const contents = await Promise.all(Object.values(refs).map((ref) => readOrNull(join(blobDir(convId), ref))))
  if (contents.includes(null)) return false
  delete p.refs
  Object.keys(refs).forEach((key, i) => {
    p[key] = contents[i]
  })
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
    // 一条一条读：操作电脑的会话可能有几百张截图，同时打开几百个文件会撞上系统的句柄上限
    for (const m of c?.messages ?? []) await hydrate(id, m)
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
    for (const m of c.messages) messages.push(await slimMessage(c.id, m))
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
