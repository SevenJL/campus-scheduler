import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react'
import { CalendarDays, ChartNoAxesCombined, ArrowRight, BookOpen, Building2, GraduationCap, Laptop, LogOut, Network, Plus, UsersRound } from 'lucide-react'
import App from '../../App'
import {
  login, message, roles, server,
  type Campus, type DepartmentWorkspace, type Session, type User,
} from '../../services/server'
import DepartmentReviews from './DepartmentReviews'
import './online.css'

const CalendarDialog = lazy(() => import('../calendar/CalendarDialog'))
const WorkloadDialog = lazy(() => import('../workload/WorkloadDialog'))

const Portal = lazy(() => import('../portal/Portal'))
const JointWorkspace = lazy(() => import('../joint/JointWorkspace'))

type Offline = { onOffline?: () => void }
type Connect = { onLogin: (session: Session) => void; onExpired: () => void; notice: string }

function SignIn({ onOffline, onLogin, onExpired, notice }: Offline & Connect) {
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setLoading(true)
    setError('')
    try {
      onLogin(await login(String(form.get('username')).trim(), String(form.get('password')), onExpired))
    } catch (e) {
      setError(message(e))
      setLoading(false)
    }
  }
  return (
    <div className="online login-screen">
      <form className="panel login-card" onSubmit={submit}>
        <div className="row"><span className="mark"><BookOpen /></span><h1>知序排课</h1></div>
        <div>
          <h2>登录学校工作区</h2>
          <p>使用学校分配的账号进入教务工作区或个人课表。</p>
        </div>
        <label>用户名<input id="username" name="username" required autoComplete="username" /></label>
        <label>密码<input id="password" name="password" required type="password" autoComplete="current-password" /></label>
        {(error || notice) && <p role="alert">{error || notice}</p>}
        <button className="primary" id="login" disabled={loading}>{loading ? '正在登录…' : '登录'}<ArrowRight /></button>
        <div className="server-note">
          <span>服务地址</span> {server}
          {onOffline && <p>本机课表与联网课表分别保存，登录不会上传本机数据。</p>}
        </div>
        {onOffline && <button type="button" id="offline" disabled={loading} onClick={onOffline}>
          <Laptop />返回离线模式
        </button>}
      </form>
    </div>
  )
}

type BoardProps = {
  session: Session
  selected?: { campus: number; department: number }
  onOpen: (workspace: DepartmentWorkspace, campus: number, department: number) => void
  progress: (value: string) => void
  onLogout: () => void
}

function Member({ user, pending, change, scope, toggle }: {
  scope?: string
  toggle: () => void
  user: User
  pending: boolean
  change: (role: 'editor' | 'viewer') => void
}) {
  const [confirm, setConfirm] = useState(false)
  const next = user.role === 'editor' ? 'viewer' : 'editor'
  const action = user.department_id ? (user.enabled ? '停用' : '启用') : '改为' + roles[next]
  return (
    <li>
      <strong>{user.username}</strong>
      {scope && <span>{scope}</span>}
      <span>{roles[user.role]}{!user.enabled && ' · 已停用'}</span>
      {user.binding ? <span>{user.binding}</span> : confirm ? <>
        <span>{user.role === 'department' && user.enabled ? '待审任务保留，请安排本院其他教务接替' : '更改后需重新登录'}</span>
        <button disabled={pending} onClick={() => setConfirm(false)}>取消</button>
        <button className="primary" disabled={pending} onClick={() => user.department_id ? toggle() : change(next)}>确认{action}</button>
      </> : <button disabled={pending} onClick={() => setConfirm(true)}>{action}</button>}
    </li>
  )
}

