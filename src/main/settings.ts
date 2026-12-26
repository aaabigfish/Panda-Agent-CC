import { app, safeStorage } from 'electron'
import { promises as fs } from 'fs'
import { join } from 'path'
import { APP_NAME, OLD_APP_NAME } from '@shared/brand'
import type { Settings } from '@shared/types'

const DEFAULT_SYSTEM_PROMPT = `你是 ${APP_NAME}，一名资深软件工程师助手。
你可以使用工具读写本地文件、执行本地命令、通过 SSH 操作云服务器、操作内置浏览器、操作本机桌面（截屏/鼠标/键盘），以及调用用户配置的 MCP 工具。
规则：
- 动手前先用工具查看现状（列目录、读文件），不要臆测文件内容。
- 修改文件时写入完整内容；删除和覆盖要谨慎。
- 涉及密钥、密码等敏感信息或不可逆操作时必须提醒用户确认，绝不泄露密钥。
- 回答简洁。`

const defaults: Settings = {
  providers: [
    { id: 'anthropic', name: 'Anthropic', type: 'anthropic', apiKey: '', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] },
    { id: 'openai', name: 'OpenAI', type: 'openai', apiKey: '', models: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna'] },
    { id: 'deepseek', name: 'DeepSeek', type: 'openai', baseURL: 'https://api.deepseek.com', apiKey: '', models: ['deepseek-chat', 'deepseek-reasoner'] }
  ],
  activeProviderId: 'anthropic',
  activeModel: 'claude-sonnet-5-5',
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  maxTokens: 32000,
  contextLimit: 100000,
  idleCompact: true,
  maxSteps: 0,
  thinkingEffort: 'off',
  allowedDirs: [],
  sshHosts: [],
  toolPermissions: {},
  autoApprove: false,
  autoMemory: true,
  language: 'zh',
  theme: 'dark',
  mcpConfig: '{\n  "mcpServers": {}\n}'
}

const file = () => join(app.getPath('userData'), 'settings.json')

const enc = (s?: string) =>
  s && safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(s).toString('base64') : s
const dec = (s?: string) => {
  if (!s?.startsWith('enc:')) return s
  try {
    return safeStorage.decryptString(Buffer.from(s.slice(4), 'base64'))
  } catch {
    // 解不开（如 macOS 钥匙串拒绝访问、设置文件来自另一台电脑）只丢这一个字段，
    // 否则整份设置会回到默认值，下次保存时把工作目录、主机列表等一并覆盖掉
    return ''
  }
}

let cache: Settings | null = null

export async function getSettings(): Promise<Settings> {
  if (cache) return cache
  try {
    const raw = JSON.parse(await fs.readFile(file(), 'utf8')) as Settings
    raw.providers = raw.providers.map((p) => ({ ...p, apiKey: dec(p.apiKey) ?? '' }))
    raw.sshHosts = raw.sshHosts.map((h) => ({ ...h, password: dec(h.password), passphrase: dec(h.passphrase) }))
    // MCP 配置可能含 token（env/headers），整体加密存储
    if (raw.mcpConfig != null) raw.mcpConfig = dec(raw.mcpConfig) ?? ''
    cache = { ...defaults, ...raw }
    // 旧版默认提示词写死了"使用中文"，语言改由「回复语言」设置控制
    cache.systemPrompt = cache.systemPrompt.replace(/回答简洁，使用中文。?/, '回答简洁。')
    // 默认提示词里的旧应用名
    cache.systemPrompt = cache.systemPrompt.replace(`你是 ${OLD_APP_NAME}，`, `你是 ${APP_NAME}，`)
    // 旧默认值 8192 太小，大文件重写会被截断；超过模型上限时会自动降级，所以放心调大
    if (cache.maxTokens === 8192) cache.maxTokens = defaults.maxTokens
  } catch {
    cache = structuredClone(defaults)
  }
  return cache
}

export async function saveSettings(s: Settings): Promise<void> {
  cache = s
  const onDisk: Settings = {
    ...s,
    providers: s.providers.map((p) => ({ ...p, apiKey: enc(p.apiKey) ?? '' })),
    sshHosts: s.sshHosts.map((h) => ({ ...h, password: enc(h.password), passphrase: enc(h.passphrase) })),
    mcpConfig: enc(s.mcpConfig) ?? ''
  }
  await fs.mkdir(app.getPath('userData'), { recursive: true })
  await fs.writeFile(file(), JSON.stringify(onDisk, null, 2), 'utf8')
}
