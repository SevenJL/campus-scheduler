import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, DoorOpen, Download, Footprints, GraduationCap, LockKeyhole, UserRound } from 'lucide-react'
import type { JointSchedule } from '@campus/contracts'
import { days, exportStudentCsv, number, time } from '../../lib/format'
import { teachingDay } from '../../lib/termDates'
import StudentSearch from '../timetable/StudentSearch'
import {
  campusRoutes, firstOverlap, participants, resourceNames, studentIndex, studentWeek, weeklyGrid,
  type Entry, type Resource, type Transfer,
} from './schedule'

const labels = { teachers: '教师', rooms: '教室', students: '学生' }

function Course({ entry, trip }: { entry: Entry; trip?: Transfer }) {
  const { department, lesson, assignment, previous, color } = entry
  return (
    <div className={'joint-lesson c' + color} data-department={department.id} data-lesson={lesson.id}>
      <b>{lesson.course} {lesson.lock && <LockKeyhole aria-label="锁定" />}</b>
      <span>{department.name} · {lesson.groups.join('、') || '个人选课'}</span>
      <span>{lesson.teacher} · {assignment.room}</span>
      <small>{lesson.id} · 第 {assignment.period} 大节{previous ? ' · 已调整' : lesson.series_id ? ' · 临时课次' : ''}</small>
      {trip && <small className={'joint-trip' + (trip.spare < 3 ? ' tight' : '')}
        title={'从 ' + trip.from + ' 到 ' + assignment.room + '，已扣除 ' + trip.buffer + ' 分钟缓冲'}>
        <Footprints />步行 {trip.minutes} 分 · 余 {trip.spare} 分{trip.spare < 3 && ' · 紧张'}
      </small>}
    </div>
  )
}

function SharedList({ items, mode, jump }: {
  items: string[]
  mode: Resource
  jump: (mode: Resource, name: string) => void
}) {
  return (
    <div>
      <h3>共享{labels[mode]} <small>{items.length}</small></h3>
      <div className="joint-resources">
        {!items.length && <p>暂无共享{labels[mode]}</p>}
        {items.map(name => <button key={name} onClick={() => jump(mode, name)}>{name}</button>)}
      </div>
    </div>
  )
}

