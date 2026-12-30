import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Check, Download, RefreshCw } from 'lucide-react'
import { Dialog } from '../../components/Dialog'
import { days, time } from '../../lib/format'
import { message, type Campus, type Session } from '../../services/server'
import {
  amount, breakdown, exportMeetings, exportSettlements, exportSummary, hours, keyOf,
  minutes, money, stamp, status, weekday,
} from './report'
import type { Settlement, TeachingMeeting, WorkloadReport } from './types'
import './workload.css'

type Tab = 'summary' | 'covers' | 'history'
type Props = { session: Session; campus?: Campus; onClose: () => void }
const labels: [Tab, string, string][] = [
  ['summary', '工作量统计', 'workloadStats'],
  ['covers', '代课对账', 'workloadCovers'],
  ['history', '结算记录', 'workloadHistory'],
]

function Rows<T>({ headings, items, render }: {
  headings: string[]
  items: T[]
  render: (item: T) => ReactNode
}) {
  const [count, setCount] = useState(40)
  if (!items.length) return <p className="workload-empty">当前范围没有记录。</p>
  return <>
    <div className="workload-table">
      <table>
        <thead><tr>{headings.map(h => <th scope="col" key={h}>{h}</th>)}</tr></thead>
        <tbody>{items.slice(0, count).map(render)}</tbody>
      </table>
    </div>
    {items.length > count && <button className="link" onClick={() => setCount(n => n + 40)}>
      显示更多 · 已显示 {count} / {items.length} 条
    </button>}
  </>
}

function Course({ item: m }: { item: TeachingMeeting }) {
  return <>
    <td><strong>{m.course}</strong><small>{m.department} · {m.lesson_id}</small></td>
    <td>{m.date ? m.date + ' ' + weekday(m.date) : days[m.day - 1]} · 第 {m.period} 大节
      <small>第 {m.week} 周{days[m.day - 1]}课表 · {time(m)} · {m.room}</small>
    </td>
    <td>{m.teacher}{m.cover_id && <small>代 {m.original}</small>}</td>
  </>
}

const order = (a: TeachingMeeting, b: TeachingMeeting) =>
  a.week - b.week || a.day - b.day || a.start - b.start || a.department_id - b.department_id

