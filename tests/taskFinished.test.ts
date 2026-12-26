import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/tray', () => ({ refreshTray: () => {} }))
const { killConvTasks, killTask, startTask, takeFinished } = await import('../src/main/tasks')

const ended = (id: string) => vi.waitFor(() => expect(tasksEnded.has(id)).toBe(true), { timeout: 5000 })
const tasksEnded = new Set<string>()
function start(conv: string, command: string) {
  const t = startTask(conv, command, command, process.cwd())
  t.child.on('close', () => tasksEnded.add(t.info.id))
  return t.info.id
}
afterEach(() => ['a', 'b'].forEach((c) => killConvTasks(c, true)))

describe.skipIf(process.platform === 'win32')('takeFinished', () => {
  it('reports each task that ended on its own, once, to its own conversation', async () => {
    const ok = start('a', 'true')
    const bad = start('a', 'exit 3')
    const other = start('b', 'true')
    await Promise.all([ended(ok), ended(bad), ended(other)])
    const note = takeFinished('a')
    expect(note).toContain(`后台任务 ${ok}「true」已结束：成功，exit code 0`)
    expect(note).toContain(`后台任务 ${bad}「exit 3」已结束：失败，exit code 3`)
    expect(note).not.toContain(other)
    expect(takeFinished('a')).toBe('')
    expect(takeFinished('b')).toContain(other)
  })

  it('says nothing about a task that is still running or that was stopped', async () => {
    const id = start('a', 'sleep 30')
    expect(takeFinished('a')).toBe('')
    killTask(id)
    await ended(id)
    expect(takeFinished('a')).toBe('')
  })

  it('forgets the tasks of a deleted conversation', async () => {
    const id = start('a', 'true')
    await ended(id)
    killConvTasks('a', true)
    expect(takeFinished('a')).toBe('')
  })
})
