import { useState } from 'react'
import { LockKeyhole, LockKeyholeOpen } from 'lucide-react'
import type { Lesson, Placement, Project, School } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { days, time } from '../../lib/format'

type Props = {
  project: Project
  lesson: Lesson
  onClose: () => void
  onApply: (draft: School) => Promise<void>
  readOnly: boolean
}

export default function LessonDialog({ project, lesson, onClose, onApply, readOnly }: Props) {
  const { school, report } = project
  const current = report.assignments[lesson.id]!
  const [placement, setPlacement] = useState<Placement>(current)
  const selected = school.students?.filter(s => s.lessons.includes(lesson.id)
    && !(s.group && lesson.groups.includes(s.group))).length ?? 0
  const size = school.groups.filter(g => lesson.groups.includes(g.name)).reduce((n, g) => n + g.size, selected)
  const rooms = school.rooms.filter(r => r.kind === lesson.kind && r.capacity >= size)
  const weeks = lesson.weeks.length === school.weeks && school.weeks > 1
    ? `第 1–${school.weeks} 周` : `第 ${lesson.weeks.join('、')} 周`
  const allowed = lesson.allowed.map(s => {
    const [day, period] = s.split('-')
    return `${days[Number(day) - 1]}第 ${period} 大节`
  })

  function apply(lock: Placement | null) {
    const lessons = school.lessons.map(l => l.id === lesson.id ? { ...l, lock } : l)
    return onApply({ ...school, lessons })
  }

  return (
    <Dialog id="lessonDialog" title={<span id="course">{lesson.course}{lesson.lock && ' · 已锁定'}</span>} onClose={onClose}>
      <dl id="lessonDetails">
        <dt>任课教师</dt><dd>{lesson.teacher}</dd>
        <dt>上课人数</dt><dd>{lesson.groups.join('、') || '个人选课'} · {size} 人
          {!!lesson.groups.length && selected > 0 && '（含 ' + selected + ' 名个人选课学生）'}</dd>
        <dt>教学周</dt><dd>{weeks}</dd>
        <dt>当前安排</dt>
        <dd>{days[current.day - 1]} · {time(school.periods[current.period - 1]!)} · {current.room}</dd>
        <dt>教室类型</dt><dd>{lesson.kind}</dd>
        {allowed.length > 0 && <><dt>可选时段</dt><dd>{allowed.join('、')}</dd></>}
      </dl>
      {readOnly ? <footer><button className="primary" onClick={onClose}>关闭</button></footer> : <>
      <h3>指定时间和教室</h3>
      <div className="row placement">
        <select id="day" aria-label="星期" value={placement.day}
          onChange={e => setPlacement({ ...placement, day: Number(e.target.value) })}>
          {days.map((day, i) => <option key={day} value={i + 1}>{day}</option>)}
        </select>
        <select id="period" aria-label="大节" value={placement.period}
          onChange={e => setPlacement({ ...placement, period: Number(e.target.value) })}>
          {school.periods.map((p, i) => (
            <option key={i} value={i + 1}>第 {i + 1} 节 · {time(p)}</option>
          ))}
        </select>
        <select id="room" aria-label="教室" value={placement.room}
          onChange={e => setPlacement({ ...placement, room: e.target.value })}>
          {rooms.map(r => (
            <option key={r.name} value={r.name}>{r.name} · {r.building} · {r.capacity} 座</option>
          ))}
        </select>
      </div>
      <p>锁定会应用于本课次的全部教学周。系统会尽量保留其他课次的原安排。</p>
      <footer>
        {lesson.lock && (
          <button id="unlock" onClick={() => apply(null)}>
            <LockKeyholeOpen size={16} aria-hidden />解锁并重排
          </button>
        )}
        <button id="lockLesson" className="primary" onClick={() => apply(placement)}>
          <LockKeyhole size={16} aria-hidden />锁定并重排
        </button>
      </footer>
      </>}
    </Dialog>
  )
}
