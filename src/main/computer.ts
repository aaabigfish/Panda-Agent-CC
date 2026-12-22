import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { APP_NAME } from '@shared/brand'
import { desktopCapturer, screen, systemPreferences } from 'electron'
import { isMac, isWin } from './platform'

// 鼠标键盘驱动（均无原生 npm 依赖，打包无需 rebuild）：
// - Windows：常驻 PowerShell 进程 + C# 调 Win32 SendInput
// - macOS：常驻 osascript（JXA）进程，调 CoreGraphics 的 CGEvent
// - Linux：每条命令调一次 xdotool（仅 X11）
// 常驻进程的协议：stdin 每行一条命令（字段用 \t 分隔），stdout 回 "OK <光标x,y>" 或 "ERR <消息>"
const CS = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class InputDriver {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);

  static void Send(INPUT i) {
    if (SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT))) == 0)
      throw new Exception("SendInput failed (" + Marshal.GetLastWin32Error() + ")，目标窗口可能以管理员权限运行");
  }
  static void Mouse(uint flags, int data) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = unchecked((uint)data); Send(i); }
  static bool IsExt(ushort vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C; }
  static void Key(ushort vk, bool up) { INPUT i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; uint f = up ? 2u : 0u; if (IsExt(vk)) f |= 1u; i.u.ki.dwFlags = f; Send(i); }
  static void Uni(char c, bool up) { INPUT i = new INPUT(); i.type = 1; i.u.ki.wScan = c; i.u.ki.dwFlags = 4u | (up ? 2u : 0u); Send(i); }
  static uint Btn(string b) { return b == "right" ? 0x8u : b == "middle" ? 0x20u : 0x2u; }
  static void MoveTo(int x, int y) { SetCursorPos(x, y); Thread.Sleep(30); }

  public static void Init() { SetProcessDPIAware(); }

  public static string Exec(string line) {
    string[] a = line.Split('\t');
    switch (a[0]) {
      case "move": MoveTo(int.Parse(a[1]), int.Parse(a[2])); break;
      case "click": {
        MoveTo(int.Parse(a[1]), int.Parse(a[2]));
        uint d = Btn(a[3]); int n = int.Parse(a[4]);
        for (int k = 0; k < n; k++) { Mouse(d, 0); Mouse(d << 1, 0); Thread.Sleep(40); }
        break;
      }
      case "drag": {
        int x1 = int.Parse(a[1]), y1 = int.Parse(a[2]), x2 = int.Parse(a[3]), y2 = int.Parse(a[4]);
        MoveTo(x1, y1); Mouse(0x2, 0); Thread.Sleep(80);
        for (int k = 1; k <= 15; k++) { SetCursorPos(x1 + (x2 - x1) * k / 15, y1 + (y2 - y1) * k / 15); Thread.Sleep(15); }
        Thread.Sleep(80); Mouse(0x4, 0);
        break;
      }
      case "scroll": {
        MoveTo(int.Parse(a[1]), int.Parse(a[2]));
        int dy = int.Parse(a[3]), dx = int.Parse(a[4]);
        if (dy != 0) Mouse(0x800, -dy * 120);
        if (dx != 0) Mouse(0x1000, dx * 120);
        break;
      }
      case "keys": {
        string[] p = a[1].Split(',');
        ushort[] vks = new ushort[p.Length];
        for (int k = 0; k < p.Length; k++) vks[k] = ushort.Parse(p[k]);
        foreach (ushort v in vks) Key(v, false);
        Thread.Sleep(30);
        for (int k = vks.Length - 1; k >= 0; k--) Key(vks[k], true);
        break;
      }
      case "text": {
        string s = System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(a[1]));
        foreach (char c in s) {
          if (c == '\r') continue;
          if (c == '\n') { Key(0x0D, false); Key(0x0D, true); }
          else { Uni(c, false); Uni(c, true); }
          Thread.Sleep(5);
        }
        break;
      }
      case "cursor": break;
      default: throw new Exception("unknown command: " + a[0]);
    }
    POINT pt; GetCursorPos(out pt);
    return pt.X + "," + pt.Y;
  }
}
`

const WIN_SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
${CS}
'@
[InputDriver]::Init()
[Console]::Out.WriteLine('READY')
while ($true) {
  $l = [Console]::In.ReadLine()
  if ($l -eq $null) { break }
  try { [Console]::Out.WriteLine('OK ' + [InputDriver]::Exec($l)) }
  catch {
    $ex = $_.Exception
    while ($ex.InnerException) { $ex = $ex.InnerException }
    [Console]::Out.WriteLine('ERR ' + ($ex.Message -replace '\\s+', ' '))
  }
}`

