import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, CalendarClock, Check, CircleAlert, Download, ListPlus, LogOut, Network, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react'
import type { EnrollmentChange, JointPreview, JointSchedule, Report, ScheduleRequest, StudentMetrics, TemporaryRequest } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import TeacherBreakdown from '../../components/TeacherBreakdown'
import { exportJointCsv, number, pct, walking } from '../../lib/format'
import { message, roles, type Campus, type Session } from '../../services/server'
import JointTimetable from './JointTimetable'
import ReviewQueue from './ReviewQueue'
import TemporaryEditor from './TemporaryEditor'
import { slotText, weekText } from './temporary'
import EnrollmentEditor from './EnrollmentEditor'
import ImpactPanel from './ImpactPanel'
import { impact } from './impact'
import { entries, participants, type Entry } from './schedule'
import './joint.css'

type Props = { campus: Campus; session: Session; onExit: () => void; onLogout: () => void }
type Pending = 'refresh' | 'preview' | 'save' | null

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

function weeklySummary(request: TemporaryRequest) {
  const { leave, adjustments = [] } = request
  const parts = []
  if (leave) parts.push(leave.teacher + (leave.cancel ? ' 销假' : ' 请假') + ' · 第 ' + weekText(leave.weeks) +
    ' 周 · ' + slotText(leave.slots))
  if (adjustments.length) parts.push('指定调整 ' + number(adjustments.reduce((n, a) => n + a.weeks.length, 0)) + ' 课次')
  return parts.join('，')
}

