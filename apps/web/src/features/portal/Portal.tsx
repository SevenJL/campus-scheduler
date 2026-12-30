import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Bell, BookOpen, Check, LogOut, Plus, RefreshCw } from 'lucide-react'
import type { Notice, PersonalSchedule, ScheduleRequest, TemporaryRequest } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { message, type Session } from '../../services/server'
import { PersonalTimetable } from './PersonalTimetable'
import { RequestDialog } from './RequestDialog'
import { ReviewProgress } from '../online/ReviewProgress'
import './portal.css'

const WorkloadDialog = lazy(() => import('../workload/WorkloadDialog'))

const statuses = { pending: '待审批', approved: '已通过', rejected: '已驳回', withdrawn: '已撤回' }
const timestamp = (date: string) => new Date(date).toLocaleString('zh-CN', { hour12: false })

function RequestHistory({ requests, onWithdraw }: {
  requests: ScheduleRequest[]
  onWithdraw: (item: ScheduleRequest) => void
}) {
  const pending = requests.filter(r => r.status === 'pending').length
  return <section className="panel" id="portalRequests">
    <div className="toolbar"><h2>我的申请</h2><span className="portal-caption">{pending} 项待审批</span></div>
    {!requests.length && <p className="portal-empty">暂无申请。提交请假、销假或临时调课申请后，可在这里查看审批进度。</p>}
    {requests.map(r => <article key={r.id} className="portal-request" data-status={r.status} data-id={r.id}>
      <div className="row">
        <span className="portal-status">{statuses[r.status]}</span>
        <span className="portal-caption">#{r.id} · {timestamp(r.created_at)}</span>
        {r.status === 'pending' && <button className="link portal-withdraw" onClick={() => onWithdraw(r)}>撤回申请</button>}
      </div>
      <strong>{r.summary}</strong>
      {r.note && <p>申请说明 · {r.note}</p>}
      <ReviewProgress request={r} />
      {r.reviewed_at && <p>{r.reviewer || r.author} · {timestamp(r.reviewed_at)} · {statuses[r.status]}</p>}
      {r.decision_note && <p className="portal-decision">审批意见 · {r.decision_note}</p>}
    </article>)}
  </section>
}