// macOS 驱动：坐标单位是点（逻辑像素），按键用 macOS 虚拟键码。
// CGEvent 类型：1/2 左键按下/抬起，3/4 右键，25/26 中键，5 移动，6 左键拖动。
const MAC_SCRIPT = String.raw`
ObjC.import('CoreGraphics')
ObjC.import('Foundation')
// 默认桥接传不了 UniChar* 参数，按 void* 重新绑定后传 NSData.bytes
ObjC.bindFunction('CGEventKeyboardSetUnicodeString', ['void', ['void *', 'unsigned long', 'void *']])
const stdin = $.NSFileHandle.fileHandleWithStandardInput
const stdout = $.NSFileHandle.fileHandleWithStandardOutput
const out = (s) => stdout.writeData($(s + '\n').dataUsingEncoding($.NSUTF8StringEncoding))
const sleep = (ms) => $.NSThread.sleepForTimeInterval(ms / 1000)
const post = (e) => $.CGEventPost(0, e)
const MOD = { 55: 0x100000, 56: 0x20000, 58: 0x80000, 59: 0x40000 }
const BTN = { left: [1, 2, 0], right: [3, 4, 1], middle: [25, 26, 2] }

function mouse(type, x, y, button, clicks) {
  const e = $.CGEventCreateMouseEvent($(), type, { x: x, y: y }, button)
  if (clicks) $.CGEventSetIntegerValueField(e, 1, clicks)
  post(e)
}
function moveTo(x, y) { mouse(5, x, y, 0); sleep(30) }
function key(code, down, flags) {
  const e = $.CGEventCreateKeyboardEvent($(), code, down)
  $.CGEventSetFlags(e, flags)
  post(e)
}

function exec(line) {
  const a = line.split('\t')
  const n = (i) => parseInt(a[i], 10)
  switch (a[0]) {
    case 'move': moveTo(n(1), n(2)); break
    case 'click': {
      const b = BTN[a[3]] || BTN.left
      moveTo(n(1), n(2))
      for (let k = 1; k <= n(4); k++) { mouse(b[0], n(1), n(2), b[2], k); mouse(b[1], n(1), n(2), b[2], k); sleep(40) }
      break
    }
    case 'drag': {
      const x1 = n(1), y1 = n(2), x2 = n(3), y2 = n(4)
      moveTo(x1, y1); mouse(1, x1, y1, 0); sleep(80)
      for (let k = 1; k <= 15; k++) { mouse(6, x1 + (x2 - x1) * k / 15, y1 + (y2 - y1) * k / 15, 0); sleep(15) }
      sleep(80); mouse(2, x2, y2, 0)
      break
    }
    case 'scroll': {
      moveTo(n(1), n(2))
      // 单位是行，1 格按 3 行算；正值为向上 / 向左，与 dy / dx 的方向相反
      post($.CGEventCreateScrollWheelEvent2($(), 1, 2, -n(3) * 3, -n(4) * 3, 0))
      break
    }
    case 'keys': {
      const codes = a[1].split(',').map(Number)
      let flags = 0
      for (const c of codes) { flags |= MOD[c] || 0; key(c, true, flags) }
      sleep(30)
      for (let k = codes.length - 1; k >= 0; k--) { flags &= ~(MOD[codes[k]] || 0); key(codes[k], false, flags) }
      break
    }
    case 'text': {
      const data = $.NSData.alloc.initWithBase64EncodedStringOptions(a[1], 0)
      const s = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js
      // for...of 按码点遍历，emoji 等代理对不会被拆开
      for (const ch of s) {
        if (ch === '\r') continue
        if (ch === '\n') { key(36, true, 0); key(36, false, 0) }
        else {
          const utf16 = $(ch).dataUsingEncoding($.NSUTF16LittleEndianStringEncoding)
          for (const down of [true, false]) {
            const e = $.CGEventCreateKeyboardEvent($(), 0, down)
            $.CGEventKeyboardSetUnicodeString(e, ch.length, utf16.bytes)
            post(e)
          }
        }
        sleep(5)
      }
      break
    }
    case 'cursor': break
    default: throw new Error('unknown command: ' + a[0])
  }
  const p = $.CGEventGetLocation($.CGEventCreate($()))
  return Math.round(p.x) + ',' + Math.round(p.y)
}

out('READY')
let buf = ''
while (true) {
  const d = stdin.availableData
  // length 经桥接后是字符串；为 0 表示 stdin 已关闭（主进程退出）
  if (!Number(d.length)) break
  buf += $.NSString.alloc.initWithDataEncoding(d, $.NSUTF8StringEncoding).js
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i)
    buf = buf.slice(i + 1)
    if (!line) continue
    try { out('OK ' + exec(line)) }
    catch (e) { out('ERR ' + String(e.message || e).replace(/\s+/g, ' ')) }
  }
}
`

