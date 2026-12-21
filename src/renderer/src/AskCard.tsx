import { useEffect, useState } from 'react'
import type { AskRequest } from '@shared/types'

/** ask_user 工具的提问卡片：单选 / 多选 + "其他"输入框 + 确认 */
export default function AskCard({ req }: { req: AskRequest }) {
  const qs = req.questions
  const [sel, setSel] = useState<string[][]>(() => qs.map(() => []))
  const [other, setOther] = useState<string[]>(() => qs.map(() => ''))
  const [otherOn, setOtherOn] = useState<boolean[]>(() => qs.map(() => false))

  useEffect(() => {
    setSel(qs.map(() => []))
    setOther(qs.map(() => ''))
    setOtherOn(qs.map(() => false))
  }, [req.requestId])

  const answers = () => qs.map((_, i) => [...sel[i], ...(otherOn[i] && other[i].trim() ? [other[i].trim()] : [])])
  const ready = answers().every((a) => a.length > 0)
  const submit = (a = answers()) => window.api.answer(req.requestId, a)

  const pick = (qi: number, label: string) => {
    const q = qs[qi]
    if (q.multiSelect) {
      setSel((s) => s.map((x, i) => (i !== qi ? x : x.includes(label) ? x.filter((l) => l !== label) : [...x, label])))
      return
    }
    // 只有一个单选题：点击即提交
    if (qs.length === 1) return submit([[label]])
    setSel((s) => s.map((x, i) => (i === qi ? [label] : x)))
    setOtherOn((o) => o.map((x, i) => (i === qi ? false : x)))
  }

  const toggleOther = (qi: number, on: boolean) => {
    setOtherOn((o) => o.map((x, i) => (i === qi ? on : x)))
    if (on && !qs[qi].multiSelect) setSel((s) => s.map((x, i) => (i === qi ? [] : x)))
  }

  return (
    <div className="mb-3 rounded-2xl border border-accent/40 bg-card px-4 py-3.5 space-y-4 shadow-[0_4px_20px_rgba(0,0,0,0.12)]">
      {qs.map((q, qi) => (
        <div key={qi} className="space-y-2">
          <div className="flex items-start gap-2 text-[13.5px] text-fg">
            {q.header && <span className="shrink-0 mt-px px-1.5 rounded bg-accent/15 text-accent text-[11px] leading-5">{q.header}</span>}
            <span className="leading-6">{q.question}</span>
            {q.multiSelect && <span className="shrink-0 text-[11px] text-mute leading-6">（可多选）</span>}
          </div>
          <div className="space-y-1">
            {q.options.map((o, oi) => {
              const on = sel[qi]?.includes(o.label)
              return (
                <button
                  key={oi}
                  className={`w-full text-left flex items-start gap-2.5 px-3 py-2 rounded-lg border transition-colors ${
                    on ? 'border-accent/60 bg-accent/10' : 'border-line hover:bg-hover'
                  }`}
                  onClick={() => pick(qi, o.label)}
                >
                  <Mark multi={q.multiSelect} on={on} />
                  <span className="min-w-0">
                    <span className="block text-[13px] text-fg">{o.label}</span>
                    {o.description && <span className="block text-xs text-mute mt-0.5 leading-relaxed">{o.description}</span>}
                  </span>
                </button>
              )
            })}
            <div className={`flex items-center gap-2.5 px-3 py-1.5 rounded-lg border ${otherOn[qi] ? 'border-accent/60 bg-accent/10' : 'border-line'}`}>
              <button onClick={() => toggleOther(qi, !otherOn[qi])}>
                <Mark multi={q.multiSelect} on={otherOn[qi]} />
              </button>
              <input
                className="flex-1 bg-transparent outline-none text-[13px] placeholder:text-mute"
                placeholder="其他（自己填写）"
                value={other[qi] ?? ''}
                onChange={(e) => {
                  const v = e.target.value
                  setOther((o) => o.map((x, i) => (i === qi ? v : x)))
                  toggleOther(qi, !!v.trim())
                }}
                onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && ready && submit()}
              />
            </div>
          </div>
        </div>
      ))}
      <div className="flex justify-end gap-2">
        <button className="h-8 px-3 rounded-lg text-xs text-sub hover:text-fg hover:bg-hover" onClick={() => window.api.answer(req.requestId, null)}>
          跳过
        </button>
        <button
          className="h-8 px-4 rounded-lg text-xs bg-accent text-white disabled:opacity-40 hover:opacity-90"
          disabled={!ready}
          onClick={() => submit()}
        >
          确认
        </button>
      </div>
    </div>
  )
}

function Mark({ multi, on }: { multi?: boolean; on?: boolean }) {
  return (
    <span
      className={`mt-0.5 shrink-0 w-4 h-4 flex items-center justify-center border text-[10px] text-white ${multi ? 'rounded' : 'rounded-full'} ${
        on ? 'bg-accent border-accent' : 'border-scroll'
      }`}
    >
      {on && (multi ? '✓' : <span className="w-1.5 h-1.5 rounded-full bg-white" />)}
    </span>
  )
}
