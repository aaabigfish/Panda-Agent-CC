import { BrowserWindow } from 'electron'
import { randomUUID } from 'crypto'
import type { AskAnswer, AskQuestion } from '@shared/types'
import { notifyIfHidden } from '../tray'
import type { ToolDef } from './types'

const pending = new Map<string, (a: AskAnswer) => void>()

export function resolveAsk(requestId: string, answer: AskAnswer) {
  pending.get(requestId)?.(answer)
  pending.delete(requestId)
}

const send = (channel: string, ...args: unknown[]) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send(channel, ...args))

export const askTools: ToolDef[] = [
  {
    name: 'ask_user',
    description:
      '向用户提出选择题并等待回答（界面会显示可点击的选项，单选或多选，另带"其他"输入框）。需要用户在多个方案中做决定、确认偏好或澄清需求时使用，不要在回复正文里列出 A/B/C 让用户手动输入。一次可问 1-4 个问题，每题 2-6 个选项；推荐项放第一个并在 label 末尾加"（推荐）"。',
    dangerous: false,
    schema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', description: '完整的问题' },
              header: { type: 'string', description: '很短的标签（≤6 字），如"方案"、"范围"' },
              options: {
                type: 'array',
                minItems: 2,
                maxItems: 6,
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', description: '选项文字（简短）' },
                    description: { type: 'string', description: '选项的说明 / 取舍' }
                  },
                  required: ['label']
                }
              },
              multiSelect: { type: 'boolean', description: '是否允许多选' }
            },
            required: ['question', 'options']
          }
        }
      },
      required: ['questions']
    },
    async run({ questions }, { signal, convId }) {
      const qs = questions as AskQuestion[]
      const requestId = randomUUID()
      const answer = await new Promise<AskAnswer>((resolve) => {
        pending.set(requestId, resolve)
        signal.addEventListener('abort', () => resolve(null), { once: true })
        send('agent:ask', convId, { requestId, questions: qs })
        notifyIfHidden('等待你的回答', qs[0]?.question ?? '')
      })
      pending.delete(requestId)
      send('agent:ask-done', requestId)
      if (signal.aborted) return '用户中止了运行'
      if (!answer) return '用户跳过了这些问题，未作选择。请按你的判断继续，或直接询问用户。'
      return '用户的回答：\n' + qs.map((q, i) => `${i + 1}. ${q.question}\n   → ${answer[i]?.length ? answer[i].join('；') : '(未选择)'}`).join('\n')
    }
  }
]
