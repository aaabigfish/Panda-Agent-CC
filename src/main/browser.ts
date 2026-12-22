import { BrowserWindow, WebContentsView, session, type Session, type WebContents } from 'electron'
import type { BrowserState, Rect } from '@shared/types'
import { isMac, isWin } from './platform'

// 内置浏览器：每个标签页是一个 WebContentsView，叠加在主窗口右侧分栏的占位区域上。
// 标签页按会话隔离（每个会话有自己的一组标签页），只显示当前会话的激活标签页。
// 所有会话共用一个持久化 partition，cookie / localStorage 存在 userData/Partitions/browser，登录态共享且重启后仍在。

const PARTITION = 'persist:browser'
const MAX_LOGS = 300
const HOME = 'https://www.bing.com'

interface Tab {
  id: number
  convId: string
  view: WebContentsView
  logs: string[]
}

let win: BrowserWindow | null = null
let ses: Session | null = null
const tabs = new Map<number, Tab>()
/** 每个会话当前激活的标签页 */
const activeByConv = new Map<string, number>()
/** 界面上正在显示的会话 */
let currentConv: string | null = null
let bounds: Rect | null = null
const boundsWaiters: (() => void)[] = []

const wc = (t: Tab) => t.view.webContents

// UA 里的系统标识要和真实平台一致，否则与 navigator.platform 对不上，更容易被判定为异常浏览器
const UA_OS = isWin ? 'Windows NT 10.0; Win64; x64' : isMac ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64'
const CHROME_UA = `Mozilla/5.0 (${UA_OS}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`
const FIREFOX_UA = `Mozilla/5.0 (${UA_OS.replace('10_15_7', '10.15')}; rv:146.0) Gecko/20100101 Firefox/146.0`
const isGoogleLogin = (url: string) => url.startsWith('https://accounts.google.com/')

function getSession() {
  if (!ses) {
    ses = session.fromPartition(PARTITION)
    // 去掉 UA 中的 Electron/应用名，降低被 Google 等站点识别为嵌入式浏览器而拒绝登录的概率
    ses.setUserAgent(CHROME_UA)
    // Google 登录页会拦截嵌入式 Chromium，在登录页伪装成 Firefox 并去掉 Client Hints
    ses.webRequest.onBeforeSendHeaders({ urls: ['https://accounts.google.com/*'] }, (d, cb) => {
      const h = d.requestHeaders
      for (const k of Object.keys(h)) if (k.toLowerCase().startsWith('sec-ch-ua')) delete h[k]
      h['User-Agent'] = FIREFOX_UA
      cb({ requestHeaders: h })
    })
  }
  return ses
}

export function initBrowser(w: BrowserWindow) {
  win = w
  w.on('closed', () => {
    tabs.clear()
    activeByConv.clear()
    win = null
  })
}

const convTabs = (convId: string) => [...tabs.values()].filter((t) => t.convId === convId)

export function getState(convId: string): BrowserState {
  return {
    convId,
    activeId: activeByConv.get(convId) ?? null,
    tabs: convTabs(convId).map((t) => ({
      id: t.id,
      title: wc(t).getTitle(),
      url: wc(t).getURL(),
      loading: wc(t).isLoading(),
      canGoBack: wc(t).navigationHistory.canGoBack(),
      canGoForward: wc(t).navigationHistory.canGoForward()
    }))
  }
}

function emitState(convId: string) {
  if (win && !win.isDestroyed()) win.webContents.send('browser:state', getState(convId))
}

function layout() {
  const activeId = currentConv ? activeByConv.get(currentConv) : undefined
  for (const t of tabs.values()) {
    const show = t.id === activeId && !!bounds
    if (show) t.view.setBounds(bounds!)
    t.view.setVisible(show)
  }
}

export function setBounds(r: Rect | null) {
  bounds = r && r.width > 0 && r.height > 0 ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null
  layout()
  if (bounds) boundsWaiters.splice(0).forEach((f) => f())
}

/** 渲染进程切换会话时调用 */
export function setConv(convId: string | null) {
  currentConv = convId
  layout()
}

function normalizeUrl(input: string): string {
  const s = input.trim()
  if (!s) return HOME
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(s)) return `http://${s}`
  if (/^https?:/i.test(s)) return s
  // file:// 能读到工作目录之外的文件，data: / chrome:// 等也不是网页，一律不开
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) throw new Error('内置浏览器只能打开 http / https 网址（带端口的地址请写全 http:// 或 https://）')
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(s)) return `https://${s}`
  return `https://www.bing.com/search?q=${encodeURIComponent(s)}`
}

