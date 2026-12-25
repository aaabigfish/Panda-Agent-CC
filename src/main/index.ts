import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { spawn } from 'child_process'
import { join } from 'path'
import { APP_NAME, OLD_APP_NAME } from '@shared/brand'
import type { Attachment, ConversationPatch, MemoryInput, Project, ProviderConfig, Rect, Settings } from '@shared/types'
import { cancelInterjection, discardAgent, interject, resolveConfirm, runAgent, runningCount, stopAgent, stopAllAgents } from './agent'
import * as browser from './browser'
import { stopDriver } from './computer'
import { listModels } from './llm'
import { closeMcp, mcpStatus, reloadMcp } from './mcp'
import { deleteMemory, deleteProjectMemory, listMemories, saveMemory } from './memory'
import { migrateUserData } from './migrate'
import { fixPath, isMac, isWin } from './platform'
import { getSettings, saveSettings } from './settings'
import { deleteConversation, deleteProject, getConversation, listConversations, listProjects, saveProject, searchConversations, updateConversation } from './store'
import { killAllTasks, killConvTasks, killTask, listTasks, runningTaskCount, taskOutput } from './tasks'
import { toolInfos } from './tools'
import { resolveAsk } from './tools/ask'
import type { AskAnswer } from '@shared/types'
import { closeAllSsh } from './tools/ssh'
import { initTray, showWindow } from './tray'
import { checkForUpdates } from './updater'

let win: BrowserWindow | null = null

/** 在目录中打开系统终端：依次尝试候选程序，成功返回空串，全部失败返回错误信息 */
function openTerminal(dir: string): Promise<string> {
  const candidates: [string, string[]][] = isWin
    ? [
        ['wt.exe', ['-d', dir]],
        ['cmd.exe', ['/c', 'start', 'powershell.exe']]
      ]
    : isMac
      ? [['open', ['-a', 'Terminal', dir]]]
      : ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'].map((c) => [c, []])
  return new Promise((resolve) => {
    const tryNext = (i: number, lastError: string) => {
      if (i >= candidates.length) return resolve(lastError)
      const [cmd, args] = candidates[i]
      const p = spawn(cmd, args, { cwd: dir, detached: true, stdio: 'ignore' })
      p.on('spawn', () => {
        p.unref()
        resolve('')
      })
      p.on('error', (err) => tryNext(i + 1, err.message))
    }
    tryNext(0, '')
  })
}

