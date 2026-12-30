import { useEffect, useState } from 'react'
import { CalendarDays, Check, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { TermCalendar } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { message, type Campus, type Session } from '../../services/server'
import './calendar.css'

type Props = { session: Session; campus: Campus; onClose: () => void }
type Holiday = TermCalendar['holidays'][number]
type Move = TermCalendar['makeups'][number]

const days = ['一', '二', '三', '四', '五', '六', '日']
const dayMs = 86_400_000
const dateTime = (date: string) => Date.parse(date + 'T00:00:00Z')
const at = (first: string, offset: number) => new Date(dateTime(first) + offset * dayMs).toISOString().slice(0, 10)
const empty = (): TermCalendar => ({ name: '', start_date: '', weeks: 16, version: 0, holidays: [], makeups: [], conflicts: [] })
const inside = (date: string, h: Holiday) => date >= h.start_date && date <= h.end_date
const valid = (cal: TermCalendar) => cal.weeks > 0 && cal.weeks <= 32 && Number.isInteger(cal.weeks) &&
  cal.start_date.length === 10 && new Date(dateTime(cal.start_date)).getUTCDay() === 1
function dateLabel(date: string) {
  if (!date) return '待安排'
  return date + ' · 周' + days[(new Date(dateTime(date)).getUTCDay() + 6) % 7]
}

function WeekTable({ cal }: { cal: TermCalendar }) {
  const holiday = (date: string) => cal.holidays.find(h => inside(date, h))?.name
  const source = new Map(cal.makeups.map(m => [m.date, m.target]))
  const target = new Map(cal.makeups.map(m => [m.target, m.date]))
  return <div className="term-weeks">
    <table aria-label="学期教学日历">
      <thead><tr><th>周次</th>{days.map(d => <th key={d}>周{d}</th>)}</tr></thead>
      <tbody>{Array.from({ length: cal.weeks }, (_, w) => <tr key={w}>
        <th scope="row">{w + 1}</th>
        {days.map((d, i) => {
          const date = at(cal.start_date, w * 7 + i)
          const name = holiday(date)
          const from = target.get(date)
          const to = source.get(date)
          return <td key={d} className={name ? 'term-off' : from ? 'term-extra' : i > 4 ? 'term-weekend' : ''}>
            <time dateTime={date}>{date.slice(5)}</time>
            {name && <small>{name}</small>}
            {to && <small>移至 {to.slice(5)}</small>}
            {from && <small>补 {from.slice(5)}</small>}
          </td>
        })}
      </tr>)}</tbody>
    </table>
  </div>
}

function MakeupList({ cal, editable, onChange }: { cal: TermCalendar; editable: boolean; onChange: (row: Move) => void }) {
  const available = Array.from({ length: cal.weeks * 2 }, (_, i) => at(cal.start_date, Math.floor(i / 2) * 7 + 5 + i % 2))
    .filter(date => !cal.holidays.some(h => inside(date, h)))
  return <div id="calendarMakeups">
    {cal.makeups.map(m => <div key={m.date} data-date={m.date} className="term-move">
      <div><strong>{dateLabel(m.date)}</strong>
        <small>{cal.holidays.find(h => inside(m.date, h))?.name}</small></div>
      <span>{m.manual ? '指定' : '自动'}</span>
      {editable ? <select value={m.manual ? m.target : ''} aria-label={m.date + ' 的补课日'}
        onChange={e => onChange({ date: m.date, target: e.target.value, manual: !!e.target.value })}>
        <option value="">{!m.manual && m.target ? dateLabel(m.target) : '自动匹配'}</option>
        {m.manual && !available.includes(m.target) && <option value={m.target}>{m.target} · 不可用</option>}
        {available.map(date => <option key={date} value={date}>
          指定 {dateLabel(date)}
        </option>)}
      </select> : <strong>{dateLabel(m.target)}</strong>}
    </div>)}
  </div>
}

export default function CalendarDialog({ session, campus, onClose }: Props) {
  const writable = session.user.role === 'admin' || session.user.role === 'editor'
  const [cal, setCal] = useState<TermCalendar>()
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saved, setSaved] = useState(false)
  const [discard, setDiscard] = useState<'reload' | 'close'>()

  useEffect(() => {
    let active = true
    session.calendar(campus.id).then(data => { if (active) setCal(data ?? empty()) })
      .catch(e => { if (active) setError(message(e)) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [session, campus.id, revision])

  function exit(action: 'reload' | 'close', force = false) {
    if (busy && cal) return
    if (dirty && !force) { setDiscard(action); return }
    if (action === 'close') { onClose(); return }
    setDiscard(undefined)
    setBusy(true)
    setCal(undefined)
    setError('')
    setSaved(false)
    setDirty(false)
    setPreview(false)
    setRevision(n => n + 1)
  }

  function update(patch: Partial<TermCalendar>) {
    if (!cal) return
    const next = { ...cal, ...patch, conflicts: [] }
    if (patch.start_date !== undefined || patch.weeks !== undefined || patch.holidays) {
      next.makeups = next.makeups.filter(m => m.manual && next.holidays.some(h => inside(m.date, h)))
    }
    setCal(next)
    setError('')
    setSaved(false)
    setDirty(true)
    setPreview(false)
  }

  function changeHoliday(index: number, patch: Partial<Holiday>) {
    update({ holidays: cal!.holidays.map((h, i) => i === index ? { ...h, ...patch } : h) })
  }

  async function run(save: boolean) {
    if (!cal || busy || !writable) return
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      const result = await (save ? session.saveCalendar : session.previewCalendar)(campus.id, cal)
      setCal(result)
      setPreview(!save)
      setSaved(save)
      if (save) setDirty(false)
    } catch (e) {
      setError(message(e))
      setPreview(false)
    } finally { setBusy(false) }
  }

  const published = cal && cal.version > 0 && !dirty && !preview
  const ready = cal && valid(cal)
  const end = ready ? at(cal.start_date, cal.weeks * 7 - 1) : ''
  return <Dialog id="calendarDialog" title="学期校历" onClose={() => exit('close')}
    toolbar={<button className="link" disabled={busy} onClick={() => exit('reload')}><RefreshCw />重新读取</button>}>
    <div className="term-meta">
      <strong>{campus.name}</strong>
      <span>{preview ? '试算预览' : dirty ? '本地草稿' : published ? '已发布 · 版本 ' + cal.version : '未发布'}</span>
    </div>
    {busy && !cal && <p role="status">正在读取校历…</p>}
    {cal && !writable && !cal.version && <p>本校暂未发布学期校历。</p>}
    {cal && (writable || cal.version > 0) && <>
      <fieldset disabled={busy || !!discard}>
        {writable ? <>
          <div className="term-fields">
            <label>学期名称<input id="calendarName" value={cal.name} maxLength={80} placeholder="例如 2027 年春季学期"
              onChange={e => update({ name: e.target.value })} /></label>
            <label>首周周一<input id="calendarStart" type="date" value={cal.start_date}
              onChange={e => update({ start_date: e.target.value })} /></label>
            <label>教学周数<input id="calendarWeeks" type="number" min={1} max={32} value={cal.weeks || ''}
              onChange={e => update({ weeks: Number(e.target.value) })} /></label>
          </div>
          <div className="term-caption">
            <h3>节假日</h3>
            <button id="calendarAddHoliday" className="link" onClick={() => update({ holidays: [...cal.holidays,
              { name: '', start_date: '', end_date: '' }] })}><Plus />添加假期</button>
          </div>
          {cal.holidays.map((h, i) => <div className="term-holiday" key={i}>
            <label>假期名称<input className="holiday-name" value={h.name} maxLength={80} placeholder="例如 校庆日"
              onChange={e => changeHoliday(i, { name: e.target.value })} /></label>
            <label>开始日期<input type="date" className="holiday-start" value={h.start_date} min={cal.start_date} max={end}
              onChange={e => changeHoliday(i, { start_date: e.target.value, end_date: !h.end_date || h.end_date === h.start_date
                ? e.target.value : h.end_date })} /></label>
            <label>结束日期<input type="date" className="holiday-end" value={h.end_date} min={h.start_date || cal.start_date} max={end}
              onChange={e => changeHoliday(i, { end_date: e.target.value })} /></label>
            <button aria-label={'删除假期 ' + (i + 1)} onClick={() => update({ holidays: cal.holidays.filter((_, j) => j !== i) })}>
              <Trash2 />
            </button>
          </div>)}
          <p>假期首尾两天都停课。系统将假期内的周一至周五整天移至本学期空闲周末，优先同周，再尽量就近。可在预览后手动指定补课日。</p>
        </> : <h3>{cal.name}</h3>}
        {ready && <>
          <div className="term-summary">
            <CalendarDays /><strong>{cal.start_date} 至 {end}</strong>
            <span>{cal.weeks} 周 · {cal.holidays.length} 段假期</span>
            {(preview || published) && <span>补课 {cal.makeups.length} 天</span>}
          </div>
          {!!cal.conflicts.length && <div id="calendarConflicts" role="alert">
            {cal.conflicts.map((line, i) => <div key={i}>{line}</div>)}
          </div>}
          {!!cal.makeups.length && <>
            <div className="term-caption"><h3>补课安排</h3><small>沿用原教学日的课程、时段和教室</small></div>
            <MakeupList cal={cal} editable={writable} onChange={row => update({ makeups: cal.makeups.map(m => m.date === row.date
              ? row : m.manual ? m : { ...m, target: '' }) })} />
          </>}
          {(preview || published) && <WeekTable cal={cal} />}
        </>}
      </fieldset>
      {saved && <p role="status" id="calendarSaved">校历已发布。上课日期有变动的师生将收到站内信。</p>}
    </>}
    {error && <p role="alert" id="calendarError">{error}</p>}
    {discard ? <footer><strong>放弃未发布的校历修改？</strong>
      <button onClick={() => setDiscard(undefined)}>继续编辑</button>
      <button onClick={() => exit(discard, true)}>放弃修改</button></footer>
      : writable && cal && <footer>
        <small>{preview ? '发布后立即生效，原有全校试排预览将失效。' : '先预览再发布。'}</small>
        <button id="calendarPreview" disabled={busy} className={preview ? '' : 'primary'} onClick={() => run(false)}>
          {busy ? '正在处理…' : '预览补课'}
        </button>
        <button id="calendarSave" className={preview && !cal.conflicts.length ? 'primary' : ''}
          disabled={busy || !preview || !!cal.conflicts.length} onClick={() => run(true)}><Check />发布校历</button>
      </footer>}
  </Dialog>
}
