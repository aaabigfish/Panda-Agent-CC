import { app } from 'electron'
import { promises as fs } from 'fs'
import { join } from 'path'
import type { Conversation, ConversationMeta, ConversationPatch, Project } from '@shared/types'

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

export async function getConversation(id: string): Promise<Conversation | null> {
  try {
    return JSON.parse(await fs.readFile(join(dir(), `${id}.json`), 'utf8'))
  } catch {
    return null
  }
}

export async function saveConversation(c: Conversation): Promise<void> {
  await fs.mkdir(dir(), { recursive: true })
  await fs.writeFile(join(dir(), `${c.id}.json`), JSON.stringify(c), 'utf8')
}

export async function updateConversation(id: string, patch: ConversationPatch): Promise<void> {
  const c = await getConversation(id)
  if (c) await saveConversation({ ...c, ...patch })
}

export async function deleteConversation(id: string): Promise<void> {
  await fs.rm(join(dir(), `${id}.json`), { force: true })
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
