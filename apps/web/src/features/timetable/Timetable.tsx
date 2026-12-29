import { useMemo } from 'react'
import {
  ChevronLeft, ChevronRight, Download, Footprints, GraduationCap, LockKeyhole, MapPin, Undo2, UserRound, UsersRound,
} from 'lucide-react'
import type { Lesson, Project } from '@campus/contracts'
import { days, exportStudentCsv, time } from '../../lib/format'
import { campusMap, weeklyGrid, type View } from './grid'
import StudentSearch from './StudentSearch'

interface Props {
  project: Project
  view: View
  onView: (view: View) => void
  onLesson: (lesson: Lesson) => void
  onUndo?: () => void
  readOnly?: boolean
  departmentName?: string
}

export default function Timetable({ project, view, onView, onLesson, onUndo, readOnly, departmentName }: Props) {
  const { school } = project
  const { mode, week, owner } = view
  const campus = useMemo(() => campusMap(school), [school])
  const ids = useMemo(() => school.students?.map(s => s.id) ?? [], [school])
  const unknown = mode === 'students' && !ids.includes(owner)
  const { cells, count, locked, blocked } = useMemo(
    () => weeklyGrid(project, view, campus), [project, view, campus],
  )
  const changeMode = (next: View['mode']) => {
    if (mode === next) return
    onView({ ...view, mode: next, owner: next === 'students' ? ids[0] : school[next][0].name })
  }

  return (
    <section className={'calendar panel' + (ids.length ? ' has-students' : '')} aria-label="周课表">
      <div className="toolbar">
        <div className="segmented" role="group" aria-label="课表类型">
          {!!school.groups.length && <button id="groups" aria-pressed={mode === 'groups'} onClick={() => changeMode('groups')}>
            <UsersRound />班级
          </button>}
          <button id="teachers" aria-pressed={mode === 'teachers'} onClick={() => changeMode('teachers')}>
            <GraduationCap />教师
          </button>
          {!!ids.length && <button id="students" aria-pressed={mode === 'students'} onClick={() => changeMode('students')}>
            <UserRound />学生
          </button>}
        </div>
        {mode === 'students' ? (
          <StudentSearch id="studentSearch" ids={ids} value={owner} onChange={id => onView({ ...view, owner: id })} />
        ) : <select id="owner" aria-label="选择班级或教师" value={owner}
          onChange={e => onView({ ...view, owner: e.target.value })}>
          {school[mode].map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select>}
        <div className="week">
          <button id="prev" aria-label="上一周" disabled={week === 1}
            onClick={() => onView({ ...view, week: week - 1 })}><ChevronLeft /></button>
          <select id="week" aria-label="教学周" value={week}
            onChange={e => onView({ ...view, week: Number(e.target.value) })}>
            {Array.from({ length: school.weeks }, (_, i) =>
              <option key={i} value={i + 1}>第 {i + 1} 周</option>)}
          </select>
          <button id="next" aria-label="下一周" disabled={week === school.weeks}
            onClick={() => onView({ ...view, week: week + 1 })}><ChevronRight /></button>
        </div>
      </div>
      <div className="schedule">
        <table aria-label={owner + '第 ' + week + ' 周课表'}>
          <thead><tr><th>大节</th>{days.map(day => <th key={day} scope="col">{day}</th>)}</tr></thead>
          <tbody id="grid">
            {cells.map((row, t) => (
              <tr key={t}>
                <th scope="row">第 {t + 1} 节<small>{time(school.periods[t])}</small></th>
                {row.map((cell, d) => {
                  if (!cell) return blocked.has((d + 1) + '-' + (t + 1))
                    ? <td key={d} className="unavailable">不可用</td> : <td key={d} />
                  const { placement, lesson, color, transfer } = cell
                  const detail = mode === 'teachers' ? lesson.groups.join('、') || '个人选课' : lesson.teacher
                  const tip = transfer
                    ? `从 ${transfer.from} 步行 ${transfer.minutes} 分钟，扣除 ${school.buffer} 分钟缓冲后余 ${transfer.spare} 分钟` : ''
                  return (
                    <td key={d}>
                      <button className={'lesson c' + color} data-lesson={lesson.id}
                        title={[lesson.course, detail, placement.room, tip].filter(Boolean).join(' · ')}
                        onClick={() => onLesson(lesson)}>
                        <b><span>{lesson.course}</span>{lesson.lock && <LockKeyhole aria-label="已锁定" />}</b>
                        <span>{detail}</span>
                        <small>
                          <MapPin /><span>{placement.room}</span>
                          {transfer && (transfer.minutes > 0 || transfer.spare < 3) && (
                            <span title={tip} className={transfer.spare < 3 ? 'trip tight' : 'trip'}>
                              <Footprints />{transfer.minutes} 分{transfer.spare < 3 && ' · 紧'}
                            </span>
                          )}
                        </small>
                      </button>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="foot">
        <span id="summary" aria-live="polite">{unknown ? '请输入完整的学生编号' :
          '本周 ' + count + ' 大节 · 已锁定 ' + locked + ' 节'}</span>
        {mode === 'students' ? (
          <button id="studentExport" className="link" disabled={unknown} title="导出当前学生本院全学期课表"
            onClick={() => exportStudentCsv(owner, [{ name: departmentName ?? '', school, assignments: project.report.assignments }])}>
            <Download />导出个人课表
          </button>
        ) : <span className="hint">{readOnly ? '点击课程查看详情' : '点击课程可调课或锁定'}</span>}
        {!readOnly && <button id="restore" disabled={!onUndo} onClick={onUndo}><Undo2 />撤销重排</button>}
      </div>
    </section>
  )
}
