import { useRef, useState } from 'react'
import { Download, FileSpreadsheet, FolderOpen } from 'lucide-react'
import type { Project, School } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { download } from '../../lib/format'
import { message, type Workbook } from '../../services/server'

type Props = {
  project: Project
  sample: School
  onClose: () => void
  onApply: (draft: School) => Promise<void>
  workbook?: Workbook
}

export default function DataDialog({ project, sample, onClose, onApply, workbook }: Props) {
  const [draft, setDraft] = useState(() => JSON.stringify(project.school, null, 2))
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const sheet = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState('')

  function edit(value: string) {
    setError('')
    setPreview('')
    setDraft(value)
  }

  async function read(file: File) {
    setReading(true)
    try {
      const text = (await file.text()).replace(/^\uFEFF/, '')
      edit(text)
      try {
        const data = JSON.parse(text)
        if (data && typeof data === 'object' && !Array.isArray(data)) {
          setPreview(`已读取 ${Array.isArray(data.students) ? data.students.length : 0} 位学生的选课记录，尚未保存。`)
        }
      } catch {
        setError('JSON 格式有误，请检查括号、逗号和引号。')
      }
    } catch (e) {
      setError(`无法读取 ${file.name}。${String(e)}`)
    } finally {
      setReading(false)
    }
  }

  function parse() {
    let data: unknown
    try {
      data = JSON.parse(draft)
    } catch (e) {
      setError(`JSON 格式有误，请检查括号、逗号和引号。${String(e)}`)
      return
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      setError('需要一份学校配置对象。可载入示例查看数据格式。')
      return
    }
    // Rust validates the schema and fills in defaults for older exports.
    return data as School
  }

  async function excel(file?: File) {
    if (!workbook) return
    setError('')
    setReading(true)
    try {
      if (file) {
        if (file.size > 4 * 1024 * 1024) throw new Error('工作簿大小不能超过 4 MiB。')
        const data = await workbook.importFile(file)
        edit(JSON.stringify(data, null, 2))
        setPreview(`已读取 ${data.teachers.length} 位教师、${data.groups.length} 个班级、${data.rooms.length} 间教室、${data.lessons.length} 个任务、${data.students?.length ?? 0} 位学生，尚未保存。`)
      } else {
        const data = parse()
        if (data) download(await workbook.exportFile(data), '', '排课数据.xlsx')
      }
    } catch (e) {
      setError(message(e))
    } finally {
      setReading(false)
    }
  }

  return (
    <Dialog id="editor" title="排课数据" onClose={onClose}>
      <p>{workbook ? 'Excel 或 JSON 可导入整份配置及学生选课。工作簿会上传到服务器解析，限 4 MiB。应用后重排未锁定的课程并保存至当前学院。'
        : 'JSON 包含配置、学生选课、偏好与锁定安排。应用后会重排未锁定的课程，本机保留最近 30 个版本。'}
        请使用全校一致的匿名学生编号。仅追加选课请到「基础数据」导入 CSV。</p>
      <div className="row data-tools">
        {workbook && <>
          <input id="excelFile" type="file" hidden ref={sheet} accept=".xlsx" disabled={reading} onChange={e => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void excel(file)
          }} />
          <button id="excelImport" disabled={reading} onClick={() => sheet.current?.click()}>
            <FileSpreadsheet />导入 Excel
          </button>
          <button id="excelExport" disabled={reading} onClick={() => excel()}><Download />下载 Excel</button>
        </>}
        <input id="file" type="file" ref={picker} hidden accept=".json,application/json" onChange={e => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void read(file)
        }} />
        <button id="openFile" disabled={reading} onClick={() => picker.current?.click()}>
          <FolderOpen size={16} aria-hidden />打开 JSON
        </button>
        <button id="download" disabled={reading} onClick={() => download(draft, 'application/json', '排课配置.json')}>
          <Download size={16} aria-hidden />下载 JSON
        </button>
        <button id="example" disabled={reading} onClick={() => edit(JSON.stringify(sample, null, 2))}>载入示例</button>
      </div>
      {(reading || preview) && <p role="status">{reading ? '正在处理文件…' : preview}</p>}
      <textarea id="json" spellCheck={false} aria-label="排课数据 JSON" readOnly={reading}
        aria-invalid={!!error} aria-describedby={error ? 'jsonError' : undefined}
        value={draft} onChange={e => edit(e.target.value)} />
      {error && <p id="jsonError" role="alert">{error}</p>}
      <footer>
        <button className="close" onClick={onClose}>取消</button>
        <button className="primary" id="applyData" disabled={reading || !!error} onClick={() => {
          const data = parse()
          if (data) void onApply(data)
        }}>应用并排课</button>
      </footer>
    </Dialog>
  )
}
