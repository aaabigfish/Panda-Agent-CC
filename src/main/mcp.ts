import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { ImageBlock, McpServerStatus } from '@shared/types'
import { proxyFetch } from './llm'
import type { ToolDef } from './tools/types'

// 配置格式兼容 Claude Desktop：{ "mcpServers": { "名称": { command, args, env, cwd } | { url, type?: "http"|"sse", headers } } }
interface ServerConfig {
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  type?: 'stdio' | 'http' | 'sse' | 'streamable-http'
  headers?: Record<string, string>
  disabled?: boolean
}

interface Conn {
  name: string
  client?: Client
  tools: ToolDef[]
  status: McpServerStatus
}

let conns: Conn[] = []
let gen = 0

export function parseMcpConfig(text: string): Record<string, ServerConfig> {
  if (!text.trim()) return {}
  const j = JSON.parse(text)
  const servers = j?.mcpServers ?? j
  if (typeof servers !== 'object' || Array.isArray(servers)) throw new Error('配置应为 { "mcpServers": { ... } }')
  return servers
}

const safeName = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_')

function makeTransport(cfg: ServerConfig): Transport {
  if (cfg.url) {
    const url = new URL(cfg.url)
    const requestInit = cfg.headers ? { headers: cfg.headers } : undefined
    if (cfg.type === 'sse') return new SSEClientTransport(url, { requestInit, fetch: proxyFetch })
    return new StreamableHTTPClientTransport(url, { requestInit, fetch: proxyFetch })
  }
  if (!cfg.command) throw new Error('缺少 command 或 url')
  return new StdioClientTransport({
    command: cfg.command,
    args: cfg.args ?? [],
    env: { ...(process.env as Record<string, string>), ...cfg.env },
    cwd: cfg.cwd,
    stderr: 'pipe'
  })
}

function toToolDef(server: string, client: Client, t: { name: string; description?: string; inputSchema: any; annotations?: { readOnlyHint?: boolean } }): ToolDef {
  const name = `mcp__${safeName(server)}__${safeName(t.name)}`.slice(0, 64)
  return {
    name,
    description: `[MCP: ${server}] ${t.description ?? t.name}`.slice(0, 1024),
    readOnly: t.annotations?.readOnlyHint === true,
    schema: { type: 'object', properties: {}, ...t.inputSchema },
    dangerous: true,
    async run(args, ctx) {
      const r: any = await client.callTool({ name: t.name, arguments: args ?? {} }, undefined, { signal: ctx.signal, timeout: 300_000 })
      const texts: string[] = []
      const images: ImageBlock[] = []
      for (const c of r.content ?? []) {
        if (c.type === 'text') texts.push(c.text)
        else if (c.type === 'image') images.push({ mediaType: c.mimeType, data: c.data })
        else if (c.type === 'resource') texts.push(c.resource?.text ?? `[资源 ${c.resource?.uri}]`)
        else if (c.type === 'resource_link') texts.push(`[资源链接 ${c.uri}]`)
        else texts.push(JSON.stringify(c))
      }
      if (!r.content && r.toolResult !== undefined) texts.push(JSON.stringify(r.toolResult))
      if (r.structuredContent && !texts.length) texts.push(JSON.stringify(r.structuredContent))
      const content = texts.join('\n') || '(无输出)'
      if (r.isError) throw new Error(content)
      return images.length ? { content, images } : content
    }
  }
}

async function connect(conn: Conn, cfg: ServerConfig, myGen: number) {
  try {
    const transport = makeTransport(cfg)
    const client = new Client({ name: 'pureclaude', version: '1.0.0' })
    let stderr = ''
    if (transport instanceof StdioClientTransport) transport.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)))
    client.onclose = () => {
      if (conn.status.state === 'connected') conn.status = { ...conn.status, state: 'error', error: '连接已断开' + (stderr ? `\n${stderr}` : '') }
      conn.tools = []
    }
    try {
      await client.connect(transport, { timeout: 60_000 })
    } catch (e) {
      throw new Error((e as Error).message + (stderr ? `\n${stderr.trim()}` : ''))
    }
    if (myGen !== gen) return void client.close()
    const { tools } = await client.listTools()
    conn.client = client
    conn.tools = tools.map((t) => toToolDef(conn.name, client, t))
    conn.status = { name: conn.name, state: 'connected', tools: tools.map((t) => t.name) }
  } catch (e) {
    if (myGen !== gen) return
    conn.status = { name: conn.name, state: 'error', error: (e as Error).message, tools: [] }
  }
}

/** 按配置（重新）连接所有 MCP 服务器 */
export async function reloadMcp(configText: string) {
  await closeMcp()
  const myGen = ++gen
  let servers: Record<string, ServerConfig>
  try {
    servers = parseMcpConfig(configText)
  } catch (e) {
    conns = [{ name: '(配置)', tools: [], status: { name: '(配置)', state: 'error', error: 'JSON 解析失败: ' + (e as Error).message, tools: [] } }]
    return
  }
  conns = Object.entries(servers).map(([name, cfg]) => ({
    name,
    tools: [],
    status: { name, state: cfg.disabled ? 'disabled' : 'connecting', tools: [] }
  }))
  await Promise.all(conns.map((c) => (c.status.state === 'connecting' ? connect(c, servers[c.name], myGen) : null)))
}

export async function closeMcp() {
  gen++
  const old = conns
  conns = []
  await Promise.all(old.map((c) => c.client?.close().catch(() => {})))
}

export const mcpTools = (): ToolDef[] => conns.flatMap((c) => c.tools)
export const mcpStatus = (): McpServerStatus[] => conns.map((c) => c.status)
