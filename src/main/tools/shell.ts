import { spawn } from 'child_process'
import { isWin, OS_NAME, SHELL_NAME } from '../platform'
import { checkPath } from './fs'
import { truncate, type ToolDef } from './types'

export const shellTools: ToolDef[] = [
  {
    name: 'shell_exec',
    description: `在本机执行 ${SHELL_NAME} 命令（${OS_NAME}）。用于 git、npm/pnpm、forge、hardhat、搜索文件等。cwd 必须在允许的工作目录内。不要执行需要交互输入或常驻的命令（如 dev server）。`,
    dangerous: true,
    schema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: `${SHELL_NAME} 命令` },
        cwd: { type: 'string', description: '工作目录绝对路径' },
        timeout: { type: 'number', description: '超时秒数，默认 120' }
      },
      required: ['command', 'cwd']
    },
    run({ command, cwd, timeout = 120 }, { settings, signal }) {
      const dir = checkPath(cwd, settings)
      return new Promise((resolve) => {
        const env = { ...process.env, FORCE_COLOR: '0', CI: '1' }
        const child = isWin
          ? spawn(
              'powershell.exe',
              ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`],
              { cwd: dir, windowsHide: true, env }
            )
          : // detached：让命令自成进程组，超时/中断时可以整组结束
            spawn(SHELL_NAME, ['-c', command], { cwd: dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
        let out = ''
        const onData = (d: Buffer) => (out += d.toString('utf8'))
        child.stdout.on('data', onData)
        child.stderr.on('data', onData)
        const kill = () => {
          if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'])
          else if (child.pid) {
            try {
              process.kill(-child.pid, 'SIGKILL')
            } catch {
              // 进程组已退出
            }
          }
        }
        const timer = setTimeout(() => {
          out += `\n[超时 ${timeout}s，已终止]`
          kill()
        }, timeout * 1000)
        signal.addEventListener('abort', kill, { once: true })
        // 命令结束后必须摘掉监听：同一次运行里之后再点停止时，这个 PID 可能已被别的进程复用
        const cleanup = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', kill)
        }
        child.on('close', (code) => {
          cleanup()
          resolve(truncate(`exit code: ${code}\n${out.replace(/\x1b\[[0-9;]*m/g, '')}`))
        })
        child.on('error', (e) => {
          cleanup()
          resolve(`启动失败: ${e.message}`)
        })
      })
    }
  }
]
