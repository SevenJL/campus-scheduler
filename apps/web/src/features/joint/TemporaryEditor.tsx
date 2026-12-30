import { useMemo, useState } from 'react'
import { CalendarClock, CalendarOff, Check, Plus, Trash2, Undo2, UserRound } from 'lucide-react'
import type { JointSchedule, TemporaryAdjustment, TemporaryRequest } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { days, time } from '../../lib/format'
import { currentSlot } from './enrollment'
import type { Entry } from './schedule'
import { substitutes } from './substitutes'
import {
  adjustmentError, adjustmentMap, affectedLessons, leaveError, parseWeeks, slotLabel, slotOf,
  slotText, taskKey, temporaryIndex, weekText, type Leave, type TemporaryIndex,
} from './temporary'
import './temporary.css'

interface Props {
  current: JointSchedule
  draft?: TemporaryRequest
  onSave: (draft: TemporaryRequest | undefined) => void
  onClose: () => void
}

type Target = { entry: Entry; weeks: number[] }
type FormProps = { index: TemporaryIndex; request: TemporaryRequest; stage: (request: TemporaryRequest) => void }

function LeaveForm({ index, request, stage }: FormProps) {
  const [teacher, choose] = useState(request.leave?.teacher ?? '')
  const [cancel, setCancel] = useState(!!request.leave?.cancel)
  const [weeks, setWeeks] = useState(weekText(request.leave?.weeks ?? []))
  const [slots, setSlots] = useState(request.leave?.slots ?? [])
  const parsed = parseWeeks(weeks, index.weeks)
  const leave: Leave = { teacher, weeks: parsed.weeks, slots, cancel }
  const error = parsed.error || (teacher && leave.weeks.length ? leaveError(index, leave) : '')
  const saved = index.teachers.get(teacher) ?? []
  const count = !error && leave.weeks.length ? affectedLessons(index, leave, new Map()).length : 0

  function toggle(group: string[]) {
    setSlots(current => group.every(s => current.includes(s))
      ? current.filter(s => !group.includes(s))
      : index.slots.filter(s => current.includes(s) || group.includes(s)))
  }

  return (
    <div className="temp-form">
      <div className="temp-fields">
        <label>教师
          <select id="temporaryTeacher" value={teacher} onChange={e => choose(e.target.value)}>
            <option value="">选择全校教师</option>
            {[...index.teachers].map(([name, list]) => <option key={name} value={name}>{name}{!!list.length && ' · 有请假记录'}</option>)}
          </select>
        </label>
        <label>操作
          <select id="temporaryLeaveType" value={cancel ? 'cancel' : 'add'} onChange={e => setCancel(e.target.value === 'cancel')}>
            <option value="add">登记请假</option><option value="cancel">销假</option>
          </select>
        </label>
        <label>教学周 · 共 {index.weeks} 周
          <input id="temporaryLeaveWeeks" placeholder="如 3,5-6" value={weeks} onChange={e => setWeeks(e.target.value)} />
        </label>
      </div>
      {!!saved.length && <div id="temporarySavedLeave">
        <p>已登记假期 · 可点选一条填入销假表单</p>
        {saved.map((item, i) => <button key={i} className="link" onClick={() => {
          setCancel(true)
          setWeeks(weekText(item.weeks))
          setSlots(item.slots)
        }}>第 {weekText(item.weeks)} 周 · {slotText(item.slots)}</button>)}
      </div>}
      <div className="temp-inline">
        <strong>{cancel ? '销假' : '请假'}范围 · {slots.length ? '每周 ' + slots.length + ' 个时段' : '整周'}</strong>
        <p>可点星期选整天，清空时段表示整周。</p>
        <button id="temporaryWholeWeek" className="link" disabled={!slots.length} onClick={() => setSlots([])}>设为整周</button>
      </div>
      <div id="temporarySlots" role="group" aria-label="选择假期时段">
        <span>大节</span>
        {days.map((day, d) => {
          const group = index.slots.filter(s => s.startsWith((d + 1) + '-'))
          return <button key={day} aria-label={day + '全天'} aria-pressed={group.every(s => slots.includes(s))}
            onClick={() => toggle(group)}>{day}</button>
        })}
        {index.periods.map((period, i) => <div key={i}>
          <span>{i + 1}<small>{time(period)}</small></span>
          {days.map((_, d) => {
            const s = (d + 1) + '-' + (i + 1)
            return <button key={s} data-slot={s} title={slotLabel(s) + ' · ' + time(period)}
              aria-label={slotLabel(s)} aria-pressed={slots.includes(s)} onClick={() => toggle([s])}>
              {slots.includes(s) ? <Check /> : '·'}
            </button>
          })}
        </div>)}
      </div>
      <div className="temp-inline">
        {error ? <p id="temporaryError" role="alert">{error}</p> :
          <p aria-live="polite">{cancel ? '销假会开放相应时段，已调整的课程保持原安排。' :
            teacher && leave.weeks.length ? '涉及 ' + count + ' 项教学任务。加入后可逐项指定代课或调课。'
              : '同名教师在全校同时生效。每批可登记一位教师的请假或销假。'}</p>}
        <button id="temporaryStageLeave" disabled={!teacher || !leave.weeks.length || !!error}
          onClick={() => stage({ ...request, leave })}><Plus />{request.leave ? '更新假期' : '加入清单'}</button>
      </div>
    </div>
  )
}