function Plans({ current, preview, proposed, changes, weekly }: {
  current: JointSchedule; preview?: JointPreview; proposed: boolean; changes: EnrollmentChange[]; weekly?: TemporaryRequest
}) {
  const [focus, setFocus] = useState<Entry>()
  const plan = proposed && preview ? preview : current
  const active = participants(plan)
  const records = useMemo(() => entries(plan, current), [plan, current])
  const result = useMemo(() => proposed ? impact(records, changes) : null, [proposed, records, changes])
  return (
    <>
      {active.length === 1 && !plan.report ? (
        <p className="joint-hint">已保存一个学院的课表，可办理请假与调课。全校联合排课需要至少两个学院。</p>
      ) : !active.length ? (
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
      {result && <ImpactPanel result={result} locate={weekly ? row => setFocus({ ...row }) : undefined} />}
      <div className={'joint-body' + (!active.length ? ' empty' : '')}>
        <Departments plan={plan} />
        {!!active.length && <JointTimetable plan={plan} records={records} preview={proposed} focus={focus} />}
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
  const [saved, setSaved] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [optimize, setOptimize] = useState(false)
  const [editing, setEditing] = useState(false)
  const [review, setReview] = useState<ScheduleRequest>()
  const [decision, setDecision] = useState('')
  const [weekly, setWeekly] = useState<TemporaryRequest>()
  const [editingWeekly, setEditingWeekly] = useState(false)
  const [changes, setChanges] = useState<EnrollmentChange[]>([])
  const [keepSchedule, setKeepSchedule] = useState(false)
  const [leaving, setLeaving] = useState<'exit' | 'logout'>()
  const [reload, setReload] = useState(0)
  const canEdit = session.user.role === 'admin' || session.user.role === 'editor'
  const busy = !!pending
  const visible = proposed && preview ? preview : current

  const dirty = !!weekly || !!changes.length
  const draft = useMemo(() => {
    if (weekly) return weeklySummary(weekly)
    const added = changes.filter(c => c.action === 'add').length
    return '补选 ' + number(added) + ' 条，退选 ' + number(changes.length - added) + ' 条，涉及 ' +
      number(new Set(changes.map(c => c.student_id)).size) + ' 名学生'
  }, [changes, weekly])

  useEffect(() => {
    if (!dirty && !editing && !editingWeekly) return
    function warn(event: BeforeUnloadEvent) { event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, editing, editingWeekly])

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
    setSaved('')
    setPreview(undefined)
    setProposed(false)
  }

  function updateChanges(next: EnrollmentChange[]) {
    setEditing(false)
    reset()
    setChanges(next)
    if (!next.length) setKeepSchedule(false)
  }

  function updateWeekly(next?: TemporaryRequest) {
    setEditingWeekly(false)
    setWeekly(next)
    if (next) setOptimize(false)
    else {
      setReview(undefined)
      setDecision('')
    }
    reset()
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
      const next = await session.previewJoint(campus.id, current, optimize, changes, keepSchedule, weekly, review?.id)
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
      const committed = await session.applyJoint(campus.id, preview.preview_id, review ? decision.trim() : undefined)
      updateChanges([])
      setWeekly(undefined)
      setCurrent(committed)
      setSaved(review ? '已通过申请 #' + review.id + '，课表已保存，消息已发送至个人收件箱。' :
        '联合课表已保存，可返回工作区查看各学院课表。')
      setReview(undefined)
      setDecision('')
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
        <button id="jointBack" onClick={() => dirty ? setLeaving('exit') : onExit()} disabled={pending === 'save'}><ArrowLeft />工作区</button>
        <h1 title={campus.name}>{campus.name}</h1>
        <span className="account-name">{session.user.username} · {roles[session.user.role]}</span>
        <button id="logout" onClick={() => dirty ? setLeaving('logout') : onLogout()} disabled={pending === 'save'}><LogOut />退出登录</button>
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
          {canEdit && <ReviewQueue key={String(review?.id) + '/' + reload} session={session} school={campus.id}
            disabled={busy || !current || dirty} onStart={r => {
              setReview(r)
              setDecision('')
              setKeepSchedule(false)
              updateWeekly(r.temporary)
            }} />}
          {canEdit && <button id="jointTemporary" disabled={busy || !current || !!changes.length || participants(current).length < 1}
            title={changes.length ? '请先保存或清空选课变更' : '登记或撤销请假，安排代课和指定周次调课'}
            onClick={() => setEditingWeekly(true)}><CalendarClock />请假与调课</button>}
          {canEdit && <button id="jointEnrollment" title={weekly ? '请先保存或清空临时调整' : undefined}
            disabled={busy || !!weekly || !current || (!changes.length && participants(current).length < 2)}
            onClick={() => setEditing(true)}><ListPlus />选课变更{changes.length ? ' · ' + number(changes.length) : ''}</button>}
          {canEdit && !weekly && <label className="joint-optimization" title="默认尽量少调课。勾选后，试排可调整未锁定的课程以改善教师偏好、步行和空档。">
            <input id="jointOptimize" type="checkbox" checked={optimize} disabled={busy}
              onChange={event => { reset(); setKeepSchedule(false); setOptimize(event.target.checked) }} />
            优化师生体验
          </label>}
          {canEdit && <button id="jointPreview" className={preview ? '' : 'primary'}
            disabled={busy || !current || participants(current).length < (weekly ? 1 : 2)} onClick={solve}>
            <Sparkles />{preview ? '重新试排' : weekly ? '局部试排' : '全校试排'}
          </button>}
          {preview && proposed && <button id="jointApply" className="primary" disabled={busy} onClick={() => setConfirm(true)}>
            <Check />{review ? '审批通过并保存' : '统一保存'}
          </button>}
        </div>
        {weekly && <div id="jointTemporaryDraft">
          <div>{review && <section id="reviewActive">
              <strong>审批 #{review.id} · {review.teacher}</strong>　{review.summary}
              {review.note && <p>申请说明 · {review.note}</p>}
            </section>}
            <strong>{draft}</strong>
            <p>{weekly.leave?.cancel ? '销假只解除所选时段的禁排，已调整的课程将保留。' :
              '仅调整指定课次和请假冲突课。同周内重排，其他安排保持不变。'}统一保存后生效。</p>
          </div>
          <button className="link" disabled={busy || !current} onClick={() => setEditingWeekly(true)}>{review ? '核对清单与安排代课' : '核对清单'}</button>
          {review && <button id="exitReview" disabled={busy} onClick={() => updateWeekly()}>退出审批</button>}
        </div>}
        {!!changes.length && <div id="jointEnrollmentDraft">
          <div><strong>{draft}</strong>
            <p>统一保存后生效。刷新课表会保留清单，请核对最新名册后重新试排。</p>
          </div>
          <label className="joint-optimization" title="按原时间和原教室复核所有课程，有冲突时显示原因。">
            <input type="checkbox" id="jointKeepSchedule" checked={keepSchedule} disabled={busy}
              onChange={event => { reset(); setOptimize(false); setKeepSchedule(event.target.checked) }} />
            只改选课，不调课
          </label>
        </div>}
        {canEdit && optimize && <p className="joint-policy">允许调整未锁定的课程，综合考虑教师意愿、学生步行时间和课程节奏。请在保存前核对调课清单。</p>}
        {current?.protected && <p className="joint-policy">各学院单独排课和恢复版本时，也会检查与其他学院的冲突。</p>}
        {pending && <p className="joint-pending" role="status"><span className="spinner" />{
          pending === 'refresh' ? '正在读取并复核各学院课表…' :
          pending === 'preview' ? '正在联合试排，原课表保持不变…' : '正在核对版本并统一保存…'
        }</p>}
        {error && <p id="jointError" role="alert">{error}</p>}
        {saved && <p id="jointSaved" role="status"><Check />{saved}</p>}
        {preview && <div className="joint-toggle">
          <div className="segmented" role="group" aria-label="对比联合方案">
            <button id="jointCurrent" aria-pressed={!proposed} disabled={busy} onClick={() => setProposed(false)}>当前课表</button>
            <button id="jointProposed" aria-pressed={proposed} disabled={busy} onClick={() => setProposed(true)}>试排预览</button>
          </div>
          <p>试排有效期 15 分钟。切换优化模式、刷新或退出将放弃预览。</p>
        </div>}
        {current && <Plans current={current} preview={preview} proposed={proposed} changes={changes} weekly={weekly} />}
        {editingWeekly && current && <TemporaryEditor current={current} draft={weekly} onSave={updateWeekly}
          onClose={() => setEditingWeekly(false)} />}
        {editing && current && <EnrollmentEditor current={current} changes={changes}
          onSave={updateChanges} onClose={() => setEditing(false)} />}
        {leaving && (
          <Dialog id="jointDiscardDialog" title={weekly ? '放弃未保存的临时调整？' : '放弃未保存的选课变更？'} onClose={() => setLeaving(undefined)}>
            <p>{draft}。离开后将清空本地清单。</p>
            <footer>
              <button onClick={() => setLeaving(undefined)}>继续检查</button>
              <button id="jointDiscard" onClick={leaving === 'exit' ? onExit : onLogout}>放弃并离开</button>
            </footer>
          </Dialog>
        )}
        {confirm && current && preview && (
          <Dialog id="jointConfirmDialog" title={review ? '通过申请 #' + review.id + ' 并保存课表？' : '确认统一保存？'} onClose={() => setConfirm(false)}>
            <p>将统一保存「{campus.name}」{participants(preview).length} 个学院的课表，共调整 {
              entries(preview, current).filter(entry => entry.previous).length
            } 个教学任务。若任一学院版本已变化，本次保存将取消。</p>
            {weekly && <p>{draft}。{weekly.leave?.cancel ? '销假会解除禁排，已调整的课次会保留。' :
              '请核对变更周次、授课教师和教室，代课资格须由教务人员确认。'}</p>}
            {!!changes.length && <p>同步更新选课名册，{draft}。</p>}
            {participants(preview).length >= 2 && <p>保存后将开启全校冲突保护，单独修改或恢复学院课表时也需通过全校复核。</p>}
            {review && <>
              <p>{review.teacher} · {review.summary}</p>
              <label>审批意见（选填，仅发送给申请教师）
                <textarea id="approvalNote" maxLength={300} value={decision} onChange={e => setDecision(e.target.value)} />
              </label>
            </>}
            <footer>
              <button onClick={() => setConfirm(false)}>返回检查</button>
              <button className="primary" id="jointConfirm" onClick={apply}>{review ? '确认通过并保存' : '确认统一保存'}</button>
            </footer>
          </Dialog>
        )}
      </div>
    </div>
  )
}