/** 只把网页和邮件链接交给系统打开，其他协议（file:、自定义协议等）忽略 */
function openExternal(url: string) {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: APP_NAME,
    backgroundColor: '#262624',
    autoHideMenuBar: true,
    // 隐藏系统标题栏：Windows / Linux 的窗口按钮叠加在页面右上角，macOS 的红绿灯在左上角
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#c2c0b6', height: 40 },
    // 红绿灯在 40px 高的菜单栏里垂直居中
    trafficLightPosition: { x: 14, y: 13 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })
  // 主窗口只显示应用自身的页面：回复里的链接交给系统浏览器，拖进来的文件也不跳转。
  // 否则外部网页会加载进主窗口，并拿到 preload 暴露的 window.api（能读到解密后的密钥）
  win.webContents.on('will-navigate', (e, url) => {
    const dev = process.env.ELECTRON_RENDERER_URL
    if (dev && url.startsWith(dev)) return
    e.preventDefault()
    openExternal(url)
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
  browser.initBrowser(win)
  initTray(win, () => ({ runs: runningCount(), tasks: runningTaskCount() }))
}

function registerIpc() {
  ipcMain.handle('settings:get', () => getSettings())
  ipcMain.handle('settings:save', async (_e, s: Settings) => {
    const prev = (await getSettings()).mcpConfig
    await saveSettings(s)
    if (s.mcpConfig !== prev) void reloadMcp(s.mcpConfig)
  })
  ipcMain.handle('app:info', () => ({
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    dataDir: app.getPath('userData')
  }))
  ipcMain.handle('app:checkUpdate', () => checkForUpdates(win))
  ipcMain.handle('provider:models', (_e, p: ProviderConfig) => listModels(p))
  ipcMain.handle('win:theme', (_e, theme: string) => {
    const light = theme === 'light'
    win?.setBackgroundColor(light ? '#faf9f5' : '#262624')
    // macOS 的红绿灯由系统绘制，没有这个接口
    if (!isMac) win?.setTitleBarOverlay({ color: '#00000000', symbolColor: light ? '#3d3d3a' : '#c2c0b6', height: 40 })
  })
  ipcMain.handle('tools:list', () => toolInfos())
  ipcMain.handle('mcp:status', () => mcpStatus())
  ipcMain.handle('mcp:reload', async () => reloadMcp((await getSettings()).mcpConfig))

  ipcMain.handle('conv:list', () => listConversations())
  ipcMain.handle('conv:search', (_e, q: string) => searchConversations(q))
  ipcMain.handle('conv:get', (_e, id: string) => getConversation(id))
  ipcMain.handle('conv:update', (_e, id: string, patch: ConversationPatch) => updateConversation(id, patch))
  ipcMain.handle('conv:delete', (_e, id: string) => {
    discardAgent(id)
    browser.closeConv(id)
    killConvTasks(id, true)
    return deleteConversation(id)
  })
  ipcMain.handle('shell:openPath', (_e, path: string) => shell.openPath(path))
  ipcMain.handle('shell:openTerminal', (_e, dir: string) => openTerminal(dir))

  ipcMain.handle('project:list', () => listProjects())
  ipcMain.handle('project:save', (_e, p: Project) => saveProject(p))
  ipcMain.handle('project:delete', async (_e, id: string) => {
    // 先停掉项目下正在运行的会话，否则它们会把刚删掉的会话文件写回来
    for (const c of await listConversations()) if (c.projectId === id) discardAgent(c.id)
    const ids = await deleteProject(id)
    ids.forEach((cid) => {
      browser.closeConv(cid)
      killConvTasks(cid, true)
    })
    await deleteProjectMemory(id)
  })

  ipcMain.handle('memory:list', (_e, projectId: string) => listMemories(projectId))
  ipcMain.handle('memory:save', (_e, projectId: string, m: MemoryInput) => saveMemory(projectId, m))
  ipcMain.handle('memory:delete', (_e, projectId: string, name: string) => deleteMemory(projectId, name))

  ipcMain.handle('agent:send', (_e, convId: string, projectId: string | undefined, text: string, attachments?: Attachment[]) => {
    if (win)
      runAgent(win, convId, projectId, text, attachments).catch((err) =>
        win?.webContents.send('agent:event', convId, { type: 'error', error: String(err.message ?? err) })
      )
  })
  ipcMain.handle('agent:interject', (_e, convId: string, id: string, text: string, attachments?: Attachment[]) => interject(convId, id, text, attachments))
  ipcMain.handle('agent:cancel-interjection', (_e, convId: string, id: string) => cancelInterjection(convId, id))
  ipcMain.handle('agent:stop', (_e, convId: string) => stopAgent(convId))
  ipcMain.handle('agent:confirm-response', (_e, requestId: string, ok: boolean) => resolveConfirm(requestId, ok))
  ipcMain.handle('agent:ask-response', (_e, requestId: string, answer: AskAnswer) => resolveAsk(requestId, answer))

  ipcMain.handle('dialog:pickDir', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('dialog:pickFile', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'showHiddenFiles'] })
    return r.canceled ? null : r.filePaths[0]
  })

  ipcMain.handle('browser:state', (_e, convId: string) => browser.getState(convId))
  ipcMain.handle('browser:bounds', (_e, r: Rect | null) => browser.setBounds(r))
  ipcMain.handle('browser:setConv', (_e, convId: string | null) => browser.setConv(convId))
  ipcMain.handle('browser:new', (_e, convId: string, url?: string) => browser.createTab(convId, url))
  ipcMain.handle('browser:close', (_e, id: number) => browser.closeTab(id))
  ipcMain.handle('browser:activate', (_e, id: number) => browser.activateTab(id))
  ipcMain.handle('browser:navigate', (_e, id: number, url: string) => browser.navigate(id, url))
  ipcMain.handle('browser:nav', (_e, id: number, action: 'back' | 'forward' | 'reload' | 'stop') => browser.nav(id, action))

  ipcMain.handle('tasks:list', (_e, convId: string) => listTasks(convId))
  ipcMain.handle('tasks:output', (_e, id: string) => taskOutput(id))
  ipcMain.handle('tasks:kill', (_e, id: string) => killTask(id))
  ipcMain.handle('tasks:killAll', (_e, convId: string) => killConvTasks(convId))
}

// 窗口可能隐藏在托盘里，再次启动时唤回它，而不是另开一个（两个实例会互相覆盖数据）。
// 开发版不加锁，可以和安装版同时运行。
const primary = !app.isPackaged || app.requestSingleInstanceLock()
if (!primary) app.quit()
app.on('second-instance', showWindow)
// macOS 点击 Dock 图标
app.on('activate', showWindow)

// 用 --user-data-dir 指定了其他目录时不迁移
const defaultDir = join(app.getPath('appData'), APP_NAME)
if (primary && app.getPath('userData') === defaultDir) migrateUserData(join(app.getPath('appData'), OLD_APP_NAME), defaultDir)

app.whenReady().then(() => {
  if (!primary) return
  app.setAppUserModelId('com.pureclaude.app')
  registerIpc()
  createWindow()
  // MCP 的 stdio 服务器（npx 等）依赖 PATH，先修正再连接
  fixPath()
    .then(getSettings)
    .then((s) => reloadMcp(s.mcpConfig))
})

app.on('window-all-closed', () => app.quit())

// 清理放在 will-quit：macOS 上 Cmd+Q 退出时不会触发 window-all-closed
app.on('will-quit', () => {
  stopAllAgents()
  closeAllSsh()
  killAllTasks()
  stopDriver()
  void closeMcp()
})
