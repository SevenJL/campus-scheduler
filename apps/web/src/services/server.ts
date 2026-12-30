import type {
  DepartmentRequest, TermCalendar, Notice, PersonalSchedule, ScheduleRequest, Assignments, EnrollmentChange, JointPreview, JointSchedule, Project, RuleResult, SchedulerService, School, Summary, TemporaryRequest,
} from '@campus/contracts'
import type { WorkloadReport, SettlementInput, ReversalInput } from '../features/workload/types'
import type { Workspace } from './startup'

export type User = {
  username: string
  role: 'admin' | 'editor' | 'viewer' | 'teacher' | 'student' | 'department' | 'department_viewer'
  binding?: string
  department_id?: number
  school_id: number | null
  enabled: boolean
}
export type Department = { id: number; name: string }
export type Campus = { id: number; name: string; departments: Department[] }
export type Workbook = {
  importFile: (file: File) => Promise<School>
  exportFile: (school: School) => Promise<Blob>
}
export type DepartmentWorkspace = {
  service: SchedulerService
  initial: Workspace
  workbook: Workbook
  name: string
}

type Login = { token: string; user: User }
type Job = { id: number; status: 'queued' | 'running' | 'succeeded' | 'failed'; project?: Project; error?: string }

export const roles = { admin: '管理员', editor: '排课员', viewer: '只读', teacher: '教师', student: '学生', department: '学院教务', department_viewer: '学院只读' }
export const server = '__TAURI_INTERNALS__' in window ? 'http://127.0.0.1:8790' : window.location.origin
export const message = (err: unknown) => err instanceof Error ? err.message : String(err)

async function request(path: string, payload?: unknown, token?: string, expired?: () => void) {
  const headers = new Headers()
  if (token) headers.set('Authorization', 'Bearer ' + token)
  let body: BodyInit | undefined
  if (payload instanceof File) body = payload
  else if (payload !== undefined) {
    headers.set('Content-Type', 'application/json')
    body = JSON.stringify(payload)
  }
  let response: Response
  try {
    response = await fetch(server + '/api/v1' + path, {
      method: body === undefined ? 'GET' : 'POST', headers, body, signal: AbortSignal.timeout(30_000),
      cache: 'no-store', credentials: 'omit', redirect: 'error',
    })
  } catch {
    throw new Error('暂时无法连接排课服务，请检查网络和服务地址。')
  }
  if (!response.ok) {
    if (response.status === 401) expired?.()
    const result = await response.json().catch(() => null)
    throw new Error(result?.error || '请求未完成，请稍后重试。')
  }
  return response
}