function Candidates({ result, selected, onChoose }: {
  result: ReturnType<typeof substitutes>; selected: string; onChoose: (name: string) => void
}) {
  return (
    <div id="temporaryCandidates">
      <div className="temp-inline">
        <strong>推荐代课教师 · {result.available.length} 人</strong>
        <p>按同名授课经历、时段偏好和课量排序，请教务确认代课资格。</p>
      </div>
      {!result.available.length && <p className="temp-warning">本院暂无能覆盖所选周次的其他教师。可分周选择或改用调课。</p>}
      <div className="temp-choices">
        {result.available.map(c => <button key={c.name} data-teacher={c.name} aria-pressed={selected === c.name}
          onClick={() => onChoose(c.name)}>
          <span><UserRound />{c.name}{selected === c.name && <Check />}</span>
          <small>{c.sameCourse ? '本学期有同名课' : '本院登记教师'} · {c.avoid ? '希望避开此时段' : c.preferred ? '偏好此时段' : '时段可用'}</small>
          <small>代课后当日最多 {c.peak} / {c.daily} 节 · 所选周原有 {c.load} 节</small>
        </button>)}
      </div>
      {!!result.excluded.length && <details id="temporaryExcluded">
        <summary>查看 {result.excluded.length} 位教师未入选的原因</summary>
        {result.excluded.map(c => <p key={c.name}>{c.name} · {c.reason}</p>)}
      </details>}
      <p>已检查全校已知安排、请假、禁排、课量和转场。待自动重排的课以联合试排为准。</p>
    </div>
  )
}

