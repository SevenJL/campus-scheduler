import { useState } from 'react'
import { Check, ChevronRight, Footprints, RotateCcw, Sparkles, UsersRound } from 'lucide-react'
import type { Report, Weights } from '@campus/contracts'
import { number, pct, walking } from '../../lib/format'

interface MetricsProps { report: Report; comparable: boolean; onReview: () => void; online: boolean }

export function Metrics({ report, comparable, onReview, online }: MetricsProps) {
  return (
    <section className="panel analytics">
      <div className="heading"><h2>{online ? '学院概览' : '全校概览'}</h2><span id="status"><Check />硬约束通过</span></div>
      <div className="metrics">
        <div><span><UsersRound />教师满意度</span><strong id="mean">{pct(report.satisfaction)}</strong></div>
        <div><span><Footprints />平均转场步行</span><strong id="walking">{walking(report)}</strong></div>
      </div>
      <dl id="details">
        <dt>最低教师满意度</dt><dd>{pct(report.worst)}</dd>
        <dt>转场紧张</dt><dd>{number(report.tight)} 人次</dd>
        <dt>学生空档</dt><dd>{number(report.idle)} 人节</dd>
      </dl>
      <button id="attention" className="link" onClick={onReview}>
        {comparable ? '对比上次结果与排课提示' :
          report.notes.length ? '查看 ' + report.notes.length + ' 条排课提示' : '查看指标说明'}
        <ChevronRight />
      </button>
    </section>
  )
}

const factors = [['teacher', '教师意愿'], ['travel', '学生少走路'], ['rhythm', '课程节奏']] as const

type TuningProps = { weights: Weights; onApply: (draft: Weights) => void; readOnly: boolean; sample: boolean }

export function Tuning({ weights, onApply, readOnly, sample }: TuningProps) {
  const [draft, setDraft] = useState(weights)
  const dirty = factors.some(([key]) => draft[key] !== weights[key])
  return (
    <section className="panel tuning">
      <div className="heading">
        <h2>优化侧重</h2>
        {!readOnly && <button className="link" id="reset" onClick={() => setDraft(weights)} disabled={!dirty}>
          <RotateCcw />还原权重
        </button>}
      </div>
      {factors.map(([key, label]) => (
        <label key={key}>{label}<output htmlFor={key}>{draft[key]}</output>
          <input id={key} type="range" min={0} max={10} value={draft[key]} aria-label={label} disabled={readOnly}
            onChange={e => setDraft({ ...draft, [key]: Number(e.target.value) })} />
        </label>
      ))}
      <p>{sample && !readOnly ? '可在「排课数据」导入 Excel 或 JSON。排课成功后会保存为学院课表。'
        : '权重越高，排课时越优先考虑。已锁定的课程保持不变。'}</p>
      {!readOnly && <button id="solve" className="primary" onClick={() => onApply(draft)}>
        <Sparkles />{sample ? '用示例排课并保存' : '重新排课'}
      </button>}
    </section>
  )
}