export default function Portal({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const teacher = session.user.role === 'teacher'
  const binding = session.user.binding ?? ''
  const [schedule, setSchedule] = useState<PersonalSchedule>()
  const [notices, setNotices] = useState<Notice[]>([])
  const [requests, setRequests] = useState<ScheduleRequest[]>([])
  const [weekNumber, setWeek] = useState(1)
  const [workload, setWorkload] = useState(false)
  const [inbox, setInbox] = useState(false)
  const [applying, setApplying] = useState(false)
  const [withdrawal, setWithdrawal] = useState<ScheduleRequest>()
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [updated, setUpdated] = useState('')
  const [syncError, setSyncError] = useState('')
  const [actionError, setActionError] = useState('')
  const [success, setSuccess] = useState('')
  const version = useRef(0)
  const week = Math.min(weekNumber, schedule?.calendar?.weeks || schedule?.weeks || 1)
  const unread = notices.filter(n => !n.read_at).length

  const refresh = useCallback(async () => {
    // Ignore older reads if a newer refresh or a successful write overtook them.
    const current = ++version.current
    setRefreshing(true)
    const results = await Promise.allSettled([
      session.portal(), session.notifications(), teacher ? session.myRequests() : Promise.resolve([]),
    ])
    if (current !== version.current) return
    const [plan, mail, history] = results
    if (plan.status === 'fulfilled') setSchedule(plan.value)
    if (mail.status === 'fulfilled') setNotices(mail.value ?? [])
    if (history.status === 'fulfilled') setRequests(history.value ?? [])
    const error = results.find(result => result.status === 'rejected')
    setSyncError(error ? message(error.reason) : '')
    if (!error) setUpdated(new Date().toLocaleTimeString('zh-CN', { hour12: false }))
    setRefreshing(false)
  }, [session, teacher])

  useEffect(() => {
    void refresh()
    const sync = () => { if (!document.hidden) void refresh() }
    const timer = window.setInterval(sync, 60_000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      version.current++
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [refresh])

  async function submit(temporary: TemporaryRequest, note: string) {
    const item = await session.submitRequest(temporary, note, schedule?.calendar?.version ?? 0)
    setRequests(prev => [item, ...prev.filter(r => r.id !== item.id)])
    setApplying(false)
    setSuccess('申请 #' + item.id + ' 已提交。可在“我的申请”查看进度。')
    void refresh()
  }

  async function save(action: () => Promise<unknown>) {
    setSaving(true)
    setActionError('')
    try {
      await action()
      void refresh()
    } catch (e) {
      setActionError(message(e))
    } finally {
      setSaving(false)
    }
  }

  function close() {
    if (saving) return
    setActionError('')
    setInbox(false)
    setWithdrawal(undefined)
  }

  return <div className="online" id="portal">
    <header>
      <span className="mark"><BookOpen /></span><h1>知序排课</h1>
      <span id="title">{schedule?.school_name}</span>
      <span className="account-name">{teacher ? '教师' : '学生'} · {binding}</span>
      <nav>
        <button id="portalInbox" onClick={() => { setInbox(true); void refresh() }}>
          <Bell />站内信<span id="portalUnread" aria-label={unread + ' 条未读'}>{unread}</span>
        </button>
        <button id="logout" onClick={onLogout}><LogOut />退出登录</button>
      </nav>
    </header>
    <main>
      <div className="row portal-actions">
        <span className="portal-caption">
          {refreshing ? '正在同步…' : updated ? '上次同步 ' + updated : '尚未同步'} · 每分钟自动刷新
        </span>
        <button id="portalRefresh" disabled={refreshing} onClick={refresh}><RefreshCw />刷新</button>
        {teacher && <button id="portalWorkload" onClick={() => setWorkload(true)}>我的工作量</button>}
        {teacher && <button className="primary" id="portalApply" disabled={!schedule?.weeks || !binding}
          onClick={() => { setSuccess(''); setApplying(true) }}><Plus />发起申请</button>}
      </div>
      {success && <p role="status" id="portalSuccess">{success}</p>}
      {syncError && <p role="alert" id="portalError">{syncError}</p>}
      {schedule && <PersonalTimetable schedule={schedule} teacher={teacher} binding={binding} week={week} setWeek={setWeek} />}
      {teacher && <RequestHistory requests={requests} onWithdraw={item => { setSuccess(''); setWithdrawal(item) }} />}
    </main>
    {workload && <Suspense fallback={<p role="status">正在打开工作量…</p>}>
      <WorkloadDialog session={session} onClose={() => setWorkload(false)} />
    </Suspense>}
    {applying && schedule && <RequestDialog schedule={schedule} week={Math.min(week, schedule.weeks)} teacher={binding}
      onSubmit={submit} onClose={() => setApplying(false)} />}
    {withdrawal && <Dialog id="withdrawalDialog" title="撤回申请" onClose={close}>
      <p>确认撤回申请 #{withdrawal.id}？撤回后如需调整，请重新申请。</p>
      <strong>{withdrawal.summary}</strong>
      {actionError && <p role="alert">{actionError}</p>}
      <footer>
        <button disabled={saving} onClick={close}>取消</button>
        <button id="confirmWithdrawal" className="primary" disabled={saving} onClick={() => save(async () => {
          await session.withdrawRequest(withdrawal.id)
          setRequests(prev => prev.map(r => r.id === withdrawal.id ? { ...r, status: 'withdrawn' } : r))
          setWithdrawal(undefined)
          setSuccess('申请 #' + withdrawal.id + ' 已撤回。')
        })}>确认撤回</button>
      </footer>
    </Dialog>}
    {inbox && <Dialog id="portalNotices" title={'站内信 · ' + unread + ' 条未读'} onClose={close}
      toolbar={<button className="link" disabled={refreshing || saving} onClick={refresh}><RefreshCw />刷新</button>}>
      {(actionError || syncError) && <p role="alert">{actionError || syncError}</p>}
      {!notices.length && <p>{refreshing ? '正在同步…' : '暂无站内信。'}</p>}
      {notices.map(n => <article className="portal-notice" key={n.id} data-id={n.id} data-read={!!n.read_at}>
        <strong>{n.title}</strong>
        <p>{n.body}</p>
        <div className="row">
          <span className="portal-caption">{timestamp(n.created_at)} · {n.read_at ? '已读' : '未读'}</span>
          {!n.read_at && <button disabled={saving} className="portal-read link" onClick={() => save(async () => {
            await session.readNotice(n.id)
            const readAt = new Date().toISOString()
            setNotices(prev => prev.map(item => item.id === n.id ? { ...item, read_at: readAt } : item))
          })}><Check />标为已读</button>}
        </div>
      </article>)}
    </Dialog>}
  </div>
}
