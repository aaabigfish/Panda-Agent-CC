import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/types'

import { APP_NAME } from '@shared/brand'
import logo from './assets/logo.svg'

const REPO = 'https://github.com/aaabigfish/PureClaude'

interface Props {
  onSettings: () => void
  onAbout: () => void
  /** 下拉菜单打开时通知父组件（需要临时隐藏浏览器原生视图，避免遮挡） */
  onMenuOpen: (open: boolean) => void
}

/** 顶部菜单栏：占满窗口宽度，给系统窗口按钮留出位置（macOS 的红绿灯在左侧，Windows / Linux 的按钮在右侧） */
export default function MenuBar({ onSettings, onAbout, onMenuOpen }: Props) {
  const [helpOpen, setHelpOpen] = useState(false)
  const inset = window.api.platform === 'darwin' ? 'pl-[84px] pr-3' : 'pl-3 pr-[150px]'

  useEffect(() => onMenuOpen(helpOpen), [helpOpen, onMenuOpen])

  useEffect(() => {
    if (!helpOpen) return
    const close = () => setHelpOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [helpOpen])

  const item = 'no-drag h-7 px-2.5 rounded-md text-[13px] text-sub hover:bg-card hover:text-fg transition-colors'
  const pick = (fn: () => void) => () => {
    setHelpOpen(false)
    fn()
  }

  return (
    <div className={`drag h-10 shrink-0 flex items-center gap-1 ${inset} bg-panel border-b border-line`}>
      <img src={logo} alt="" className="w-5 h-5 mr-1.5" draggable={false} />
      <span className="font-serif text-[15px] tracking-tight mr-3">{APP_NAME}</span>
      <button className={item} onClick={onSettings}>
        设置
      </button>
      <div className="relative">
        <button
          className={`${item} ${helpOpen ? 'bg-card text-fg' : ''}`}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => setHelpOpen((v) => !v)}
        >
          帮助
        </button>
        {helpOpen && (
          <div
            className="no-drag absolute left-0 top-full mt-1 w-40 py-1 rounded-lg border border-line bg-card shadow-xl z-50"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <button className="w-full text-left px-3 py-1.5 text-[13px] hover:bg-hover" onClick={pick(() => window.api.checkUpdate())}>
              检查更新
            </button>
            <button className="w-full text-left px-3 py-1.5 text-[13px] hover:bg-hover" onClick={pick(onAbout)}>
              关于
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<AppInfo | null>(null)
  useEffect(() => {
    window.api.appInfo().then(setInfo)
  }, [])

  const rows: [string, string][] = info
    ? [
        ['版本', info.version],
        ['Electron', info.electron],
        ['Chromium', info.chrome],
        ['Node.js', info.node],
        ['数据目录', info.dataDir]
      ]
    : []

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px] flex items-center justify-center z-50" onMouseDown={onClose}>
      <div className="bg-bg border border-line rounded-2xl w-[440px] shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="px-6 pt-6 pb-4 flex flex-col items-center text-center">
          <img src={logo} alt="" className="w-16 h-16" draggable={false} />
          <div className="mt-3 font-serif text-xl">{info?.name ?? APP_NAME}</div>
          <div className="mt-1 text-[13px] text-mute">桌面 AI Agent：对话、本地文件、内置浏览器、Computer Use、MCP、SSH</div>
          <div className="mt-1 text-[11px] text-mute">独立开发的第三方应用，与 Anthropic 无关联，非 Claude 官方产品</div>
        </div>
        <div className="px-6 pb-4 space-y-1.5 text-[13px]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex gap-3">
              <span className="w-20 shrink-0 text-mute">{k}</span>
              <span className="text-sub break-all select-text">{v}</span>
            </div>
          ))}
          <div className="flex gap-3">
            <span className="w-20 shrink-0 text-mute">项目主页</span>
            <a className="text-accent hover:underline break-all" href={REPO} target="_blank" rel="noreferrer">
              {REPO.replace('https://', '')}
            </a>
          </div>
        </div>
        <div className="px-6 py-3 border-t border-line flex justify-end gap-2">
          <button className="btn" onClick={() => window.api.checkUpdate()}>
            检查更新
          </button>
          <button className="btn btn-primary" onClick={onClose} autoFocus>
            确定
          </button>
        </div>
      </div>
    </div>
  )
}
