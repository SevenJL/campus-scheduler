import { useEffect, useState } from 'react'
import { ArrowLeft, Check, CircleAlert, Download, LogOut, Network, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react'
import type { JointPreview, JointSchedule, Placement, Report, StudentMetrics } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import TeacherBreakdown from '../../components/TeacherBreakdown'
import { days, exportJointCsv, number, pct, walking } from '../../lib/format'
import { message, roles, type Campus, type Session } from '../../services/server'
import JointTimetable from './JointTimetable'
import { entries, participants, type Entry } from './schedule'
import './joint.css'

type Props = { campus: Campus; session: Session; onExit: () => void; onLogout: () => void }
type Pending = 'refresh' | 'preview' | 'save' | null

function position(p: Placement) {
  return days[p.day - 1] + '第 ' + p.period + ' 大节 · ' + p.room
}

function Changes({ rows }: { rows: Entry[] }) {
  return (
    <details id="jointChanges" className="panel" open={rows.length > 0}>
      <summary>{rows.length ? '查看 ' + rows.length + ' 个教学任务的调整' : '试排保留了所有原有安排'}</summary>
      {!!rows.length && <div className="joint-scroll">
        <table aria-label="试排调整对比">
          <thead><tr><th>学院及任务</th><th>课程与班级</th><th>原安排</th><th>试排安排</th></tr></thead>
          <tbody>
            {rows.map(({ department, lesson, assignment, previous }) => (
              <tr key={department.id + '/' + lesson.id}>
                <th scope="row">{department.name}<small>{lesson.id} · {lesson.teacher}</small></th>
                <td>{lesson.course}<small>{lesson.groups.join('、') || '个人选课'}</small></td>
                <td>{position(previous!)}</td>
                <td>{position(assignment)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>}
    </details>
  )
}

const metrics: [string, (r: Report) => string][] = [
  ['教师满意度', r => pct(r.satisfaction)],
  ['最低满意度', r => pct(r.worst)],
  ['平均步行', walking],
  ['紧张转场', r => number(r.tight) + ' 人次'],
  ['学生空档', r => number(r.idle) + ' 人节'],
]

const studentMetrics: [string, (s: StudentMetrics) => string][] = [
  ['登记学生', s => number(s.count) + ' 人'],
  ['跨院学生', s => number(s.cross_department) + ' 人'],
  ['已登记 · 平均步行', walking],
  ['已登记 · 紧张转场', s => number(s.tight) + ' 人次'],
  ['已登记 · 学生空档', s => number(s.idle) + ' 人节'],
]

function Overview({ report, before }: { report: Report; before?: Report | null }) {
  const students = report.students
  return (
    <div className="joint-overview panel">
      <dl id="jointMetrics">
        {metrics.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value(report)}</dd>
            {before && <small>原 {value(before)}</small>}
          </div>
        ))}
      </dl>
      {students && students.count > 0 && (
        <dl id="jointStudentMetrics" aria-label="已登记学生的全学期统计">
          {studentMetrics.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value(students)}</dd>
              {before?.students && <small>原 {value(before.students)}</small>}
            </div>
          ))}
        </dl>
      )}
      <TeacherBreakdown report={report} before={before} />
      {report.notes.length > 0 && <details>
        <summary>全校排课提示 · {report.notes.length} 条</summary>
        <ul>{report.notes.map((note, i) => <li key={i}>{note}</li>)}</ul>
      </details>}
    </div>
  )
}

function Departments({ plan }: { plan: JointSchedule }) {
  const active = participants(plan)
  return (
    <section className="panel joint-departments" id="jointDepartments">
      <h3>参与学院 <small>{active.length} / {plan.departments.length}</small></h3>
      <ul>{plan.departments.map(d => (
        <li key={d.id} data-department={d.id}>
          <div><strong>{d.name}</strong>{d.school && <p>{d.school.title}</p>}</div>
          <span>{d.school ? d.school.lessons.length + ' 个任务' : '未参与'}
            <small>{d.version ? '版本 ' + d.version : '暂无课表'}</small>
          </span>
        </li>
      ))}</ul>
      <p>同名教师和教室按共享资源排课，同名班级分学院计算。尚未保存课表的学院不参与。</p>
    </section>
  )
}

function Plans({ current, preview, proposed }: {
  current: JointSchedule; preview?: JointPreview; proposed: boolean
}) {
  const plan = proposed && preview ? preview : current
  const active = participants(plan)
  const records = entries(plan, current)
  return (
    <>
      {active.length < 2 ? (
        <p className="joint-hint">至少需要两个学院各保存一份课表。请返回工作区打开学院课表，录入数据并排课后再试。</p>
      ) : plan.conflict ? (
        <div id="jointConflict" className="joint-conflict">
          <CircleAlert />
          <div><strong>当前课表未通过全校复核</strong><p>{plan.conflict}</p></div>
        </div>
      ) : plan.report && (
        <p className="joint-pass"><Check />{proposed ? '试排通过全校复核，尚未保存' : '当前课表已通过全校复核'}
          <span>共 {active.length} 个学院 · {records.length} 个教学任务</span>
        </p>
      )}
      {plan.report && <Overview report={plan.report} before={proposed ? current.report : null} />}
      {proposed && preview && <Changes rows={records.filter(entry => entry.previous)} />}
      <div className={'joint-body' + (!active.length ? ' empty' : '')}>
        <Departments plan={plan} />
        {!!active.length && <JointTimetable plan={plan} records={records} preview={proposed} />}
      </div>
    </>
  )
}

