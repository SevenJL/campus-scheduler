import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, Building2, Cloud, Contact, Database, Download, History, LogOut, SlidersHorizontal, UsersRound } from 'lucide-react'
import type { Lesson, Project, SchedulerService, School } from '@campus/contracts'
import type { Workspace } from './services/startup'
import { roles, message, type User, type Workbook } from './services/server'
import { Dialog } from './components/Dialog'
import { countChanges, exportCsv } from './lib/format'
import Timetable from './features/timetable/Timetable'
import { resolveView, type View } from './features/timetable/grid'
import { Metrics, Tuning } from './features/timetable/Sidebar'
import './features/dialogs/dialogs.css'

const DataDialog = lazy(() => import('./features/dialogs/DataDialog'))
const HistoryDialog = lazy(() => import('./features/dialogs/HistoryDialog'))
const TeacherDialog = lazy(() => import('./features/dialogs/TeacherDialog'))
const LessonDialog = lazy(() => import('./features/dialogs/LessonDialog'))
const ReviewDialog = lazy(() => import('./features/dialogs/ReviewDialog'))
const RulesDialog = lazy(() => import('./features/rules/RulesDialog'))
const DirectoryDialog = lazy(() => import('./features/directory/DirectoryDialog'))

type Active = 'data' | 'directory' | 'history' | 'preferences' | 'review' | 'rules' | 'connect' | Lesson | null
type Action = 'import' | 'solve' | 'restore' | 'undo'
type Backup = { project: Project; comparable: boolean }
type Notice = { title: string; message: string }
type Connection = {
  onConnect?: () => void
  remote?: {
    user: User
    name: string
    workbook: Workbook
    progress: string
    onSwitch: () => void
    onLogout: () => void
  }
}

function Busy({ text }: { text: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog id="busy" ref={ref} aria-label={text} onCancel={event => event.preventDefault()}>
      <div className="row" role="status"><span className="spinner" />{text}</div>
    </dialog>
  )
}

function Header({ project, open, remote, onConnect }: Connection & { project: Project; open: (dialog: Active) => void }) {
  const { school, version } = project
  const viewer = !!remote && !['admin', 'editor'].includes(remote.user.role)
  const demo = remote && version === null
  const saved = remote ? '学院已保存' : '本机已保存'
  return (
    <>
    {remote && <div className="team-bar">
      <button id="workspaceBtn" onClick={remote.onSwitch} title="返回学校工作区">
        <Building2 /><span>{remote.name}</span> · 切换学院
      </button>
      {demo && <strong id="sampleNotice">学院暂无课表，当前为示例预览</strong>}
      <span className="account-name">{remote.user.username} · {roles[remote.user.role]}</span>
      <button id="logout" onClick={remote.onLogout}><LogOut />退出登录</button>
    </div>}
    <header>
      <span className="mark"><BookOpen /></span>
      <h1>知序排课</h1><span id="title" title={school.title}>{school.title}</span>
      <nav aria-label="课表工具">
        <button id="historyBtn" title={version ? saved + ' · 版本 ' + version : '当前课表未保存'}
          className={version ? '' : 'unsaved'} onClick={() => open('history')}><History />历史版本</button>
        {!viewer && <>
          <button id="directory" onClick={() => open('directory')}><Contact />基础数据</button>
          <button id="data" onClick={() => open('data')}><Database />排课数据</button>
          <button id="preferences" onClick={() => open('preferences')}><UsersRound />教师偏好</button>
          <button id="rules" onClick={() => open('rules')}><SlidersHorizontal />约束中心</button>
        </>}
        {!demo && <button id="csv" onClick={() => exportCsv(project, !!remote)}><Download />导出课表</button>}
        {onConnect && <button id="connect" title="登录学校工作区"
          onClick={() => version ? onConnect() : open('connect')}><Cloud />联网</button>}
      </nav>
    </header>
    </>
  )
}

