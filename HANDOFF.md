# PureClaude 开发交接文档

> 用途：在新会话里继续开发时，先让 AI 读这个文件。

## 1. 项目目标

这是一个类似 Claude Desktop 的桌面应用，只给我个人用。最初只支持 Windows，后来加了 macOS / Linux 支持（见第 9 节；下文未特别说明的平台细节都是 Windows 的）。

原始需求：

1. 对话框
2. 设置（导入 LLM API Key 等）
3. 能打开浏览器；LLM 可以读取浏览器里打开的内容，并能操作浏览器和我的鼠标键盘
4. 能 SSH 到云服务器，自动跑脚本
5. 能直接操作电脑上的目录和文件（读取、写入、删除）
6. 应用名：PureClaude（原名 Panda Agent CC）

## 2. 分阶段计划

| 阶段 | 内容 | 状态 |
|---|---|---|
| MVP | 对话、设置、本地文件与命令、SSH/SFTP、权限确认、会话存储、token 统计 | 已在本机验证 |
| 第二阶段 | 内置浏览器（右侧分栏、多标签页、登录态持久化）+ 浏览器工具：读取页面、截图（以图片发给 LLM）、点击、输入、按键、执行 JS、Console | 已实测 |
| 第三阶段 | MCP 支持（stdio / streamable http / sse）；Computer Use（PowerShell + Win32 SendInput 控制鼠标键盘，desktopCapturer 截屏） | 代码已写完，typecheck/build 通过，驱动已单测，**待用户端到端实测** |

## 3. 技术栈

- Electron 33 + electron-vite 2 + React 18 + TypeScript 5.7
- Tailwind v4：通过 `@tailwindcss/vite` 接入，主题色在 `styles.css` 里用 `@theme` 定义，暖灰底 `#262624`，主色取自图标的紫色（暗色 `#9b6dff`、浅色 `#7c3aed`），AI 回复用衬线字体。新增颜色请用语义变量：`bg/panel/card/hover/line/fg/sub/mute/accent/success/danger/warning/code`，不要再写 `red-400` 这类硬编码颜色；按钮类有 `.btn`、`.btn-primary`、`.btn-danger`
- 主题：`Settings.theme` 为 `dark` / `light` / `system`。`system` 由渲染层（`SettingsDialog.tsx` 的 `applyTheme`）按 `prefers-color-scheme` 换算成深色或浅色，并监听系统切换；主进程的 `win:theme` 只会收到 `dark` 或 `light`。
- 启动恢复：`App.tsx` 用渲染进程 localStorage 记 `lastConvId` / `lastProjectId`，启动时优先恢复上次会话（含所属项目），会话已删则回退到上次项目；`restoredRef` 保证恢复完成前不会覆盖已存的值
- LLM：
  - `@anthropic-ai/sdk`，用 `messages.stream`
  - `openai` SDK，用于 OpenAI 兼容接口（可接 DeepSeek 等）
  - 两者都支持流式输出和工具调用
- SSH：`ssh2`，带连接池，支持 exec 和 SFTP 的 fastPut / fastGet
- Markdown 渲染：react-markdown + remark-gfm + rehype-highlight + highlight.js（github-dark 主题）
- 打包：electron-builder，生成 NSIS 安装程序（`oneClick: false`，`npmRebuild: false`）
- 会话用 JSON 文件存储，不用 SQLite，避免编译原生模块

## 4. 目录结构

