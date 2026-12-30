import type { PersonalLesson, PersonalSchedule } from '@campus/contracts'
import { ChevronLeft, ChevronRight, Download, LockKeyhole, MapPin } from 'lucide-react'
import { days, saveCsv, time } from '../../lib/format'
import { teachingDay, termDate, weekColumns, todayWeek } from '../../lib/termDates'
import { covers, taskKey, weekText } from '../joint/temporary'

function exportSchedule(schedule: PersonalSchedule, teacher: boolean, binding: string) {
  const cal = schedule.calendar
  const rows = schedule.lessons.flatMap(l => {
    const meeting = (when: string, week: string, day: string) => [
      binding, l.department, l.lesson_id, l.course, l.teacher, week, days[l.day - 1],
      when, day, l.period, time(schedule.periods[l.period - 1]), l.room, l.building,
    ]
    if (!cal) return [meeting('', weekText(l.weeks), days[l.day - 1])]
    return l.weeks.map(w => {
      const { date, weekday } = teachingDay(cal, w, l.day)
      return meeting(date, String(w), weekday)
    })
  })
  if (cal) rows.sort((a, b) => String(a[7]).localeCompare(String(b[7])) || Number(a[9]) - Number(b[9]))
  saveCsv([[teacher ? '教师姓名' : '学生编号', '学院', '任务编号', '课程', '授课教师', '教学周',
    '原星期', '实际日期', '实际星期', '大节', '时间', '教室', '教学楼'], ...rows], (teacher ? '教师' : '学生') + '个人课表.csv')
}

type Props = {
  schedule: PersonalSchedule
  teacher: boolean
  binding: string
  week: number
  setWeek: (week: number) => void
}

export function PersonalTimetable({ schedule, teacher, binding, week, setWeek }: Props) {
  const { lessons, leave, periods, calendar } = schedule
  const weeks = calendar?.weeks || schedule.weeks
  const today = calendar && todayWeek(calendar)
  const columns = weekColumns(calendar, week)
  const grid = new Map<string, PersonalLesson[]>()
  const absences = new Set<string>()
  const colors = new Map([...new Set(lessons.map(l => l.course))].map((course, i) => [course, i % 8]))
  for (const [d, column] of columns.entries()) {
    const { source } = column
    if (!source) continue
    for (const lesson of lessons) {
      if (lesson.day !== source.day || !lesson.weeks.includes(source.week)) continue
      const slot = (d + 1) + '-' + lesson.period
      if (!grid.has(slot)) grid.set(slot, [])
      grid.get(slot)!.push(lesson)
    }
    for (let p = 1; p <= periods.length; p++) {
      if (leave.some(item => covers(item, source.week, source.day + '-' + p))) absences.add((d + 1) + '-' + p)
    }
  }
  const count = [...grid.values()].reduce((sum, group) => sum + group.length, 0)
  const teachingDays = new Set([...grid.keys()].map(slot => slot.split('-')[0])).size
  const conflicts = [...grid].filter(([slot, items]) => items.length > 1 || absences.has(slot))
  return <section className="panel" id="portalTimetable">
    <div className="toolbar">
      <h2>我的课表</h2>
      <span className="portal-caption">本周 {count} 节课 · {teachingDays} 天有课</span>
      <div className="week">
        {!!today && <button className="link" disabled={week === today} onClick={() => setWeek(today)}>本周</button>}
        <button aria-label="上一周" disabled={week <= 1} onClick={() => setWeek(week - 1)}><ChevronLeft /></button>
        <select id="portalWeek" aria-label="教学周" value={week} onChange={e => setWeek(Number(e.target.value))}>
          {Array.from({ length: weeks }, (_, i) => <option key={i} value={i + 1}>第 {i + 1} 周</option>)}
        </select>
        <button aria-label="下一周" disabled={week >= weeks} onClick={() => setWeek(week + 1)}><ChevronRight /></button>
      </div>
      <button id="portalExport" onClick={() => exportSchedule(schedule, teacher, binding)}><Download />导出学期 CSV</button>
    </div>
    {calendar && <div id="portalCalendar">
      <strong>{calendar.name} · {termDate(calendar, week, 1)} 至 {termDate(calendar, week, 7)}</strong>
      {columns.map(col => col.note && <span key={col.date}>{col.date.slice(5)} {col.day} · {col.note}</span>)}
    </div>}
    {!!conflicts.length && <p role="alert">本周有 {conflicts.length} 个时段存在冲突，请联系教务核对。</p>}
    {!count && <p className="portal-empty">{lessons.length ? '本周暂无课程。' : '当前学期暂无个人课程。'}</p>}
    {(!!count || absences.size > 0) && <table aria-label={'第 ' + week + ' 周个人课表'}>
      <thead><tr><th>大节</th>{columns.map(col =>
        <th key={col.day} className={col.from ? 'makeup-day' : ''}>{col.day}{col.date && <small>{col.date.slice(5)}</small>}</th>)}</tr></thead>
      <tbody>{periods.map((period, p) => <tr key={p}>
        <th scope="row">第 {p + 1} 大节<small>{time(period)}</small></th>
        {columns.map(({ day, date, from, to }, d) => {
          const slot = (d + 1) + '-' + (p + 1)
          const items = grid.get(slot) ?? []
          const absent = absences.has(slot)
          return <td key={day} data-slot={slot} data-date={date || undefined} data-makeup={from} data-holiday={to} style={{ order: d * periods.length + p }}
            className={items.length || absent ? 'occupied' : undefined}>
            <strong className="portal-mobile-time">{day} {date} · 第 {p + 1} 大节 · {time(period)}</strong>
            {to && p === 0 && <small>放假</small>}
            {absent && <span className="portal-caption">已请假</span>}
            {(items.length > 1 || (items.length > 0 && absent)) && <strong className="portal-conflict">时间冲突</strong>}
            {items.map(l => <div className={'lesson c' + colors.get(l.course)} key={taskKey(l.department_id, l.lesson_id)}
              data-department={l.department_id} data-lesson={l.lesson_id}>
              <b>{l.course}{teacher && l.locked && <LockKeyhole aria-label="已锁定" />}</b>
              <small><MapPin />{l.building} · {l.room}</small>
              <small>{l.department} · {teacher ? l.lesson_id : l.teacher}</small>
            </div>)}
          </td>
        })}
      </tr>)}</tbody>
    </table>}
  </section>
}
