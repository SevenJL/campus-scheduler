import { useEffect, useState } from 'react'
import { CircleCheck } from 'lucide-react'
import type { Project, SchedulerService, Summary } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { number, pct, walking } from '../../lib/format'

type Props = {
  project: Project
  service: SchedulerService
  onClose: () => void
  onRestore: (project: Project) => Promise<void>
  online: boolean
  readOnly: boolean
}

function Snapshot({ project }: { project: Project }) {
  const { school, report } = project
  const active = school.rules.filter(rule => rule.enabled)
  const hard = active.filter(rule => rule.level === 'hard').length
  return (
    <>
      <h3>{school.title}</h3>
      <p>{school.weeks} 周 · {school.lessons.length} 个教学任务 · {school.teachers.length} 位教师</p>
      <dl>
        <dt>已启用规则</dt><dd>{hard} 条硬约束 · {active.length - hard} 条软约束</dd>
        <dt>锁定课次</dt><dd>{school.lessons.filter(l => l.lock).length}</dd>
        <dt>教师满意度</dt><dd>{pct(report.satisfaction)}</dd>
        <dt>最低满意度</dt><dd>{pct(report.worst)}</dd>
        <dt>平均转场步行</dt><dd>{walking(report)}</dd>
        <dt>紧张转场</dt><dd>{number(report.tight)} 人次</dd>
        <dt>学生空档</dt><dd>{number(report.idle)} 人节</dd>
      </dl>
      <p className="history-verified"><CircleCheck size={16} aria-hidden />已重新检查全部硬约束</p>
    </>
  )
}

export default function HistoryDialog({ project, service, onClose, onRestore, online, readOnly }: Props) {
  const [versions, setVersions] = useState<(Summary & { author?: string })[] | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const [preview, setPreview] = useState<Project | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let stale = false
    service.listHistory().then(rows => {
      if (stale) return
      setVersions(rows)
      setSelected(rows[0]?.id ?? null)
    }).catch(e => { if (!stale) setError(String(e)) })
    return () => { stale = true }
  }, [service])

  useEffect(() => {
    if (selected === null) return
    // A late response must never replace the newly selected snapshot.
    let stale = false
    service.loadPlan(selected).then(snapshot => {
      if (stale) return
      if (snapshot) setPreview(snapshot)
      else setError('此版本已不在历史中，请关闭后重新打开。')
    }).catch(e => { if (!stale) setError(String(e)) })
    return () => { stale = true }
  }, [service, selected])

  function select(id: number) {
    if (id === selected) return
    setSelected(id)
    setPreview(null)
    setError('')
  }

  return (
    <Dialog id="historyDialog" title="历史版本" onClose={onClose}>
      <p>{online ? '保留本学院最近 30 个版本。' : '本机保留最近 30 个版本。'}
        {readOnly ? '选择版本可查看当时的排课指标。' : '恢复时会一并使用当时的课程安排、教师偏好和约束规则。'}</p>
      <div className="history-layout">
        <div id="historyList" role="group" aria-label="已保存的版本">
          {versions?.map(v => (
            <button key={v.id} data-id={v.id} aria-pressed={selected === v.id} onClick={() => select(v.id)}>
              <strong>版本 {v.id}{v.id === project.version ? ' · 当前' : ''}</strong>
              <span title={v.title}>{v.title}</span>
              {v.author && <span title={v.author}>提交人 · {v.author}</span>}
              <small>{new Date(v.saved_at).toLocaleString('zh-CN', { hour12: false })}</small>
            </button>
          ))}
        </div>
        <section id="historyPreview" aria-live="polite">
          {error ? <p role="alert">{error}</p>
            : !versions ? <p>正在读取历史版本…</p>
            : !versions.length ? <p>尚无保存的方案。排课成功后将自动保存。</p>
            : !preview ? <p>正在检查保存的课表…</p>
            : <Snapshot project={preview} />}
        </section>
      </div>
      <footer>
        <button className="close" onClick={onClose}>{readOnly ? '关闭' : '取消'}</button>
        {!readOnly && <button id="applyHistory" className="primary"
          disabled={!preview || preview.version !== selected || selected === project.version}
          onClick={() => preview && onRestore(preview)}>恢复此版本</button>}
      </footer>
    </Dialog>
  )
}