```text
panda-agent-cc/
├─ package.json            # scripts: dev / build / preview / typecheck / dist
├─ .npmrc                  # electron / electron-builder 镜像指向 npmmirror
├─ electron.vite.config.ts # main / preload / renderer 都配置了 @shared 别名，指向 src/shared
├─ electron-builder.yml    # appId com.pureclaude.app
├─ tsconfig.json / tsconfig.node.json / tsconfig.web.json
└─ src/
   ├─ shared/types.ts      # 主进程和渲染进程共用的类型
   ├─ main/
   │  ├─ index.ts          # 创建窗口、注册 IPC
   │  ├─ settings.ts       # 设置读写，敏感字段加密
   │  ├─ store.ts          # 会话的 JSON 存储
   │  ├─ agent.ts          # Agent Loop
   │  ├─ browser.ts        # 内置浏览器管理器（WebContentsView 标签页）
   │  ├─ computer.ts       # Computer Use 驱动（常驻 PowerShell + SendInput、截屏）
   │  ├─ mcp.ts            # MCP 客户端连接管理、动态工具
   │  ├─ llm/index.ts      # callLLM，统一 Anthropic 和 OpenAI 两种接口
   │  └─ tools/
   │     ├─ types.ts       # ToolDef、truncate
   │     ├─ index.ts       # 工具注册、permissionOf
   │     ├─ fs.ts          # fs_list / fs_read / fs_write / fs_edit / fs_delete
   │     ├─ shell.ts       # shell_exec
   │     ├─ ssh.ts         # ssh_list_hosts / ssh_exec / sftp_upload / sftp_download
   │     ├─ browser.ts     # browser_* 工具
   │     └─ computer.ts    # computer_* 工具
   ├─ preload/
   │  ├─ index.ts          # 通过 contextBridge 暴露 window.api
   │  └─ index.d.ts
   └─ renderer/
      ├─ index.html        # 带 CSP
      └─ src/
         ├─ main.tsx
         ├─ styles.css
         ├─ App.tsx        # 侧边栏、会话列表、事件订阅、确认队列
         ├─ Chat.tsx       # 模型切换、消息列表、ToolCard、输入框
         ├─ BrowserPanel.tsx  # 右侧浏览器分栏：标签栏、地址栏、占位 div
         ├─ ConfirmDialog.tsx
         └─ SettingsDialog.tsx  # 标签页：模型 / 工作目录 / SSH 主机 / MCP / 工具权限
```

## 5. 关键设计

### 类型（src/shared/types.ts）

- `ProviderConfig { id, name, type: 'anthropic'|'openai', baseURL?, apiKey, models[] }`
- `SshHost { id, name, host, port, username, authType: 'key'|'password', privateKeyPath?, passphrase?, password? }`
- `PermissionMode = 'auto' | 'ask' | 'deny'`
- `Settings { providers, activeProviderId, activeModel, systemPrompt, maxTokens, allowedDirs, sshHosts, toolPermissions }`
- `ChatMessage`：联合类型，分三种
  - `user`
  - `assistant`（可带 `toolCalls`）
  - `tool`（含 `toolCallId`、`name`、`content`、`isError?`）
- `AgentEvent`：`text` / `message` / `done` / `error`
  - 另有 `status`：聊天区底部那一行临时提示（重试、压缩、正在执行哪个工具及参数），不写入会话记录
- `ConfirmRequest { requestId, tool, args }`
- `ToolInfo { name, description, dangerous, group }`（group：`内置` 或 `MCP: 服务器名`）
- `Settings.mcpConfig`：MCP 配置 JSON 文本（整体加密存储）
- `McpServerStatus { name, state: 'connecting'|'connected'|'error'|'disabled', error?, tools[] }`

### 安全

- 用 Electron `safeStorage`（Windows DPAPI）加密 API Key、SSH 密码和私钥口令。密文以 `enc:` 前缀加 base64 存储。
- 文件工具只能访问白名单目录（`checkPath`，Windows 下比较路径不区分大小写）。
- 删除时用 `shell.trashItem` 移入回收站；不允许删除工作目录根本身。
- 每个工具的权限可设为 auto / ask / deny。未单独设置时，危险工具默认 ask，其余默认 auto。确认弹窗里可以选“始终允许此工具”。
- 窗口开启 `contextIsolation: true`。

### Agent Loop（src/main/agent.ts）

- 最多 50 步，用 AbortController 实现中断。
- 中断时，已经流式输出的文本会追加 `*[已中断]*` 后保存。
- `sanitize()` 会给缺少结果的 tool call 补一条“(已取消)”，避免 API 报错。
- 系统提示词末尾自动追加环境信息：Windows/PowerShell、当前时间、允许的目录、SSH 主机列表。
- IPC 事件：
  - `agent:event`，参数为 convId 和 AgentEvent
  - `agent:confirm`，参数为 convId 和 ConfirmRequest

