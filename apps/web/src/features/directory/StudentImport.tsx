import { useMemo, useRef, useState } from 'react'
import { Download, FolderOpen } from 'lucide-react'
import type { School } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { download } from '../../lib/format'
import { csvHeader, readStudents } from './students'

const maxBytes = 4 * 1024 * 1024
const overSize = 'CSV 不能超过 4 MiB，请分批导入。'

interface Props {
  school: School
  onClose: () => void
  onSave: (school: School) => void
}

export default function StudentImport({ school, onClose, onSave }: Props) {
  const picker = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const preview = useMemo(() => {
    if (!text) return null
    try {
      if (new TextEncoder().encode(text).length > maxBytes) throw new Error(overSize)
      return { students: readStudents(school, text) }
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) }
    }
  }, [school, text])

  async function load(file: File) {
    setText('')
    setError('')
    setReading(true)
    try {
      if (file.size > maxBytes) return setError(overSize)
      const decoder = new TextDecoder('utf-8', { fatal: true })
      setText(decoder.decode(await file.arrayBuffer()))
    } catch {
      setError('读取失败，请确认文件为 UTF-8 编码的 CSV。')
    } finally {
      setReading(false)
    }
  }

  const entries = preview?.students
  const issue = error || preview?.error
  return (
    <Dialog id="studentImport" title="批量导入学生选课" onClose={onClose}>
      <p>每行一位学生。使用全校一致的匿名编号，保留前导零。学生自动参加所属班级的课程，外院学生的班级留空。多个本院任务编号用英文逗号分隔，整列加英文双引号。</p>
      <div className="row">
        <input hidden id="studentFile" type="file" accept=".csv,text/csv" ref={picker} onChange={e => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void load(file)
        }} />
        <button disabled={reading} onClick={() => picker.current?.click()}><FolderOpen />选择 CSV</button>
        <button className="link" onClick={() => download('\uFEFF' + csvHeader + '\r\n', 'text/csv;charset=utf-8', '学生选课模板.csv')}>
          <Download />下载空白模板
        </button>
      </div>
      <label htmlFor="studentCsv">也可以直接粘贴 CSV（含表头）</label>
      <textarea id="studentCsv" spellCheck={false} autoComplete="off" readOnly={reading}
        value={text} placeholder={csvHeader + '\n0001,计科一班,\n0002,,"A01,B02"'}
        aria-invalid={!!issue} onChange={e => { setError(''); setText(e.target.value) }} />
      {issue && <p role="alert">{issue}</p>}
      {entries && <>
        <p role="status">将新增 {entries.length} 位学生，导入后共 {(school.students?.length ?? 0) + entries.length} 位。预览前 {Math.min(3, entries.length)} 条。</p>
        <table aria-label="导入预览">
          <thead><tr><th>学生编号</th><th>所属班级</th><th>选课任务编号</th></tr></thead>
          <tbody>{entries.slice(0, 3).map(student => <tr key={student.id}>
            <td>{student.id}</td><td>{student.group || '无'}</td><td>{student.lessons.join('、') || '仅随班上课'}</td>
          </tr>)}</tbody>
        </table>
      </>}
      {!issue && !entries && <p role="status">{reading ? '正在读取…' : 'UTF-8 编码，最多 4 MiB。仅追加新记录，遇到重复编号会停止整批导入。'}</p>}
      <footer>
        <button onClick={onClose}>取消</button>
        <button className="primary" id="stageStudents" disabled={!entries || reading}
          onClick={() => entries && onSave({ ...school, students: [...(school.students ?? []), ...entries] })}>
          追加到草稿
        </button>
      </footer>
    </Dialog>
  )
}