export default function WorkloadDialog({ session, campus, onClose }: Props) {
  const user = session.user
  const personal = user.role === 'teacher'
  const writable = !!campus && ['admin', 'editor'].includes(user.role)
  const [report, setReport] = useState<WorkloadReport>()
  const [tab, setTab] = useState<Tab>('summary')
  const [department, setDepartment] = useState(0)
  const [teacher, setTeacher] = useState(personal ? user.binding ?? '' : '')
  const [from, setFrom] = useState(1)
  const [to, setTo] = useState(0)
  const [unitValue, setUnitValue] = useState('45')
  const [price, setPrice] = useState('0')
  const [selected, setSelected] = useState<number[]>([])
  const [confirm, setConfirm] = useState<Settlement | 'settle'>()
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [busy, setBusy] = useState(true)

  const refresh = useCallback(async (result = '') => {
    setBusy(true)
    setError('')
    setSuccess(result)
    setSelected([])
    try {
      const data = await session.workload(campus?.id)
      setReport(data)
      setFrom(n => Math.min(n, data.weeks || 1))
      setTo(n => Math.min(n, data.weeks))
    } catch (e) {
      setError(message(e))
      setReport(undefined)
    } finally {
      setBusy(false)
    }
  }, [session, campus?.id])

  useEffect(() => { void refresh() }, [refresh])

  const unit = Number(unitValue)
  const validUnit = Number.isInteger(unit) && unit >= 1 && unit <= 180
  const rate = Math.round(Number(price) * 100)
  const validPrice = /^\d+(\.\d{1,2})?$/.test(price) && rate <= 10_000_000
  const calc = validPrice && validUnit
  const unitHours = (n: number) => validUnit ? hours(n, unit) : '—'

  const all = report?.lessons ?? []
  const history = report?.settlements ?? []
  const departments = new Map<number, string>()
  const teachers = new Set<string>()
  for (const m of all.concat(history.map(r => r.meeting))) {
    departments.set(m.department_id, m.department)
    teachers.add(m.teacher)
    teachers.add(m.original)
  }
  const inScope = (m: TeachingMeeting) => (!department || m.department_id === department)
    && m.week >= from && (!to || m.week <= to)
  const meetings = all.filter(m => inScope(m) && (!teacher || m.teacher === teacher || m.original === teacher)).sort(order)
  const summary = breakdown(meetings, teacher)
  const covers = meetings.filter(m => !!m.cover_id && (!teacher || m.teacher === teacher))
  const records = history.filter(r => inScope(r.meeting) && (!teacher || r.meeting.teacher === teacher))
  const active = new Map(history.filter(r => !r.reversed_at).map(r => [keyOf(r.meeting), r]))
  const pending = covers.filter(m => !active.has(keyOf(m)))
  const chosen = new Set(selected)
  const selection = pending.filter(m => chosen.has(m.cover_id!))
  const total = selection.reduce((n, m) => n + minutes(m), 0)
  const payable = calc ? selection.reduce((n, m) => n + amount(m, unit, rate), 0) : 0
  const paid = records.filter(r => !r.reversed_at).reduce((n, r) => n + r.amount_cents, 0)
  const mismatches = records.filter(r => r.mismatch).length
  const weeks = Array.from({ length: report?.weeks || 1 }, (_, i) => i + 1)
  const reset = () => { setError(''); setSuccess(''); setSelected([]) }

  async function commit() {
    if (!campus || !report || !confirm || busy) return
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      if (confirm === 'settle') {
        await session.settleWorkload(campus.id, {
          revision: report.revision, cover_ids: selection.map(m => m.cover_id!), minutes_per_hour: unit, rate_cents: rate,
        })
      } else {
        await session.reverseWorkload(campus.id, {
          revision: report.revision, settlement_id: confirm.id, reason: reason.trim(),
        })
      }
      await refresh(confirm === 'settle' ? '已结算 ' + selection.length + ' 次代课，合计 ' + money(payable) + ' 元。'
        : '结算记录 #' + confirm.id + ' 已冲销，已保留操作记录。')
    } catch (e) {
      setError(message(e) + ' 请刷新后核对结算记录。')
      setBusy(false)
    } finally {
      setConfirm(undefined)
    }
  }

  function download() {
    if (tab === 'summary') exportSummary(summary, unit)
    else if (tab === 'history') exportSettlements(records)
    else exportMeetings(covers, unit)
  }

  const heads = ['课程与学院', '上课安排', '实排教师', '分钟', '课时']
  return <>
    <Dialog id="workloadDialog" title={personal ? '我的工作量' : '教师工作量与代课结算'} onClose={onClose}
      toolbar={<button className="link" disabled={busy} onClick={() => refresh()}><RefreshCw />刷新</button>}>
      <div className="workload-tabs">
        <div className="segmented" role="group" aria-label="工作量视图">
          {labels.map(([value, label, id]) => <button key={value} id={id} aria-pressed={tab === value}
            onClick={() => { reset(); setTab(value) }}>{label}</button>)}
        </div>
        <span>{[campus?.name, report?.term].filter(Boolean).join(' · ')}</span>
        {report && <button id="workloadExport" disabled={busy || (!validUnit && tab !== 'history')} onClick={download}>
          <Download />导出{tab === 'summary' ? '汇总' : '明细'} CSV
        </button>}
      </div>
      {error && <p role="alert" id="workloadError">{error}</p>}
      {success && <p role="status" id="workloadSuccess"><Check /> {success}</p>}
      {busy && <p>正在核对课表和结算记录…</p>}
      {report && <>
        <div className="workload-filters">
          <label>学院
            <select id="workloadDepartment" value={department} onChange={e => { reset(); setDepartment(+e.target.value) }}>
              <option value={0}>全部可见学院</option>
              {[...departments].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          {!personal && <label>{tab === 'summary' ? '教师' : '代课教师'}
            <select id="workloadTeacher" value={teacher} onChange={e => { reset(); setTeacher(e.target.value) }}>
              <option value="">全部教师</option>
              {[...teachers].sort((a,b) => a.localeCompare(b, 'zh-CN')).map(name => <option key={name}>{name}</option>)}
            </select>
          </label>}
          <label>起始教学周
            <select id="workloadFrom" value={from} onChange={e => {
              reset()
              setFrom(+e.target.value)
              if (+e.target.value > to) setTo(0)
            }}>
              {weeks.map(n => <option value={n} key={n}>第 {n} 周</option>)}
            </select>
          </label>
          <label>结束教学周
            <select id="workloadTo" value={to} onChange={e => { reset(); setTo(+e.target.value) }}>
              <option value={0}>至期末</option>
              {weeks.filter(n => n >= from).map(n => <option value={n} key={n}>第 {n} 周</option>)}
            </select>
          </label>
          {tab !== 'history' && <label>每课时分钟数
            <input id="workloadMinutes" type="number" min="1" max="180" step="1" value={unitValue}
              onChange={e => setUnitValue(e.target.value)} />
          </label>}
        </div>
        {!validUnit && tab !== 'history' && <p role="alert">每课时分钟数请输入 1 至 180 的整数。</p>}
        {!!mismatches && <p className="workload-warning">{mismatches} 条有效结算与当前课表不符。请在「结算记录」核对原安排，
          {writable ? '如需更正，请冲销后重新结算。' : '如需更正，请联系教务。'}</p>}

        {tab === 'summary' && <>
          <p>按已保存课表统计，每次授课按大节起止时间计算。实排课时 = 原授 − 代出 + 代入。补课按教学周计一次。课时保留两位小数。</p>
          <div id="workloadSummary">
            <Rows headings={['教师', '原授课时', '代出课时', '代入课时', '实排课时', '实排分钟']} items={summary}
              render={r => <tr key={r.name}>
                <td>{r.name}</td><td>{unitHours(r.assigned)}</td><td>{unitHours(r.outgoing)}</td>
                <td>{unitHours(r.incoming)}</td><td><strong>{unitHours(r.taught)}</strong></td><td>{r.taught}</td>
              </tr>} />
          </div>
          <div className="workload-tools">
            <strong>授课明细 · {meetings.length} 次</strong>
            <button className="link" disabled={!validUnit} onClick={() => exportMeetings(meetings, unit)}>
              <Download />导出授课明细
            </button>
          </div>
          <Rows headings={heads} items={meetings} render={m => <tr key={keyOf(m)}>
            <Course item={m} /><td>{minutes(m)}</td><td>{unitHours(minutes(m))}</td>
          </tr>} />
        </>}

        {tab === 'covers' && <>
          <p>仅显示本版本通过「指定代课」登记的代入课次。当前 {covers.length} 次，待结算 {pending.length} 次。{writable && '请核实授课情况后再记账。每次按实际分钟折算课时，乘单价后四舍五入到分。'}</p>
          {writable && <div className="workload-settle">
            <label>单价（元 / 课时）
              <input id="workloadRate" type="number" min={0} max={100000} step="0.01" value={price}
                onChange={e => setPrice(e.target.value)} />
            </label>
            <span>已选 {selection.length} 次 · {unitHours(total)} 课时 · <strong>{calc ? money(payable) : '—'} 元</strong></span>
            <button className="primary" id="workloadSettle" disabled={busy || !selection.length || !calc}
              onClick={() => setConfirm('settle')}>核对并结算</button>
          </div>}
          {writable && !validPrice && <p role="alert">单价请输入 0 到 100,000 元，最多两位小数。</p>}
          {writable && !!pending.length && <button className="link" onClick={() => setSelected(
            selection.length ? [] : pending.slice(0, 1000).map(m => m.cover_id!))}>
            {selection.length ? '清空选择' : pending.length > 1000 ? '选择前 1,000 次' : '全选待结算'}
          </button>}
          <Rows headings={writable ? ['选择', ...heads, '状态'] : [...heads, '状态']} items={covers} render={m => {
            const entry = active.get(keyOf(m))
            const id = m.cover_id!
            return <tr key={keyOf(m)}>
              {writable && <td><input className="workload-select" type="checkbox"
                aria-label={m.teacher + ' 第' + m.week + '周 ' + m.course}
                disabled={!!entry || (selection.length >= 1000 && !chosen.has(id))}
                checked={chosen.has(id)}
                onChange={e => setSelected(e.target.checked ? [...selected, id] : selected.filter(n => n !== id))} /></td>}
              <Course item={m} /><td>{minutes(m)}</td><td>{unitHours(minutes(m))}</td>
              <td>{entry ? status(entry) : '待结算'}</td>
            </tr>
          }} />
        </>}

        {tab === 'history' && <>
          <p>按结算当时的课表、单价和每课时分钟数列出。当前范围的有效金额合计 <strong>{money(paid)} 元</strong>，含需核对记录，已排除冲销记录。</p>
          <Rows headings={['记录', ...heads.slice(0, 3), '课时与单价', '金额（元）', '状态']} items={records} render={r =>
            <tr key={r.id}>
              <td>#{r.id}<small>{r.term}</small><small>{r.settled_by} {stamp(r.settled_at)}</small></td>
              <Course item={r.meeting} />
              <td>{hours(minutes(r.meeting), r.minutes_per_hour)} 课时
                <small>{r.minutes_per_hour} 分钟 / 课时</small><small>{money(r.rate_cents)} 元 / 课时</small></td>
              <td>{money(r.amount_cents)}</td>
              <td>{status(r)}
                {r.reversed_at ? <small>{r.reversed_by} {stamp(r.reversed_at)} {r.reason}</small> :
                  writable && <button className="link workload-reverse" disabled={busy}
                    onClick={() => { setReason(''); setConfirm(r) }}>冲销</button>}</td>
            </tr>} />
        </>}
      </>}
    </Dialog>
    {confirm && <Dialog id="workloadConfirmation" title={confirm === 'settle' ? '确认代课结算' : '冲销结算记录 #' + confirm.id}
      onClose={() => { if (!busy) setConfirm(undefined) }}>
      {confirm === 'settle' ? <>
        <p>已选择 {selection.length} 次代课，共 {total} 分钟。每课时 {unit} 分钟，单价 {money(rate)} 元，合计 <strong>{money(payable)} 元</strong>。</p>
        <div className="workload-confirm-list">{selection.map(m =>
          <p key={keyOf(m)}>{m.teacher} · {m.department} · 第 {m.week} 周 · {m.course} · {minutes(m)} 分钟 · {money(amount(m, unit, rate))} 元</p>
        )}</div>
        <p>{!rate && '本次仅结算课时，金额为零。'}确认前请核对实际授课情况。本操作只生成结算记录，不会发起付款。</p>
      </> : <>
        <p>{confirm.meeting.teacher} · 第 {confirm.meeting.week} 周 · {confirm.meeting.course} · {money(confirm.amount_cents)} 元。冲销后保留原记录，符合条件的代课可重新结算。</p>
        <label>冲销原因
          <textarea id="workloadReason" maxLength={300} value={reason} disabled={busy} onChange={e => setReason(e.target.value)} />
        </label>
      </>}
      <footer>
        <button disabled={busy} onClick={() => setConfirm(undefined)}>返回核对</button>
        <button id={confirm === 'settle' ? 'workloadConfirm' : 'workloadReverseConfirm'} className="primary"
          disabled={busy || (confirm !== 'settle' && !reason.trim())} onClick={commit}>
          {busy ? '正在保存…' : confirm === 'settle' ? '确认结算' : '确认冲销'}
        </button>
      </footer>
    </Dialog>}
  </>
}
