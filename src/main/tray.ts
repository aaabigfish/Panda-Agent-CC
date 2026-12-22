import { app, BrowserWindow, dialog, Menu, nativeImage, Notification, Tray, type MessageBoxSyncOptions } from 'electron'
import { APP_NAME } from '@shared/brand'
import { existsSync, writeFileSync } from 'fs'
import { join } from 'path'
import { isMac, isWin } from './platform'

// 系统托盘：点关闭按钮只隐藏窗口，会话和后台任务继续运行；从托盘菜单（或 Cmd+Q）才真正退出。

/** build/icon-small.svg 渲染成的 PNG，16px 和 32px（高分屏） */
const ICON_1X = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAv5JREFUOE91k99rHFUcxc/3zq+dmWx3R7KbddskKwhqg0/CRtDS+iQohWalLykqKLa0f0FTDB1RsNDXCkIlqE+F0KYlDxbxQfEptWlqaSSNLdpsaNJks5nt7uz8uHfnSlIaal3P4/3x4X7PuYfwP3IPyx6rEE6vkKYvryhvT05Sq9tRenbxy4+ikSjBSUqhnLIJC404MDVbjQPMJQxnJiZo6uk7O4BvP7479YAVyhHTioYJPN/PsHQvgUcMHU1GKmlGEACMYbkQNn4dn8iOboF2ADffn13yud2/ZKTRsJT4/qYloWtGmNKxHvu8mEtrcQy0PGC46dU+ueTkdgB3PpgZaXbMS4qlQJo6Hq3raISbtare+/sCs/02wxsBM3sG+wyDVloY8gWaEpXjV5yp7RfcPPLbjLSsMjMYwoebcQfhDxvhy6MHp4vtrX3XlezWYuNcTs0cH2K1sMC1lLeBa0evZofpxrH5veDJPFEUGcFfwrHvUWF3mCbXTZ426+hBabXNxt/lepR55XVLf/iHQKyoQ7RwYmaO/OpLpcyyqZOA1/F/cc6dPtAtsvF3Ny6WhKyYPQo0mxCI5DLx059fVAWrgAsknOPRrur3zmfffdgNcP6t6s9OytyvaQKZ5v0gb3Wuk3TdHrSpjuwuLaitCr/vttebXR2kY7Pb8z+RC8kG9y+ulRQvNWCHihbGSpMXn9s2UY6dmgHMspeqB9m+O+bmknnF0V+tPPHhwWvT1nqGndel+l4mrRmSCCKga4M/Hhh+DBgfP4FQ+aqdvwvLFmivtSN/fqDDOvpPiV/ymiL/Tk63egMyIZgKkETAtcqLV/c9jnFLfOxUS83fsmHkACLUF2Xbqect4Ss84EhCmSXWyUjJ+43YSgd7Lu+z/vUTvS/GLmSc2ptAvBuKhjhigv1ZUCm2gJQORBxIJATU1poszg58M7qd1H/KJM8eHgEXJ2EoZa9qBunVkokk4VJqc6SoZ9QLn3Yv07Oxya+P7BXr+lncfsFQk+QQTbpd6/wPaWBNaAXCNBwAAAAASUVORK5CYII='
const ICON_2X = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAACEpJREFUWEetl3uMXFUdx7/n3HPunZk7z+6js3S3XaGiQkApommjtrz+kBoIkhJoyysCSymRl7y2EZc/iKgJxj+kQjFpeBRiUw2FpqFUUTQ8Ai0UEDWudMtud/Yx052dmTt37rnnYe5MKWxbyrZ6kvvPzDm/3ye/3+98f79D8D+sB6+szd0LF48/Q8ZP1Aw5kYMPXhusFDB3Zrroog+rUjRq8SHC8eiGDeTh47U3a4CBAcPof+r9IbFuDAmZd8pXKPYPaYwKIDOHo1gksAh8Q7GlpwfXDQwQORuYzwV46AdyeaDVukBjsT5oMd9NQAhQGDao2xyloC57u102OnrIpSAEu4jC2t8+Qd4+FshnAjxwVf12ReitgpAFnzYQOXdTBIVhjXoN8DlDRQVQissF8xkbGZnhLiQEo8zg6cc2knVHAzkqwDPXDIlhnYLvuNpw4lAKUEowdx6azidGTdN5tAJmIbQIJqpVlXPTVkcHUCgAjH/iTgRAouoH3/CDL1/6bG7o0yBHALx/xd9uD+zMw0IwTBsXw5pi0liBvSBpOUnOJscIRKNlIgILbQbJKKZDD8TwMJe2eVsbMDEBBEHrgwK+NF3yc8p+8obn033HBHjnyrf+rmPOaaqhoQxDgySR6HFQDiQG9yuUNA+qLAHCmEU4Z6FltaJgJEr1mkzxLEungeiL0kENwGSIb1ZrUCHZd8P2XO9nAnxwzRvLvSD2ghWn0KGBkQaxngQaKo5awTTPCa2josM0TeAjzT+oWCyNZLKbMI4DYR3G8DBmxZtRSMSBsY+A9HQZZzFA1AyE43yvb6u77WOIGSnYs+rNV4WyF0cARgNOpw3la4iiaEZCaEBKb5KS9i2hYI9dtLXz7auvNm1xG9+lBBfL0F9aEvU5KZ5jFBTdeYBbAH1r3D8548SDioGg7LW+7eklRwC8PPAyS/0zFxoQUIciPs+BKIUIpyU0NISoelMq85wxc352ydaed49W0ddea/KBrN4hDVmTZclkFP6unI+FVU9aHmONsoEhRCRT9PTLN2cGIxuHIvDu6tefDGR8dfSje0oCQVFATkuEshZSM0Zco+8/4/crfjobcblsRfmRrOOuYZQhWS7h2/MZYgmKwp6WNglmPdW3LXPVDIDdK3fXlbbi8Z4YxIEQwvNCS+4n7fESa4tXvJSILSQb147NBuD6y8yZdV7bmaSxjvxkUZ7qxlj3OQzljzSmhhRCSvbfuD3XfQjgH6veWFlTsafj3TF4+yoqZk+E7U4h1u54IFSCa76ZrP/h5bNx/vGevpVmfRCUbvpqWQRZFnNyCyzEcgRRGiII37ZW3fx8ZlMzBe+senMXySUWmeJekU+M2p3ZEEQqQBtUVd1L+fFLycbbXjoegBtXm+WpA8VNpwqTti2GRBuFCg3cdgonTbDvXbW7b3vubPLhLTsu9iXZkld72ZxYBSAGsC1Ahk0FKXiVka6g+2vkiVtKxwMQ7X3gvJF9PTwxPxKseI6iXmp1E9sliLdTWRtji4npv3UuWNcwGgGHPNjAbA6EEjAGY6o42PWr9V88Xuc7zx9pe1+IdzrjmW7GDWIZikZJg0YAsoKTyGhYtecvaabA3HPfLqQ6FiEMD2pnVKohAh2qWmY4bMsPLyFrXjlmVzsc8Lml+y+cZtiRZjaoTWAngXC8hA45LubFQ1sqa/cXdi47uwXw4x+thBfbiGSSw7ZbEF4dFVUP/PZBZ25H4zfkphfXHE8Unrtw4ncB9ApGNBxaRo4dCPL1uuU4FjNCQxJ3Ve/OJa0ibELctW4Eis5D0gVcFyiWUMSYTC8YZr5vJjNu9QJy81+PKkCHg21bNpGvwHstgUpvRk3Jk5LSpNI219UQJtAwlPk9L52bmKEDpv/eJ9HgTSFCLgutFKawB21dUwhDgkpFb2rv375qNlH409LXf250/a48FWGGWZxmbNCEBVnwW0JkOU+dvOM7M4XIDCxjqH7LgyE2OIdvQZmef1kJOgWEBOVxq2aK7vpcMfcw2fzIUQWpdv6mMwua3ePr5CVZi7k0GpssAitnAwZQpQCGEjH4kuWei3ObFT+jGZl773sVgi0GYyibgsieUbEhNTDpQSvI8dEYksXOAynG/gLV2ADOdpMnfl3yLnjmLGPF7ymG+rwUpx0EHHVlg1gUiJpRkgOcQo35kMx+rffFpUc2o2Yd3N+/HDX6B1iMT6f/jUxHGVDZ1pUM6vB8EjaG2nk6yMCXxqv4mCIqrYjqnNtQyViOpcBpaxRSnMFXNlTDgCQYaJo3AabD7KLTXznn0I06YiIyd/cPSU27Te8eiwcGkARIZIAwAMIGJvbHG7lSPsYJhZYcRnIECjKQUIF0LaWzzGYdiDMXUbV70oaCBaszhmBcftC7c9npn66jIwH61z3q0fJqt21fApIBbg5ws4DFAL+GRq2uxGDWSksXJiDQDQpEst1MKIHmXDaEge/ZGiZj2+QkCBWHSiVQnjZ3nLZz2S+PCRD9Wf/F2mq8LZrFMp/sDepALNlMxYERLXL+PBuaNSPQXJHeOhwQEmgEMKFqgimhVN1zdIB8mH/2SvfwW/SZY7l54NLbYZvrQdVpMw4lMggr01IMdrFEkIIWDhAVWyTfSjcVdMYivA6Qp9jmgRnD6Md7PvdhYh66Yjm0WAcqzwYxdvNgIoPKvkCkC/NtFTgt580LftA5IQKwd+mArLW33n9iD5PDQ2UeX7EQk/onIOoiEDVHO0kZvpdhrNreCr0fAMTyYfgWq6ivI38e+P88zY6mfOah76+E0nd6XuaM2N75MNJ6T/r87vgL6/44G6X83CKcrRHTd8vXvcLC4eTW2074ef5fzoDUhjA91vgAAAAASUVORK5CYII='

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
  tray.setToolTip(busy ? `${APP_NAME}\n正在运行：${busy}` : APP_NAME)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `打开 ${APP_NAME}`, click: showWindow },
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
      title: `退出 ${APP_NAME}`,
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
  notify(`${APP_NAME} 仍在后台运行`, '任务会继续执行。点击托盘图标可重新打开，右键选择"退出"可完全关闭。')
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