let proc: ChildProcessWithoutNullStreams | null = null
let starting: Promise<void> | null = null
const waiters: ((line: string) => void)[] = []
let chain: Promise<unknown> = Promise.resolve()

function start(): Promise<void> {
  if (starting) return starting
  starting = new Promise<void>((resolve, reject) => {
    const p = isMac
      ? spawn('osascript', ['-l', 'JavaScript', '-e', MAC_SCRIPT])
      : spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WIN_SCRIPT, 'utf16le').toString('base64')],
          { windowsHide: true }
        )
    proc = p
    let ready = false
    let buf = ''
    let err = ''
    p.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8')
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line) continue
        if (!ready) {
          if (line === 'READY') {
            ready = true
            resolve()
          }
          continue
        }
        waiters.shift()?.(line)
      }
    })
    p.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')))
    const fail = (msg: string) => {
      proc = null
      starting = null
      if (!ready) reject(new Error(msg))
      waiters.splice(0).forEach((w) => w('ERR ' + msg))
    }
    p.on('exit', (code) => fail(`输入驱动进程退出 (code ${code}) ${err.slice(-500)}`))
    p.on('error', (e) => fail(`输入驱动启动失败: ${e.message}`))
  })
  return starting
}

// ---------------- Linux：xdotool ----------------

function xdotool(args: (string | number)[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('xdotool', args.map(String), { timeout: 60_000 }, (err, _stdout, stderr) => {
      if (!err) resolve()
      else if ((err as NodeJS.ErrnoException).code === 'ENOENT') reject(new Error('未找到 xdotool，请先安装（如 sudo apt install xdotool）'))
      else reject(new Error(stderr.trim() || err.message))
    })
  })
}

const X_BUTTON: Record<string, number> = { left: 1, middle: 2, right: 3 }

function xdotoolArgs(cmd: string, a: (string | number)[]): (string | number)[] {
  switch (cmd) {
    case 'move':
      return ['mousemove', a[0], a[1]]
    case 'click':
      return ['mousemove', a[0], a[1], 'click', '--repeat', a[3], '--delay', 40, X_BUTTON[a[2]] ?? 1]
    case 'drag': {
      const [x1, y1, x2, y2] = a.map(Number)
      const steps: (string | number)[] = []
      for (let k = 1; k <= 15; k++) steps.push('mousemove', Math.round(x1 + ((x2 - x1) * k) / 15), Math.round(y1 + ((y2 - y1) * k) / 15), 'sleep', 0.015)
      return ['mousemove', x1, y1, 'mousedown', 1, 'sleep', 0.08, ...steps, 'sleep', 0.08, 'mouseup', 1]
    }
    case 'scroll': {
      // 滚轮在 X11 里是鼠标按键：4 上、5 下、6 左、7 右，点一次滚一格
      const [x, y, dy, dx] = a.map(Number)
      const wheel = (n: number, pos: number, neg: number) => (n ? ['click', '--repeat', Math.abs(n), '--delay', 10, n > 0 ? pos : neg] : [])
      return ['mousemove', x, y, ...wheel(dy, 5, 4), ...wheel(dx, 7, 6)]
    }
    case 'keys':
      return ['key', a[0]]
    case 'text':
      return ['type', '--delay', 5, '--', Buffer.from(String(a[0]), 'base64').toString('utf8')]
    default:
      throw new Error('unknown command: ' + cmd)
  }
}

async function linuxExec(cmd: string, args: (string | number)[]): Promise<string> {
  if (cmd !== 'cursor') {
    if (process.env.XDG_SESSION_TYPE === 'wayland') throw new Error('Wayland 会话下无法控制鼠标键盘（xdotool 仅支持 X11），请改用 X11 会话登录')
    await xdotool(xdotoolArgs(cmd, args))
  }
  const p = screen.getCursorScreenPoint()
  const s = screen.getPrimaryDisplay().scaleFactor
  return `${Math.round(p.x * s)},${Math.round(p.y * s)}`
}

