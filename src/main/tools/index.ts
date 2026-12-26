import type { PermissionMode, Settings, ToolInfo } from '@shared/types'
import { mcpTools } from '../mcp'
import { askTools } from './ask'
import { backupTools, withBackup } from './backup'
import { browserTools } from './browser'
import { computerTools } from './computer'
import { fsTools } from './fs'
import { memoryTools } from './memory'
import { shellTools } from './shell'
import { sshTools } from './ssh'
import type { ToolDef } from './types'

const builtinTools: ToolDef[] = [...askTools, ...memoryTools, ...fsTools, ...shellTools, ...sshTools, ...browserTools, ...computerTools]

const groupOf = (name: string) => (name.startsWith('mcp__') ? `MCP: ${name.split('__')[1]}` : '内置')

// 改文件的工具执行前先留快照，fs_undo 靠它恢复（见 backup.ts）。要包在别的检查（如“文件被改过”）里面：检查没过就不该留快照
for (const t of fsTools) if (t.name === 'fs_write' || t.name === 'fs_edit') t.run = withBackup(t.run.bind(t), t.name)
builtinTools.push(...backupTools)

/** 内置工具 + 当前已连接 MCP 服务器的工具 */
export const getTools = (): ToolDef[] => [...builtinTools, ...mcpTools()]

export const findTool = (name: string) => getTools().find((t) => t.name === name)

export const toolInfos = (): ToolInfo[] =>
  getTools().map((t) => ({ name: t.name, description: t.description, dangerous: t.dangerous, group: groupOf(t.name) }))

export const isMemoryTool = (name: string) => memoryTools.some((t) => t.name === name)

export function permissionOf(name: string, settings: Settings): PermissionMode {
  return settings.toolPermissions[name] ?? (findTool(name)?.dangerous ? 'ask' : 'auto')
}
