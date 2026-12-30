import { useCallback, useEffect, useState } from 'react'
import { ClipboardCheck, RefreshCw } from 'lucide-react'
import { Dialog } from '../../components/Dialog'
import { message, type Session, type Department } from '../../services/server'
import type { DepartmentRequest } from '@campus/contracts'

type Choice = { id: number; decision: 'approve' | 'reject' }

function pending(r: DepartmentRequest) {
  return r.status === 'pending' && r.stage.status === 'pending'
}

export default function DepartmentReviews({ session, department }: { session: Session; department: Department }) {
  const [rows, setRows] = useState<DepartmentRequest[]>([])
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState(false)
  const [choice, setChoice] = useState<Choice>()
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      setRows(await session.departmentRequests(department.id))
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }, [session, department.id])

  useEffect(() => { void load() }, [load])

  function start(next?: Choice) {
    setChoice(next)
    setNote('')
    setError('')
    setSuccess('')
  }
  async function submit() {
    if (!choice || busy) return
    setBusy(true)
    setError('')
    try {
      await session.reviewDepartment(department.id, choice.id, choice.decision, note.trim())
      start()
      setSuccess(choice.decision === 'approve' ? '本院已通过初审，所有涉及学院同意后由校教务终审。' : '本院已驳回申请，教师可查看原因。')
      await load()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  const active = rows.filter(pending)
  const shown = history ? rows.filter(r => !pending(r)) : active
  return <>
    <button id="departmentRequests" onClick={() => { start(); setOpen(true); setHistory(false); void load() }} disabled={busy}>
      <ClipboardCheck />学院初审 {active.length || ''}
    </button>
    {open && <Dialog id="departmentQueue" title={department.name + ' · 教师申请'} onClose={() => { if (!busy) setOpen(false) }}>
      <div className="row">
        <div className="segmented" role="group" aria-label="初审状态">
          <button disabled={busy} aria-pressed={!history} onClick={() => { start(); setHistory(false) }}>待初审 {active.length}</button>
          <button disabled={busy} aria-pressed={history} onClick={() => { start(); setHistory(true) }}>处理记录</button>
        </div>
        <button className="link" disabled={busy || !!choice} onClick={() => { start(); void load() }}><RefreshCw />刷新</button>
      </div>
      <p>这里只显示本院涉及的申请。初审通过后仍需校教务终审。驳回将结束整个申请。</p>
      {error && <p role="alert">{error}</p>}
      {success && <p role="status">{success}</p>}
      {busy && <p>正在处理…</p>}
      {!busy && !error && !shown.length && <p>{history ? '暂无处理记录。' : '暂无待初审申请。'}</p>}
      {shown.map(r => <article key={r.id} data-request={r.id}>
        <div className="row"><strong>{r.teacher} · #{r.id}</strong><small>{new Date(r.created_at).toLocaleString('zh-CN')}</small></div>
        <p>{r.summary}</p>
        {r.note && <p>申请说明 · {r.note}</p>}
        {history ? <>
          <small>{{ approved: '本院同意', rejected: '本院驳回', pending: '未处理', cancelled: '已取消', skipped: '已跳过' }[r.stage.status]}
            {r.stage.reviewer && ' · ' + r.stage.reviewer}
            {r.stage.reviewed_at && ' · ' + new Date(r.stage.reviewed_at).toLocaleString('zh-CN')} ·
            {{ approved: ' 终审通过', rejected: ' 申请已驳回', pending: ' 审批中', withdrawn: ' 申请已撤回' }[r.status]}
          </small>
          {r.stage.decision_note && <p>{r.stage.decision_note}</p>}
        </> : choice?.id === r.id ? <>
          <label>{choice.decision === 'approve' ? '初审意见（选填）' : '驳回原因（必填）'} · 申请教师和校教务可见
            <textarea id="departmentNote" value={note} onChange={e => setNote(e.target.value)} disabled={busy} maxLength={300} />
          </label>
          <footer>
            <button disabled={busy} onClick={() => start()}>取消</button>
            <button className="primary" id="departmentConfirm" disabled={busy || (choice.decision === 'reject' && !note.trim())}
              onClick={submit}>{choice.decision === 'approve' ? '确认通过初审' : '确认驳回'}</button>
          </footer>
        </> : <footer>
          <button className="department-reject" disabled={busy || !!choice} onClick={() => start({ id: r.id, decision: 'reject' })}>驳回</button>
          <button className="primary department-approve" disabled={busy || !!choice} onClick={() => start({ id: r.id, decision: 'approve' })}>同意上报</button>
        </footer>}
      </article>)}
    </Dialog>}
  </>
}