/** 依次执行驱动命令，返回执行后的光标坐标 "x,y"（驱动坐标系，见下方「坐标系」） */
function exec(cmd: string, ...args: (string | number)[]): Promise<string> {
  const run = async () => {
    if (!isWin && !isMac) return linuxExec(cmd, args)
    // 没有权限时 CGEventPost 会被系统静默丢弃，所以先检查；参数 true 会让系统弹出授权引导
    if (isMac && cmd !== 'cursor' && !systemPreferences.isTrustedAccessibilityClient(true))
      throw new Error('没有辅助功能权限，无法控制鼠标键盘：请在 系统设置 → 隐私与安全性 → 辅助功能 中允许 ' + APP_NAME + '，然后重试')
    await start()
    return new Promise<string>((resolve, reject) => {
      waiters.push((line) => (line.startsWith('OK') ? resolve(line.slice(3)) : reject(new Error(line.replace(/^ERR\s*/, '')))))
      proc!.stdin.write([cmd, ...args].join('\t') + '\n')
    })
  }
  const r = chain.then(run, run)
  chain = r.catch(() => {})
  return r
}

export function stopDriver() {
  proc?.kill()
}

// ---------------- 坐标系 ----------------
// 给 LLM 的截图缩放到 MAX_W x MAX_H 以内，LLM 给出的坐标按截图坐标系，执行时换算成驱动坐标：
// Windows / Linux 的驱动用物理像素，macOS 的驱动用点（物理像素 / scaleFactor）

const MAX_W = 1280
const MAX_H = 800

export function geometry() {
  const d = screen.getPrimaryDisplay()
  const physW = Math.round(d.size.width * d.scaleFactor)
  const physH = Math.round(d.size.height * d.scaleFactor)
  const k = Math.min(1, MAX_W / physW, MAX_H / physH)
  return { display: d, physW, physH, k, width: Math.round(physW * k), height: Math.round(physH * k) }
}

/** 截图坐标 / 驱动坐标 的比值 */
function driverScale() {
  const g = geometry()
  return isMac ? g.k * g.display.scaleFactor : g.k
}
const toDrv = (v: number) => Math.round(v / driverScale())
const toImg = (v: number) => Math.round(v * driverScale())

function check(x: number, y: number) {
  const g = geometry()
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= g.width || y >= g.height)
    throw new Error(`坐标 (${x}, ${y}) 超出屏幕范围 ${g.width}x${g.height}`)
}

export async function captureScreen() {
  const g = geometry()
  // getSources 失败时 reject 的不是 Error（没有 message），这里吞掉，统一由下面的检查给出可读的报错
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: g.width, height: g.height } }).catch(() => [])
  // 未授权时 macOS 上 getSources 要么失败，要么只给出不含其他应用窗口的画面，所以要主动检查（上面的调用会让应用出现在授权列表里）
  if (isMac && systemPreferences.getMediaAccessStatus('screen') !== 'granted')
    throw new Error('没有屏幕录制权限，无法截屏：请在 系统设置 → 隐私与安全性 → 录屏与系统录音 中允许 ' + APP_NAME + '，然后重启应用')
  const src = sources.find((s) => s.display_id === String(g.display.id)) ?? sources[0]
  if (!src || src.thumbnail.isEmpty()) throw new Error('屏幕截图失败')
  let img = src.thumbnail
  const s = img.getSize()
  if (s.width !== g.width || s.height !== g.height) img = img.resize({ width: g.width, height: g.height })
  return { jpeg: img.toJPEG(75).toString('base64'), width: g.width, height: g.height }
}

const parsePos = (r: string) => {
  const [x, y] = r.split(',').map(Number)
  return { x: toImg(x), y: toImg(y) }
}

export async function cursor() {
  return parsePos(await exec('cursor'))
}

export async function move(x: number, y: number) {
  check(x, y)
  return parsePos(await exec('move', toDrv(x), toDrv(y)))
}

export async function click(x: number, y: number, button: 'left' | 'right' | 'middle', count: number) {
  check(x, y)
  return parsePos(await exec('click', toDrv(x), toDrv(y), button, count))
}

export async function drag(x1: number, y1: number, x2: number, y2: number) {
  check(x1, y1)
  check(x2, y2)
  return parsePos(await exec('drag', toDrv(x1), toDrv(y1), toDrv(x2), toDrv(y2)))
}

