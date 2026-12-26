import { useEffect, useState, type ReactNode } from 'react'
import type { Language, McpServerStatus, PermissionMode, ProviderConfig, Settings, SshHost, Theme, ToolInfo } from '@shared/types'

interface Props {
  settings: Settings
  onSave: (s: Settings) => Promise<void>
  onClose: () => void
}

const TABS = ['模型', '外观', '工作目录', 'SSH 主机', 'MCP', '工具权限'] as const

const DARK = { bg: '#262624', panel: '#1f1e1d', fg: '#f5f4ef' }
const LIGHT = { bg: '#faf9f5', panel: '#f0eee6', fg: '#141413' }
const THEMES: { value: Theme; label: string; preview: (typeof DARK)[] }[] = [
  { value: 'dark', label: '深色', preview: [DARK] },
  { value: 'light', label: '浅色', preview: [LIGHT] },
  { value: 'system', label: '跟随系统', preview: [LIGHT, DARK] }
]

const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
let applied: Theme = 'dark'

export function applyTheme(theme: Theme) {
  applied = theme
  const resolved = theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : theme
  document.documentElement.dataset.theme = resolved
  void window.api.setTheme(resolved)
}

// 跟随系统时，系统切换深浅色后重新应用
systemDark.addEventListener('change', () => {
  if (applied === 'system') applyTheme('system')
})

const MCP_EXAMPLE = `{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:\\\\docs"]
    },
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "ghp_xxx" }
    },
    "remote": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer xxx" }
    }
  }
}`

const STATE_LABEL: Record<McpServerStatus['state'], [string, string]> = {
  connecting: ['连接中…', 'text-warning'],
  connected: ['已连接', 'text-success'],
  error: ['失败', 'text-danger'],
  disabled: ['已禁用', 'text-mute']
}

const MODE_OPTIONS = (
  <>
    <option value="auto">自动</option>
    <option value="ask">询问</option>
    <option value="deny">禁止</option>
  </>
)

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <div className="text-xs text-mute mb-1">{label}</div>
      {children}
    </label>
  )
}

// 非对话模型（向量、语音、绘图等），从接口列表里过滤掉
const NON_CHAT = /embed|tts|whisper|dall-e|image|audio|realtime|moderation|transcribe|davinci|babbage|rerank/i

function ModelPicker({ provider: p, onChange }: { provider: ProviderConfig; onChange: (models: string[]) => void }) {
  const [list, setList] = useState<string[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [filter, setFilter] = useState('')
  const [manual, setManual] = useState('')

  const fetchModels = async () => {
    setLoading(true)
    setErr('')
    try {
      const ids = (await window.api.listModels(p)).filter((m) => !NON_CHAT.test(m))
      setList(ids)
      if (!p.models.length) onChange(ids.slice(0, 3))
    } catch (e) {
      setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setLoading(false)
    }
  }
  const toggle = (m: string) => onChange(p.models.includes(m) ? p.models.filter((x) => x !== m) : [...p.models, m])
  const addManual = () => {
    const m = manual.trim()
    if (m && !p.models.includes(m)) onChange([...p.models, m])
    setManual('')
  }
  const shown = list?.filter((m) => m.toLowerCase().includes(filter.toLowerCase()))

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5 items-center">
        {p.models.map((m) => (
          <span key={m} className="inline-flex items-center gap-1 rounded-md bg-hover px-2 py-0.5 text-xs font-mono">
            {m}
            <button className="text-mute hover:text-danger" onClick={() => toggle(m)}>
              ✕
            </button>
          </span>
        ))}
        <input
          className="bg-transparent outline-none text-xs font-mono w-36 px-1 py-0.5 placeholder:text-mute"
          placeholder="手动添加，回车确认"
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && addManual()}
          onBlur={addManual}
        />
        <button className="btn ml-auto !py-1 !px-2.5 text-xs" disabled={loading || !p.apiKey} onClick={fetchModels}>
          {loading ? '获取中…' : '从接口获取'}
        </button>
      </div>
      {!p.apiKey && !list && <div className="text-xs text-mute">填写 API Key 后可点「从接口获取」自动拉取可用模型</div>}
      {err && <div className="text-xs text-danger">获取失败：{err}</div>}
      {shown && (
        <div className="rounded-lg border border-line">
          <input
            className="w-full bg-transparent outline-none text-xs px-3 py-1.5 border-b border-line placeholder:text-mute"
            placeholder={`共 ${list!.length} 个模型，输入筛选…`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="max-h-48 overflow-y-auto py-1">
            {shown.map((m) => (
              <div
                key={m}
                className="flex items-center gap-2 px-3 py-1 text-xs font-mono hover:bg-hover cursor-pointer"
                onClick={() => toggle(m)}
              >
                <input type="checkbox" readOnly checked={p.models.includes(m)} className="accent-[var(--color-accent)]" />
                {m}
              </div>
            ))}
            {!shown.length && <div className="px-3 py-1 text-xs text-mute">没有匹配的模型</div>}
          </div>
        </div>
      )}
    </div>
  )
}

