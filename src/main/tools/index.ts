import type { PermissionMode, Settings, ToolInfo } from '@shared/types'
import { mcpTools } from '../mcp'
import { askTools } from './ask'
import { browserTools } from './browser'
import { computerTools } from './computer'
import { fsTools } from './fs'
import { memoryTools } from './memory'
import { searchTools } from './search'
import { shellTools } from './shell'
import { sshTools } from './ssh'
import type { ToolDef } from './types'

const builtinTools: ToolDef[] = [...askTools, ...memoryTools, ...fsTools, ...searchTools, ...shellTools, ...sshTools, ...browserTools, ...computerTools]

const groupOf = (name: string) => (name.startsWith('mcp__') ? `MCP: ${name.split('__')[1]}` : '内置')

/** 内置工具 + 当前已连接 MCP 服务器的工具 */
export const getTools = (): ToolDef[] => [...builtinTools, ...mcpTools()]

export const findTool = (name: string) => getTools().find((t) => t.name === name)

export const toolInfos = (): ToolInfo[] =>
  getTools().map((t) => ({ name: t.name, description: t.description, dangerous: t.dangerous, group: groupOf(t.name) }))

export const isMemoryTool = (name: string) => memoryTools.some((t) => t.name === name)

export function permissionOf(name: string, settings: Settings): PermissionMode {
  return settings.toolPermissions[name] ?? (findTool(name)?.dangerous ? 'ask' : 'auto')
}
