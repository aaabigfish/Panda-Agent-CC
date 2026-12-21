import * as pc from '../computer'
import { isMac, isWin } from '../platform'
import type { ToolDef, ToolOutput } from './types'

// 快捷键的修饰键因系统而异，示例要给当前系统能用的
const MOD = isMac ? 'cmd' : 'ctrl'
const KEY_EXAMPLES = isMac
  ? '"enter"、"cmd+c"、"cmd+tab"、"cmd+space"、"cmd+shift+4"、"f5"（修饰键：cmd、ctrl、alt 即 option、shift）'
  : isWin
    ? '"enter"、"ctrl+c"、"alt+tab"、"win+r"、"ctrl+shift+esc"、"f5"'
    : '"enter"、"ctrl+c"、"alt+tab"、"super"、"ctrl+alt+t"、"f5"'

const xy = {
  x: { type: 'number', description: '截图坐标系中的 X（像素）' },
  y: { type: 'number', description: '截图坐标系中的 Y（像素）' }
}
const shotProp = { screenshot: { type: 'boolean', description: '操作后是否自动截图返回，默认 true' } }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function shot(prefix: string): Promise<ToolOutput> {
  const [img, cur] = await Promise.all([pc.captureScreen(), pc.cursor()])
  return {
    content: `${prefix}屏幕截图 ${img.width}x${img.height}，光标位于 (${cur.x}, ${cur.y})`,
    images: [{ mediaType: 'image/jpeg', data: img.jpeg }]
  }
}

async function after(msg: string, pos: { x: number; y: number }, screenshot?: boolean): Promise<string | ToolOutput> {
  const text = `${msg}，光标位于 (${pos.x}, ${pos.y})`
  if (screenshot === false) return text
  await sleep(600)
  return shot(text + '。\n')
}

export const computerTools: ToolDef[] = [
  {
    name: 'computer_screenshot',
    description:
      '截取本机主显示器整个屏幕，图片直接发给你查看。所有 computer_* 工具的坐标都以这张截图的像素坐标为准。操作桌面前先截图确认界面状态。',
    schema: { type: 'object', properties: {} },
    dangerous: false,
    async run() {
      return shot('')
    }
  },
  {
    name: 'computer_click',
    description: '在屏幕指定坐标点击鼠标（真实系统鼠标）。可指定按键和次数（2 = 双击）。',
    schema: {
      type: 'object',
      properties: {
        ...xy,
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: '默认 left' },
        count: { type: 'number', description: '点击次数，默认 1，双击传 2' },
        ...shotProp
      },
      required: ['x', 'y']
    },
    dangerous: true,
    async run({ x, y, button = 'left', count = 1, screenshot }) {
      const n = Math.min(3, Math.max(1, Math.round(count)))
      const pos = await pc.click(x, y, button, n)
      return after(`已在 (${x}, ${y}) ${button} 点击 ${n} 次`, pos, screenshot)
    }
  },
  {
    name: 'computer_move',
    description: '把鼠标移动到屏幕指定坐标（用于悬停显示菜单/提示）。',
    schema: { type: 'object', properties: { ...xy, ...shotProp }, required: ['x', 'y'] },
    dangerous: true,
    async run({ x, y, screenshot }) {
      return after(`已移动鼠标`, await pc.move(x, y), screenshot)
    }
  },
  {
    name: 'computer_drag',
    description: '按住鼠标左键从 (x1,y1) 拖动到 (x2,y2) 后松开。',
    schema: {
      type: 'object',
      properties: {
        x1: { type: 'number' },
        y1: { type: 'number' },
        x2: { type: 'number' },
        y2: { type: 'number' },
        ...shotProp
      },
      required: ['x1', 'y1', 'x2', 'y2']
    },
    dangerous: true,
    async run({ x1, y1, x2, y2, screenshot }) {
      return after(`已从 (${x1}, ${y1}) 拖动到 (${x2}, ${y2})`, await pc.drag(x1, y1, x2, y2), screenshot)
    }
  },
  {
    name: 'computer_scroll',
    description: '在屏幕指定坐标处滚动鼠标滚轮。dy > 0 向下、< 0 向上；dx > 0 向右。单位为滚轮格（1 格约 3 行）。',
    schema: {
      type: 'object',
      properties: {
        ...xy,
        dy: { type: 'number', description: '垂直滚动格数，默认 3' },
        dx: { type: 'number', description: '水平滚动格数，默认 0' },
        ...shotProp
      },
      required: ['x', 'y']
    },
    dangerous: true,
    async run({ x, y, dy = 3, dx = 0, screenshot }) {
      return after(`已在 (${x}, ${y}) 滚动 dy=${dy} dx=${dx}`, await pc.scroll(x, y, dy, dx), screenshot)
    }
  },
  {
    name: 'computer_type',
    description: '向当前获得焦点的输入位置键入文本（支持中文等任意 Unicode，\\n 会按回车）。先用 computer_click 点击输入框获得焦点。',
    schema: { type: 'object', properties: { text: { type: 'string' }, ...shotProp }, required: ['text'] },
    dangerous: true,
    async run({ text, screenshot }) {
      return after(`已输入 ${String(text).length} 个字符`, await pc.typeText(String(text)), screenshot)
    }
  },
  {
    name: 'computer_key',
    description: `按下键盘按键或组合键，如 ${KEY_EXAMPLES}。多个组合用空格分隔将依次按下，如 "${MOD}+a ${MOD}+c"。`,
    schema: { type: 'object', properties: { keys: { type: 'string' }, ...shotProp }, required: ['keys'] },
    dangerous: true,
    async run({ keys, screenshot }) {
      return after(`已按下 ${keys}`, await pc.pressKeys(String(keys)), screenshot)
    }
  }
]
