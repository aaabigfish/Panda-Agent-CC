import type { PermissionMode, Settings, ToolInfo } from '@shared/types'
import { mcpTools } from '../mcp'
import { askTools } from './ask'
import { browserTools } from './browser'
import { computerTools } from './computer'
import { requiresFresh, tracksRead } from './freshness'
import { fsTools } from './fs'
import { memoryTools } from './memory'
import { shellTools } from './shell'
import { sshTools } from './ssh'
import type { ToolDef } from './types'

const builtinTools: ToolDef[] = [...askTools, ...memoryTools, ...fsTools, ...shellTools, ...sshTools, ...browserTools, ...computerTools]

const groupOf = (name: string) => (name.startsWith('mcp__') ? `MCP: ${name.split('__')[1]}` : '内置')

/** 内置工具 + 当前已连接 MCP 服务器的工具 */
export const getTools = (): ToolDef[] => [...builtinTools, ...mcpTools()]

export const findTool = (name: string) => getTools().find((t) => t.name === name)

// 模型读过的文件，改之前先确认没被别人动过（见 freshness.ts）。这层检查包在最外面：没过就什么都不做
for (const t of builtinTools) {
  if (t.name === 'fs_read') t.run = tracksRead(t.run.bind(t))
  if (['fs_write', 'fs_edit', 'fs_undo'].includes(t.name)) t.run = requiresFresh(t.run.bind(t))
}

export const toolInfos = (): ToolInfo[] =>
  getTools().map((t) => ({ name: t.name, description: t.description, dangerous: t.dangerous, group: groupOf(t.name) }))

export const isMemoryTool = (name: string) => memoryTools.some((t) => t.name === name)

export function permissionOf(name: string, settings: Settings): PermissionMode {
  return settings.toolPermissions[name] ?? (findTool(name)?.dangerous ? 'ask' : 'auto')
}
