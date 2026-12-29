import { useMemo, useState } from 'react'
import { Pencil, Plus, Search, Trash2, Undo2, Upload } from 'lucide-react'
import type { Project, School } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { deletionBlock, rows, sections, type Section } from './catalog'
import RecordEditor from './RecordEditor'
import StudentImport from './StudentImport'
import './directory.css'

interface Props {
  project: Project
  onClose: () => void
  onApply: (draft: School) => Promise<void>
}

type Action = { kind: 'edit' | 'delete'; index: number } | { kind: 'discard' | 'import' } | null

export default function DirectoryDialog({ project, onClose, onApply }: Props) {
  const [draft, setDraft] = useState(project.school)
  const [previous, setPrevious] = useState<School | null>(null)
  const [section, setSection] = useState<Section>('groups')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [action, setAction] = useState<Action>(null)
  const { label, columns, max } = sections[section]
  const records = useMemo(() => rows(draft, section), [draft, section])
  const keyword = query.trim().toLowerCase()
  const filtered = useMemo(() => records.map((cells, i) => ({ cells, i }))
    .filter(row => !keyword || row.cells.some(cell => cell.toLowerCase().includes(keyword))), [records, keyword])
  const pageSize = section === 'students' ? 50 : max
  const pages = Math.ceil(filtered.length / pageSize)
  const dirty = draft !== project.school
  const close = () => setAction(null)
  const dismiss = () => dirty ? setAction({ kind: 'discard' }) : onClose()

  function search(value: string) {
    setPage(0)
    setQuery(value)
  }

  function stage(next: School) {
    setPrevious(draft)
    setDraft(next)
    search('')
    close()
  }

  function remove(index: number) {
    if (deletionBlock(draft, section, index)) return
    const next = structuredClone(draft)
    next[section]?.splice(index, 1)
    stage(next)
  }

  const tabs = (
    <div className="segmented" aria-label="数据分类" role="group">
      {(Object.keys(sections) as Section[]).map(key => (
        <button key={key} data-tab={key} aria-pressed={section === key}
          onClick={() => { setSection(key); search('') }}>
          {sections[key].label} {draft[key]?.length ?? 0}
        </button>
      ))}
    </div>
  )
  const reason = action?.kind === 'delete' ? deletionBlock(draft, section, action.index) : ''

  return (
    <Dialog id="directoryDialog" title="基础数据" toolbar={tabs} onClose={dismiss}>
      <div className="row directory-tools">
        <label>
          <Search />
          <input id="directoryQuery" type="search" aria-label={'搜索' + label} placeholder={'搜索' + label}
            value={query} onChange={event => search(event.target.value)} />
        </label>
        <span>{filtered.length} / {records.length} 条</span>
        {section === 'students' && <button id="importStudents" disabled={records.length >= max}
          onClick={() => setAction({ kind: 'import' })}><Upload />导入 CSV</button>}
        <button id="addEntry" disabled={records.length >= max} title={'最多 ' + max + ' 条'}
          onClick={() => setAction({ kind: 'edit', index: records.length })}><Plus />新增{label}</button>
      </div>
      <div className="directory-grid" key={section + page}>
        <table aria-label={label + '列表'}>
          <thead>
            <tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}<th scope="col">操作</th></tr>
          </thead>
          <tbody id="directoryList">
            {filtered.slice(page * pageSize, (page + 1) * pageSize).map(({ cells, i }) => (
              <tr key={cells[0]} data-index={i}>
                {cells.map((cell, j) => <td key={j}>{cell}</td>)}
                <td>
                  <button data-edit aria-label={'编辑 ' + cells[0]} className="link"
                    onClick={() => setAction({ kind: 'edit', index: i })}><Pencil />编辑</button>
                  <button data-delete aria-label={'删除 ' + cells[0]} className="link"
                    onClick={() => setAction({ kind: 'delete', index: i })}><Trash2 />删除</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!filtered.length && <p>{section === 'students' && !records.length
          ? '还没有学生。可新增个人选课，或导入 CSV 批量登记。'
          : '没有匹配的' + label + '，请更换关键词。'}</p>}
      </div>
      <footer>
        <span role="status">{dirty ? '草稿已修改，排课成功后生效。' : '可先编辑多条记录，再统一排课。'}</span>
        {pages > 1 && <div className="row">
          <button className="link" disabled={!page} onClick={() => setPage(page - 1)}>上一页</button>
          {page + 1} / {pages}
          <button className="link" disabled={page + 1 === pages} onClick={() => setPage(page + 1)}>下一页</button>
        </div>}
        {previous && <button className="link" onClick={() => {
          setDraft(previous)
          setPrevious(null)
          search('')
        }}><Undo2 />撤销上一步</button>}
        <button onClick={dismiss}>取消</button>
        <button id="applyDirectory" className="primary" disabled={!dirty} onClick={() => onApply(draft)}>
          应用并排课
        </button>
      </footer>
      {action?.kind === 'edit' && (
        <RecordEditor school={draft} section={section} index={action.index} onClose={close} onSave={stage} />
      )}
      {action?.kind === 'import' && <StudentImport school={draft} onClose={close} onSave={stage} />}
      {action?.kind === 'delete' && (
        <Dialog id="deleteEntry" title={reason ? '暂时无法删除' : '删除' + label + '？'} onClose={close}>
          {reason ? <p role="alert">{reason}</p>
            : <p>将从草稿中删除「{records[action.index][0]}」。应用前可以撤销这一步。</p>}
          <footer>
            <button onClick={close}>{reason ? '返回修改' : '取消'}</button>
            {!reason && <button className="directory-danger" id="confirmEntryDelete"
              onClick={() => remove(action.index)}>确认删除</button>}
          </footer>
        </Dialog>
      )}
      {action?.kind === 'discard' && (
        <Dialog id="discardDirectory" title="放弃本次修改？" onClose={close}>
          <p>草稿尚未应用，退出后本次修改将丢失。</p>
          <footer>
            <button onClick={close}>继续编辑</button>
            <button className="directory-danger" onClick={onClose}>放弃修改</button>
          </footer>
        </Dialog>
      )}
    </Dialog>
  )
}
