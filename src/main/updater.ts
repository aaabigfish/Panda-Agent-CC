import { app, BrowserWindow, dialog } from 'electron'
import { autoUpdater } from 'electron-updater'

// 启动时检查 GitHub Releases，有新版本就后台下载，下载完提示重启安装。
export function initUpdater(): void {
  if (!app.isPackaged) return
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('error', (e) => console.error('[updater]', e?.message ?? e))
  autoUpdater.on('update-downloaded', async (info) => {
    const win = BrowserWindow.getAllWindows()[0]
    const opts = {
      type: 'info' as const,
      title: '发现新版本',
      message: `新版本 ${info.version} 已下载完成`,
      detail: '现在重启即可完成更新；选择"稍后"则在下次退出时自动安装。',
      buttons: ['立即重启', '稍后'],
      defaultId: 0,
      cancelId: 1
    }
    const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
    if (response === 0) autoUpdater.quitAndInstall()
  })
  autoUpdater.checkForUpdates().catch((e) => console.error('[updater]', e?.message ?? e))
}