### LLM（src/main/llm/index.ts）

- Anthropic：连续的多条 tool_result 合并成一条 user 消息。
- OpenAI：流式返回的 tool_calls 按 index 累积参数；参数 JSON 解析失败时，原文放进 `_invalid_json`。
- 输出达到 `max_tokens` 被截断时（Anthropic `stop_reason: max_tokens` / OpenAI `finish_reason: length`），`LLMResult.truncated` 为 true，agent 不执行最后一个工具调用，而是把“参数不完整”作为工具结果回给模型。原因：Anthropic SDK 会把半截 JSON 容错解析成缺字段或数字变短的对象。
- Token 用量：每次 LLM 调用的 usage 存在对应 assistant 消息的 `usage` 字段（OpenAI 需 `stream_options.include_usage`）；Chat.tsx 按“用户消息到下一条用户消息”汇总为一次任务，在任务末尾显示。

### 工具细节

- `fs_list`：depth 最大 6，最多返回 1000 条；跳过 node_modules、.git、out、dist、.next、target、cache、artifacts。
- `fs_read`：输出带行号，支持 offset / limit。
- `fs_edit`：要求 `old_str` 在文件中唯一。
- `shell_exec`：
  - 通过 `powershell.exe -NoProfile -NonInteractive` 执行，输出设为 UTF-8
  - 默认超时 120 秒；超时或中断时用 `taskkill /T /F` 结束整个进程树
- `ssh_exec`：默认超时 300 秒；连接池按主机 id 复用连接；`findHost` 可按 name、id 或 host 匹配。
- 工具输出超过 30000 字符时截断，保留首尾。

### 内置浏览器（src/main/browser.ts + tools/browser.ts）

- 每个标签页是一个 `WebContentsView`，`addChildView` 叠在主窗口上；标签 id = `webContents.id`。
- **标签页按会话隔离**：Tab 带 `convId`；`activeByConv: Map<convId, tabId>` 记录各会话的激活标签；`currentConv` 是界面当前会话（渲染进程切换会话时调 `browser:setConv`），`layout()` 只显示当前会话的激活标签。后台会话的标签页继续运行，可被该会话的 Agent 读取/操作；截图用 `capture()`，后台会话、窗口隐藏或最小化时走 `captureOffscreen()`（没显示在屏幕上的页面不绘制，需临时移到一个全透明的辅助窗口里截）。删除会话/项目时 `closeConv` 关闭其标签页。标签页只在内存中，重启不保留；登录态（同一 partition）所有会话共享。
- 新会话在发第一条消息前就有一个 `draftId`（App.tsx），用于绑定浏览器；首次发送后它就成为会话 ID。
- 入口：输入框底部 `+` 右侧的 Chrome 图标按钮（模型选择左侧），开关状态按会话记录（App `browserConvs`）。
- 渲染进程 `BrowserPanel` 里的占位 div 用 ResizeObserver 把 bounds 发给主进程（`browser:bounds`）。WebContentsView 总在 DOM 之上，所以弹窗（确认/设置）或拖动分栏时传 `null` 隐藏视图。
- Session：`persist:browser`，登录态保存在 `%APPDATA%\PureClaude\Partitions\browser`，重启后保留。UA 改成标准 Chrome UA。
- 谷歌登录：Chrome UA 会被谷歌判定为“不安全的浏览器”，因此只对 `accounts.google.com` 伪装成 Firefox：
  - `onBeforeSendHeaders` 删除 `sec-ch-ua*` 请求头，并替换 UA。
  - `did-start-navigation` 中按 URL 调用 `setUserAgent`，保证页面内 `navigator.userAgent` 与请求头一致。
  - 如果弹出“Windows 安全密钥”，那是 Passkey 流程：点取消，再选“尝试其他方式”→“输入密码”。
