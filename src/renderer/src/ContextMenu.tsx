import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export type MenuEntry =
  | 'separator'
  | {
      label: string
      /** 菜单打开时按下该键直接触发（显示在右侧） */
      shortcut?: string
      danger?: boolean
      disabled?: boolean
      /** 勾选标记（如当前所在项目） */
      checked?: boolean
      onClick?: () => void
      submenu?: MenuEntry[]
    }

type Item = Exclude<MenuEntry, 'separator'>

const keyLabel = (k: string) => (k.length === 1 ? k.toUpperCase() : k)

/** 右键菜单：支持分隔线、子菜单、快捷键；子菜单项自动用 1、2、3… 作为快捷键 */
export default function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState<number | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  const run = (it: Item) => {
    if (it.disabled || !it.onClick) return
    closeRef.current()
    it.onClick()
  }

  useEffect(() => {
    const close = (e: Event) => {
      if (!(e.target instanceof Node && ref.current?.contains(e.target))) closeRef.current()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return closeRef.current()
      const sub = open !== null ? items[open] : null
      if (sub && sub !== 'separator' && sub.submenu && /^[1-9]$/.test(e.key)) {
        const subs = sub.submenu.filter((s): s is Item => s !== 'separator')
        const it = subs[Number(e.key) - 1]
        if (it) run(it)
        return
      }
      const it = items.find((i): i is Item => i !== 'separator' && !!i.shortcut && i.shortcut.toLowerCase() === e.key.toLowerCase())
      if (it) {
        e.preventDefault()
        run(it)
      }
    }
    const dismiss = () => closeRef.current()
    window.addEventListener('mousedown', close)
    window.addEventListener('contextmenu', close, true)
    window.addEventListener('blur', dismiss)
    window.addEventListener('keydown', onKey)
    window.addEventListener('wheel', dismiss, true)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('contextmenu', close, true)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('wheel', dismiss, true)
    }
  }, [items, open])

  return (
    <div ref={ref}>
      <Panel x={x} y={y} items={items} open={open} setOpen={setOpen} run={run} />
    </div>
  )
}

function Panel({
  x,
  y,
  items,
  open,
  setOpen,
  run,
  numbered,
  alignRight
}: {
  x: number
  y: number
  items: MenuEntry[]
  open?: number | null
  setOpen?: (i: number | null) => void
  run: (it: Item) => void
  numbered?: boolean
  /** 子菜单：x 为父菜单右边缘，放不下时翻到父菜单左侧（alignRight = 父菜单左边缘） */
  alignRight?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  const [subAt, setSubAt] = useState<{ x: number; y: number; left: number } | null>(null)

  // 靠近窗口边缘时往回收
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect()
    let left = x
    if (left + r.width > window.innerWidth - 4) left = alignRight !== undefined ? alignRight - r.width : window.innerWidth - r.width - 4
    setPos({ left: Math.max(4, left), top: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) })
  }, [x, y, alignRight])

  let n = 0
  return (
    <>
      <div
        ref={ref}
        style={pos}
        className="fixed z-50 min-w-[180px] p-1 rounded-xl bg-card border border-line shadow-xl shadow-black/40 text-[13px] select-none"
      >
        {items.map((it, i) => {
          if (it === 'separator') return <div key={i} className="my-1 mx-2 border-t border-line" />
          const idx = ++n
          const shortcut = numbered ? String(idx) : it.shortcut && keyLabel(it.shortcut)
          return (
            <div
              key={i}
              onMouseEnter={(e) => {
                if (!setOpen) return
                setOpen(it.submenu && !it.disabled ? i : null)
                if (it.submenu && !it.disabled) {
                  const r = e.currentTarget.getBoundingClientRect()
                  const pr = ref.current!.getBoundingClientRect()
                  setSubAt({ x: pr.right + 2, y: r.top - 5, left: pr.left - 2 })
                }
              }}
              onClick={() => !it.submenu && run(it)}
              className={`flex items-center gap-6 rounded-lg px-2.5 py-1.5 ${
                it.disabled ? 'text-mute cursor-default' : `cursor-pointer hover:bg-hover ${it.danger ? 'text-danger' : 'text-fg'}`
              } ${open === i ? 'bg-hover' : ''}`}
            >
              <span className="flex-1 flex items-center gap-2">
                {it.label}
                {it.checked && <span className="text-accent text-xs">✓</span>}
              </span>
              {it.submenu ? <span className="text-mute text-xs">›</span> : shortcut && <span className="text-mute text-xs">{shortcut}</span>}
            </div>
          )
        })}
      </div>
      {open != null && subAt && items[open] !== 'separator' && (items[open] as Item).submenu && (
        <Panel x={subAt.x} y={subAt.y} alignRight={subAt.left} items={(items[open] as Item).submenu!} run={run} numbered />
      )}
    </>
  )
}
