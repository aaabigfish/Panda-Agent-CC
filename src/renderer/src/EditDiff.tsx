// 确认 fs_edit 时把 old_str → new_str 显示成差异：去掉首尾相同的行，中间删掉的标红、新增的标绿。

export interface DiffLine {
  kind: 'same' | 'del' | 'add'
  text: string
}

/** 首尾相同的行算上下文，中间的旧行全算删除、新行全算新增（一次编辑通常就是连续的一段，不必做完整的行对齐） */
export function diffLines(oldStr: string, newStr: string): DiffLine[] {
  const a = oldStr.split('\n')
  const b = newStr.split('\n')
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const line = (kind: DiffLine['kind']) => (text: string) => ({ kind, text })
  return [
    ...a.slice(0, head).map(line('same')),
    ...a.slice(head, a.length - tail).map(line('del')),
    ...b.slice(head, b.length - tail).map(line('add')),
    ...a.slice(a.length - tail).map(line('same'))
  ]
}

const STYLE: Record<DiffLine['kind'], string> = { same: 'text-mute', del: 'bg-red-500/15 text-red-400', add: 'bg-green-500/15 text-green-500' }
const SIGN: Record<DiffLine['kind'], string> = { same: ' ', del: '-', add: '+' }

export default function EditDiff({ oldStr, newStr }: { oldStr: string; newStr: string }) {
  return (
    <pre className="font-mono text-xs bg-panel rounded p-3 max-h-80 overflow-auto">
      {diffLines(oldStr, newStr).map((l, i) => (
        <div key={i} className={`whitespace-pre-wrap ${STYLE[l.kind]}`}>
          {SIGN[l.kind]} {l.text}
        </div>
      ))}
    </pre>
  )
}