- 只能打开 `http` / `https` 地址（`normalizeUrl` 对其他协议直接报错）：`file://` 能读到工作目录之外的文件，而 `browser_open` / `browser_read` 是免确认的。
- `window.open` 转为新标签页（同样只限 `http` / `https`）；console 日志每个标签最多保留 300 条。
- LLM 调用 `browser_open` / `browser_screenshot` 时若面板没打开，主进程发 `browser:show(convId)` 让渲染进程打开该会话的面板。工具通过 `ToolContext.convId` 只操作本会话的标签页。
- 工具：`browser_tabs`、`browser_open`、`browser_nav`、`browser_read`（给可交互元素编号 `[n]`，即 `data-agent-ref`）、`browser_screenshot`、`browser_click`、`browser_type`、`browser_press`、`browser_eval`、`browser_console`。click/type/press/eval 为危险工具，默认 ask。
- 截图：`capturePage` → 缩放到宽 ≤1280 → JPEG(75) → base64，放在 tool 消息的 `images` 字段。
  - Anthropic：tool_result 的 content 为 `[text, image]` 数组。
  - OpenAI：tool 消息只能是文本，所以在这批 tool 消息后追加一条带 `image_url` 的 user 消息。
  - 只发送最近 3 张截图（`keepRecentImages`），更早的替换为文字占位。
- 系统提示词的环境信息里会列出本会话的浏览器标签页，方便 LLM 理解“我打开的页面”。

### Computer Use（src/main/computer.ts + tools/computer.ts）

- 不用 nut.js（原生依赖，与 `npmRebuild: false` 冲突）。改为常驻 `powershell.exe`，启动时 Add-Type 编译一段 C#，调用 Win32 `SendInput` / `SetCursorPos`，并 `SetProcessDPIAware`。
- 协议：stdin 每行一条命令，字段以 `\t` 分隔；stdout 回 `OK x,y`（当前光标）或 `ERR msg`。脚本设置了 UTF-8 输出、`$ProgressPreference='SilentlyContinue'`，异常取最内层 InnerException。
- 截屏：`desktopCapturer` 抓主显示器，缩放到 1280x800 以内，JPEG。LLM 用截图坐标，驱动内换算为物理像素（物理 = 截图坐标 / k）。**只支持主显示器**。
- 工具：`computer_screenshot`（auto）、`computer_click`（button、count 1–3）、`computer_move`、`computer_drag`、`computer_scroll`（dy/dx）、`computer_type`（Unicode 输入，支持中文）、`computer_key`（如 `ctrl+c`、`alt+tab`）。除截图外均为危险工具，默认 ask。
- 操作类工具默认 `screenshot: true`：执行后等 600ms 自动截图返回，减少一轮调用。
- 系统提示词写明截图坐标系，并要求网页任务优先用 browser_*。
- 限制：无法操作以管理员权限运行的窗口（UIPI）；锁屏/UAC 安全桌面下无效。
- 退出时 `stopDriver()`。

### MCP（src/main/mcp.ts）

- 依赖 `@modelcontextprotocol/sdk`（纯 JS，CJS require 正常）。
- 配置兼容 Claude Desktop：`{ "mcpServers": { name: { command, args, env, cwd } | { url, type?: 'http'|'sse', headers } , disabled? } }`。
  - stdio：`StdioClientTransport`，env 合并 `process.env`，stderr 收集后拼进错误信息。
  - 有 url 时默认 Streamable HTTP，`type: "sse"` 用 SSE；HTTP 类走 `proxyFetch`（系统代理）。
- 工具名 `mcp__{server}__{tool}`（非法字符替换，截断 64 字符），全部 dangerous=true（默认 ask）。结果：text → 文本，image → images，resource 转文字，`isError` 时抛错。调用超时 300 秒。
- `reloadMcp(text)`：关闭旧连接 → `++gen` 防竞态 → 并行连接；JSON 错误显示为“(配置)”错误项。启动时、保存设置（mcpConfig 变化）时、点“保存并连接”时重载。退出时 `closeMcp()`。
- 工具注册为动态：`tools/index.ts` 的 `getTools()` = 内置 + `mcpTools()`；`findTool`、`toolInfos`（带 group）。系统提示词列出已连接服务器。
- 设置页 MCP 标签：JSON 编辑（blur 校验）、填入示例、保存并连接、每秒轮询状态卡片（状态/错误/工具列表）。工具权限页按 group 分组。

### 附件上传（renderer/src/attachments.ts + Chat.tsx + llm/index.ts）

