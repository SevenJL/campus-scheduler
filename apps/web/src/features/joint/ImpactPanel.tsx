import { Download } from 'lucide-react'
import type { Placement } from '@campus/contracts'
import { days, number, saveCsv } from '../../lib/format'
import type { impact, ImpactRow } from './impact'

function position(p: Placement) {
  return days[p.day - 1] + '第 ' + p.period + ' 大节 · ' + p.room
}

function exportImpact(rows: ImpactRow[]) {
  saveCsv([
    ['学院', '任务编号', '原任务编号', '课程', '原教师', '试排教师', '调整类型', '补选', '退选', '原人数', '试排人数', '试排容量', '教学周', '原安排', '试排安排'],
    ...rows.map(({ department, lesson, assignment, previous, previousTeacher, kind, added, dropped, size, capacity }) => [
      department.name, lesson.id, lesson.series_id ?? lesson.id, lesson.course, previousTeacher ?? lesson.teacher, lesson.teacher, kind, added, dropped,
      size - added + dropped, size, capacity, lesson.weeks.join('、'), position(previous ?? assignment), position(assignment),
    ]),
  ], '试排影响清单.csv')
}

export default function ImpactPanel({ result, locate }: { result: ReturnType<typeof impact>; locate?: (row: ImpactRow) => void }) {
  const { rows, moved, affected, time, room, covered } = result
  return (
    <details id="jointChanges" className="panel" open={rows.length > 0}>
      <summary>{rows.length ? '试排影响 · 涉及 ' + number(rows.length) + ' 个教学任务，调课 ' + number(moved) + ' 个' : '试排保留了所有原有安排'}</summary>
      {!!rows.length && <>
        <div className="joint-impact">
          <span>涉及已登记学生 <strong>{number(affected)} 人</strong></span>
          <span>改时 <strong>{number(time)} 人节</strong></span>
          <span>仅换教室 <strong>{number(room)} 人节</strong></span>
          {!!covered && <span>代课 <strong>{number(covered)} 大节</strong></span>}
          <button id="jointImpactExport" className="link" onClick={() => exportImpact(rows)}><Download />导出影响清单</button>
        </div>
        <p>已登记学生按变更或调课涉及的编号去重。人节按试排人数乘上课周数计算，含未逐人登记的班级成员。</p>
        <div className="joint-scroll">
          <table aria-label="试排调整对比">
            <thead><tr><th>学院及任务</th><th>课程与班级</th>
              {locate ? <><th>调整方式</th><th>上课人数</th></> : <><th>补退选</th><th>人数变化</th></>}
              <th>原安排</th><th>试排安排</th></tr></thead>
            <tbody>
              {rows.map(row => {
                const { department, lesson, assignment, previous, previousTeacher, size, capacity, added, dropped, kind } = row
                return (
                <tr key={department.id + '/' + lesson.id}>
                  <th scope="row">{department.name}<small>{lesson.id} · {lesson.teacher}</small></th>
                  <td>{lesson.course}<small>{lesson.groups.join('、') || '个人选课'}</small></td>
                  <td>{locate ? kind : added || dropped ? '+' + added + ' / −' + dropped : '—'}</td>
                  <td>{locate ? size : (size - added + dropped) + ' → ' + size}<small>容量 {capacity}{size === capacity && ' · 已满'}</small></td>
                  <td>{position(previous ?? assignment)}{previousTeacher && <small>{previousTeacher}</small>}</td>
                  <td>{previous ? position(assignment) : '安排不变'}
                    {locate ? <button className="link joint-locate-week" onClick={() => locate(row)}>
                      第 {lesson.weeks.join('、')} 周 · {kind} · {lesson.teacher}
                    </button> : <small>{kind} · {lesson.weeks.length} 周</small>}
                  </td>
                </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </>}
    </details>
  )
}
