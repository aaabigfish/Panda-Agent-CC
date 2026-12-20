import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { spawn } from 'child_process'
import { join } from 'path'
import type { Attachment, ConversationPatch, Project, ProviderConfig, Rect, Settings } from '@shared/types'
import { resolveConfirm, runAgent, stopAgent } from './agent'
import * as browser from './browser'
import { stopDriver } from './computer'
import { listModels } from './llm'
import { closeMcp, mcpStatus, reloadMcp } from './mcp'
import { getSettings, saveSettings } from './settings'
import { deleteConversation, deleteProject, getConversation, listConversations, listProjects, saveProject, searchConversations, updateConversation } from './store'
import { toolInfos } from './tools'
import { closeAllSsh } from './tools/ssh'
import { checkForUpdates } from './updater'

let win: BrowserWindow | null = null

/** 在目录中打开 Windows Terminal；未安装时退回到 PowerShell 窗口 */
function openTerminal(dir: string): Promise<string> {
  return new Promise((resolve) => {
    const wt = spawn('wt.exe', ['-d', dir], { detached: true, stdio: 'ignore' })
    wt.on('spawn', () => {
      wt.unref()
      resolve('')
    })
    wt.on('error', () => {
      const ps = spawn('cmd.exe', ['/c', 'start', 'powershell.exe'], { cwd: dir, detached: true, stdio: 'ignore' })
      ps.on('spawn', () => {
        ps.unref()
        resolve('')
      })
      ps.on('error', (err) => resolve(err.message))
    })
  })
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Panda Agent CC',
    backgroundColor: '#262624',
    autoHideMenuBar: true,
    // 隐藏系统标题栏，最小化/最大化/关闭按钮叠加在页面右上角
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#c2c0b6', height: 40 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  // 拖拽文件到非聊天区域时，阻止窗口跳转到 file://
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file:')) e.preventDefault()
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
  browser.initBrowser(win)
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
    win?.setTitleBarOverlay({ color: '#00000000', symbolColor: light ? '#3d3d3a' : '#c2c0b6', height: 40 })
  })
  ipcMain.handle('tools:list', () => toolInfos())
  ipcMain.handle('mcp:status', () => mcpStatus())
  ipcMain.handle('mcp:reload', async () => reloadMcp((await getSettings()).mcpConfig))

  ipcMain.handle('conv:list', () => listConversations())
  ipcMain.handle('conv:search', (_e, q: string) => searchConversations(q))
  ipcMain.handle('conv:get', (_e, id: string) => getConversation(id))
  ipcMain.handle('conv:update', (_e, id: string, patch: ConversationPatch) => updateConversation(id, patch))
  ipcMain.handle('conv:delete', (_e, id: string) => {
    stopAgent(id)
    browser.closeConv(id)
    return deleteConversation(id)
  })
  ipcMain.handle('shell:openPath', (_e, path: string) => shell.openPath(path))
  ipcMain.handle('shell:openTerminal', (_e, dir: string) => openTerminal(dir))

  ipcMain.handle('project:list', () => listProjects())
  ipcMain.handle('project:save', (_e, p: Project) => saveProject(p))
  ipcMain.handle('project:delete', async (_e, id: string) => {
    const ids = await deleteProject(id)
    ids.forEach(browser.closeConv)
  })

  ipcMain.handle('agent:send', (_e, convId: string, projectId: string | undefined, text: string, attachments?: Attachment[]) => {
    if (win)
      runAgent(win, convId, projectId, text, attachments).catch((err) =>
        win?.webContents.send('agent:event', convId, { type: 'error', error: String(err.message ?? err) })
      )
  })
  ipcMain.handle('agent:stop', (_e, convId: string) => stopAgent(convId))
  ipcMain.handle('agent:confirm-response', (_e, requestId: string, ok: boolean) => resolveConfirm(requestId, ok))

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
}

app.whenReady().then(() => {
  app.setAppUserModelId('com.panda.agentcc')
  registerIpc()
  createWindow()
  getSettings().then((s) => reloadMcp(s.mcpConfig))
})

app.on('window-all-closed', () => {
  closeAllSsh()
  stopDriver()
  void closeMcp()
  app.quit()
})