- 入口：输入框左下角 `+` 按钮（支持多选，右侧是模型切换下拉）、拖拽到聊天区、在输入框里粘贴（如截图）。只有附件、没有文字时也可以发送。
- `Attachment { name, kind: 'image'|'pdf'|'text', mediaType, data, size }`，保存在 user 消息的 `attachments` 中，会随会话 JSON 持久化。
- 分类与限制：
  - 图片：png/jpg/gif/webp/bmp。长边 >2048 或体积 >3.5MB 时用 canvas 缩放并转 JPEG。
  - PDF：≤20MB，以 base64 存储。
  - 文本/代码：按扩展名白名单或 `text/*` 判断，≤1MB；含 `\0` 的文件视为二进制并拒绝。
- 发给 LLM 的格式：
  - 文本附件拼成 `<file name="...">内容</file>`，放进用户消息正文。
  - Anthropic：图片用 `image` block，PDF 用 `document` block。
  - OpenAI：图片用 `image_url`（data URL），PDF 用 `{type:'file'}`（需要模型支持）。
  - 消息里没有二进制附件时，content 仍是纯字符串，以兼容 DeepSeek 等模型。
- 不支持视觉的模型（例如 DeepSeek）收到图片或 PDF 会报错。
- 主窗口的 `will-navigate` 会拦截 `file:` 跳转，避免把文件拖到非聊天区域时整页被替换。

### 项目（Project）

- 类型：`Project { id, name, dirs, createdAt }`，`dirs[0]` 为主目录。`Conversation` / `ConversationMeta` 带可选 `projectId`。
- 侧栏是项目树：顶部“+ 新建项目”（ProjectDialog.tsx，选目录后默认用目录名作项目名）；项目行 hover 显示 `+` 新会话、`⚙` 编辑、`✕` 删除（同时删除其下会话，不动磁盘文件）。
- 没有 projectId 或项目已不存在的旧会话归入“未归类会话”，使用设置里的全局工作目录。
- 实现方式：`runAgent(win, convId, projectId, ...)` 中把 settings 覆盖为 `{...globalSettings, allowedDirs: project.dirs}`，所以 fs/shell 工具代码无需改动；系统提示词会写明项目名和主目录。
- 会话的 projectId 只在首次创建时写入；前端 `activeProjectId` 随打开的会话切换，启动时默认选中第一个项目。

### 会话存储（main/store.ts）

- 会话是 `userData/conversations/{id}.json`。用户附件和工具截图里的大字段（`data`，以及 PDF 提取出的文字等任何超过 1024 字符的字符串字段）不写进这个文件，而是按内容哈希存成 `userData/attachments/{会话 ID}/{哈希}`，JSON 里换成 `refs: { 字段名: 哈希 }`。运行中每推进一步都要重写会话文件，这样每步读写的只有文字部分。
- `getConversation` 返回完整会话（内容已读回）；列表、搜索、`updateConversation` 直接读写原始 JSON，不加载附件。
- 同一个会话的读、写、删通过 `locked()` 排队执行：运行中的保存、用户改名 / 置顶、删除、界面读取互不交错（以前两次写可能交错成坏文件，改名可能被随后的保存盖掉）。`saveConversation` 以磁盘上的标题、置顶、归档、所属项目为准并写回传入的对象，所以运行中的保存不会盖掉用户刚改的名字。
- 同一个附件对象只哈希、写盘一次（`stored` 这个 WeakMap，按对象和会话 ID 记）；内容相同的文件已经完整地在了就不再写（靠大小判断，写到一半留下的残缺文件会重写）。删除会话时连同它的附件目录一起删。
- 附件文件丢了（比如手动清理过 `attachments` 目录）时，读会话不会失败：截图直接去掉，附件换成一句“内容已丢失”的文本，避免把空的图片块发给模型接口。只有“文件不存在”才算丢失；其他读取错误（句柄用完、没有权限等）照常报错，不会把还在的附件当成丢了。
- 旧版会话文件里内联的内容照常读取，下次保存时自动拆出去。反过来不行：旧版应用读不了拆分后的会话里的附件。

### 项目记忆（src/main/memory.ts + tools/memory.ts + MemoryDialog.tsx）

