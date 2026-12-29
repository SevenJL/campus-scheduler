import { useState } from 'react'
import type { Project, School } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { days, time } from '../../lib/format'

type Props = {
  project: Project
  initialTeacher: string
  onClose: () => void
  onApply: (draft: School) => Promise<void>
}

const choices = ['prefer', 'avoid', 'blocked'] as const
type Choice = typeof choices[number]
const labels = { prefer: '优先', avoid: '尽量避开', blocked: '不可用' }

export default function TeacherDialog({ project, initialTeacher, onClose, onApply }: Props) {
  const { school } = project
  const [teachers, setTeachers] = useState(school.teachers)
  const [index, setIndex] = useState(() => Math.max(0, teachers.findIndex(t => t.name === initialTeacher)))
  const [brush, setBrush] = useState<Choice>('prefer')
  const teacher = teachers[index]!

  function edit(changes: Partial<typeof teacher>) {
    setTeachers(current => current.map((t, i) => i === index ? { ...t, ...changes } : t))
  }

  function toggle(slot: string) {
    // A slot can have at most one preference. Selecting the same one clears it.
    const next = { ...teacher }
    for (const key of choices) next[key] = teacher[key].filter(s => s !== slot)
    if (!teacher[brush].includes(slot)) next[brush].push(slot)
    edit(next)
  }

  return (
    <Dialog id="teacherDialog" title="教师偏好" onClose={onClose}>
      <div className="row teacher-options">
        <select id="person" aria-label="教师" value={index} onChange={e => setIndex(Number(e.target.value))}>
          {teachers.map((t, i) => <option key={t.name} value={i}>{t.name}</option>)}
        </select>
        <label>
          每天最多
          <select id="maxDaily" value={Math.min(teacher.max_daily, school.periods.length)}
            onChange={e => edit({ max_daily: Number(e.target.value) })}>
            {school.periods.map((_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
          </select>
          大节
        </label>
      </div>
      <p>先选择偏好，再点击时段。重复点击可恢复普通。不可用时段禁止排课。</p>
      <div id="brush" className="row" role="group" aria-label="选择要标记的偏好">
        {choices.map(key => (
          <button key={key} data-key={key} className={key} aria-pressed={brush === key}
            onClick={() => setBrush(key)}>{labels[key]}</button>
        ))}
      </div>
      <div className="teacher-matrix">
        <table className="choices" aria-label={teacher.name + '每周偏好'}>
          <thead>
            <tr><th scope="col">大节</th>{days.map(day => <th key={day} scope="col">{day}</th>)}</tr>
          </thead>
          <tbody id="availability">
            {school.periods.map((period, i) => (
              <tr key={i}>
                <th scope="row">{time(period)}</th>
                {days.map((day, d) => {
                  const slot = `${d + 1}-${i + 1}`
                  const key = choices.find(k => teacher[k].includes(slot))
                  const label = key ? labels[key] : '普通'
                  return (
                    <td key={day}>
                      <button className={key} data-slot={slot} onClick={() => toggle(slot)}
                        aria-label={`${day}第${i + 1}节 ${label}`}>{label}</button>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer>
        <button className="close" onClick={onClose}>取消</button>
        <button id="applyTeachers" className="primary"
          onClick={() => onApply({ ...school, teachers })}>应用并排课</button>
      </footer>
    </Dialog>
  )
}