export default function SettingsDialog({ settings, onSave, onClose }: Props) {
  const [s, setS] = useState<Settings>(structuredClone(settings))
  const [tab, setTab] = useState<(typeof TABS)[number]>('模型')
  const [tools, setTools] = useState<ToolInfo[]>([])
  const [mcp, setMcp] = useState<McpServerStatus[]>([])
  const [mcpErr, setMcpErr] = useState('')

  useEffect(() => {
    if (tab === '工具权限') window.api.listTools().then(setTools)
    if (tab !== 'MCP') return
    const poll = () => window.api.mcpStatus().then(setMcp)
    poll()
    const t = setInterval(poll, 1000)
    return () => clearInterval(t)
  }, [tab])

  const checkMcp = (text: string) => {
    try {
      if (text.trim()) JSON.parse(text)
      setMcpErr('')
      return true
    } catch (e) {
      setMcpErr('JSON 格式错误: ' + (e as Error).message)
      return false
    }
  }

  const applyMcp = async () => {
    if (!checkMcp(s.mcpConfig)) return
    if (s.mcpConfig !== settings.mcpConfig) await onSave(s)
    else await window.api.mcpReload()
    setMcp(await window.api.mcpStatus())
  }

  const setProvider = (i: number, patch: Partial<ProviderConfig>) =>
    setS({ ...s, providers: s.providers.map((p, j) => (j === i ? { ...p, ...patch } : p)) })
  const setHost = (i: number, patch: Partial<SshHost>) =>
    setS({ ...s, sshHosts: s.sshHosts.map((h, j) => (j === i ? { ...h, ...patch } : h)) })

  const save = async () => {
    if (!checkMcp(s.mcpConfig)) return setTab('MCP')
    const p = s.providers.find((x) => x.id === s.activeProviderId) ?? s.providers[0]
    const next = { ...s }
    if (p && !p.models.includes(next.activeModel)) {
      next.activeProviderId = p.id
      next.activeModel = p.models[0] ?? ''
    }
    await onSave(next)
    onClose()
  }

  // 未保存就关闭：撤销主题预览
  const cancel = () => {
    applyTheme(settings.theme ?? 'dark')
    onClose()
  }

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px] flex items-center justify-center z-40">
      <div className="bg-bg border border-line rounded-2xl w-[860px] h-[640px] flex flex-col shadow-2xl">
        <div className="px-5 py-3 border-b border-line flex items-center">
          <span className="font-semibold">设置</span>
          <button className="ml-auto text-mute hover:text-fg" onClick={cancel}>
            ✕
          </button>
        </div>
        <div className="flex flex-1 min-h-0">
          <nav className="w-36 border-r border-line p-2 space-y-1">
            {TABS.map((t) => (
              <div
                key={t}
                onClick={() => setTab(t)}
                className={`px-3 py-2 rounded-lg cursor-pointer transition-colors ${tab === t ? 'bg-hover text-fg' : 'text-sub hover:bg-card'}`}
              >
                {t}
              </div>
            ))}
          </nav>

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {tab === '模型' && (
              <>
                {s.providers.map((p, i) => (
                  <div key={p.id} className="rounded-lg border border-line p-4 space-y-3">
                    <div className="grid grid-cols-3 gap-3">
                      <Field label="名称">
                        <input className="input" value={p.name} onChange={(e) => setProvider(i, { name: e.target.value })} />
                      </Field>
                      <Field label="接口类型">
                        <select
                          className="input"
                          value={p.type}
                          onChange={(e) => setProvider(i, { type: e.target.value as ProviderConfig['type'] })}
                        >
                          <option value="anthropic">Anthropic</option>
                          <option value="openai">OpenAI 兼容</option>
                        </select>
                      </Field>
                      <Field label="Base URL（可选）">
                        <input
                          className="input"
                          value={p.baseURL ?? ''}
                          placeholder="默认官方地址"
                          onChange={(e) => setProvider(i, { baseURL: e.target.value })}
                        />
                      </Field>
                    </div>
                    <Field label="API Key（本地加密存储）">
                      <input
                        className="input font-mono"
                        type="password"
                        value={p.apiKey}
                        onChange={(e) => setProvider(i, { apiKey: e.target.value.trim() })}
                      />
                    </Field>
                    <div>
                      <div className="text-xs text-mute mb-1">模型</div>
                      <ModelPicker provider={p} onChange={(models) => setProvider(i, { models })} />
                    </div>
                    <div className="flex justify-end">
                      <button
                        className="btn btn-danger"
                        onClick={() => setS({ ...s, providers: s.providers.filter((_, j) => j !== i) })}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
                <button
                  className="btn"
                  onClick={() =>
                    setS({
                      ...s,
                      providers: [
                        ...s.providers,
                        { id: crypto.randomUUID(), name: '自定义', type: 'openai', baseURL: '', apiKey: '', models: [] }
                      ]
                    })
                  }
                >
                  + 添加 Provider
                </button>
                <div className="flex gap-4">
                  <Field label="最大输出 Tokens（单次回复）">
                    <input
                      className="input !w-40"
                      type="number"
                      value={s.maxTokens}
                      onChange={(e) => setS({ ...s, maxTokens: Number(e.target.value) || 32000 })}
                    />
                  </Field>
                  <Field label="上下文压缩阈值（Tokens，0 = 不压缩）">
                    <input
                      className="input !w-40"
                      type="number"
                      value={s.contextLimit}
                      onChange={(e) => setS({ ...s, contextLimit: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </Field>
                  <Field label="最大步数（0 = 不限）">
                    <input
                      className="input !w-32"
                      type="number"
                      value={s.maxSteps}
                      onChange={(e) => setS({ ...s, maxSteps: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </Field>
                </div>
                <div className="text-xs text-mute -mt-2 leading-relaxed">
                  最大输出超过模型上限时会自动降到模型允许的值。上下文超过阈值时，较早的对话会由模型总结成摘要后再发送（界面仍保留完整记录）。请求失败会自动重试最多 10 次。
                </div>
                <Field label="回复语言（自动告诉模型用该语言思考和回答，无需在对话里再说明）">
                  <select className="input !w-40" value={s.language ?? 'zh'} onChange={(e) => setS({ ...s, language: e.target.value as Language })}>
                    <option value="zh">中文</option>
                    <option value="en">English</option>
                  </select>
                </Field>
                <Field label="系统提示词">
                  <textarea
                    className="input font-mono text-xs"
                    rows={10}
                    value={s.systemPrompt}
                    onChange={(e) => setS({ ...s, systemPrompt: e.target.value })}
                  />
                </Field>
              </>
            )}

            {tab === '外观' && (
              <Field label="主题">
                <div className="flex gap-3">
                  {THEMES.map((t) => {
                    const on = (s.theme ?? 'dark') === t.value
                    return (
                      <button
                        key={t.value}
                        className={`w-40 rounded-xl border-2 p-1.5 text-left transition-colors ${on ? 'border-accent' : 'border-line hover:border-mute'}`}
                        onClick={() => {
                          setS({ ...s, theme: t.value })
                          applyTheme(t.value)
                        }}
                      >
                        <div className="h-20 rounded-lg overflow-hidden flex">
                          {t.preview.map((c) => (
                            <div key={c.bg} className="flex-1 flex" style={{ background: c.bg }}>
                              <div className="w-[28%]" style={{ background: c.panel }} />
                              <div className="flex-1 p-2 space-y-1.5">
                                <div className="h-1.5 w-3/4 rounded" style={{ background: c.fg, opacity: 0.6 }} />
                                <div className="h-1.5 w-1/2 rounded" style={{ background: c.fg, opacity: 0.35 }} />
                                <div className="h-1.5 w-2/3 rounded bg-accent" />
                              </div>
                            </div>
                          ))}
                        </div>
                        <div className="px-1 pt-1.5 text-[13px]">{t.label}</div>
                      </button>
                    )
                  })}
                </div>
              </Field>
            )}

            {tab === '工作目录' && (
              <>
                <div className="text-mute text-xs">Agent 只能读写、删除这些目录内的文件，也只能在这些目录中执行本地命令。</div>
                {s.allowedDirs.map((d, i) => (
                  <div key={d} className="flex items-center gap-2">
                    <div className="input font-mono flex-1">{d}</div>
                    <button className="btn btn-danger" onClick={() => setS({ ...s, allowedDirs: s.allowedDirs.filter((_, j) => j !== i) })}>
                      移除
                    </button>
                  </div>
                ))}
                <button
                  className="btn"
                  onClick={async () => {
                    const d = await window.api.pickDir()
                    if (d && !s.allowedDirs.includes(d)) setS({ ...s, allowedDirs: [...s.allowedDirs, d] })
                  }}
                >
                  + 添加目录
                </button>
              </>
            )}

            {tab === 'SSH 主机' && (
              <>
                {s.sshHosts.map((h, i) => (
                  <div key={h.id} className="rounded-lg border border-line p-4 space-y-3">
                    <div className="grid grid-cols-4 gap-3">
                      <Field label="名称（Agent 用此名称引用）">
                        <input className="input" value={h.name} onChange={(e) => setHost(i, { name: e.target.value })} />
                      </Field>
                      <Field label="主机">
                        <input className="input font-mono" value={h.host} onChange={(e) => setHost(i, { host: e.target.value })} />
                      </Field>
                      <Field label="端口">
                        <input
                          className="input"
                          type="number"
                          value={h.port}
                          onChange={(e) => setHost(i, { port: Number(e.target.value) || 22 })}
                        />
                      </Field>
                      <Field label="用户名">
                        <input className="input" value={h.username} onChange={(e) => setHost(i, { username: e.target.value })} />
                      </Field>
                    </div>
                    <div className="grid grid-cols-4 gap-3 items-end">
                      <Field label="认证方式">
                        <select
                          className="input"
                          value={h.authType}
                          onChange={(e) => setHost(i, { authType: e.target.value as SshHost['authType'] })}
                        >
                          <option value="key">私钥</option>
                          <option value="password">密码</option>
                        </select>
                      </Field>
                      {h.authType === 'key' ? (
                        <>
                          <div className="col-span-2 flex gap-2 items-end">
                            <Field label="私钥路径">
                              <input
                                className="input font-mono"
                                value={h.privateKeyPath ?? ''}
                                onChange={(e) => setHost(i, { privateKeyPath: e.target.value })}
                              />
                            </Field>
                            <button
                              className="btn shrink-0"
                              onClick={async () => {
                                const f = await window.api.pickFile()
                                if (f) setHost(i, { privateKeyPath: f })
                              }}
                            >
                              选择
                            </button>
                          </div>
                          <Field label="私钥口令（可选）">
                            <input
                              className="input"
                              type="password"
                              value={h.passphrase ?? ''}
                              onChange={(e) => setHost(i, { passphrase: e.target.value })}
                            />
                          </Field>
                        </>
                      ) : (
                        <Field label="密码">
                          <input
                            className="input"
                            type="password"
                            value={h.password ?? ''}
                            onChange={(e) => setHost(i, { password: e.target.value })}
                          />
                        </Field>
                      )}
                    </div>
                    <div className="flex justify-end">
                      <button className="btn btn-danger" onClick={() => setS({ ...s, sshHosts: s.sshHosts.filter((_, j) => j !== i) })}>
                        删除
                      </button>
                    </div>
                  </div>
                ))}
                <button
                  className="btn"
                  onClick={() =>
                    setS({
                      ...s,
                      sshHosts: [
                        ...s.sshHosts,
                        { id: crypto.randomUUID(), name: `server${s.sshHosts.length + 1}`, host: '', port: 22, username: 'ubuntu', authType: 'key' }
                      ]
                    })
                  }
                >
                  + 添加主机
                </button>
              </>
            )}

            {tab === 'MCP' && (
              <>
                <div className="text-mute text-xs">
                  格式与 Claude Desktop 的 claude_desktop_config.json 相同，可直接粘贴。本地服务器用 command/args/env；远程服务器用
                  url/headers（默认 Streamable HTTP，旧版 SSE 加 "type": "sse"）；"disabled": true 可临时停用。配置整体加密存储。MCP
                  工具默认需要确认，可在“工具权限”里调整。
                </div>
                <textarea
                  className="input font-mono text-xs"
                  rows={14}
                  spellCheck={false}
                  value={s.mcpConfig}
                  placeholder={MCP_EXAMPLE}
                  onChange={(e) => setS({ ...s, mcpConfig: e.target.value })}
                  onBlur={(e) => checkMcp(e.target.value)}
                />
                {mcpErr && <div className="text-xs text-danger">{mcpErr}</div>}
                <div className="flex gap-2">
                  <button className="btn btn-primary" onClick={applyMcp}>
                    保存并连接
                  </button>
                  <button className="btn" onClick={() => setS({ ...s, mcpConfig: MCP_EXAMPLE })}>
                    填入示例
                  </button>
                </div>
                <div className="space-y-2">
                  {mcp.length === 0 && <div className="text-xs text-mute">未配置 MCP 服务器</div>}
                  {mcp.map((m) => {
                    const [label, color] = STATE_LABEL[m.state]
                    return (
                      <div key={m.name} className="rounded-lg border border-line p-3">
                        <div className="flex items-center gap-2">
                          <span className="font-mono">{m.name}</span>
                          <span className={`text-xs ${color}`}>{label}</span>
                          {m.state === 'connected' && <span className="text-xs text-mute ml-auto">{m.tools.length} 个工具</span>}
                        </div>
                        {m.error && <pre className="text-xs text-danger whitespace-pre-wrap mt-1 max-h-40 overflow-y-auto">{m.error}</pre>}
                        {m.tools.length > 0 && <div className="text-xs text-mute font-mono mt-1 break-all">{m.tools.join(', ')}</div>}
                      </div>
                    )
                  })}
                </div>
              </>
            )}

            {tab === '工具权限' && (
              <>
                <label className="flex items-center gap-3 rounded-xl border border-line bg-panel px-3 py-2.5 cursor-pointer">
                  <input type="checkbox" checked={!!s.autoApprove} onChange={(e) => setS({ ...s, autoApprove: e.target.checked })} />
                  <div>
                    <div>全部允许，不再询问</div>
                    <div className="text-xs text-mute">开启后"询问"类工具也直接执行；"禁止"的工具仍不会提供给模型。</div>
                  </div>
                </label>
                <div className="text-mute text-xs">自动：直接执行；询问：每次弹窗确认；禁止：不提供给模型。</div>
                {tools.map((t, i) => {
                  const mode: PermissionMode = s.toolPermissions[t.name] ?? (t.dangerous ? 'ask' : 'auto')
                  return (
                    <div key={t.name}>
                      {t.group !== tools[i - 1]?.group && (
                        <div className="flex items-center gap-2 text-xs font-semibold text-mute pt-2 pb-2">
                          <span className="flex-1">{t.group}</span>
                          {/* MCP 服务器的工具默认每次都问：可以按服务器整组改 */}
                          {t.group !== '内置' && (
                            <select
                              className="input !w-28 !py-0.5 font-normal"
                              value=""
                              title="把这个服务器现有的工具全部设成同一种权限；之后新增的工具仍默认询问"
                              onChange={(e) => {
                                const mode = e.target.value as PermissionMode
                                const group = Object.fromEntries(tools.filter((x) => x.group === t.group).map((x) => [x.name, mode]))
                                setS({ ...s, toolPermissions: { ...s.toolPermissions, ...group } })
                              }}
                            >
                              <option value="" disabled>
                                整组设为…
                              </option>
                              {MODE_OPTIONS}
                            </select>
                          )}
                        </div>
                      )}
                      <div className="flex items-center gap-4 border-b border-line pb-3">
                        <div className="flex-1 min-w-0">
                          <div className="font-mono">
                            {t.name}
                            {t.readOnly && (
                              <span className="ml-2 font-sans text-xs text-mute" title="服务器自己声明这个工具只读。这只是它的说法，应用不会据此自动放行">
                                只读（服务器自述）
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-mute">{t.description}</div>
                        </div>
                        <select
                          className="input !w-28"
                          value={mode}
                          onChange={(e) =>
                            setS({ ...s, toolPermissions: { ...s.toolPermissions, [t.name]: e.target.value as PermissionMode } })
                          }
                        >
                          {MODE_OPTIONS}
                        </select>
                      </div>
                    </div>
                  )
                })}
              </>
            )}
          </div>
        </div>
        <div className="px-5 py-3 border-t border-line flex justify-end gap-2">
          <button className="btn" onClick={cancel}>
            取消
          </button>
          <button className="btn btn-primary" onClick={save}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