- 参考 Claude Code：每个项目一个目录，一条记忆一个 Markdown 文件，头部有 `name` / `description` / `type`（user / feedback / project / reference）。同项目所有会话共享，未归类会话没有记忆。
- 索引不单独存文件，由各文件的 `description` 实时生成，避免多个会话并行写入时互相覆盖。
- 每次发消息时 `memoryPrompt()` 把记录规则和索引（最多 200 条，按更新时间）放进系统提示词；正文由模型用 `memory_read` 按需读取。其他会话新存的记忆从下一次发消息起可见。
- 工具 `memory_save` / `memory_read` / `memory_delete` 默认免确认，因为只能读写记忆目录。同名记忆需要 `overwrite: true` 才会覆盖，否则把原文返回给模型合并。
- `Settings.autoMemory`（默认开，全局）：关闭后不注入索引，也不提供 memory_* 工具，已有记忆保留。
- 界面：项目会话顶部的“记忆”按钮打开管理弹窗（查看 / 编辑 / 删除 / 开关）；对话里会显示一行“已保存记忆：…”。
- 单条删除和随项目删除都是移入系统回收站。

### 系统托盘（src/main/tray.ts）

- 点关闭按钮只隐藏窗口，会话和后台任务继续运行；第一次隐藏时弹一次提示（标记文件 `userData/tray-hint-shown`）。
- 单击托盘图标打开窗口；右键菜单有打开、运行中的数量、退出。会话或后台任务数量变化时调用 `refreshTray()`。
- 真正退出走 `before-quit` → `confirmQuit()`：有任务在运行时先询问。安装更新前也要先调它，因为 `quitAndInstall` 会先启动安装程序。
- 窗口隐藏时，工具等待确认、ask_user 提问、任务结束或出错会弹系统通知（`notifyIfHidden`），点击通知打开窗口。
- 安装版只允许一个实例，再次启动会唤回已有窗口；开发版不加锁，可与安装版同时运行。
- 图标是内嵌在代码里的 PNG（16 / 32px）。

### 改名（src/shared/brand.ts + src/main/migrate.ts）

- 2026-12-22 由 Panda Agent CC 改名为 PureClaude。界面和主进程的名字都取自 `APP_NAME`；再改名时还要改 `package.json`、`package-lock.json`、`electron-builder.yml`、`renderer/index.html`，并处理 `OLD_APP_NAME` 的迁移链。
- 数据目录跟着应用名变：首次启动时 `migrateUserData()` 把旧目录复制过来（跳过缓存），旧目录原样保留。必须在 app ready 前执行，因为 API Key 的解密密钥在 `Local State` 里。
- macOS 的解密密钥存在钥匙串里、按应用名区分，改名后旧密文解不开，需要重新填 API Key。
- `nsis.guid` 固定为旧 appId 算出的值，旧版才能原地升级，不要删。
- GitHub 仓库由 Panda-Agent-CC 改名为 PureClaude；已发布的旧版仍请求旧地址，靠 GitHub 的跳转检查更新，所以不要再新建名为 Panda-Agent-CC 的仓库。

### IPC 列表（src/main/index.ts）

- 设置：`settings:get`、`settings:save`
- 工具：`tools:list`
- MCP：`mcp:status`、`mcp:reload`
- 会话：`conv:list`、`conv:get`、`conv:delete`
- 项目：`project:list`、`project:save`、`project:delete`
- 记忆：`memory:list(projectId)`、`memory:save(projectId, memory)`、`memory:delete(projectId, name)`；主进程推送 `memory:changed(projectId)`
- Agent：`agent:send(convId, projectId, text, attachments)`、`agent:stop`、`agent:confirm-response`
- 对话框：`dialog:pickDir`、`dialog:pickFile`
- 浏览器：`browser:state(convId)`、`browser:bounds`、`browser:setConv(convId)`、`browser:new(convId, url?)`、`browser:close`、`browser:activate`、`browser:navigate`、`browser:nav`；主进程推送 `browser:state`（带 convId）、`browser:show(convId)`
- 退出应用时（`will-quit`）调用 `stopAllAgents()`、`closeAllSsh()`、`killAllTasks()`、`stopDriver()`、`closeMcp()`。