function AdjustmentForm({ index, request, stage, target }: FormProps & { target?: Target }) {
  const [dept, setDept] = useState(target?.entry.department.id ?? index.active[0]?.id ?? 0)
  const [id, setId] = useState(target?.entry.lesson.id ?? '')
  const [weeks, setWeeks] = useState(weekText(target?.weeks ?? []))
  const [mode, setMode] = useState<TemporaryAdjustment['mode']>(target ? 'substitute' : 'auto')
  const [slot, setSlot] = useState('')
  const [room, setRoom] = useState('')
  const [teacher, setTeacher] = useState('')
  const department = index.active.find(d => d.id === dept)
  const key = taskKey(dept, id)
  const entry = index.tasks.get(key)
  const lesson = entry?.lesson
  const parsed = useMemo(() => parseWeeks(weeks, index.weeks), [weeks, index.weeks])
  const scheduled = useMemo(() => adjustmentMap(request.adjustments ?? []), [request])
  const duplicate = parsed.weeks.find(w => scheduled.get(key)?.has(w))
  const remaining = lesson?.weeks.filter(w => !scheduled.get(key)?.has(w)) ?? []
  const previous = entry?.assignment
  const newSlot = slot || (previous ? slotOf(previous) : '')
  const newRoom = room || previous?.room || ''
  const [day, period] = newSlot.split('-').map(Number)
  const row: TemporaryAdjustment = { department_id: dept, lesson_id: id, mode, weeks: parsed.weeks }
  if (mode === 'move') row.placement = { day, period, room: newRoom }
  if (mode === 'substitute') row.substitute = teacher

  const candidates = useMemo(() => {
    if (mode !== 'substitute' || !entry || !parsed.weeks.length || duplicate ||
      parsed.weeks.some(w => !entry.lesson.weeks.includes(w))) return
    return substitutes(index, entry, parsed.weeks, request)
  }, [mode, entry, parsed.weeks, duplicate, index, request])
  const error = parsed.error || (duplicate ? '第 ' + duplicate + ' 周已在清单中，请移除后再填。' :
    !entry || !parsed.weeks.length || (candidates && !teacher) ? '' :
      adjustmentError(index, row, request.leave) ||
      (candidates && !candidates.available.some(c => c.name === teacher) ? '请重新选择代课教师。' : ''))
  const valid = entry && parsed.weeks.length && !error && (mode !== 'substitute' || teacher)
    && (request.adjustments?.length ?? 0) < 1000

  function chooseLesson(next: string) {
    setId(next)
    setWeeks('')
    setTeacher('')
    setSlot('')
    setRoom('')
    setMode(index.tasks.get(taskKey(dept, next))?.lesson.lock ? 'substitute' : 'auto')
  }

  return (
    <div className="temp-form">
      <div className="temp-fields">
        <label>开课学院
          <select id="temporaryDepartment" value={dept} onChange={e => {
            setDept(Number(e.target.value))
            chooseLesson('')
          }}>
            {index.active.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <label className="temp-wide">教学任务
          <select id="temporaryLesson" value={id} onChange={e => chooseLesson(e.target.value)}>
            <option value="">选择任务编号与课程</option>
            {department?.school.lessons.map(l => <option key={l.id} value={l.id}>
              {l.id} · {l.course} · {l.teacher} · 第 {weekText(l.weeks)} 周{l.lock && ' · 已锁定'}
            </option>)}
          </select>
        </label>
      </div>
      {entry && <p className="temp-current">原安排 · {entry.lesson.teacher} · {currentSlot(entry.department, entry.lesson)}
        {' · 第 ' + weekText(entry.lesson.weeks) + ' 周'}{entry.lesson.lock && ' · 时间和教室已锁定'}</p>}
      <div className="temp-fields">
        <label>调整方式
          <select id="temporaryMode" value={mode} onChange={e => {
            setMode(e.target.value as TemporaryAdjustment['mode'])
            setTeacher('')
          }}>
            <option value="auto" disabled={!!lesson?.lock}>同周自动重排</option>
            <option value="move" disabled={!!lesson?.lock}>指定时间与教室</option>
            <option value="substitute">原地代课</option>
          </select>
        </label>
        <label>调整周次
          <input id="temporaryWeeks" value={weeks} placeholder="如 3,5-6" onChange={e => {
            setWeeks(e.target.value)
            setTeacher('')
          }} />
        </label>
        <button className="link" disabled={!remaining.length} onClick={() => {
          setWeeks(weekText(remaining))
          setTeacher('')
        }}>填入全部可选周</button>
      </div>
      {mode === 'move' && department && <div className="temp-fields">
        <label className="temp-wide">新时段
          <select id="temporarySlot" value={newSlot} onChange={e => setSlot(e.target.value)}>
            {!entry && <option value="">先选择任务</option>}
            {index.slots.map(s => <option key={s} value={s} disabled={!!lesson?.allowed.length && !lesson.allowed.includes(s)}>
              {slotLabel(s)} · {time(index.periods[Number(s.split('-')[1]) - 1])}
            </option>)}
          </select>
        </label>
        <label>新教室
          <select id="temporaryRoom" value={newRoom} onChange={e => setRoom(e.target.value)}>
            {!entry && <option value="">先选择任务</option>}
            {department.school.rooms.filter(r => r.kind === lesson?.kind).map(r => (
              <option key={r.name} value={r.name} disabled={r.blocked.includes(newSlot)}>
                {r.name} · {r.capacity} 座{r.blocked.includes(newSlot) && ' · 禁排'}
              </option>
            ))}
          </select>
        </label>
      </div>}
      {candidates && <Candidates result={candidates} selected={teacher} onChoose={setTeacher} />}
      <div className="temp-inline">
        {error ? <p id="temporaryError" role="alert">{error}</p> :
          <p>{(request.adjustments?.length ?? 0) >= 1000 ? '每批最多 1,000 项调整。' :
            mode === 'auto' ? '为选中周次的任务另找同周时段，其他任务保持原位。' :
              mode === 'move' ? '可保留原时段，只更换教室。' :
                teacher ? '已选 ' + teacher + ' 原地代课。' : '请选定任务和周次，再选择代课教师。'}</p>}
        <button id="temporaryStage" disabled={!valid} onClick={() => {
          stage({ ...request, adjustments: [...(request.adjustments ?? []), row] })
          chooseLesson('')
        }}><Plus />加入清单</button>
      </div>
    </div>
  )
}

function instruction(row: TemporaryAdjustment) {
  if (row.placement) return slotLabel(slotOf(row.placement)) + ' · ' + row.placement.room
  return row.substitute ? row.substitute + ' 原地代课' : '同周自动重排'
}

export default function TemporaryEditor({ current, draft, onSave, onClose }: Props) {
  const index = useMemo(() => temporaryIndex(current), [current])
  const [request, setRequest] = useState<TemporaryRequest>(draft ?? {})
  const [history, setHistory] = useState<TemporaryRequest[]>([])
  const [adjust, setAdjust] = useState(!!draft?.adjustments?.length && !draft.leave)
  const [target, setTarget] = useState<Target>()
  const { leave, adjustments = [] } = request
  const affected = useMemo(() => affectedLessons(index, request.leave, adjustmentMap(request.adjustments ?? [])), [index, request])
  const leaveIssue = leave && leaveError(index, leave)
  const issues = adjustments.map(row => adjustmentError(index, row, leave))
  const count = Number(!!leave) + adjustments.length

  function stage(next: TemporaryRequest) {
    setHistory(stack => [...stack.slice(-19), request])
    setRequest(next)
  }
  function undo() {
    setRequest(history.at(-1)!)
    setHistory(stack => stack.slice(0, -1))
  }

  if (!index.consistent) return (
    <Dialog id="temporaryEditor" title="请假与临时调课" onClose={onClose}>
      <p role="alert">参与学院的教学周数或大节起止时间不同，请先统一校历，再安排跨院请假与代课。</p>
      <footer>
        {draft && <button onClick={() => onSave(undefined)}>移除草稿</button>}
        <button onClick={onClose}>返回</button>
      </footer>
    </Dialog>
  )

  return (
    <Dialog id="temporaryEditor" title="请假与临时调课" onClose={onClose}>
      <p>先加入清单，再保留草稿并试排。全校统一保存后生效，仅调整选定的教学周。</p>
      <div className="segmented" role="group" aria-label="临时调整方式">
        <button id="temporaryLeave" aria-pressed={!adjust} onClick={() => setAdjust(false)}><CalendarOff />教师请假</button>
        <button id="temporaryAdjust" aria-pressed={adjust} onClick={() => {
          setTarget(undefined)
          setAdjust(true)
        }}><CalendarClock />调课与代课</button>
      </div>
      {adjust ? <AdjustmentForm index={index} request={request} stage={stage} target={target} /> :
        <LeaveForm index={index} request={request} stage={stage} />}

      {!adjust && leave && !leave.cancel && <div id="temporaryAffected">
        <div className="temp-inline">
          <strong>请假影响 · {affected.length} 项任务</strong>
          <p>未指定处理方式时自动改时。已锁定或整周请假的课程需指定代课。</p>
        </div>
        <div className="temp-scroll">
          {affected.map(({ entry, weeks, remaining }) => <div className="temp-item" key={taskKey(entry.department.id, entry.lesson.id)}>
            <div>
              <b>{entry.lesson.course} · 第 {weekText(weeks)} 周</b>
              <small>{entry.department.name} · {entry.lesson.id} · {slotLabel(slotOf(entry.assignment))}</small>
            </div>
            {remaining.length ? <button data-department={entry.department.id} data-lesson={entry.lesson.id} onClick={() => {
              setTarget({ entry, weeks: remaining })
              setAdjust(true)
            }}>{entry.lesson.lock ? '已锁定 · ' : ''}指定代课</button> : <span>已指定</span>}
          </div>)}
        </div>
      </div>}

      <div className="temp-inline temp-head">
        <h3>待处理清单 · {count}</h3>
        <button id="temporaryUndo" className="link" disabled={!history.length} onClick={undo}><Undo2 />撤销</button>
        <button id="temporaryClear" className="link" disabled={!count} onClick={() => stage({})}><Trash2 />清空</button>
      </div>
      <div id="temporaryList" className="temp-scroll">
        {!count && <p>清单为空，请先加入假期或课程调整。</p>}
        {leave && <div className="temp-item">
          <span>{leave.cancel ? '销假' : '请假'}</span>
          <div>
            <b>{leave.teacher} · 第 {weekText(leave.weeks)} 周</b>
            <small>{slotText(leave.slots)}</small>
            {leaveIssue && <small className="temp-warning">{leaveIssue}</small>}
          </div>
          <button className="link temp-remove" aria-label="移除假期" onClick={() => stage({ adjustments })}><Trash2 /></button>
        </div>}
        {adjustments.map((row, i) => {
          const key = taskKey(row.department_id, row.lesson_id)
          const entry = index.tasks.get(key)
          return (
            <div className="temp-item" key={key + '/' + row.weeks[0]}>
              <span>{row.mode === 'substitute' ? '代课' : '调课'}</span>
              <div>
                <b>{entry?.lesson.course ?? row.lesson_id} · 第 {weekText(row.weeks)} 周 · {instruction(row)}</b>
                <small>{entry?.department.name} · {row.lesson_id} · 原教师 {entry?.lesson.teacher}</small>
                {issues[i] && <small className="temp-warning">{issues[i]}</small>}
              </div>
              <button className="link temp-remove" aria-label={'移除 ' + row.lesson_id + ' 第 ' + weekText(row.weeks) + ' 周调整'}
                onClick={() => stage({ leave, adjustments: adjustments.filter((_, j) => j !== i) })}><Trash2 /></button>
            </div>
          )
        })}
      </div>
      <footer>
        <button onClick={onClose}>取消</button>
        <button id="temporarySave" className="primary" disabled={!!leaveIssue || issues.some(Boolean) || request === draft || (!count && !draft)}
          onClick={() => onSave(count ? request : undefined)}>{count ? '保留草稿' : '移除草稿'}</button>
      </footer>
    </Dialog>
  )
}
