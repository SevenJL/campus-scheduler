import { useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, FileUp, Plus, Trash2, Undo2, UserRound } from 'lucide-react'
import type { EnrollmentChange, JointSchedule } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { download, number } from '../../lib/format'
import {
  changeHeader, changeKey, checkChange, checkStudentId, currentSlot, enrollmentIndex, fileLimit, oversized,
  inspectQueue, parseChanges, status, summarize, type EnrollmentIndex,
} from './enrollment'
import './enrollment.css'

interface Props {
  current: JointSchedule
  changes: EnrollmentChange[]
  onSave: (changes: EnrollmentChange[]) => void
  onClose: () => void
}

interface InputProps {
  index: EnrollmentIndex
  queued: Set<string>
  active: boolean
  append: (rows: EnrollmentChange[]) => void
}

function ManualInput({ index, queued, active, append }: InputProps) {
  const [dept, setDepartment] = useState(index.active[0]?.id ?? 0)
  const [id, setId] = useState('')
  const [key, setKey] = useState('')
  const [action, setAction] = useState<EnrollmentChange['action']>('add')
  const entry = index.departments.get(dept)
  const lesson = entry?.tasks.get(key)
  const registrations = index.students.roster.get(id)
  const local = registrations?.get(dept)
  const row = { department_id: dept, student_id: id, lesson_id: key, action }
  const issue = id && (key ? checkChange(index, queued, row) : checkStudentId(id))
  const suggestions: string[] = []
  for (const student of index.students.ids) {
    if (student.includes(id)) suggestions.push(student)
    if (suggestions.length === 40) break
  }

  return (
    <form className="enrollment-form" onSubmit={event => {
      event.preventDefault()
      if (!id || !key || issue) return
      append([row])
      setKey('')
    }}>
      <label>开课学院
        <select id="enrollmentDepartment" value={dept} onChange={e => {
          setDepartment(Number(e.target.value))
          setKey('')
        }}>
          {index.active.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </label>
      <label>学生编号
        <input type="search" id="enrollmentStudent" placeholder="查找或输入新编号" list="enrollmentIds"
          value={id} onChange={e => setId(e.target.value)} autoComplete="off" spellCheck={false} />
        <datalist id="enrollmentIds">{suggestions.map(value => <option key={value} value={value} />)}</datalist>
      </label>
      <label>操作
        <select id="enrollmentAction" value={action} onChange={e => setAction(e.target.value as EnrollmentChange['action'])}>
          <option value="add">补选</option><option value="drop">退选</option>
        </select>
      </label>
      <label className="enrollment-course">教学任务
        <select id="enrollmentLesson" value={key} onChange={e => setKey(e.target.value)}>
          <option value="">选择任务编号与课程</option>
          {entry?.department.school.lessons.filter(l => !l.series_id).map(l => <option key={l.id} value={l.id}>
            {id && '【' + status(local, l) + '】'}{l.id} · {l.course} · {l.teacher} · {currentSlot(entry.department, l)}
            {entry.children.some(child => child.series_id === l.id) && '（含临时课次）'}
          </option>)}
        </select>
      </label>
      <button type="submit" id="enrollmentStage" disabled={!id || !key || !!issue}><Plus />加入清单</button>
      {active && issue ? <p id="enrollmentError" role="alert">{issue}</p> :
        <p aria-live="polite">
          {registrations ? '该生已在 ' + registrations.size + ' 个学院登记。'
            : id ? <span className="enrollment-warning">全校未登记此编号，补选会新增学生。请核对前导零。</span>
              : '使用全校统一的匿名编号，保留前导零。'}
          {entry && lesson ? ' ' + lesson.course + ' · ' + lesson.teacher + ' · ' + currentSlot(entry.department, lesson)
            : ' 随班课由班级统一安排。'}
        </p>}
    </form>
  )
}

function BatchInput({ index, queued, active, append }: InputProps) {
  const [text, setText] = useState('')
  const [reading, setReading] = useState(false)
  const [fileError, setFileError] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const result = useMemo(() => {
    if (!text || !active || reading) return
    try {
      const rows = parseChanges(index, queued, text)
      return { rows, summary: summarize(index, rows) }
    } catch (e) {
      return { issue: e instanceof Error ? e.message : String(e) }
    }
  }, [index, queued, text, active, reading])
  const error = fileError || result?.issue

  async function load(file: File) {
    setReading(true)
    setFileError('')
    try {
      if (file.size > fileLimit) return setFileError(oversized)
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (!content) setFileError('文件为空，请选择含有选课变更的 CSV。')
      else setText(content)
    } catch {
      setFileError('文件读取失败，请选择 UTF-8 编码的 CSV 文件。')
    } finally {
      setReading(false)
    }
  }

  return (
    <div className="enrollment-batch">
      <div className="row">
        <input id="enrollmentFile" type="file" hidden ref={picker} accept=".csv,text/csv" onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void load(file)
        }} />
        <button disabled={reading} onClick={() => picker.current?.click()}><FileUp />选择 CSV</button>
        <button id="enrollmentTemplate" className="link" onClick={() =>
          download('\uFEFF' + changeHeader + '\r\n', 'text/csv;charset=utf-8', '选课变更模板.csv')}>
          <Download />下载空白模板
        </button>
      </div>
      <label htmlFor="enrollmentCsv">也可粘贴 CSV，保留表头和学院全名，每行一个任务。</label>
      <textarea id="enrollmentCsv" value={text} spellCheck={false} autoComplete="off" readOnly={reading}
        aria-invalid={!!error} placeholder={changeHeader + '\n示例工学院,000031,CS101,补选\n示例商学院,000032,MG201,退选'}
        onChange={e => { setFileError(''); setText(e.target.value) }} />
      <div className="row">
        {active && error ? <p id="enrollmentError" role="alert">{error}</p> : result?.summary ?
          <p aria-live="polite">共 {number(result.rows.length)} 条，补选 {number(result.summary.added)} 条，退选 {number(result.summary.dropped)} 条。
            {!!result.summary.fresh.size && <span className="enrollment-warning">含 {number(result.summary.fresh.size)} 个全校新编号，请核对。</span>}
          </p> : <p>{reading ? '正在读取文件…' : 'UTF-8 编码，最多 4 MiB。任一行有误时整批保留在输入框。'}</p>}
        <button id="enrollmentImport" disabled={!result?.rows || !!error || reading} onClick={() => {
          if (!result?.rows || error || reading) return
          append(result.rows)
          setText('')
        }}><Plus />批量加入清单</button>
      </div>
    </div>
  )
}

