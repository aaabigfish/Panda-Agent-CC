import { deleteMemory, getMemory, saveMemory } from '../memory'
import { truncate, type ToolContext, type ToolDef } from './types'

const NAME = { type: 'string', description: '记忆名称：简短的英文 kebab-case，如 deploy-server' }

function projectOf(ctx: ToolContext): string {
  if (!ctx.projectId) throw new Error('当前会话不属于任何项目，没有项目记忆')
  return ctx.projectId
}

/** 只读写应用自己的记忆目录，不碰用户文件，因此默认免确认 */
export const memoryTools: ToolDef[] = [
  {
    name: 'memory_save',
    description: '保存一条项目记忆，本项目的所有会话都能看到。更新已有记忆时传 overwrite: true，并写入合并后的完整内容。',
    dangerous: false,
    schema: {
      type: 'object',
      properties: {
        name: NAME,
        description: { type: 'string', description: '一句话摘要（≤200 字），会出现在索引里，用来判断是否相关，要具体' },
        type: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'] },
        content: { type: 'string', description: '记忆正文，Markdown' },
        overwrite: { type: 'boolean', description: '覆盖同名记忆，默认 false' }
      },
      required: ['name', 'description', 'type', 'content']
    },
    async run({ name, description, type, content, overwrite }, ctx) {
      const projectId = projectOf(ctx)
      const old = await getMemory(projectId, name)
      // 可能是另一个会话刚写的：把原文给模型合并，避免直接盖掉
      if (old && !overwrite)
        throw new Error(`已有同名记忆，未保存。请合并后传 overwrite: true，或换个名称。现有内容：\n${old.description}\n\n${old.content}`)
      await saveMemory(projectId, { name, description, type, content })
      return `${old ? '已更新记忆' : '已保存记忆'}：${description}`
    }
  },
  {
    name: 'memory_read',
    description: '读取项目记忆的正文，名称取自系统提示词里的记忆索引，可一次读多条。',
    dangerous: false,
    schema: {
      type: 'object',
      properties: { names: { type: 'array', items: { type: 'string' }, minItems: 1, description: '记忆名称列表' } },
      required: ['names']
    },
    async run({ names }, ctx) {
      const projectId = projectOf(ctx)
      const list = await Promise.all(
        [names].flat().map(async (n: string) => {
          const m = await getMemory(projectId, n)
          return m
            ? `## ${m.name} [${m.type}]（更新于 ${new Date(m.updatedAt).toLocaleDateString('zh-CN')}）\n${m.description}\n\n${m.content}`
            : `## ${n}\n(不存在)`
        })
      )
      return truncate(list.join('\n\n'))
    }
  },
  {
    name: 'memory_delete',
    description: '删除一条错误或过时的项目记忆（移入系统回收站）。',
    dangerous: false,
    schema: { type: 'object', properties: { name: NAME }, required: ['name'] },
    async run({ name }, ctx) {
      const projectId = projectOf(ctx)
      const old = await getMemory(projectId, name)
      if (!old) throw new Error(`记忆不存在: ${name}`)
      await deleteMemory(projectId, name)
      return `已删除记忆：${old.description}`
    }
  }
]
