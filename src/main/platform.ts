import { execFile } from 'child_process'

export const isWin = process.platform === 'win32'
export const isMac = process.platform === 'darwin'

export const OS_NAME = isWin ? 'Windows' : isMac ? 'macOS' : 'Linux'
/** shell_exec 使用的 shell：既是展示给 LLM 的名字，也是 macOS / Linux 下的可执行文件名 */
export const SHELL_NAME = isWin ? 'PowerShell' : isMac ? 'zsh' : 'bash'

/**
 * macOS / Linux 下从桌面启动的应用拿不到用户在 shell 配置里加的 PATH（Homebrew、nvm 等），
 * 会导致 shell_exec 和 MCP（npx / uvx）找不到命令。启动时向用户的登录 shell 取一次。
 */
export function fixPath(): Promise<void> {
  if (isWin) return Promise.resolve()
  return new Promise((resolve) => {
    const shell = process.env.SHELL || (isMac ? '/bin/zsh' : '/bin/bash')
    execFile(shell, ['-ilc', '/usr/bin/env'], { timeout: 5000, encoding: 'utf8' }, (_err, stdout) => {
      const path = /^PATH=(.+)$/m.exec(stdout ?? '')?.[1]
      if (path) process.env.PATH = path
      resolve()
    })
  })
}
