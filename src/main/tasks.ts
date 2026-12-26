import { BrowserWindow } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import type { BgTask } from '@shared/types'
import { isWin, SHELL_NAME } from './platform'
import { refreshTray } from './tray'

/** 启动 shell 命令；Windows 用 PowerShell，其他系统让命令自成进程组，结束时可以整组终止 */
export function spawnShell(command: string, cwd: string): ChildProcess {
  const env = { ...process.env, FORCE_COLOR: '0', CI: '1' }
  const child = isWin
    ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`], {
        cwd,
        windowsHide: true,
        env
      })
    : spawn(SHELL_NAME, ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout!.setEncoding('utf8')
  child.stderr!.setEncoding('utf8')
  return child
}

/** 结束进程及其所有子进程 */
export function killTree(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null) return
  if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      // 进程组已退出
    }
  }
}

export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')

// ---------------- 后台任务 ----------------
// 常驻或耗时很长的命令（dev server、SSH 隧道、长时间测试）在后台运行，按会话隔离，只保存在内存里

/** 每个任务最多保留的输出字符数（超出丢弃最早的部分） */
const MAX_OUT = 200_000

interface Task {
  info: BgTask
  out: string
  child: ChildProcess
}

const tasks = new Map<string, Task>()
/** 已经自己结束、但还没告诉模型的任务，按会话 */
const unreported = new Map<string, BgTask[]>()

/**
 * 取走这个会话里刚结束的后台任务，写成一段可以接在工具结果后面的说明；没有时返回空串。
 * 模型把命令放到后台后不会自己知道它什么时候结束，只能轮询 task_output。
 */
export function takeFinished(convId: string): string {
  const done = unreported.get(convId)
  if (!done) return ''
  unreported.delete(convId)
  return done.map((i) => `\n\n[后台任务 ${i.id}「${i.title}」已结束：${i.status === 'done' ? '成功' : '失败'}，exit code ${i.exitCode}。用 task_output 查看输出]`).join('')
}

function notify(convId: string) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('tasks:changed', convId)
  refreshTray()
}

export function startTask(convId: string, title: string, command: string, cwd: string): Task {
  const child = spawnShell(command, cwd)
  const t: Task = {
    info: { id: randomUUID().slice(0, 8), convId, title, command, cwd, startedAt: Date.now(), status: 'running' },
    out: '',
    child
  }
  const onData = (d: string) => {
    t.out += d
    if (t.out.length > MAX_OUT) t.out = t.out.slice(-MAX_OUT)
  }
  child.stdout!.on('data', onData)
  child.stderr!.on('data', onData)
  const finish = (code: number | null, err?: string) => {
    if (t.info.endedAt) return
    if (err) t.out += `\n启动失败: ${err}`
    t.info.endedAt = Date.now()
    t.info.exitCode = code
    if (t.info.status === 'running') {
      t.info.status = code === 0 ? 'done' : 'failed'
      // 自己结束的（不是被停掉的）记下来，等模型下一次拿到工具结果时告诉它
      unreported.set(convId, [...(unreported.get(convId) ?? []), { ...t.info }])
    }
    notify(convId)
  }
  child.on('close', (code) => finish(code))
  child.on('error', (e) => finish(null, e.message))
  tasks.set(t.info.id, t)
  notify(convId)
  return t
}

export const listTasks = (convId: string): BgTask[] =>
  [...tasks.values()].filter((t) => t.info.convId === convId).map((t) => ({ ...t.info }))

export function getTask(id: string, convId?: string) {
  const t = tasks.get(id)
  return t && (!convId || t.info.convId === convId) ? t : undefined
}

export const taskOutput = (id: string) => stripAnsi(tasks.get(id)?.out ?? '')

export function killTask(id: string) {
  const t = tasks.get(id)
  if (!t || t.info.status !== 'running') return
  t.info.status = 'killed'
  killTree(t.child)
  notify(t.info.convId)
}

/** 结束会话的所有运行中任务；remove 为 true 时同时清掉记录（会话被删除） */
export function killConvTasks(convId: string, remove = false) {
  for (const t of [...tasks.values()]) {
    if (t.info.convId !== convId) continue
    killTask(t.info.id)
    if (remove) tasks.delete(t.info.id)
  }
  if (remove) unreported.delete(convId)
}

export const runningTaskCount = () => [...tasks.values()].filter((t) => t.info.status === 'running').length

export function killAllTasks() {
  for (const t of tasks.values()) if (t.info.status === 'running') killTree(t.child)
}