export default function JointWorkspace({ campus, session, onExit, onLogout }: Props) {
  const [current, setCurrent] = useState<JointSchedule>()
  const [preview, setPreview] = useState<JointPreview>()
  const [proposed, setProposed] = useState(false)
  const [pending, setPending] = useState<Pending>('refresh')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [optimize, setOptimize] = useState(false)
  const [reload, setReload] = useState(0)
  const canEdit = session.user.role !== 'viewer'
  const busy = !!pending
  const visible = proposed && preview ? preview : current

  useEffect(() => {
    let active = true
    session.joint(campus.id).then(data => {
      if (active) setCurrent(data)
    }).catch(e => { if (active) setError(message(e)) })
      .finally(() => { if (active) setPending(null) })
    return () => { active = false }
  }, [session, campus.id, reload])

  function reset() {
    setError('')
    setSaved(false)
    setPreview(undefined)
    setProposed(false)
  }

  function refresh() {
    reset()
    setPending('refresh')
    setCurrent(undefined)
    setReload(n => n + 1)
  }

  async function solve() {
    if (pending || !current) return
    reset()
    setPending('preview')
    try {
      const next = await session.previewJoint(campus.id, current, optimize)
      setPreview(next)
      setProposed(true)
    } catch (e) {
      setError(message(e))
    } finally {
      setPending(null)
    }
  }

  async function apply() {
    if (pending || !preview) return
    setConfirm(false)
    setPending('save')
    try {
      const committed = await session.applyJoint(campus.id, preview.preview_id)
      reset()
      setCurrent(committed)
      setSaved(true)
    } catch (e) {
      // A failed connection does not establish whether the transaction committed.
      reset()
      setCurrent(undefined)
      setError(message(e) + ' 请刷新课表核对各学院最新版本。')
    } finally {
      setPending(null)
    }
  }

  return (
    <div className="online joint">
      <header>
        <button id="jointBack" onClick={onExit} disabled={pending === 'save'}><ArrowLeft />工作区</button>
        <h1 title={campus.name}>{campus.name}</h1>
        <span className="account-name">{session.user.username} · {roles[session.user.role]}</span>
        <button id="logout" onClick={onLogout} disabled={pending === 'save'}><LogOut />退出登录</button>
      </header>
      <div className="joint-content">
        <div className="joint-actions">
          <h2><Network />全校联合排课</h2>
          {current?.protected && <span id="jointProtected"><ShieldCheck />全校冲突保护已开启</span>}
          <button id="jointRefresh" onClick={refresh} disabled={busy}><RefreshCw />刷新课表</button>
          {visible?.report && <button id="jointExport" disabled={busy} onClick={() => exportJointCsv(visible, proposed)}
            title="导出所有参与学院的完整学期课表，不受当前筛选影响">
            <Download />{proposed ? '导出试排' : '导出全校课表'}
          </button>}
          {canEdit && <label className="joint-optimization" title="默认尽量少调课。勾选后，试排可调整未锁定的课程以改善教师偏好、步行和空档。">
            <input id="jointOptimize" type="checkbox" checked={optimize} disabled={busy}
              onChange={event => { reset(); setOptimize(event.target.checked) }} />
            优化师生体验
          </label>}
          {canEdit && <button id="jointPreview" className={preview ? '' : 'primary'}
            disabled={busy || !current || participants(current).length < 2} onClick={solve}>
            <Sparkles />{preview ? '重新试排' : '全校试排'}
          </button>}
          {preview && proposed && <button id="jointApply" className="primary" disabled={busy} onClick={() => setConfirm(true)}>
            <Check />统一保存
          </button>}
        </div>
        {canEdit && optimize && <p className="joint-policy">允许调整未锁定的课程，综合考虑教师意愿、学生步行时间和课程节奏。请在保存前核对调课清单。</p>}
        {current?.protected && <p className="joint-policy">各学院单独排课和恢复版本时，也会检查与其他学院的冲突。</p>}
        {pending && <p className="joint-pending" role="status"><span className="spinner" />{
          pending === 'refresh' ? '正在读取并复核各学院课表…' :
          pending === 'preview' ? '正在联合试排，原课表保持不变…' : '正在核对版本并统一保存…'
        }</p>}
        {error && <p id="jointError" role="alert">{error}</p>}
        {saved && <p id="jointSaved" role="status"><Check />联合课表已保存，可返回工作区查看各学院课表。</p>}
        {preview && <div className="joint-toggle">
          <div className="segmented" role="group" aria-label="对比联合方案">
            <button id="jointCurrent" aria-pressed={!proposed} disabled={busy} onClick={() => setProposed(false)}>当前课表</button>
            <button id="jointProposed" aria-pressed={proposed} disabled={busy} onClick={() => setProposed(true)}>试排预览</button>
          </div>
          <p>试排有效期 15 分钟。切换优化模式、刷新或退出将放弃预览。</p>
        </div>}
        {current && <Plans current={current} preview={preview} proposed={proposed} />}
        {confirm && current && preview && (
          <Dialog id="jointConfirmDialog" title="确认统一保存？" onClose={() => setConfirm(false)}>
            <p>将统一保存「{campus.name}」{participants(preview).length} 个学院的课表，共调整 {
              entries(preview, current).filter(entry => entry.previous).length
            } 个教学任务。若任一学院版本已变化，本次保存将取消。</p>
            <p>保存后将开启全校冲突保护，单独修改或恢复学院课表时也需通过全校复核。</p>
            <footer>
              <button onClick={() => setConfirm(false)}>返回检查</button>
              <button className="primary" id="jointConfirm" onClick={apply}>确认统一保存</button>
            </footer>
          </Dialog>
        )}
      </div>
    </div>
  )
}
