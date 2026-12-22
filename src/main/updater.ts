import { app, BrowserWindow, dialog, shell, type MessageBoxOptions } from 'electron'
import { autoUpdater } from 'electron-updater'
import { isMac } from './platform'
import { confirmQuit } from './tray'

const RELEASES_URL = 'https://github.com/aaabigfish/Panda-Agent-CC/releases/latest'

let busy = false

function box(win: BrowserWindow | null, opts: MessageBoxOptions) {
  // 窗口隐藏在托盘时不能作为父窗口，否则对话框也看不见
  return win?.isVisible() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts)
}

// 手动检查 GitHub Releases：有新版本询问是否下载，下载完询问是否重启安装。
export async function checkForUpdates(win: BrowserWindow | null): Promise<void> {
  if (!app.isPackaged) {
    await box(win, { type: 'info', title: '检查更新', message: '开发环境不支持检查更新', detail: `当前版本 ${app.getVersion()}` })
    return
  }
  if (busy) {
    await box(win, { type: 'info', title: '检查更新', message: '正在检查或下载更新，请稍候…' })
    return
  }
  busy = true
  try {
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true
    const r = await autoUpdater.checkForUpdates()
    const latest = r?.updateInfo.version
    if (!r?.isUpdateAvailable || !latest) {
      await box(win, { type: 'info', title: '检查更新', message: '已是最新版本', detail: `当前版本 ${app.getVersion()}` })
      return
    }
    if (isMac) {
      // macOS 的自动安装（Squirrel.Mac）要求应用有 Developer ID 签名，未签名的包只能手动下载 dmg 覆盖安装
      const { response } = await box(win, {
        type: 'info',
        title: '发现新版本',
        message: `发现新版本 ${latest}（当前 ${app.getVersion()}）`,
        detail: '请在下载页获取新的 dmg 安装包，覆盖安装即可。',
        buttons: ['打开下载页', '取消'],
        defaultId: 0,
        cancelId: 1
      })
      if (response === 0) await shell.openExternal(RELEASES_URL)
      return
    }
    const { response } = await box(win, {
      type: 'info',
      title: '发现新版本',
      message: `发现新版本 ${latest}（当前 ${app.getVersion()}）`,
      detail: '是否立即下载？下载在后台进行，完成后会再次提示。',
      buttons: ['下载', '取消'],
      defaultId: 0,
      cancelId: 1
    })
    if (response !== 0) return
    await autoUpdater.downloadUpdate()
    const done = await box(win, {
      type: 'info',
      title: '下载完成',
      message: `新版本 ${latest} 已下载完成`,
      detail: '现在重启即可完成更新；选择"稍后"则在下次退出时自动安装。',
      buttons: ['立即重启', '稍后'],
      defaultId: 0,
      cancelId: 1
    })
    if (done.response === 0 && confirmQuit()) autoUpdater.quitAndInstall()
  } catch (e) {
    await box(win, { type: 'error', title: '检查更新失败', message: '检查更新失败', detail: String((e as Error)?.message ?? e) })
  } finally {
    busy = false
  }
}