const pageSize = 20

export default function EnrollmentEditor({ current, changes, onSave, onClose }: Props) {
  const index = useMemo(() => enrollmentIndex(current), [current])
  const [batch, setBatch] = useState(false)
  const [rows, setRows] = useState(changes)
  const [history, setHistory] = useState<EnrollmentChange[][]>([])
  const [page, setPage] = useState(0)
  const { queued, invalid, valid, summary } = useMemo(() => inspectQueue(index, rows), [index, rows])
  const pages = Math.ceil(rows.length / pageSize)
  const visible = rows.slice(page * pageSize, (page + 1) * pageSize)

  function replace(next: EnrollmentChange[], target = 0) {
    setHistory(stack => [...stack.slice(-19), rows])
    setRows(next)
    setPage(target)
  }
  function append(incoming: EnrollmentChange[]) {
    replace([...rows, ...incoming], Math.floor(rows.length / pageSize))
  }
  function undo() {
    const previous = history.at(-1)
    if (!previous) return
    setHistory(stack => stack.slice(0, -1))
    setRows(previous)
    setPage(0)
  }
  const inputProps = { index, queued, append }
  return (
    <Dialog id="enrollmentEditor" title="选课变更" onClose={onClose}>
      <p>清单最多 5,000 条，统一保存后才会更新各院名册。补退选使用原任务编号，自动包含所有临时课次。</p>
      <div className="segmented" role="group" aria-label="录入方式">
        <button id="enrollmentManual" aria-pressed={!batch} onClick={() => setBatch(false)}><UserRound />逐条录入</button>
        <button id="enrollmentBatch" aria-pressed={batch} onClick={() => setBatch(true)}><FileUp />批量导入</button>
      </div>
      <div hidden={batch}><ManualInput {...inputProps} active={!batch} /></div>
      <div hidden={!batch}><BatchInput {...inputProps} active={batch} /></div>
      <div className="row enrollment-head">
        <h3>待变更清单 · {number(rows.length)} 条</h3>
        <button className="link" id="enrollmentUndo" disabled={!history.length} onClick={undo}><Undo2 />撤销</button>
        <button className="link" id="enrollmentClear" disabled={!rows.length} onClick={() => replace([])}><Trash2 />清空</button>
      </div>
      {!rows.length ? <p className="enrollment-empty">清单为空。添加后可在这里核对课程和学生编号。</p> : <>
        {!!invalid.size && <div className="row enrollment-invalid" id="enrollmentInvalid" role="alert">
          <span>有 {number(invalid.size)} 条变更与当前课表不符，请先移除并重新核对。</span>
          <button className="link" id="enrollmentRemoveInvalid" onClick={() => replace(valid)}>移除失效项</button>
        </div>}
        <div className="enrollment-list">
          <table id="enrollmentList" aria-label="待变更清单">
            <thead><tr><th>操作</th><th>学生编号</th><th>学院与任务</th><th>课程与教师</th><th>当前安排</th><th>移除</th></tr></thead>
            <tbody>{visible.map((row, i) => {
              const entry = index.departments.get(row.department_id)
              const task = entry?.tasks.get(row.lesson_id)
              const student = index.students.roster.get(row.student_id)?.get(row.department_id)
              return (
                <tr key={changeKey(row)}>
                  <td><span className={'enrollment-tag ' + row.action}>{row.action === 'add' ? '补选' : '退选'}</span></td>
                  <th scope="row">{row.student_id}
                    {summary.fresh.has(row.student_id) && <small>全校新编号</small>}
                    {student && summary.removed.has(student) && <small>退完本院课程</small>}
                  </th>
                  <td>{entry?.department.name ?? '学院未参与'}<small>{row.lesson_id}</small></td>
                  <td>{task?.course ?? '任务已移除'}<small>{task?.teacher}</small></td>
                  <td>{invalid.has(row) ? <span className="enrollment-warning">{invalid.get(row)}</span>
                    : entry && task ? <>{currentSlot(entry.department, task, false)}<small>{entry.department.assignments[task.id].room}</small></> : '—'}</td>
                  <td><button className="link enrollment-remove" aria-label={'移除 ' + row.student_id + ' 的 ' + row.lesson_id}
                    onClick={() => replace(rows.filter((_, j) => j !== page * pageSize + i),
                      visible.length === 1 && page > 0 ? page - 1 : page)}><Trash2 /></button></td>
                </tr>
              )
            })}</tbody>
          </table>
        </div>
        <div className="row enrollment-pages">
          <p aria-live="polite">{invalid.size ? '有效变更' : ''}涉及 {number(summary.students)} 名学生，补选 {number(summary.added)} 条，退选 {number(summary.dropped)} 条。</p>
          {pages > 1 && <div className="row">
            <button aria-label="上一页" disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft /></button>
            <span>{page + 1} / {pages}</span>
            <button aria-label="下一页" disabled={page === pages - 1} onClick={() => setPage(page + 1)}><ChevronRight /></button>
          </div>}
        </div>
        {!!(summary.fresh.size || summary.removed.size) && <p className="enrollment-warning">
          {!!summary.fresh.size && '将新增 ' + number(summary.fresh.size) + ' 个全校学生编号，请核对。'}
          {!!summary.removed.size && '有 ' + number(summary.removed.size) + ' 条无班级学生登记将在退完本院课程后移除。'}
        </p>}
      </>}
      <footer>
        <button onClick={onClose}>取消</button>
        <button className="primary" id="enrollmentSave" disabled={rows === changes || !!invalid.size} onClick={() => onSave(rows)}>保留变更</button>
      </footer>
    </Dialog>
  )
}
