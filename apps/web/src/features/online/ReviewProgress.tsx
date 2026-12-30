import type { ScheduleRequest } from '@campus/contracts'

const statusText = { pending: '待初审', approved: '初审通过', rejected: '已驳回', skipped: '未配置初审，转校级', cancelled: '已取消' }

export function waitingForDepartment(r: ScheduleRequest) {
  return r.status === 'pending' && r.stages?.some(s => s.status === 'pending')
}

export function ReviewProgress({ request }: { request: ScheduleRequest }) {
  if (!request.stages?.length) return null
  return <ol className="review-progress" aria-label="审批进度">
    {request.stages.map(s => <li key={s.department_id} data-stage={s.status}>
      <span>{s.department} · {statusText[s.status]}</span>
      {s.reviewer && <small>{s.reviewer}{s.reviewed_at && ' · ' + new Date(s.reviewed_at).toLocaleString('zh-CN')}</small>}
      {s.decision_note && <div>{s.decision_note}</div>}
    </li>)}
    {request.status === 'pending' && <li data-stage="school">
      {waitingForDepartment(request) ? '等待学院会签' : '待校级终审'}
    </li>}
  </ol>
}