### 数据存储位置

- 设置：`%APPDATA%/PureClaude/settings.json`（Electron 的 userData 目录，名字取自 productName）
- 会话：`userData/conversations/{id}.json`
- 项目：`userData/projects.json`
- 项目记忆：`userData/memory/{projectId}/{name}.md`

### 默认设置

- 默认 Provider：
  - Anthropic：claude-sonnet-4-5、claude-opus-4-1
  - OpenAI：gpt-4.1、gpt-4o
  - DeepSeek：baseURL `https://api.deepseek.com`，模型 deepseek-chat
- **以上模型名是凭印象填的，可能需要在设置里改成实际可用的模型 ID。**
- `maxTokens` 默认 8192。
- 系统提示词（中文）：设定为软件工程师助手；动手前先查看现状；涉及密钥等敏感信息或不可逆操作时必须提醒用户确认。

## 6. 运行与构建

```powershell
cd panda-agent-cc
npm install
npm run dev        # 开发模式
npm run typecheck  # 类型检查
npm run dist       # 打包 Windows 安装程序
```

安装时如果报 `EPERM` 无法写入 Electron 缓存（之前在 TRAE 沙箱里遇到过），先设置下面两个环境变量再重新安装：

```powershell
$env:electron_config_cache="$PWD\.cache\electron"
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
npm install
```

- 可选依赖 `cpu-features` 编译失败可以忽略，不影响 ssh2 使用。
- npm 对 `.npmrc` 里的镜像配置会报 “Unknown project config” 警告，可以忽略。
- **移动目录后建议删掉 `node_modules` 和 `out` 再重新 `npm install`。**

### 发布新版本（手动检查更新）

- 仓库地址：https://github.com/aaabigfish/PureClaude 。git 需要走代理推送：`git -c http.proxy=http://127.0.0.1:7890 push`。
- 更新用 electron-updater（src/main/updater.ts）：启动时不再自动检查，只能通过顶部菜单“帮助 → 检查更新”（或“关于”弹窗里的按钮）手动检查；仅安装版可用。检查到新版本后询问是否下载，下载完询问是否立即重启，选“稍后”则在退出时自动安装。
- 顶部菜单栏在 MenuBar.tsx：包含“设置”“帮助（检查更新 / 关于）”。窗口按钮叠加在菜单栏右侧（titleBarOverlay 高 40，菜单栏 h-10、pr-[150px]）。
- 发版流程：
  1. 在 package.json 里把 version 改大；
  2. commit 并 push；
  3. 设置环境变量 `$env:GH_TOKEN="<token>"`（需要 repo 权限）和 `$env:HTTPS_PROXY="http://127.0.0.1:7890"`；
  4. 运行 `npm run release`，它会打包，并把 exe、blockmap 和 latest.yml 上传到对应版本的 Release（tag 为 v{version}）。
- `npm run dist` 只打本地包，不发布。

## 7. 已知问题和待验证项

- [x] 窗口能正常打开（已在本机验证）。
- **从 TRAE 终端启动的 Electron 会继承沙箱限制**：写 `%APPDATA%\PureClaude` 时报 EPERM，Cache 报“拒绝访问”。请在系统自带的终端（Windows Terminal / PowerShell）里运行 `npm run dev`。
- LLM 请求通过 Electron `net.fetch` 走系统代理；Chromium 不允许设置 `content-length` 等请求头，`llm/index.ts` 的 `proxyFetch` 会把它们剔除。
- [x] 真实对话、内置浏览器已实测。
- [x] SSH 跑脚本已实测。
- [x] 安装包（`npm run dist`）安装后能正常运行。
- [ ] Computer Use 端到端实测（LLM 截图 → 点击/输入）。
- [x] MCP 连接真实服务器已实测（stdio 和免登录的远程服务；需要 OAuth 登录的服务还不支持）。
- [ ] 多显示器、非 100% 缩放下的坐标准确性。
- [ ] 默认模型名可能需要修正。
- [ ] renderer 打包后约 988KB（highlight.js 全量引入），以后可以改成按需加载语言。

## 8. 下一步

