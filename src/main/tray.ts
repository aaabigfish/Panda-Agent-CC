import { app, BrowserWindow, dialog, Menu, nativeImage, Notification, Tray, type MessageBoxSyncOptions } from 'electron'
import { existsSync, writeFileSync } from 'fs'
import { join } from 'path'
import { isMac, isWin } from './platform'

// 系统托盘：点关闭按钮只隐藏窗口，会话和后台任务继续运行；从托盘菜单（或 Cmd+Q）才真正退出。

/** 与界面左上角相同的 PA 标志，16px 和 32px（高分屏） */
const ICON_1X = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAUNJREFUOE9jZGBgYLheEaHA9P9/PQMDQwKITwA8+M/A8OA/I2OiZseKB4xQzfcJ6cIi/+AfI2Mi483y8PlE2oxhxn8GhgMgA0C2K5DhApCWByAD/oNYwq5hDEIOfgyMzCxgs/7//cPw7sAmhre7V8Hl/v/5zfBq4zyGT+cOw+3DMAAk+fnCEQaJ8GywohcrpzKI+ScysInJgPkfT+9neLl2JnEG/PvxjeHdgY0MYv5JDD9fPGZgFRRhAIk96CvBbQDMC/9+fgc7l1NRi4HPyBbsHU55NQZORQ2410CmYPUCshMVinrgzodZ++3OFYYnc1rAXLwGgGwGOf/Px7dgZ3Mpa6OEzbe7V/EbIJNSw8ClooMScCAxZG/AXUBmOkC4gGwDbpSH72dkYHAg04AFlGQmhn+MjI6MsOzM+P//fCJdgpKdAVvzuuZmvEG/AAAAAElFTkSuQmCC'
const ICON_2X = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAjlJREFUWEfNlz1Iw1AQx/8vfqGDQoXq0KGiUEQnwVGog6sOgu3mB4KDm4g6CFZwUBE3B0G0blZw0NWhFUfBSVFBMYPgFyo6KGrNkzQmXGOSpm1o2q0v9y6/+9+9lzsG3e9sKuwXJKmfMxZkQFD/PIf/IgdEBogSY5vN81sJ6oPRPxcTfTNgLJLDS+xv4TwSWNyeVTdoAOeTobhDEduBEQMLsQbZMAVwMRnaADBgZ6eDNtHAQmyQnU2FgwLncQcd23YlMdbJXIpegeQ8IgNcA/DbxnbQkAMJGYA76DNbV6LbAChOAN/wNKqaWg3l5D9JPCf28LS//e+5f2wJ5V6fUl8Wdmk3oVENWAGom98vT3CzNqf5qu3qgyfYDVZSqq3pbYwiMkwBBaBO6Lo+QiNo6fMDD7vreDs+NC3OrACq2zrg7RmCUFGZcvh6FMf9ziqqGltQHxpFabUHybdn8GQSZR5vmo0ZgSMAVH5Zse+XR9S0d6be+fVwA3F53BkFqMxUXnVdTcv3062mVKY0ZFTADF2Vn6ZFlv8utoL3q1PQE6Ha5lSE+k16Set6RzS5acHSdas0ZFQg01GikZqpZXUn5AWgPxVWHwKzQPICoEVpJDNNA62PrG5CM3J69umdQJ1ThczSkLMC9OxbHTVaI0YqFefXMNuuIh97VuB2PI1VackKMYyYSxR1vy2X4VxSQRlMZIDUQKoMJ4Vqz9NHMw1CkvpdG07VOvlTY4YDfoeGVVHpUnlUEoQD/Xj+C8A2lb790o3CAAAAAElFTkSuQmCC'

let tray: Tray | null = null
let win: BrowserWindow | null = null
let quitting = false
let count: () => { runs: number; tasks: number } = () => ({ runs: 0, tasks: 0 })

function busyText() {
  const { runs, tasks } = count()
  return [runs && `${runs} 个会话`, tasks && `${tasks} 个后台任务`].filter(Boolean).join('、')
}

export function showWindow() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

const hidden = () => !!win && !win.isDestroyed() && !win.isVisible()

function notify(title: string, body: string) {
  // Windows 的 Notification 依赖开始菜单快捷方式，托盘气泡没有这个限制
  if (isWin) {
    tray?.displayBalloon({ title, content: body, iconType: 'none' })
    return
  }
  if (!Notification.isSupported()) return
  const n = new Notification({ title, body })
  n.on('click', showWindow)
  n.show()
}

/** 窗口隐藏在托盘时才弹系统通知，窗口可见时界面上已经能看到 */
export function notifyIfHidden(title: string, body: string) {
  if (hidden()) notify(title, body.replace(/\s+/g, ' ').slice(0, 200))
}

/** 运行中的会话 / 任务数变化时调用，更新悬停提示和菜单 */
export function refreshTray() {
  if (!tray || tray.isDestroyed()) return
  const busy = busyText()
  tray.setToolTip(busy ? `Panda Agent CC\n正在运行：${busy}` : 'Panda Agent CC')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开 Panda Agent CC', click: showWindow },
      { label: busy ? `正在运行：${busy}` : '没有正在运行的任务', enabled: false },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() }
    ])
  )
}

/**
 * 确认可以退出：有任务在运行时先询问。返回 true 后，关闭窗口不再拦截。
 * 安装更新前也要先调用，因为 quitAndInstall 会先启动安装程序，之后再取消退出就晚了。
 */
export function confirmQuit(): boolean {
  if (quitting) return true
  const busy = busyText()
  if (busy) {
    const opts: MessageBoxSyncOptions = {
      type: 'warning',
      title: '退出 Panda Agent CC',
      message: `${busy}正在运行，退出会中断它们`,
      buttons: ['仍要退出', '取消'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    }
    const r = win && !hidden() ? dialog.showMessageBoxSync(win, opts) : dialog.showMessageBoxSync(opts)
    if (r !== 0) return false
  }
  quitting = true
  return true
}

function hideWindow(w: BrowserWindow) {
  // macOS 全屏时直接隐藏会留下黑屏，先退出全屏
  if (isMac && w.isFullScreen()) {
    w.once('leave-full-screen', () => w.hide())
    w.setFullScreen(false)
  } else w.hide()
  // 只在第一次提示，避免用户以为应用已经退出
  const flag = join(app.getPath('userData'), 'tray-hint-shown')
  if (existsSync(flag)) return
  notify('Panda Agent CC 仍在后台运行', '任务会继续执行。点击托盘图标可重新打开，右键选择"退出"可完全关闭。')
  try {
    writeFileSync(flag, '')
  } catch {
    // 写不进去只会下次再提示一次
  }
}

export function initTray(w: BrowserWindow, counter: typeof count) {
  win = w
  count = counter
  const icon = nativeImage.createFromBuffer(Buffer.from(ICON_1X, 'base64'))
  icon.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(ICON_2X, 'base64') })
  tray = new Tray(icon)
  // macOS 点击托盘图标会弹出菜单，不再额外打开窗口
  if (!isMac) tray.on('click', showWindow)
  tray.on('balloon-click', showWindow)
  refreshTray()

  w.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    hideWindow(w)
  })
  app.on('before-quit', (e) => {
    if (!confirmQuit()) e.preventDefault()
  })
}