export default function App({ service, initial, onConnect, remote }: Connection & { service: SchedulerService; initial: Workspace }) {
  const viewer = !!remote && !['admin', 'editor'].includes(remote.user.role)
  const [project, setProject] = useState(initial.project)
  const { school, report } = project
  const [view, setView] = useState<View>(() => resolveView(school))
  const [backup, setBackup] = useState<Backup | null>(null)
  const [dialog, open] = useState<Active>(null)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<Notice | null>(
    project.warning ? { title: '本机存储提示', message: project.warning } : null,
  )
  const [toast, setToast] = useState('')
  const pending = useRef(false)
  const [generation, setGeneration] = useState(0)
  const close = () => open(null)

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  // Switch the whole view only after Rust has validated the plan. On failure
  // keep the mounted dialog (including its unsaved draft) and the old project.
  async function apply(action: Action, request: () => Promise<Project>) {
    if (pending.current) return
    pending.current = true
    setToast('')
    const restoring = action === 'restore' || action === 'undo'
    setBusy(restoring ? '正在复核并恢复课表…' : '正在检查约束并优化课表…')
    try {
      const next = await request()
      setBackup(action === 'undo' || (remote && !project.version) ? null : { project, comparable: action === 'solve' })
      setProject(next)
      setGeneration(n => n + 1)
      if (action !== 'solve') {
        setView(current => resolveView(next.school, current))
      }
      close()
      if (next.warning) setNotice({ title: '保存提示', message: next.warning })
      else if (remote && !project.version) setToast('课表已保存至' + remote.name)
      else if (action === 'undo') setToast('已恢复上一次的课表和配置')
      else if (action === 'restore') setToast('已恢复历史课表与规则，可撤销本次更改')
      else if (action === 'import') setToast('已载入新方案，可撤销本次更改')
      else setToast('课表已更新，' + countChanges(project, next) + ' 个教学任务调整了时间或教室')
    } catch (error) {
      setNotice({ title: restoring ? '无法恢复课表' : '无法应用本次更改', message: message(error) })
    } finally {
      setBusy('')
      pending.current = false
    }
  }

  const solve = (draft: School) => apply('solve', () => service.solve(draft))
  const restore = (target: Project, undo = false) => apply(undo ? 'undo' : 'restore',
    () => service.restorePlan(target.school, target.report.assignments))
  const comparable = backup?.comparable ? backup.project : null

  return (
    <>
      <Header project={project} open={open} remote={remote} onConnect={onConnect} />
      <main>
        <Timetable project={project} view={view} onView={setView} onLesson={open} departmentName={remote?.name}
          readOnly={viewer} onUndo={backup ? () => restore(backup.project, true) : undefined} />
        <aside>
          <Metrics report={report} comparable={!!comparable} onReview={() => open('review')} online={!!remote} />
          <Tuning key={generation} weights={school.weights} readOnly={viewer} sample={!!remote && !project.version}
            onApply={weights => solve({ ...school, weights })} />
        </aside>
      </main>
      <Suspense fallback={<Busy text="正在打开…" />}>
        {dialog === 'connect' && <Dialog id="switchMode" title="切换至联网模式？" onClose={close}>
          <p>当前课表尚未保存。请先下载排课数据备份，切换后会关闭此课表。</p>
          <footer>
            <button onClick={close}>取消</button>
            <button className="primary" onClick={onConnect}>继续切换</button>
          </footer>
        </Dialog>}
        {dialog === 'data' && <DataDialog project={project} sample={initial.sample} onClose={close} workbook={remote?.workbook}
          onApply={draft => apply('import', () => service.solve(draft))} />}
        {dialog === 'directory' && <DirectoryDialog project={project} onClose={close}
          onApply={draft => apply('import', () => service.solve(draft))} />}
        {dialog === 'preferences' && <TeacherDialog project={project} onClose={close} onApply={solve}
          initialTeacher={view.mode === 'teachers' ? view.owner : school.teachers[0].name} />}
        {dialog === 'rules' && <RulesDialog school={school} report={report} sample={initial.sample}
          service={service} onClose={close} onApply={solve} />}
        {dialog === 'history' && <HistoryDialog project={project} service={service} onClose={close} online={!!remote} readOnly={viewer}
          onRestore={restore} />}
        {dialog === 'review' && <ReviewDialog project={project} onClose={close} previous={comparable} />}
        {dialog && typeof dialog === 'object' &&
          <LessonDialog project={project} lesson={dialog} onClose={close} readOnly={viewer}
            onApply={draft => apply('solve', () => service.solve(draft, report.assignments))} />}
      </Suspense>
      {busy && <Busy text={remote?.progress || busy} />}
      {notice && (
        <Dialog id="error" title={notice.title} onClose={() => setNotice(null)}>
          <p id="reason" role="alert">{notice.message}</p>
          <footer><button className="primary" onClick={() => setNotice(null)}>
            {dialog ? '返回修改' : '知道了'}
          </button></footer>
        </Dialog>
      )}
      {toast && !dialog && <div id="toast" role="status">{toast}</div>}
    </>
  )
}