1. 实测 Computer Use：让 LLM 截图、打开记事本并输入中文、快捷键操作。
2. 可选：连接器（MCP 的 OAuth 登录 + 可视化管理页，2026-12-22 评估过，暂不做）。
3. 可选：多显示器支持、browser_network、highlight.js 按需加载。

## 9. macOS / Linux 支持

平台判断集中在 `src/main/platform.ts`（`isWin` / `isMac` / `OS_NAME` / `SHELL_NAME` / `fixPath`），渲染进程用 `window.api.platform`。

### 打包

```bash
npm run dist:mac     # 在 Mac 上执行，生成 dmg + zip（默认只打本机架构，另一架构加 -- --x64 或 -- --arm64）
npm run dist:linux   # 生成 x64 的 AppImage + deb
npm run release:mac / release:linux   # 打包并上传到 GitHub Release，环境变量同 Windows 发版
```

- macOS 包只能在 Mac 上打。没有 Developer ID 证书，所以包未经公证：从网上下载后首次打开会被系统拦截，要到 系统设置 → 隐私与安全性 里点“仍要打开”（macOS 15 起右键“打开”已不能绕过），或执行 `xattr -cr "/Applications/PureClaude.app"`。
- Linux 包的架构写在脚本里（`--x64`），要 arm64 用 `npx electron-builder --linux --arm64`。
- 图标在 `build/`：`icon.svg`（源文件）、`icon-small.svg`（切面更少，用于 ≤32px）、`icon.png`（1024px，macOS / Linux）、`icon.ico`（Windows，小尺寸用简化版）。界面用 `renderer/src/assets/logo.svg`，托盘图标内嵌在 `tray.ts`，换图标时要一起换。

### 各平台差异

| 功能 | Windows | macOS | Linux |
|---|---|---|---|
| `shell_exec` | `powershell.exe`，`taskkill /T /F` 结束进程树 | `zsh -c`，独立进程组，`SIGKILL` 整组 | `bash -c`，同 macOS |
| 打开终端 | `wt.exe` → PowerShell | `open -a Terminal` | 依次尝试 `x-terminal-emulator`、`gnome-terminal`、`konsole`、`xfce4-terminal`、`xterm` |
| 鼠标键盘驱动 | 常驻 PowerShell + SendInput | 常驻 `osascript`（JXA）+ CGEvent，坐标单位是点 | 每条命令调一次 `xdotool`，仅 X11，需要用户自己安装 |
| 窗口按钮 | 右上角叠加 | 左上角红绿灯（`trafficLightPosition`），菜单栏左侧留 84px | 右上角叠加 |
| 检查更新 | 下载并安装 | 只提示并打开 Release 页（自动安装需要 Developer ID 签名） | AppImage / deb 走 electron-updater |

- `fixPath()`：macOS / Linux 从桌面启动时拿不到 shell 配置里的 PATH，启动时跑一次 `$SHELL -ilc /usr/bin/env` 取回，之后再连 MCP。
- macOS 权限：鼠标键盘需要“辅助功能”，截屏需要“录屏与系统录音”，没授权时工具会返回带路径的中文提示。未签名的包每次重装后可能要重新授权。
- 退出清理（SSH、驱动、MCP）在 `will-quit` 里做，因为 macOS 上 Cmd+Q 不触发 `window-all-closed`。
- 内置浏览器的 UA 按平台生成。数据目录：macOS `~/Library/Application Support/PureClaude`，Linux `~/.config/PureClaude`。

### 验证情况

- [x] typecheck、`electron-vite build` 通过。
- [x] macOS：`shell_exec`（退出码、超时与中断结束进程组）、`fixPath`、JXA 驱动的协议和生成的事件序列（事件只记录、未实际发出）已用脚本测过。
- [ ] `npm run dist:mac` 还没有完整跑通过（只跑到组装 .app，未产出 dmg）。
- [ ] macOS 上真实点击 / 输入（需要先授权辅助功能）、红绿灯与菜单栏的对齐。
- [ ] Linux 全部未实测：打包、窗口按钮叠加、xdotool 驱动。Ubuntu 24.04 上 AppImage 可能因沙箱限制起不来，优先用 deb。
