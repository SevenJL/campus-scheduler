import { useState } from 'react'
import type { Report } from '@campus/contracts'
import { number, pct } from '../lib/format'
import './teacher-breakdown.css'

export default function TeacherBreakdown({ report, before }: { report: Report; before?: Report | null }) {
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const rows = report.teacher_preferences
  if (!rows?.length) return null
  const prior = new Map(before?.teacher_preferences?.map(t => [t.name, t]))
  const avoided = rows.reduce((sum, teacher) => sum + teacher.avoided, 0)
  const lower = rows.filter(t => (prior.get(t.name)?.satisfaction ?? 0) > t.satisfaction).length
  const visible = open ? rows.filter(t => t.name.includes(filter.trim()))
    .sort((a, b) => a.satisfaction - b.satisfaction || b.avoided - a.avoided) : []

  return <details className="teacher-breakdown" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>教师偏好明细 · {number(rows.length)} 位教师 · {avoided ? '有 ' + number(avoided) + ' 大节排在尽量避开的时段' : '全部避开不希望的时段'}
      {lower > 0 && <strong> · {number(lower)} 位教师满意度下降</strong>}
    </summary>
    {open && <div>
      <div className="teacher-tools">
        <span>按实际教学周累计，满意度低的教师排在前面。未填写优先时段时显示「—」。</span>
        <input type="search" aria-label="查找有偏好的教师" placeholder="查找教师" value={filter}
          onChange={event => setFilter(event.target.value)} />
      </div>
      {visible.length > 0 ? <div className="preference-scroll">
        <table aria-label="教师偏好明细">
          <thead><tr>
            <th scope="col">教师</th><th scope="col">授课大节</th><th scope="col">排在优先时段</th>
            <th scope="col">排在尽量避开时段</th>{before && <th scope="col">原满意度</th>}<th scope="col">满意度</th>
          </tr></thead>
          <tbody>{visible.map(t => {
            const previous = prior.get(t.name)
            return <tr key={t.name}>
              <th scope="row">{t.name}</th><td>{number(t.sessions)}</td>
              <td>{t.preferred == null ? '—' : number(t.preferred)}</td>
              <td>{t.avoided ? <strong>{number(t.avoided)}</strong> : 0}</td>
              {before && <td>{pct(previous?.satisfaction ?? null)}</td>}
              <td>{previous && previous.satisfaction > t.satisfaction
                ? <strong>{pct(t.satisfaction)} ↓</strong> : pct(t.satisfaction)}</td>
            </tr>
          })}</tbody>
        </table>
      </div> : <p>没有匹配的教师。</p>}
    </div>}
  </details>
}