/** dy > 0 向下滚，dx > 0 向右滚，单位：滚轮格 */
export async function scroll(x: number, y: number, dy: number, dx: number) {
  check(x, y)
  return parsePos(await exec('scroll', toDrv(x), toDrv(y), Math.round(dy), Math.round(dx)))
}

export async function typeText(text: string) {
  return parsePos(await exec('text', Buffer.from(text, 'utf8').toString('base64')))
}

// ---------------- 按键 ----------------

// 按键名 → [Windows 虚拟键码, macOS 虚拟键码, X11 keysym]
const KEYS: Record<string, [number, number, string]> = {
  ctrl: [0x11, 59, 'ctrl'], shift: [0x10, 56, 'shift'], alt: [0x12, 58, 'alt'], meta: [0x5b, 55, 'super'],
  enter: [0x0d, 36, 'Return'], tab: [0x09, 48, 'Tab'], esc: [0x1b, 53, 'Escape'], backspace: [0x08, 51, 'BackSpace'],
  delete: [0x2e, 117, 'Delete'], insert: [0x2d, 114, 'Insert'], home: [0x24, 115, 'Home'], end: [0x23, 119, 'End'],
  pageup: [0x21, 116, 'Prior'], pagedown: [0x22, 121, 'Next'],
  up: [0x26, 126, 'Up'], down: [0x28, 125, 'Down'], left: [0x25, 123, 'Left'], right: [0x27, 124, 'Right'],
  space: [0x20, 49, 'space'], capslock: [0x14, 57, 'Caps_Lock'], printscreen: [0x2c, 105, 'Print'], menu: [0x5d, 110, 'Menu'],
  '-': [0xbd, 27, 'minus'], '=': [0xbb, 24, 'equal'], ',': [0xbc, 43, 'comma'], '.': [0xbe, 47, 'period'],
  '/': [0xbf, 44, 'slash'], ';': [0xba, 41, 'semicolon'], "'": [0xde, 39, 'apostrophe'],
  '[': [0xdb, 33, 'bracketleft'], ']': [0xdd, 30, 'bracketright'], '\\': [0xdc, 42, 'backslash'], '`': [0xc0, 50, 'grave']
}
const ALIAS: Record<string, string> = {
  control: 'ctrl', option: 'alt', opt: 'alt', win: 'meta', windows: 'meta', super: 'meta', cmd: 'meta', command: 'meta',
  return: 'enter', escape: 'esc', del: 'delete', ins: 'insert', pgup: 'pageup', pgdn: 'pagedown',
  arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right', apps: 'menu',
  minus: '-', equal: '=', plus: '=', comma: ',', period: '.', slash: '/', semicolon: ';', quote: "'", backslash: '\\', backquote: '`'
}
const KEY_COL = isWin ? 0 : isMac ? 1 : 2
// macOS 的 ANSI 键盘布局，字符的下标就是它的虚拟键码（空格是占位），只用来查字母和数字
const MAC_LAYOUT = "asdfhgzxcv bqweryt123465=97-80]ou[ip lj'k;\\,/nm."
// macOS 的 F1 ~ F20 键码
const MAC_FN = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90]

function parseCombo(combo: string): (string | number)[] {
  return combo.split('+').map((raw) => {
    const name = raw.trim().toLowerCase()
    const k = ALIAS[name] ?? name
    if (KEYS[k]) return KEYS[k][KEY_COL]
    if (/^[a-z0-9]$/.test(k)) return isWin ? k.toUpperCase().charCodeAt(0) : isMac ? MAC_LAYOUT.indexOf(k) : k
    const n = Number(/^f(\d{1,2})$/.exec(k)?.[1])
    if (n >= 1 && n <= (isMac ? 20 : 24)) return isWin ? 0x6f + n : isMac ? MAC_FN[n - 1] : `F${n}`
    throw new Error(`不支持的按键: "${raw}"`)
  })
}

/** keys 形如 "ctrl+c"、"alt+tab"、"enter"；空格分隔多个组合依次按下 */
export async function pressKeys(keys: string) {
  const combos = keys.trim().split(/\s+/).filter(Boolean).map(parseCombo)
  if (!combos.length) throw new Error('keys 为空')
  let r = ''
  // xdotool 的组合键写成 "ctrl+c"，另外两个驱动收逗号分隔的键码
  for (const codes of combos) r = await exec('keys', codes.join(isWin || isMac ? ',' : '+'))
  return parsePos(r)
}
