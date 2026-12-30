import { useEffect, useState } from 'react'
import { ClipboardCheck, RefreshCw } from 'lucide-react'
import type { ScheduleRequest } from '@campus/contracts'
import { ReviewProgress, waitingForDepartment } from '../online/ReviewProgress'
import { Dialog } from '../../components/Dialog'
import { message, type Session } from '../../services/server'

const labels = { pending: '待审批', approved: '已通过', rejected: '已驳回', withdrawn: '已撤回' }
const date = (stamp: string) => new Date(stamp).toLocaleString('zh-CN', { hour12: false })

type Props = {
  school: number
  session: Session
  disabled: boolean
  onStart: (request: ScheduleRequest) => void
}

export default function ReviewQueue({ school, session, disabled, onStart }: Props) {
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState(false)
  const [count, setCount] = useState<number>()
  const [requests, setRequests] = useState<ScheduleRequest[]>()
  const [rejecting, setRejecting] = useState<number>()
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) return
    let active = true
    function check() {
      if (document.hidden) return
      session.pendingCount(school).then(n => { if (active) setCount(n) })
        .catch(() => { if (active) setCount(undefined) })
    }
    check()
    const timer = window.setInterval(check, 60_000)
    document.addEventListener('visibilitychange', check)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [open, session, school])

  function reset() {
    setNote('')
    setRejecting(undefined)
    setResult('')
    setError('')
  }

  async function load() {
    reset()
    setBusy(true)
    try {
      const data = await session.schoolRequests(school)
      setRequests(data)
      setCount(data.filter(r => r.status === 'pending').length)
    } catch (e) {
      setRequests(undefined)
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  async function reject(id: number) {
    if (!note.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await session.rejectRequest(school, id, note.trim())
      await load()
      setResult('已驳回申请 #' + id + '，已通知申请人。')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  const shown = requests?.filter(r => (r.status !== 'pending') === history)
  return <>
    <button id="jointRequests" disabled={disabled} title={disabled ? '请先完成或清空当前调整' : '查看教师提交的申请'}
      onClick={() => { setOpen(true); setHistory(false); setRequests(undefined); void load() }}>
      <ClipboardCheck />教师申请{!!count && <span>{count}</span>}
    </button>
    {open && <Dialog id="reviewQueue" title="教师申请" onClose={() => { if (!busy) setOpen(false) }}>
      <div className="review-tools">
        <div className="segmented" role="group" aria-label="审批状态">
          <button aria-pressed={!history} disabled={busy} onClick={() => { reset(); setHistory(false) }}>待审批 {count}</button>
          <button aria-pressed={history} disabled={busy} onClick={() => { reset(); setHistory(true) }}>处理记录</button>
        </div>
        <button className="link" disabled={busy} onClick={load}><RefreshCw />刷新</button>
      </div>
      {!history && <p>各学院会签完成后可安排代课或局部试排。确认通过时，系统会保存课表并通知受影响的师生。</p>}
      {error && <p role="alert">{error}</p>}
      {result && <p role="status">{result}</p>}
      {busy && <p role="status">正在处理…</p>}
      {!busy && !shown?.length && !error && <p>{history ? '暂无处理记录。' : '暂无待审批申请。'}</p>}
      {shown?.map(r => <article key={r.id} data-request={r.id} data-status={r.status}>
        <div className="review-tools">
          <strong>{r.teacher} · #{r.id}</strong><small>{labels[r.status]} · {date(r.created_at)}</small>
        </div>
        <p>{r.summary}</p>
        {r.note && <p className="review-note">{r.note}</p>}
        <ReviewProgress request={r} />
        {history ? <>
          {r.reviewed_at && <small>{r.reviewer ?? r.author} · {date(r.reviewed_at)}</small>}
          {r.decision_note && <p>教务意见 · {r.decision_note}</p>}
        </> : rejecting === r.id ? <>
          <label>驳回原因（申请人可见）
            <textarea id="reviewNote" maxLength={300} value={note} disabled={busy} onChange={e => setNote(e.target.value)} />
          </label>
          <footer>
            <button disabled={busy} onClick={reset}>取消</button>
            <button id="reviewRejectConfirm" disabled={busy || !note.trim()} onClick={() => reject(r.id)}>确认驳回</button>
          </footer>
        </> : <footer>
          <button className="review-reject" disabled={busy || !!rejecting} onClick={() => { reset(); setRejecting(r.id) }}>驳回</button>
          <button className="primary review-start" disabled={busy || !!rejecting || disabled || waitingForDepartment(r)}
            onClick={() => { setOpen(false); onStart(r) }}>{waitingForDepartment(r) ? '等待学院初审' : '核对并试排'}</button>
        </footer>}
      </article>)}
    </Dialog>}
  </>
}
