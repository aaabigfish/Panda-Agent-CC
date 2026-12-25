import type { WebContents } from 'electron'
import * as browser from '../browser'
import { orAbort, truncate, type ToolDef } from './types'

const tabIdProp = { tabId: { type: 'number', description: '标签页 ID，省略则为当前激活的标签页' } }
const targetProps = {
  ...tabIdProp,
  ref: { type: 'number', description: 'browser_read 返回的元素编号 [n]' },
  selector: { type: 'string', description: 'CSS 选择器（与 ref 二选一）' }
}

// 调用处都包了 orAbort：页面加载最多等 10～20 秒，这期间点停止要立刻生效
function waitLoad(c: WebContents, timeoutMs = 20000) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      c.removeListener('did-stop-loading', done)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    c.once('did-stop-loading', done)
    setTimeout(() => !c.isLoading() && done(), 300)
  })
}

const info = (c: WebContents) => `标签页 ${c.id}: ${c.getTitle()}\nURL: ${c.getURL()}`

// 在页面里给可交互元素编号（data-agent-ref），并提取正文文本
const SNAPSHOT_JS = (selector: string | undefined, maxChars: number) => `(() => {
  const root = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.body'}
  if (!root) return { error: '未找到元素: ' + ${JSON.stringify(selector ?? '')} }
  document.querySelectorAll('[data-agent-ref]').forEach(e => e.removeAttribute('data-agent-ref'))
  const sel = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=option],[contenteditable=""],[contenteditable=true],[onclick]'
  const items = []
  let n = 0
  for (const el of root.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect()
    const st = getComputedStyle(el)
    if (r.width === 0 || r.height === 0 || st.visibility === 'hidden' || st.display === 'none') continue
    el.setAttribute('data-agent-ref', ++n)
    const tag = el.tagName.toLowerCase()
    const type = el.getAttribute('type')
    const label = (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '').trim().replace(/\\s+/g, ' ').slice(0, 80)
    const href = tag === 'a' && el.getAttribute('href') ? ' -> ' + el.getAttribute('href').slice(0, 120) : ''
    const val = (tag === 'input' || tag === 'textarea') && el.value ? ' value="' + String(el.value).slice(0, 60) + '"' : ''
    const ph = el.getAttribute('placeholder') ? ' placeholder="' + el.getAttribute('placeholder') + '"' : ''
    items.push('[' + n + '] <' + tag + (type ? ' type=' + type : '') + '> ' + label + val + ph + href)
    if (n >= 400) break
  }
  const text = (root.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim()
  return {
    scroll: Math.round(scrollY) + '/' + Math.max(0, document.documentElement.scrollHeight - innerHeight),
    items,
    text: text.length > ${maxChars} ? text.slice(0, ${maxChars}) + '\\n...[正文已截断，共 ' + text.length + ' 字符]' : text
  }
})()`

/** 定位元素并滚动到可视区，返回中心点坐标 */
async function locate(c: WebContents, ref?: number, selector?: string) {
  if (ref == null && !selector) throw new Error('需要提供 ref 或 selector')
  const q = ref != null ? `[data-agent-ref="${ref}"]` : selector!
  const r = await c.executeJavaScript(`(() => {
    const el = document.querySelector(${JSON.stringify(q)})
    if (!el) return null
    el.scrollIntoView({ block: 'center', inline: 'center' })
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })()`)
  if (!r) throw new Error(`未找到元素 ${q}（页面可能已变化，请重新 browser_read）`)
  return r as { x: number; y: number }
}

function pressKey(c: WebContents, key: string) {
  c.sendInputEvent({ type: 'keyDown', keyCode: key })
  if (key === 'Enter') c.sendInputEvent({ type: 'char', keyCode: '\r' })
  c.sendInputEvent({ type: 'keyUp', keyCode: key })
}