export async function login(username: string, password: string, expired: () => void) {
  const response = await request('/login', { username, password })
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('当前地址没有提供排课接口，请打开排课服务的网页。')
  }
  const { token, user }: Login = await response.json()
  // Keep the bearer token in this closure only. No browser storage or cookies.
  const query = async <T>(path: string, data?: unknown): Promise<T> =>
    (await request(path, data, token, expired)).json()

  async function open(campus: Campus, department: Department, progress: (value: string) => void): Promise<DepartmentWorkspace> {
    const prefix = '/departments/' + department.id
    const [sample, latest] = await Promise.all([
      query<Project>('/sample'), query<Project | null>(prefix + '/plans/latest'),
    ])

    // History previews never change the version used for optimistic concurrency.
    let base = latest?.version ?? null
    function committed(project: Project) {
      base = project.version
      return project
    }

    async function solve(school: School, previous: Assignments | null = null, persist = true) {
      if (!persist) throw new Error('联网排课会保存结果。')
      progress('正在提交排课任务…')
      try {
        const { id } = await query<{ id: number }>(prefix + '/jobs', { school, previous, base_version: base })
        const end = Date.now() + 120_000
        let wait = 250
        while (Date.now() < end) {
          const job = await query<Job>(prefix + '/jobs/' + id).catch(error => {
            throw new Error(message(error) + ' 请重新打开学院查看任务 ' + id + ' 是否已保存。')
          })
          if (job.status === 'succeeded' && job.project) return committed(job.project)
          if (job.status === 'failed') throw new Error(job.error || '未能生成可行课表。')
          progress('任务 ' + id + (job.status === 'queued' ? ' · 等待排课…' : ' · 正在检查约束并优化课表…'))
          await new Promise(resolve => setTimeout(resolve, wait))
          wait = Math.min(wait * 2, 1500)
        }
        throw new Error('任务 ' + id + ' 仍可能在运行，请稍后重新打开学院查看最新课表。')
      } finally {
        progress('')
      }
    }

    const service: SchedulerService = {
      sample: async () => sample.school,
      loadPlan: id => query<Project | null>(prefix + '/plans/' + (id ?? 'latest')),
      listHistory: () => query<Summary[]>(prefix + '/history'),
      inspectRules: (school, assignments) => query<RuleResult[]>(prefix + '/inspect', { school, assignments }),
      restorePlan: async (school, assignments) => committed(await query<Project>(prefix + '/restore',
        { school, assignments, base_version: base })),
      solve,
    }

    return {
      service, name: campus.name + ' / ' + department.name,
      initial: { project: latest ?? { ...sample, version: null }, sample: sample.school },
      workbook: {
        importFile: file => query<School>(prefix + '/workbook/import', file),
        exportFile: async school => (await request(prefix + '/workbook/export', { school }, token, expired)).blob(),
      },
    }
  }

  return {
    user, open,
    portal: () => query<PersonalSchedule>('/me/portal'),
    notifications: () => query<Notice[]>('/me/notifications'),
    readNotice: (id: number) => query<unknown>('/me/notifications/' + id + '/read', {}),
    myRequests: () => query<ScheduleRequest[]>('/me/requests'),
    submitRequest: (temporary: TemporaryRequest, note: string, calendar_version: number) =>
      query<ScheduleRequest>('/me/requests', { temporary, note, calendar_version }),
    withdrawRequest: (id: number) => query<unknown>('/me/requests/' + id + '/withdraw', {}),
    departmentRequests: (department: number) => query<DepartmentRequest[]>('/departments/' + department + '/requests'),
    reviewDepartment: (department: number, id: number, decision: 'approve' | 'reject', decision_note: string) =>
      query<unknown>('/departments/' + department + '/requests/' + id + '/review', { decision, decision_note }),
    calendar: (school: number) => query<TermCalendar | null>('/schools/' + school + '/calendar'),
    previewCalendar: (school: number, calendar: TermCalendar) =>
      query<TermCalendar>('/schools/' + school + '/calendar/preview', calendar),
    saveCalendar: (school: number, calendar: TermCalendar) =>
      query<TermCalendar>('/schools/' + school + '/calendar', calendar),
    workload: (school?: number) =>
      query<WorkloadReport>(school ? '/schools/' + school + '/workload' : '/me/workload'),
    settleWorkload: (school: number, input: SettlementInput) =>
      query<unknown>('/schools/' + school + '/workload/settle', input),
    reverseWorkload: (school: number, input: ReversalInput) =>
      query<unknown>('/schools/' + school + '/workload/reverse', input),
    pendingCount: (school: number) => query<number>('/schools/' + school + '/requests/count'),
    schoolRequests: (school: number) => query<ScheduleRequest[]>('/schools/' + school + '/requests'),
    rejectRequest: (school: number, id: number, decision_note: string) =>
      query<unknown>('/schools/' + school + '/requests/' + id + '/reject', { decision_note }),
    joint: (school: number) => query<JointSchedule>('/schools/' + school + '/joint'),
    previewJoint: (school: number, current: JointSchedule, optimize = false,
      changes: EnrollmentChange[] = [], keepSchedule = false, temporary?: TemporaryRequest, request_id?: number) =>
      query<JointPreview>('/schools/' + school + '/joint/preview', {
        optimize,
        keep_schedule: keepSchedule || undefined,
        enrollment_changes: changes.length ? changes : undefined,
        temporary, request_id,
        versions: current.departments.map(({ id, version }) => ({ id, version })),
      }),
    applyJoint: (school: number, preview_id: string, decision_note?: string) =>
      query<JointSchedule>('/schools/' + school + '/joint/apply', { preview_id, decision_note }),
    schools: () => query<Campus[]>('/schools'),
    createSchool: (name: string) => query<Campus>('/schools', { name }),
    createDepartment: (id: number, name: string) => query<Department>('/schools/' + id + '/departments', { name }),
    users: () => query<User[]>('/users'),
    createUser: (username: string, password: string, role: string, school_id: number, binding?: string, department_id?: number) =>
      query<User>('/users', { username, password, role, school_id, binding, department_id }),
    setDepartmentAccess: ({ username, school_id, department_id, enabled }: User) =>
      query<User>('/users/access', { username, school_id, department_id, enabled: !enabled }),
    changeRole: (account: User, role: 'editor' | 'viewer') =>
      query<User>('/users/role', { username: account.username, school_id: account.school_id, role }),
    logout: () => request('/logout', {}, token),
  }
}

export type Session = Awaited<ReturnType<typeof login>>