function Board({ session, selected, onOpen, progress, onLogout }: BoardProps) {
  const admin = session.user.role === 'admin'
  const scoped = !!session.user.department_id
  const [dialog, setDialog] = useState<'calendar' | 'workload'>()
  const [newRole, setNewRole] = useState('viewer')
  const personal = newRole === 'teacher' || newRole === 'student'
  const newScoped = newRole === 'department' || newRole === 'department_viewer'
  const [schools, setSchools] = useState<Campus[]>([])
  const [users, setUsers] = useState<User[]>([])
  const [campusID, setCampusID] = useState(selected?.campus)
  const [departmentID, setDepartmentID] = useState(selected?.department)
  const campus = schools.find(s => s.id === campusID) ?? schools[0]
  const departments = campus?.departments ?? []
  const department = departments.find(d => d.id === departmentID) ?? departments[0]
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [pending, setPending] = useState(true)
  const [reload, setReload] = useState(0)
  const [joint, setJoint] = useState(false)
  useEffect(() => {
    let active = true
    Promise.all([session.schools(), admin ? session.users() : []]).then(([data, users]) => {
      if (!active) return
      setSchools(data ?? [])
      setUsers(users ?? [])
    }).catch(e => { if (active) setError(message(e)) })
      .finally(() => { if (active) setPending(false) })
    return () => { active = false }
  }, [admin, session, reload])

  function clear() {
    setError('')
    setInfo('')
  }

  async function run(action: () => Promise<void>) {
    if (pending) return
    setPending(true)
    clear()
    try { await action() }
    catch (error) { setError(message(error)) }
    finally { setPending(false) }
  }

  function create(kind: 'school' | 'department' | 'user') {
    return (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault()
      const form = e.currentTarget
      const fields = new FormData(form)
      const name = String(fields.get('name')).trim()
      void run(async () => {
        if (!name) throw new Error('名称不能为空。')
        if (kind === 'user') {
          const password = String(fields.get('password'))
          if ([...name].length < 2 || [...name].length > 60) throw new Error('用户名需为 2 至 60 个字符。')
          if ([...password.trim()].length < 10 || new TextEncoder().encode(password).length > 72) {
            throw new Error('初始密码至少 10 个字符，最多 72 字节。')
          }
          const created = await session.createUser(name, password, newRole, campus.id,
            personal ? String(fields.get('binding')) : undefined,
            newScoped ? Number(fields.get('department_id')) : undefined)
          setNewRole('viewer')
          form.reset()
          setUsers(rows => [...rows, created])
          setInfo('已为' + campus.name + '添加账号 ' + name)
        } else {
          if ([...name].length > 100) throw new Error('学校或学院名称最多 100 个字符。')
          if (kind === 'school') {
            const created = await session.createSchool(name)
            setSchools(rows => [...rows, created])
            setCampusID(created.id)
            setDepartmentID(undefined)
          } else {
            const created = await session.createDepartment(campus.id, name)
            setSchools(rows => rows.map(c => c.id !== campus.id ? c :
              { ...c, departments: [...c.departments, created] }))
            setDepartmentID(created.id)
          }
          form.reset()
          setInfo('已新建' + name)
        }
      })
    }
  }

  if (joint && campus) return (
    <Suspense fallback={<div className="startup" role="status">正在打开全校联合排课…</div>}>
      <JointWorkspace campus={campus} session={session} onExit={() => setJoint(false)} onLogout={onLogout} />
    </Suspense>
  )

  return (
    <div className="online">
      <header>
        <span className="mark"><BookOpen /></span><h1>知序排课</h1>
        <span className="account-name">{session.user.username} · {roles[session.user.role]}</span>
        <button id="logout" onClick={onLogout}><LogOut />退出登录</button>
      </header>
      <div className={'board' + (admin ? ' admin' : '')}>
        <div className="heading">
          <h2>{scoped ? '学院工作区' : '学校工作区'}</h2>
          <button className="link" disabled={pending} onClick={() => { clear(); setPending(true); setReload(n => n + 1) }}>
            刷新列表
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        {info && <p role="status">{info}</p>}
        <section className="panel">
          <h3><GraduationCap />选择学院</h3>
          <label>学校
            <select id="schoolSelect" value={campus?.id ?? ''} disabled={pending || !campus}
              onChange={e => { setCampusID(Number(e.target.value)); setDepartmentID(undefined); clear() }}>
              {!campus && <option value="">{pending ? '加载中…' : '暂无学校'}</option>}
              {schools.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>学院
            <select id="departmentSelect" value={department?.id ?? ''} disabled={pending || !department}
              onChange={e => { setDepartmentID(Number(e.target.value)); clear() }}>
              {!department && <option value="">暂无学院</option>}
              {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>
          <p>{scoped ? (session.user.role === 'department' ? '可查阅本院课表、工作量和处理教师初审。校级终审后课表生效。' : '可查看本院课表、历史版本和学校校历。') :
            department ? '进入后打开学院最新课表。各学院的课表与历史版本分别保存。'
            : pending ? '正在加载…' : admin ? '请先创建学校和学院。' : '请联系管理员为学校添加学院。'}</p>
          <div className="board-actions">
            <button id="openDepartment" className="primary" disabled={pending || !department}
              onClick={() => run(async () => onOpen(await session.open(campus, department, progress), campus.id, department.id))}>
              {pending ? '请稍候…' : '打开课表'}<ArrowRight />
            </button>
            {!scoped && <button id="joint" disabled={pending || !campus} onClick={() => setJoint(true)}>
              <Network />全校联合排课
            </button>}
            {session.user.role === 'department' && department && <DepartmentReviews session={session} department={department} />}
            <button id="calendar" disabled={pending || !campus} onClick={() => setDialog('calendar')}>
              <CalendarDays />学期校历
            </button>
            {(admin || session.user.role === 'editor' || session.user.role === 'department') &&
              <button id="workload" disabled={pending || !campus} onClick={() => setDialog('workload')}>
                <ChartNoAxesCombined />教师工作量
              </button>}
          </div>
        </section>
        {admin && <>
          <section className="panel">
            <h3><Building2 />学校与学院管理</h3>
            <form className="row" onSubmit={create('school')}>
              <label>新学校名称<input id="schoolName" name="name" required disabled={pending} /></label>
              <button id="createSchool" disabled={pending}><Plus />新建学校</button>
            </form>
            <form className="row" onSubmit={create('department')} key={campus?.id}>
              <label>新学院名称<input id="departmentName" name="name" required disabled={pending || !campus} /></label>
              <button id="createDepartment" disabled={pending || !campus}><Plus />新建学院</button>
            </form>
            <p>{campus ? '新增学院和账号将归属「' + campus.name + '」。' : '请先新建学校。'}</p>
          </section>
          <section className="panel members">
            <h3><UsersRound />{campus?.name ?? '学校'} · 账号管理</h3>
            <form onSubmit={create('user')} key={campus?.id} className={personal || newScoped ? "new-user personal" : "new-user"}>
              <label>用户名<input id="newUsername" name="name" autoComplete="off" required disabled={pending || !campus} /></label>
              <label>初始密码<input id="newPassword" name="password" type="password" autoComplete="new-password" placeholder="至少 10 个字符"
                required disabled={pending || !campus} /></label>
              <label>访问权限
                <select id="newRole" name="role" value={newRole} onChange={e => setNewRole(e.target.value)} disabled={pending || !campus}>
                  <option value="viewer">只读</option><option value="editor">排课员</option>
                  <option value="department">学院教务</option><option value="department_viewer">学院只读</option>
                  <option value="teacher">教师</option><option value="student">学生</option>
                </select>
              </label>
              {newScoped && <label>所属学院
                <select id="newDepartment" name="department_id" defaultValue={department?.id ?? ''} required disabled={pending || !department}>
                  {!departments.length && <option value="">请先新建学院</option>}
                  {departments.map(d => <option value={d.id} key={d.id}>{d.name}</option>)}
                </select>
              </label>}
              {personal && <label>{newRole === 'teacher' ? '教师姓名' : '匿名学号'}
                <input id="newBinding" key={newRole} name="binding" required disabled={pending || !campus}
                  placeholder={newRole === 'teacher' ? '与课表完全一致' : '保留开头的 0'} autoComplete="off" />
              </label>}
              <button id="createUser" disabled={pending || !campus || (newScoped && !department)}><Plus />添加账号</button>
            </form>
            <p>{newScoped ? '学院账号仅查看本院课表和名册。设置学院教务后，新申请需本院初审。停用全部教务账号后，仍须安排同院账号接替。' :
              '排课员负责全校排课、终审和代课结算。只读可查看全校名册。师生请使用个人账号。'}</p>
            <ul>{users.filter(u => u.school_id === campus?.id).map(u => (
              <Member key={u.username + ':' + u.role + ':' + u.enabled} user={u} pending={pending}
                scope={departments.find(d => d.id === u.department_id)?.name} toggle={() => run(async () => {
                  const updated = await session.setDepartmentAccess(u)
                  setUsers(rows => rows.map(row => row.username === u.username ? updated : row))
                  setInfo(u.username + (updated.enabled ? ' 已启用。' : ' 已停用，原会话已失效。'))
                })} change={role => run(async () => {
                const updated = await session.changeRole(u, role)
                setUsers(rows => rows.map(row => row.username === u.username ? updated : row))
                setInfo(u.username + ' 已改为' + roles[role] + '，该账号需重新登录。')
              })} />
            ))}</ul>
          </section>
        </>}
      </div>
      {campus && dialog && <Suspense fallback={<p role="status">正在读取…</p>}>
        {dialog === 'calendar'
          ? <CalendarDialog session={session} campus={campus} onClose={() => setDialog(undefined)} />
          : <WorkloadDialog session={session} campus={campus} onClose={() => setDialog(undefined)} />}
      </Suspense>}
    </div>
  )
}

function Authenticated({ session, logout }: { session: Session; logout: () => void }) {
  const [selected, setSelected] = useState<{ campus: number; department: number }>()
  const [current, setCurrent] = useState<DepartmentWorkspace>()
  const [progress, setProgress] = useState('')
  return current
    ? <App initial={current.initial} service={current.service} remote={{
        user: session.user, name: current.name, workbook: current.workbook, progress,
        onSwitch: () => setCurrent(undefined), onLogout: logout,
      }} />
    : <Board session={session} selected={selected} onLogout={logout} progress={setProgress}
        onOpen={(workspace, campus, department) => {
          setSelected({ campus, department })
          setCurrent(workspace)
        }} />
}

export default function Online({ onOffline }: Offline) {
  const [session, setSession] = useState<Session>()
  const [notice, setNotice] = useState('')
  const generation = useRef(0)

  function reset() {
    generation.current++
    setSession(undefined)
  }

  function logout() {
    reset()
    setNotice('')
    const id = generation.current
    void session?.logout().catch(() => {
      if (generation.current === id) setNotice('已清除本次登录信息，暂时无法确认服务端退出状态。')
    })
  }

  if (!session) {
    const id = generation.current
    return <SignIn notice={notice} onOffline={onOffline} onLogin={setSession}
      onExpired={() => {
        if (id === generation.current) {
          reset()
          setNotice('登录已失效，请重新登录。')
        }
      }} />
  }
  if (session.user.role === 'teacher' || session.user.role === 'student') {
    return <Suspense fallback={<p role="status">正在打开个人课表…</p>}><Portal session={session} onLogout={logout} /></Suspense>
  }
  return <Authenticated session={session} logout={logout} />
}