export default function JointTimetable({ plan, records, preview, focus }: {
  plan: JointSchedule; records: Entry[]; preview: boolean; focus?: Entry
}) {
  const active = useMemo(() => participants(plan), [plan])
  const students = useMemo(() => studentIndex(active), [active])
  const shared = { teachers: plan.shared_teachers ?? [], rooms: plan.shared_rooms ?? [] }
  const [mode, setMode] = useState<Resource>(shared.teachers.length || !shared.rooms.length ? 'teachers' : 'rooms')
  const [departmentID, setDepartmentID] = useState(0)
  const [selected, setSelected] = useState<string>()
  const [weekNumber, setWeek] = useState(1)
  useEffect(() => {
    if (!focus) return
    setMode('teachers')
    setDepartmentID(0)
    setSelected(focus.lesson.teacher)
    setWeek(focus.lesson.weeks[0])
    document.getElementById('jointTimetable')?.scrollIntoView({ block: 'center' })
  }, [focus])
  const department = active.find(d => d.id === departmentID)
  const selectedDepartments = department ? [department] : active
  // A department filter narrows the timetable. It must never silently switch
  // the exported personal schedule to another student's ID.
  const names = mode === 'students' ? students.ids : resourceNames(selectedDepartments, mode, shared[mode])
  const sharedNames = new Set(mode === 'students' ? [] : shared[mode])
  const name = selected != null && (mode === 'students' || names.includes(selected)) ? selected : names[0] ?? ''
  const unknown = mode === 'students' && !students.roster.has(name)
  const total = Math.max(...selectedDepartments.map(d => d.school.weeks))
  const week = Math.min(weekNumber, total)
  const leave = mode === 'teachers' ? active.flatMap(d => d.school.teachers
    .find(t => t.name === name)?.leave?.filter(l => l.weeks.includes(week)) ?? []) : []
  const leaveSlots = new Set(leave.flatMap(item => item.slots))
  const wholeWeek = leave.some(item => !item.slots.length)
  const registrations = students.roster.get(name)
  const { rows, count } = weeklyGrid(records, mode, name, week, selectedDepartments, registrations)
  const personal = mode === 'students' && !department && !!plan.report && !plan.conflict
  const routes = useMemo(() => personal ? campusRoutes(active) : undefined, [personal, active])
  const summary = routes && registrations && studentWeek(rows, routes,
    Math.max(...active.filter(d => registrations.has(d.id)).map(d => d.school.buffer)))
  const overlap = useMemo(() => plan.conflict && firstOverlap(records, students), [plan.conflict, records, students])
  function switchMode(next: Resource) {
    if (mode === next) return
    setMode(next)
    if (next === 'students') setDepartmentID(0)
    // An enrollment preview can change which student is first in the list.
    // Pin the displayed ID when comparing the current and proposed plans.
    setSelected(next === 'students' ? students.ids[0] : undefined)
  }
  function jump(next: Resource, value: string) {
    setMode(next)
    setSelected(value)
    setDepartmentID(0)
    requestAnimationFrame(() => document.getElementById(next === 'students' ? 'jointStudentSearch' : 'jointResource')?.focus())
  }

  return (
    <>
      <section className="panel joint-grid">
        {overlap && <button id="jointLocate" className="link" onClick={() => {
          setWeek(overlap.week)
          jump(overlap.mode, overlap.name)
        }}>定位时段冲突 · 第 {overlap.week} 周 · {labels[overlap.mode]} {overlap.name}</button>}
        <div className="joint-filters">
          <div className="segmented" role="group" aria-label="查看资源">
            <button id="jointTeachers" aria-pressed={mode === 'teachers'} onClick={() => switchMode('teachers')}>
              <GraduationCap />教师
            </button>
            <button id="jointRooms" aria-pressed={mode === 'rooms'} onClick={() => switchMode('rooms')}>
              <DoorOpen />教室
            </button>
            {(!!students.ids.length || mode === 'students') && <button id="jointStudents" aria-pressed={mode === 'students'} onClick={() => switchMode('students')}>
              <UserRound />学生
            </button>}
          </div>
          {mode === 'students' ? (
            <StudentSearch id="jointStudentSearch" ids={students.ids} value={name} onChange={setSelected} />
          ) : <select id="jointResource" aria-label={'选择' + labels[mode]} value={name}
            onChange={event => setSelected(event.target.value)}>
            {names.map(value => <option key={value} value={value}>{value}{sharedNames.has(value) ? ' · 共享' : ''}</option>)}
          </select>}
          <select id="jointDepartment" aria-label="按学院筛选" value={department?.id ?? 0}
            onChange={event => setDepartmentID(Number(event.target.value))}>
            <option value={0}>全部学院</option>
            {active.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <div className="week">
            <button aria-label="上一周" disabled={week === 1} onClick={() => setWeek(week - 1)}><ChevronLeft /></button>
            <select id="jointWeek" aria-label="教学周" value={week} onChange={event => setWeek(Number(event.target.value))}>
              {Array.from({ length: total }, (_, i) => <option key={i} value={i + 1}>第 {i + 1} 周</option>)}
            </select>
            <button aria-label="下一周" disabled={week === total} onClick={() => setWeek(week + 1)}><ChevronRight /></button>
          </div>
        </div>
        {!!leave.length && <p id="jointTeacherLeave" role="status">{name} · 第 {week} 周请假 · {
          wholeWeek ? '整周' : [...leaveSlots].map(slot => {
            const [day, period] = slot.split('-')
            return days[Number(day) - 1] + '第 ' + period + ' 大节'
          }).join('、')
        }</p>}
        {summary && <div id="jointStudentWeek" aria-live="polite">
          <strong>本周个人课表</strong>
          <span>上课 {summary.days} 天</span>
          <span>空档 {summary.idle} 大节</span>
          <span>步行 {summary.walking} 分钟</span>
        </div>}
        <div className="joint-scroll">
          <table id="jointTimetable" aria-label={name + '第 ' + week + ' 周课表'}>
            <thead><tr><th scope="col">上课时间</th>{days.map((day, d) => {
              const actual = plan.calendar && teachingDay(plan.calendar, week, d + 1)
              return <th scope="col" key={day}>{day}
                {actual && <small className={actual.moved ? 'joint-makeup' : ''}>{actual.moved ? '补至' + actual.weekday + ' ' : ''}{actual.date.slice(5)}</small>}
              </th>
            })}</tr></thead>
            <tbody>{rows.map((row, period) => (
              <tr key={time(row)}>
                <th scope="row">{time(row)}</th>
                {row.cells.map((cell, d) => (
                  <td key={d}>
                    {(wholeWeek || leaveSlots.has((d + 1) + '-' + (period + 1))) && <span className="joint-leave-slot">请假</span>}
                    {cell.length > 1 && <strong className="joint-overlap">同一时段冲突</strong>}
                    {cell.map(entry => <Course key={entry.department.id + '/' + entry.lesson.id} entry={entry}
                      trip={summary?.transfers.get(entry)} />)}
                  </td>
                ))}
              </tr>
            ))}</tbody>
          </table>
        </div>
        <div className="joint-count">
          <p aria-live="polite">{unknown ? '此方案中未找到该学生，请核对完整编号' :
            <>{name} · 第 {week} 周{count ? '共 ' + count + ' 个教学任务' : '暂无课程'} · 筛选仅影响查看范围</>}</p>
          {mode === 'students' && plan.report && (
            <button id="jointStudentExport" className="link" disabled={unknown}
              title="导出当前学生所有学院的全学期课程，不受筛选影响"
              onClick={() => exportStudentCsv(name, active, preview)}>
              <Download />{preview ? '导出个人试排' : '导出个人课表'}
            </button>
          )}
        </div>
      </section>
      <section className="panel joint-shared">
        {!!students.ids.length && <div id="jointStudentCount">
          <h3>跨院学生 <small>{number(students.shared.length)} 人</small></h3>
          <p>全校已登记 {number(students.ids.length)} 名学生。同一编号在各院的班级课和个人选课合并检查。</p>
          <button className="link" onClick={() => jump('students', students.ids[0])}>查看学生课表</button>
        </div>}
        <SharedList items={shared.teachers} mode="teachers" jump={jump} />
        <SharedList items={shared.rooms} mode="rooms" jump={jump} />
      </section>
    </>
  )
}