export const browserTools: ToolDef[] = [
  {
    name: 'browser_tabs',
    description: '列出当前会话在内置浏览器中打开的所有标签页（ID、标题、URL、是否激活）。用户提到"我浏览器里的页面"时先调用它。',
    schema: { type: 'object', properties: {} },
    dangerous: false,
    async run(_args, ctx) {
      const s = browser.getState(ctx.convId)
      if (!s.tabs.length) return '(没有打开的标签页)'
      return s.tabs.map((t) => `${t.id === s.activeId ? '* ' : '  '}[${t.id}] ${t.title} — ${t.url}`).join('\n')
    }
  },
  {
    name: 'browser_open',
    description: '在内置浏览器中打开网址并等待加载完成。默认在当前标签页导航；newTab=true 或无标签页时新建标签页。',
    schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '网址（可省略 https://）或搜索词' },
        newTab: { type: 'boolean' },
        ...tabIdProp
      },
      required: ['url']
    },
    dangerous: false,
    async run({ url, newTab, tabId }, ctx) {
      browser.showPanel(ctx.convId)
      if (newTab || !browser.getState(ctx.convId).tabs.length) {
        const id = browser.createTab(ctx.convId, url)
        const c = browser.getWebContents(ctx.convId, id)
        await orAbort(waitLoad(c), ctx.signal)
        return info(c)
      }
      const c = browser.getWebContents(ctx.convId, tabId)
      browser.activateTab(c.id)
      await orAbort(browser.navigate(c.id, url), ctx.signal)
      return info(c)
    }
  },
  {
    name: 'browser_nav',
    description: '标签页后退 / 前进 / 刷新，或关闭标签页。',
    schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['back', 'forward', 'reload', 'close'] }, ...tabIdProp },
      required: ['action']
    },
    dangerous: false,
    async run({ action, tabId }, ctx) {
      const c = browser.getWebContents(ctx.convId, tabId)
      if (action === 'close') {
        browser.closeTab(c.id)
        return `已关闭标签页 ${c.id}`
      }
      browser.nav(c.id, action)
      await orAbort(waitLoad(c), ctx.signal)
      return info(c)
    }
  },
  {
    name: 'browser_read',
    description:
      '读取标签页内容：标题、URL、可交互元素列表（带编号 [n]，可用于 browser_click / browser_type）以及页面正文文本。可用 selector 限定范围。',
    schema: {
      type: 'object',
      properties: {
        ...tabIdProp,
        selector: { type: 'string', description: '只读取该 CSS 选择器匹配的区域' },
        maxChars: { type: 'number', description: '正文最大字符数，默认 15000' }
      }
    },
    dangerous: false,
    async run({ tabId, selector, maxChars }, ctx) {
      const c = browser.getWebContents(ctx.convId, tabId)
      const r = await c.executeJavaScript(SNAPSHOT_JS(selector, maxChars ?? 15000))
      if (r.error) throw new Error(r.error)
      return truncate(
        `${info(c)}\n滚动位置: ${r.scroll}\n\n## 可交互元素\n${r.items.join('\n') || '(无)'}\n\n## 正文\n${r.text || '(空)'}`
      )
    }
  },
  {
    name: 'browser_screenshot',
    description: '对标签页当前可视区域截图，图片会直接发给你查看。适合判断页面布局、样式、图片内容等文本无法表达的信息。',
    schema: { type: 'object', properties: { ...tabIdProp } },
    dangerous: false,
    async run({ tabId }, ctx) {
      const c = browser.getWebContents(ctx.convId, tabId)
      let img = await browser.capture(c.id)
      if (img.isEmpty()) throw new Error('截图为空（浏览器面板可能未显示）')
      const { width } = img.getSize()
      if (width > 1280) img = img.resize({ width: 1280 })
      const size = img.getSize()
      return {
        content: `${info(c)}\n截图尺寸: ${size.width}x${size.height}`,
        images: [{ mediaType: 'image/jpeg', data: img.toJPEG(75).toString('base64') }]
      }
    }
  },
  {
    name: 'browser_click',
    description: '点击页面元素（模拟真实鼠标点击）。用 browser_read 返回的 ref 编号或 CSS selector 指定元素。',
    schema: { type: 'object', properties: targetProps },
    dangerous: true,
    async run({ tabId, ref, selector }, ctx) {
      const c = browser.getWebContents(ctx.convId, tabId)
      const { x, y } = await locate(c, ref, selector)
      c.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
      c.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
      await new Promise((r) => setTimeout(r, 500))
      await orAbort(waitLoad(c, 10000), ctx.signal)
      return `已点击 (${x}, ${y})\n${info(c)}`
    }
  },
  {
    name: 'browser_type',
    description: '在输入框中输入文本。clear=true 先清空原内容；submit=true 输入后按回车。',
    schema: {
      type: 'object',
      properties: { ...targetProps, text: { type: 'string' }, clear: { type: 'boolean' }, submit: { type: 'boolean' } },
      required: ['text']
    },
    dangerous: true,
    async run({ tabId, ref, selector, text, clear, submit }, ctx) {
      const c = browser.getWebContents(ctx.convId, tabId)
      await locate(c, ref, selector)
      const q = ref != null ? `[data-agent-ref="${ref}"]` : selector
      await c.executeJavaScript(`(() => {
        const el = document.querySelector(${JSON.stringify(q)})
        el.focus()
        if (${!!clear}) {
          if ('select' in el && typeof el.select === 'function') el.select()
          else document.execCommand('selectAll')
        }
      })()`)
      // 有选中内容时 insertText 会直接替换
      c.insertText(text)
      if (submit) {
        pressKey(c, 'Enter')
        await new Promise((r) => setTimeout(r, 500))
        await orAbort(waitLoad(c, 10000), ctx.signal)
      }
      return `已输入 ${text.length} 个字符${submit ? ' 并回车' : ''}\n${info(c)}`
    }
  },
  {
    name: 'browser_press',
    description: '向页面发送按键，如 Enter、Tab、Escape、Up、Down、PageDown、PageUp、Home、End、Backspace。可用于滚动页面。',
    schema: { type: 'object', properties: { key: { type: 'string' }, ...tabIdProp }, required: ['key'] },
    dangerous: true,
    async run({ key, tabId }, ctx) {
      const c = browser.getWebContents(ctx.convId, tabId)
      pressKey(c, key)
      await new Promise((r) => setTimeout(r, 300))
      return `已按下 ${key}`
    }
  },
  {
    name: 'browser_eval',
    description:
      '在标签页中执行 JavaScript 并返回结果（JSON 序列化）。可以是表达式，也可以是含 return 的函数体；支持 await。可用于提取结构化数据、滚动、读取 localStorage 等。',
    schema: { type: 'object', properties: { code: { type: 'string' }, ...tabIdProp }, required: ['code'] },
    dangerous: true,
    async run({ code, tabId }, ctx) {
      const c = browser.getWebContents(ctx.convId, tabId)
      const body = /\breturn\b/.test(code) ? code : `return (${code})`
      const r = await c.executeJavaScript(
        `(async () => { ${body} })().then(v => { try { return JSON.stringify(v, null, 2) } catch { return String(v) } })`
      )
      return truncate(r === undefined ? 'undefined' : String(r))
    }
  },
  {
    name: 'browser_console',
    description: '获取标签页最近的控制台日志（最多 300 条），用于前端调试。',
    schema: { type: 'object', properties: { ...tabIdProp, clear: { type: 'boolean', description: '读取后清空' } } },
    dangerous: false,
    async run({ tabId, clear }, ctx) {
      const logs = browser.getLogs(ctx.convId, tabId, clear)
      return truncate(logs.join('\n') || '(无日志)')
    }
  }
]
