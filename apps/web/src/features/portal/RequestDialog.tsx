import { useState, type FormEvent } from 'react'
import type { PersonalLesson, PersonalSchedule, TemporaryRequest } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { days, time } from '../../lib/format'
import { makeupNotes, weekColumns } from '../../lib/termDates'
import { message } from '../../services/server'
import { covers, parseWeeks, slotLabel, slotOf, slotText, taskKey, weekText } from '../joint/temporary'

type Kind = 'leave' | 'cancel' | 'auto' | 'move'
type Props = {
  schedule: PersonalSchedule
  teacher: string
  week: number
  onSubmit: (request: TemporaryRequest, note: string) => Promise<void>
  onClose: () => void
}

const keyOf = (lesson: PersonalLesson) => taskKey(lesson.department_id, lesson.lesson_id)

export function RequestDialog({ schedule, teacher, week, onSubmit, onClose }: Props) {
  const { periods, lessons, leave } = schedule
  const incoming = weekColumns(schedule.calendar, week).filter(c => c.from && c.source?.week !== week)
  const initial = lessons.find(l => !l.locked && l.weeks.includes(week)) ?? lessons.find(l => !l.locked)
  const [kind, setKind] = useState<Kind>('leave')
  const [weekInput, setWeekInput] = useState(String(week))
  const [slots, setSlots] = useState<string[]>([])
  const [task, setTask] = useState(initial ? keyOf(initial) : '')
  const [target, setTarget] = useState('')
  const [room, setRoom] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const allSlots = days.flatMap((_, d) => periods.map((_, p) => (d + 1) + '-' + (p + 1)))
  const { weeks, error: weekError } = parseWeeks(weekInput, schedule.weeks)
  const isLeave = kind === 'leave' || kind === 'cancel'
  const affected = lessons.filter(l => l.weeks.some(w => covers({ weeks, slots }, w, slotOf(l))))
  const lesson = lessons.find(l => keyOf(l) === task)
  const allowed = lesson?.allowed?.length ? lesson.allowed : allSlots
  const rooms = lesson?.rooms?.length ? lesson.rooms : lesson ? [lesson.room] : []
  const selectedRoom = room || lesson?.room || ''

  function toggle(slot: string) {
    setSlots(prev => prev.includes(slot) ? prev.filter(s => s !== slot) : [...prev, slot])
  }

  function buildRequest(): TemporaryRequest {
    if (weekError || !weeks.length) throw new Error(weekError || '请填写申请周次。')
    if (kind === 'leave' || kind === 'cancel') {
      const cancel = kind === 'cancel'
      const chosen = slots.length ? slots : allSlots
      if (!weeks.some(w => chosen.some(s => leave.some(item => covers(item, w, s)) === cancel)))
        throw new Error(cancel ? '所选时段没有可销的假期。' : '所选时段已经登记请假。')
      return { leave: { teacher, weeks, slots, cancel } }
    }
    if (!lesson || lesson.locked) throw new Error('请选择未锁定的授课任务。')
    if (!weeks.every(w => lesson.weeks.includes(w)))
      throw new Error('请在本课的授课周内申请调课，可选周次为 ' + weekText(lesson.weeks) + '。')
    const adjustment = { department_id: lesson.department_id, lesson_id: lesson.lesson_id, weeks }
    if (kind === 'auto') return { adjustments: [{ ...adjustment, mode: kind }] }
    if (!allowed.includes(target) || !rooms.includes(selectedRoom)) throw new Error('请选择新时段和教室。')
    if (target === slotOf(lesson) && selectedRoom === lesson.room) throw new Error('请更换时间或教室。')
    if (weeks.some(w => leave.some(item => covers(item, w, target)))) throw new Error('您在目标时段请假，请更换时段。')
    const [day, period] = target.split('-').map(Number)
    return { adjustments: [{ ...adjustment, mode: kind, placement: { day, period, room: selectedRoom } }] }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (sending) return
    setSending(true)
    try {
      await onSubmit(buildRequest(), note.trim())
    } catch (e) {
      setError(message(e))
      setSending(false)
    }
  }

  return <Dialog id="requestDialog" title="发起申请" onClose={() => { if (!sending) onClose() }}>
    <form onSubmit={submit} onChange={() => setError('')}>
      <fieldset disabled={sending}>
        <div className="request-fields">
          <label>申请类型
            <select id="requestType" value={kind} onChange={e => setKind(e.target.value as Kind)}>
              <option value="leave">请假</option><option value="cancel">销假</option>
              <option value="auto">临时调课 · 自动安排</option><option value="move">临时调课 · 指定时段和教室</option>
            </select>
          </label>
          <label>教学周 · 共 {schedule.weeks} 周
            <input id="requestWeeks" value={weekInput} placeholder="如 3,5-6" onChange={e => setWeekInput(e.target.value)} />
          </label>
        </div>
        {schedule.calendar && <aside className="request-dates">
          按原教学周和星期申请，假日课程的调整会同步到补课日。
          {incoming.map(c => c.source && <div key={c.date}>
            {c.date} 补第 {c.source.week} 周{days[c.source.day - 1]}的课。
            <button type="button" className="link" onClick={() => {
              setWeekInput(String(c.source!.week))
              setError('')
            }}>改选第 {c.source.week} 周</button>
          </div>)}
          {makeupNotes(schedule.calendar, weeks).map(note => <div key={note}>{note}</div>)}
        </aside>}
        {isLeave ? <>
          {kind === 'cancel' && <div>
            <p>{leave.length ? '点选已登记的假期，可自动填入周次和时段。' : '当前没有已登记的假期。'}</p>
            {leave.map((item, i) => <button type="button" key={i} className="link" onClick={() => {
              setWeekInput(weekText(item.weeks))
              setSlots(item.slots)
              setError('')
            }}>第 {weekText(item.weeks)} 周 · {slotText(item.slots)}</button>)}
          </div>}
          <div className="heading">
            <strong>申请时段 · {slots.length ? '已选 ' + slots.length + ' 个' : '整周'}</strong>
            <button type="button" className="link" disabled={!slots.length} onClick={() => { setSlots([]); setError('') }}>恢复整周</button>
          </div>
          <table id="requestSlots" aria-label="请选择时段，留空为整周">
            <thead><tr><th>大节</th>{days.map(day => <th key={day}>{day}</th>)}</tr></thead>
            <tbody>{periods.map((period, p) => <tr key={p}>
              <th>{p + 1}<small>{time(period)}</small></th>
              {days.map((day, d) => {
                const slot = (d + 1) + '-' + (p + 1)
                return <td key={day}><button type="button" data-slot={slot} aria-pressed={slots.includes(slot)}
                  aria-label={slotLabel(slot)} onClick={() => { toggle(slot); setError('') }}>
                  {slots.includes(slot) ? '已选' : '选'}
                </button></td>
              })}
            </tr>)}</tbody>
          </table>
          {kind === 'leave' && !!weeks.length && <p>涉及 {affected.length} 项授课任务{affected.length > 0 &&
            '（' + affected.map(l => l.course).join('、') + '）'}，教务可安排调课或代课。</p>}
          {kind === 'cancel' && <p>销假会解除请假限制，已调整的课表不会自动恢复。</p>}
        </> : <>
          <label>我的授课任务
            <select id="requestLesson" value={task} onChange={e => { setTask(e.target.value); setTarget(''); setRoom('') }}>
              <option value="">选择未锁定的课程</option>
              {lessons.map(l => <option disabled={l.locked} key={keyOf(l)} value={keyOf(l)}>
                {l.department} · {l.course} · {l.lesson_id} · 第 {weekText(l.weeks)} 周{l.locked && ' · 已锁定'}
              </option>)}
            </select>
          </label>
          {lesson && <p>原安排为{slotLabel(slotOf(lesson))} · {lesson.building} {lesson.room}，授课周为 {weekText(lesson.weeks)}。</p>}
          {!initial && <p>暂无可调课程。锁定的课程可通过请假申请由教务安排代课。</p>}
          {kind === 'move' && lesson && <div className="request-fields">
            <label>同周目标时段
              <select id="requestSlot" value={target} onChange={e => setTarget(e.target.value)}>
                <option value="">请选择时段</option>
                {allowed.map(slot => <option key={slot} value={slot}>
                  {slotLabel(slot)} · {time(periods[Number(slot.split('-')[1]) - 1])}
                </option>)}
              </select>
            </label>
            <label>目标教室
              <select id="requestRoom" value={selectedRoom} onChange={e => setRoom(e.target.value)}>
                {rooms.map(r => <option key={r}>{r}</option>)}
              </select>
            </label>
          </div>}
          {kind === 'auto' && <p>系统将在所选各周内寻找其他可行时段，保留其余周次的原安排。</p>}
        </>}
        <label>申请说明 · 选填（{note.length}/300）
          <textarea id="requestNote" rows={3} maxLength={300} placeholder="可填写需教务协调的事项" value={note}
            onChange={e => setNote(e.target.value)} />
        </label>
        <p>申请人 {teacher} · 提交后等待教务审批，审批通过后生效。</p>
        {error && <p role="alert" id="requestError">{error}</p>}
        <footer>
          <button type="button" onClick={onClose}>取消</button>
          <button className="primary" id="requestSubmit" disabled={!isLeave && !lesson}>{sending ? '正在提交…' : '提交申请'}</button>
        </footer>
      </fieldset>
    </form>
  </Dialog>
}