export function createTab(convId: string, url?: string): number {
  if (!win) throw new Error('主窗口未就绪')
  // 地址不合法时在创建标签页之前就报错
  const target = normalizeUrl(url ?? HOME)
  const view = new WebContentsView({
    webPreferences: { session: getSession(), sandbox: true, contextIsolation: true, backgroundThrottling: false }
  })
  const id = view.webContents.id
  const tab: Tab = { id, convId, view, logs: [] }
  tabs.set(id, tab)
  win.contentView.addChildView(view)
  // 先给一个默认尺寸，面板收起时页面也有正常布局，便于 Agent 读取/点击
  view.setBounds(bounds ?? { x: 0, y: 0, width: 1024, height: 768 })
  view.setVisible(false)

  const c = view.webContents
  c.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) createTab(convId, url)
    return { action: 'deny' }
  })
  // 页面内 navigator.userAgent 也要与请求头一致
  c.on('did-start-navigation', (d) => {
    if (!d.isMainFrame || d.isSameDocument) return
    const ua = isGoogleLogin(d.url) ? FIREFOX_UA : CHROME_UA
    if (c.getUserAgent() !== ua) c.setUserAgent(ua)
  })
  c.on('console-message', (_e, level, message, line, sourceId) => {
    const lv = ['verbose', 'info', 'warning', 'error'][level] ?? String(level)
    tab.logs.push(`[${lv}] ${message}${sourceId ? `  (${sourceId}:${line})` : ''}`)
    if (tab.logs.length > MAX_LOGS) tab.logs.splice(0, tab.logs.length - MAX_LOGS)
  })
  for (const ev of ['did-start-loading', 'did-stop-loading', 'page-title-updated', 'did-navigate', 'did-navigate-in-page'] as const) {
    c.on(ev as 'did-start-loading', () => emitState(convId))
  }

  activeByConv.set(convId, id)
  layout()
  c.loadURL(target).catch(() => {})
  emitState(convId)
  return id
}

export function closeTab(id: number) {
  const t = tabs.get(id)
  if (!t) return
  tabs.delete(id)
  win?.contentView.removeChildView(t.view)
  wc(t).close()
  if (activeByConv.get(t.convId) === id) {
    const last = convTabs(t.convId).pop()
    if (last) activeByConv.set(t.convId, last.id)
    else activeByConv.delete(t.convId)
  }
  layout()
  emitState(t.convId)
}

/** 会话删除时关闭它的所有标签页 */
export function closeConv(convId: string) {
  for (const t of convTabs(convId)) closeTab(t.id)
}

export function activateTab(id: number) {
  const t = tabs.get(id)
  if (!t) return
  activeByConv.set(t.convId, id)
  layout()
  emitState(t.convId)
}

/** 取会话内的标签页；id 省略时取该会话的激活标签页 */
export function getTab(convId: string, id?: number): Tab {
  const t = tabs.get(id ?? activeByConv.get(convId) ?? -1)
  if (!t || t.convId !== convId)
    throw new Error(id != null ? `标签页 ${id} 不存在` : '当前会话没有打开的标签页，请先用 browser_open 打开网页')
  return t
}

export function getWebContents(convId: string, id?: number): WebContents {
  return wc(getTab(convId, id))
}

export function getLogs(convId: string, id?: number, clear = false): string[] {
  const t = getTab(convId, id)
  const logs = [...t.logs]
  if (clear) t.logs.length = 0
  return logs
}

/** 导航并等待加载完成（超时不报错） */
export async function navigate(id: number, url: string, timeoutMs = 20000) {
  const t = tabs.get(id)
  if (!t) throw new Error(`标签页 ${id} 不存在`)
  await Promise.race([wc(t).loadURL(normalizeUrl(url)).catch(() => {}), new Promise((r) => setTimeout(r, timeoutMs))])
}

export function nav(id: number, action: 'back' | 'forward' | 'reload' | 'stop') {
  const t = tabs.get(id)
  if (!t) return
  const c = wc(t)
  if (action === 'back') c.navigationHistory.goBack()
  else if (action === 'forward') c.navigationHistory.goForward()
  else if (action === 'reload') c.reload()
  else c.stop()
}

/** 截图：当前会话的标签页会展开面板显示后再截；后台会话的标签页、窗口隐藏或最小化时借用透明窗口截图 */
export async function capture(id: number) {
  const t = tabs.get(id)
  if (!t) throw new Error(`标签页 ${id} 不存在`)
  activateTab(id)
  if (t.convId === currentConv && win?.isVisible() && !win.isMinimized()) {
    if (!bounds) {
      showPanel(t.convId)
      await new Promise<void>((resolve) => {
        boundsWaiters.push(resolve)
        setTimeout(resolve, 1500)
      })
    }
    await new Promise((r) => setTimeout(r, 200))
    return wc(t).capturePage()
  }
  return captureOffscreen(t)
}

/**
 * 没有显示在屏幕上的页面不会绘制，capturePage 会报错或一直等待（stayHidden 也一样）。
 * 截图时把标签页临时移到一个全透明、不抢焦点、不接收鼠标的窗口里，截完放回主窗口。
 */
async function captureOffscreen(t: Tab): Promise<Electron.NativeImage> {
  const { width, height } = bounds ?? { width: 1280, height: 800 }
  const helper = new BrowserWindow({ width, height, show: false, frame: false, skipTaskbar: true, focusable: false })
  helper.setOpacity(0)
  helper.setIgnoreMouseEvents(true)
  try {
    win?.contentView.removeChildView(t.view)
    helper.contentView.addChildView(t.view)
    t.view.setBounds({ x: 0, y: 0, width, height })
    t.view.setVisible(true)
    helper.showInactive()
    // 首帧画出来之前截图会报错或为空，稍等重试
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 200))
      const img = await Promise.race([
        wc(t).capturePage().catch(() => null),
        new Promise<null>((r) => setTimeout(() => r(null), 1500))
      ])
      if (img && !img.isEmpty()) return img
    }
    throw new Error('截图失败：页面没有完成绘制')
  } finally {
    helper.contentView.removeChildView(t.view)
    // 截图途中标签页可能已被关闭
    if (tabs.has(t.id) && win && !win.isDestroyed()) win.contentView.addChildView(t.view)
    helper.destroy()
    layout()
  }
}

/** 让渲染进程打开该会话的浏览器面板（Agent 打开网页时调用） */
export function showPanel(convId: string) {
  win?.webContents.send('browser:show', convId)
}
