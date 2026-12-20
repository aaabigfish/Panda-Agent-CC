import { useState } from 'react'
import type { Project } from '@shared/types'

interface Props {
  project?: Project
  onSave: (p: Project) => void
  onClose: () => void
}

const baseName = (d: string) => d.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || d

export default function ProjectDialog({ project, onSave, onClose }: Props) {
  const [name, setName] = useState(project?.name ?? '')
  const [dirs, setDirs] = useState<string[]>(project?.dirs ?? [])

  const addDir = async () => {
    const d = await window.api.pickDir()
    if (!d || dirs.includes(d)) return
    setDirs([...dirs, d])
    if (!name.trim()) setName(baseName(d))
  }

  const setMain = (i: number) => setDirs([dirs[i], ...dirs.filter((_, j) => j !== i)])

  const save = () => {
    if (!name.trim() || !dirs.length) return
    onSave({
      id: project?.id ?? crypto.randomUUID(),
      name: name.trim(),
      dirs,
      createdAt: project?.createdAt ?? Date.now()
    })
  }

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-[2px] z-40 flex items-center justify-center" onClick={onClose}>
      <div className="bg-bg border border-line rounded-2xl w-[520px] p-6 space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="font-serif text-lg">{project ? '编辑项目' : '新建项目'}</div>

        <div className="space-y-1">
          <div className="text-xs text-mute">项目名称</div>
          <input
            className="input"
            value={name}
            placeholder="选择目录后默认使用目录名"
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className="space-y-1">
          <div className="text-xs text-mute">工作目录（第一个为主目录，Agent 只能访问这些目录）</div>
          <div className="space-y-1">
            {dirs.map((d, i) => (
              <div key={d} className="flex items-center gap-2 bg-panel border border-line rounded-lg px-3 py-2 text-[13px]">
                <span className={`text-[10px] px-1.5 rounded ${i === 0 ? 'bg-accent/20 text-accent' : 'text-mute border border-line cursor-pointer hover:text-accent'}`}
                  title={i === 0 ? '主目录' : '设为主目录'}
                  onClick={() => i !== 0 && setMain(i)}>
                  {i === 0 ? '主' : '设主'}
                </span>
                <span className="flex-1 truncate" title={d}>{d}</span>
                <button className="text-mute hover:text-danger" onClick={() => setDirs(dirs.filter((x) => x !== d))}>
                  ✕
                </button>
              </div>
            ))}
          </div>
          <button className="btn w-full" onClick={addDir}>
            + 添加目录
          </button>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={!name.trim() || !dirs.length}
            onClick={save}
          >
            {project ? '保存' : '创建'}
          </button>
        </div>
      </div>
    </div>
  )
}
