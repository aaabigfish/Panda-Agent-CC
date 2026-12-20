import { spawn } from 'child_process'
import { checkPath } from './fs'
import { truncate, type ToolDef } from './types'

export const shellTools: ToolDef[] = [
  {
    name: 'shell_exec',
    description:
      '在本机执行 PowerShell 命令（Windows）。用于 git、npm/pnpm、forge、hardhat、搜索文件等。cwd 必须在允许的工作目录内。不要执行需要交互输入或常驻的命令（如 dev server）。',
    dangerous: true,
    schema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'PowerShell 命令' },
        cwd: { type: 'string', description: '工作目录绝对路径' },
        timeout: { type: 'number', description: '超时秒数，默认 120' }
      },
      required: ['command', 'cwd']
    },
    run({ command, cwd, timeout = 120 }, { settings, signal }) {
      const dir = checkPath(cwd, settings)
      return new Promise((resolve) => {
        const child = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`],
          { cwd: dir, windowsHide: true, env: { ...process.env, FORCE_COLOR: '0', CI: '1' } }
        )
        let out = ''
        const onData = (d: Buffer) => (out += d.toString('utf8'))
        child.stdout.on('data', onData)
        child.stderr.on('data', onData)
        const kill = () => spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'])
        const timer = setTimeout(() => {
          out += `\n[超时 ${timeout}s，已终止]`
          kill()
        }, timeout * 1000)
        signal.addEventListener('abort', kill, { once: true })
        child.on('close', (code) => {
          clearTimeout(timer)
          resolve(truncate(`exit code: ${code}\n${out.replace(/\x1b\[[0-9;]*m/g, '')}`))
        })
        child.on('error', (e) => {
          clearTimeout(timer)
          resolve(`启动失败: ${e.message}`)
        })
      })
    }
  }
]
