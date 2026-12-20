import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { desktopCapturer, screen } from 'electron'

// 鼠标键盘驱动：常驻 PowerShell 进程 + C# 调 Win32 SendInput（无原生 npm 依赖，打包无需 rebuild）
// 协议：stdin 每行一条命令（字段用 \t 分隔），stdout 回 "OK <光标x,y>" 或 "ERR <消息>"
const CS = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class PandaInput {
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

const SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
${CS}
'@
[PandaInput]::Init()
[Console]::Out.WriteLine('READY')
while ($true) {
  $l = [Console]::In.ReadLine()
  if ($l -eq $null) { break }
  try { [Console]::Out.WriteLine('OK ' + [PandaInput]::Exec($l)) }
  catch {
    $ex = $_.Exception
    while ($ex.InnerException) { $ex = $ex.InnerException }
    [Console]::Out.WriteLine('ERR ' + ($ex.Message -replace '\\s+', ' '))
  }
}`

let proc: ChildProcessWithoutNullStreams | null = null
let starting: Promise<void> | null = null
const waiters: ((line: string) => void)[] = []
let chain: Promise<unknown> = Promise.resolve()

function start(): Promise<void> {
  if (starting) return starting
  starting = new Promise<void>((resolve, reject) => {
    const p = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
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

/** 依次执行驱动命令，返回执行后的光标物理坐标 "x,y" */
function exec(...parts: (string | number)[]): Promise<string> {
  const run = async () => {
    await start()
    return new Promise<string>((resolve, reject) => {
      waiters.push((line) => (line.startsWith('OK') ? resolve(line.slice(3)) : reject(new Error(line.replace(/^ERR\s*/, '')))))
      proc!.stdin.write(parts.join('\t') + '\n')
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
// 给 LLM 的截图缩放到 MAX_W x MAX_H 以内，LLM 给出的坐标按截图坐标系，执行时换算成物理像素

const MAX_W = 1280
const MAX_H = 800

export function geometry() {
  const d = screen.getPrimaryDisplay()
  const physW = Math.round(d.size.width * d.scaleFactor)
  const physH = Math.round(d.size.height * d.scaleFactor)
  const k = Math.min(1, MAX_W / physW, MAX_H / physH)
  return { display: d, physW, physH, k, width: Math.round(physW * k), height: Math.round(physH * k) }
}

const toPhys = (v: number) => Math.round(v / geometry().k)
const toImg = (v: number) => Math.round(v * geometry().k)

function check(x: number, y: number) {
  const g = geometry()
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= g.width || y >= g.height)
    throw new Error(`坐标 (${x}, ${y}) 超出屏幕范围 ${g.width}x${g.height}`)
}

export async function captureScreen() {
  const g = geometry()
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: g.width, height: g.height } })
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
  return parsePos(await exec('move', toPhys(x), toPhys(y)))
}

export async function click(x: number, y: number, button: 'left' | 'right' | 'middle', count: number) {
  check(x, y)
  return parsePos(await exec('click', toPhys(x), toPhys(y), button, count))
}

export async function drag(x1: number, y1: number, x2: number, y2: number) {
  check(x1, y1)
  check(x2, y2)
  return parsePos(await exec('drag', toPhys(x1), toPhys(y1), toPhys(x2), toPhys(y2)))
}

/** dy > 0 向下滚，dx > 0 向右滚，单位：滚轮格 */
export async function scroll(x: number, y: number, dy: number, dx: number) {
  check(x, y)
  return parsePos(await exec('scroll', toPhys(x), toPhys(y), Math.round(dy), Math.round(dx)))
}

export async function typeText(text: string) {
  return parsePos(await exec('text', Buffer.from(text, 'utf8').toString('base64')))
}

// ---------------- 按键 ----------------

const VK: Record<string, number> = {
  ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b, windows: 0x5b, meta: 0x5b, super: 0x5b, cmd: 0x5b,
  enter: 0x0d, return: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, backspace: 0x08, delete: 0x2e, del: 0x2e,
  insert: 0x2d, ins: 0x2d, home: 0x24, end: 0x23, pageup: 0x21, pgup: 0x21, pagedown: 0x22, pgdn: 0x22,
  up: 0x26, arrowup: 0x26, down: 0x28, arrowdown: 0x28, left: 0x25, arrowleft: 0x25, right: 0x27, arrowright: 0x27,
  space: 0x20, capslock: 0x14, printscreen: 0x2c, apps: 0x5d, menu: 0x5d,
  '-': 0xbd, minus: 0xbd, '=': 0xbb, equal: 0xbb, plus: 0xbb, ',': 0xbc, comma: 0xbc, '.': 0xbe, period: 0xbe,
  '/': 0xbf, slash: 0xbf, ';': 0xba, semicolon: 0xba, "'": 0xde, quote: 0xde, '[': 0xdb, ']': 0xdd,
  '\\': 0xdc, backslash: 0xdc, '`': 0xc0, backquote: 0xc0
}

function parseCombo(combo: string): number[] {
  return combo.split('+').map((raw) => {
    const k = raw.trim().toLowerCase()
    if (VK[k] != null) return VK[k]
    if (/^[a-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0)
    const f = /^f(\d{1,2})$/.exec(k)
    if (f && +f[1] >= 1 && +f[1] <= 24) return 0x6f + +f[1]
    throw new Error(`不支持的按键: "${raw}"`)
  })
}

/** keys 形如 "ctrl+c"、"alt+tab"、"enter"；空格分隔多个组合依次按下 */
export async function pressKeys(keys: string) {
  const combos = keys.trim().split(/\s+/).filter(Boolean).map(parseCombo)
  if (!combos.length) throw new Error('keys 为空')
  let r = ''
  for (const vks of combos) r = await exec('keys', vks.join(','))
  return parsePos(r)
}
