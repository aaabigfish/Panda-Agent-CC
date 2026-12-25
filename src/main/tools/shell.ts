import { OS_NAME, SHELL_NAME } from '../platform'
import { getTask, killTask, killTree, spawnShell, startTask, stripAnsi, taskOutput } from '../tasks'
import { checkPath } from './fs'
import { OutputBuffer, truncate, type ToolDef } from './types'

const fmtStatus = (s: string) => ({ running: '运行中', done: '已完成', failed: '失败', killed: '已停止' })[s] ?? s

export const shellTools: ToolDef[] = [
  {
    name: 'shell_exec',
    description: `在本机执行 ${SHELL_NAME} 命令（${OS_NAME}）。用于 git、npm/pnpm、forge、hardhat、搜索文件等。cwd 必须在允许的工作目录内。不要执行需要交互输入的命令。常驻或耗时很长的命令（dev server、SSH 隧道、长时间测试/构建）请设 background: true 放到后台运行，之后用 task_output 查看输出、task_kill 停止。`,
    dangerous: true,
    schema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: `${SHELL_NAME} 命令` },
        cwd: { type: 'string', description: '工作目录绝对路径' },
        timeout: { type: 'number', description: '超时秒数，默认 120（后台任务不受限制）' },
        background: { type: 'boolean', description: '是否放到后台运行，立即返回任务 ID' },
        title: { type: 'string', description: '后台任务的简短中文标题，如"启动本地测试链"' }
      },
      required: ['command', 'cwd']
    },
    run({ command, cwd, timeout = 120, background, title }, { settings, signal, convId }) {
      const dir = checkPath(cwd, settings)
      if (background) {
        const t = startTask(convId, title || command.slice(0, 60), command, dir)
        // 等一会儿收集初始输出，便于判断是否启动成功
        return new Promise((resolve) => {
          setTimeout(() => {
            const info = t.info
            resolve(
              truncate(
                `已在后台启动，任务 ID: ${info.id}（状态：${fmtStatus(info.status)}${info.endedAt ? `，exit code: ${info.exitCode}` : ''}）\n初始输出:\n${stripAnsi(t.out) || '(暂无)'}`,
                8000
              )
            )
          }, 2000)
        })
      }
      return new Promise((resolve) => {
        const child = spawnShell(command, dir)
        const out = new OutputBuffer()
        let note = ''
        const onData = (d: string) => out.push(d)
        child.stdout!.on('data', onData)
        child.stderr!.on('data', onData)
        const kill = () => killTree(child)
        const timer = setTimeout(() => {
          note = `\n[超时 ${timeout}s，已终止。常驻/长时间命令请用 background: true]`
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
          resolve(`exit code: ${code}\n${stripAnsi(out.toString())}${note}`)
        })
        child.on('error', (e) => {
          cleanup()
          resolve(`启动失败: ${e.message}`)
        })
      })
    }
  },
  {
    name: 'task_output',
    description: '查看后台任务的状态和输出（默认返回最后 8000 字符）。',
    dangerous: false,
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '任务 ID' },
        tail: { type: 'number', description: '返回最后多少字符，默认 8000' }
      },
      required: ['id']
    },
    async run({ id, tail = 8000 }, { convId }) {
      const t = getTask(id, convId)
      if (!t) return `找不到任务 ${id}`
      const i = t.info
      const dur = Math.round(((i.endedAt ?? Date.now()) - i.startedAt) / 1000)
      const out = taskOutput(id)
      return `任务 ${i.id}「${i.title}」状态：${fmtStatus(i.status)}${i.endedAt ? `，exit code: ${i.exitCode}` : ''}，已运行 ${dur}s\n输出:\n${out.slice(-tail) || '(暂无)'}`
    }
  },
  {
    name: 'task_kill',
    description: '停止一个后台任务（连同其子进程）。',
    dangerous: false,
    schema: {
      type: 'object',
      properties: { id: { type: 'string', description: '任务 ID' } },
      required: ['id']
    },
    async run({ id }, { convId }) {
      const t = getTask(id, convId)
      if (!t) return `找不到任务 ${id}`
      if (t.info.status !== 'running') return `任务 ${id} 已经结束（${fmtStatus(t.info.status)}）`
      killTask(id)
      return `已停止任务 ${id}`
    }
  }
]
