import type { Placement, Project, Report } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import TeacherBreakdown from '../../components/TeacherBreakdown'
import { countChanges, days, number, pct, walking } from '../../lib/format'

type Props = {
  project: Project
  previous: Project | null
  onClose: () => void
}

const metrics: [string, (report: Report) => string][] = [
  ['教师满意度', r => pct(r.satisfaction)],
  ['最低教师满意度', r => pct(r.worst)],
  ['平均转场步行', walking],
  ['转场紧张（人次）', r => number(r.tight)],
  ['学生空档（人节）', r => number(r.idle)],
]

function placement(p: Placement) {
  return `${days[p.day - 1]}第 ${p.period} 大节 · ${p.room}`
}

function Comparison({ previous, project }: { previous: Project; project: Project }) {
  const changed = countChanges(previous, project)
  return (
    <section id="comparison">
      <h3>上次 → 本次 · 调整了 {changed} 个教学任务</h3>
      <table aria-label="上次与本次排课结果比较">
        <thead><tr><th scope="col">指标</th><th scope="col">上次</th><th scope="col">本次</th></tr></thead>
        <tbody>
          {metrics.map(([label, value]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{value(previous.report)}</td>
              <td>{value(project.report)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {changed > 0 && (
        <details>
          <summary>查看调整的教学任务</summary>
          <ul>
            {project.school.lessons.map(lesson => {
              const a = previous.report.assignments[lesson.id]
              const b = project.report.assignments[lesson.id]
              if (!a || !b || (a.day === b.day && a.period === b.period && a.room === b.room)) return null
              return (
                <li key={lesson.id}>
                  <strong>{lesson.course} · {lesson.groups.join('、') || '个人选课'} · {lesson.id}</strong>
                  <div>{placement(a)} → {placement(b)}</div>
                </li>
              )
            })}
          </ul>
        </details>
      )}
    </section>
  )
}

export default function ReviewDialog({ project, previous, onClose }: Props) {
  const { school, report } = project
  const active = school.rules.filter(rule => rule.enabled).length
  const hits = report.rule_results.filter(r => r.violations > 0).length
  return (
    <Dialog id="review" title="排课说明" onClose={onClose}>
      {previous && <Comparison project={project} previous={previous} />}
      <TeacherBreakdown report={report} before={previous?.report} />
      {report.notes.length > 0 && (
        <>
          <h3>排课提示</h3>
          <ul id="notes">{report.notes.map((text, i) => <li key={i}>{text}</li>)}</ul>
        </>
      )}
      <h3>全学期统计口径</h3>
      <p id="method">
        教师满意度取有偏好教师的平均值。平均步行按学生当天相邻课程的 {number(report.transitions)} 次转场计算，
        扣除 {school.buffer} 分钟缓冲后余量不足 3 分钟计为紧张。空档按同日首末课之间的空闲大节和学生人数累计。
      </p>
      {!!report.students?.count && <p>已登记 {number(report.students.count)} 名学生，按个人选课和所属班级课程合并统计。
        平均步行 {walking(report.students)}，紧张转场 {number(report.students.tight)} 人次，
        空档 {number(report.students.idle)} 人节。</p>}
      <p>已启用 {active} 条附加规则，其中 {hits} 条软约束未全部满足。可在「约束中心」查看影响人次和课次。</p>
      <p>
        {report.evaluations > 0
          ? `评估 ${number(report.evaluations)} 次，耗时 ${number(report.elapsed_ms)} 毫秒。`
          : '已重新检查保存的课表。'}
        当前结果为可行方案，未保证全局最优。
      </p>
      <footer><button className="primary close" onClick={onClose}>关闭</button></footer>
    </Dialog>
  )
}
