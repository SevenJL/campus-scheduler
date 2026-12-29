import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { Rule, RuleKind, RuleResult, School } from '@campus/contracts'
import { forTeacher, isMinimum, kinds, options } from './ruleOptions'

interface ScopeProps {
  field: 'courses' | 'targets'
  label: string
  names: string[]
  selected: string[]
  onSelect: (names: string[]) => void
}

function Scope({ field, label, names, selected, onSelect }: ScopeProps) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const chosen = new Set(selected)
  const choices = names.map((name, index) => ({ name, index }))
    .filter(item => item.name.toLowerCase().includes(term))

  function toggle(name: string) {
    onSelect(chosen.has(name) ? selected.filter(value => value !== name) : [...selected, name])
  }

  return (
    <section data-scope={field} aria-label={'适用' + label}>
      <div className="row">
        适用{label}
        <button className="link" aria-label={'不限' + label} aria-pressed={!chosen.size}
          onClick={() => onSelect([])}>不限</button>
        <span>{chosen.size > 0 && '已选 ' + chosen.size}</span>
        {names.length > 12 && (
          <input type="search" aria-label={'筛选' + label} placeholder={'筛选' + label}
            value={query} onChange={event => setQuery(event.target.value)} />
        )}
      </div>
      <div className="rule-choices">
        {choices.map(({ name, index }) => (
          <label key={name}>
            <input type="checkbox" data-index={index} checked={chosen.has(name)} onChange={() => toggle(name)} />
            <span>{name}</span>
          </label>
        ))}
      </div>
      {choices.length === 0 && <p>未找到匹配的{label}</p>}
    </section>
  )
}

interface ImpactProps {
  rule: Rule
  result?: RuleResult
  preview: boolean
}

function Impact({ rule, result, preview }: ImpactProps) {
  if (!rule.enabled) return <>此规则已停用。打开左侧对应开关后，才会参与排课与检查。</>
  if (!result) return <>检查当前课表，查看这条规则影响的课次与人数。</>
  const { violations, affected, penalty, examples } = result
  const cost = penalty > 0 && penalty < 0.001 ? '<0.001' : penalty.toLocaleString('zh-CN', { maximumFractionDigits: 3 })
  return (
    <>
      <strong className={violations ? 'rule-warn' : ''}>
        {preview ? '草稿试算' : '当前课表'} · 全学期违反 {violations.toLocaleString('zh-CN')} 次
      </strong>
      <span>影响 {affected.toLocaleString('zh-CN')} 人次{rule.level === 'soft' && ' · 加权扣分 ' + cost}</span>
      {examples.length > 0 && <ul>{examples.map((text, index) => <li key={index}>{text}</li>)}</ul>}
    </>
  )
}

interface RuleEditorProps extends ImpactProps {
  school: School
  courseNames: string[]
  onChange: (change: Partial<Rule>) => void
  onDelete: () => void
}

export function RuleEditor({ rule, school, courseNames, result, preview, onChange, onDelete }: RuleEditorProps) {
  const { min, max, unit, hint } = options[rule.kind]
  const teachers = forTeacher(rule.kind)
  const hard = rule.level === 'hard'
  const { weights } = school
  const category = teachers ? '教师意愿' : rule.kind === 'student_margin' ? '学生少走路' : '课程节奏'
  const totalWeight = teachers ? weights.teacher : rule.kind === 'student_margin' ? weights.travel : weights.rhythm

  function changeKind(kind: RuleKind) {
    onChange({
      kind,
      limit: options[kind].initial,
      targets: teachers === forTeacher(kind) ? rule.targets : [],
      courses: [],
    })
  }

  return (
    <section id="ruleDetails" aria-label="规则编辑">
      <div className="row">
        <label htmlFor="ruleKind">规则类型</label>
        <select id="ruleKind" value={rule.kind} onChange={event => changeKind(event.target.value as RuleKind)}>
          {kinds.map(kind => <option key={kind} value={kind}>{options[kind].name}</option>)}
        </select>
        <button className="link" id="ruleDelete" onClick={onDelete}><Trash2 size={15} />删除规则</button>
      </div>
      <p id="ruleDescription">{hint}</p>
      <div className="rule-fields">
        <label>约束等级
          <select id="ruleLevel" value={rule.level} onChange={event => onChange({ level: event.target.value as Rule['level'] })}>
            <option value="soft">软约束 · 尽量满足</option>
            <option value="hard">硬约束 · 必须满足</option>
          </select>
        </label>
        <label><span id="limitLabel">{isMinimum(rule.kind) ? '最少' : '最多'}</span>
          <select id="ruleLimit" value={rule.limit} onChange={event => onChange({ limit: Number(event.target.value) })}>
            {Array.from({ length: max - min + 1 }, (_, i) =>
              <option key={i} value={i + min}>{i + min} {unit}</option>)}
          </select>
        </label>
        <label>惩罚权重
          <select id="ruleWeight" value={rule.weight} disabled={hard}
            onChange={event => onChange({ weight: Number(event.target.value) })}>
            {Array.from({ length: 10 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
          </select>
        </label>
      </div>
      <p id="weightExplanation">
        {hard ? '必须满足这条规则才能生成课表。若排课失败，仍会保留原有安排。'
          : <>权重越高，越优先减少违规。当前「{category}」总权重为 {totalWeight}{totalWeight ? '。' : '，仅统计，本规则不计分。'}</>}
      </p>
      <div id="ruleScopes">
        <Scope key={teachers ? 'teachers' : 'groups'} field="targets" label={teachers ? '教师' : '班级'}
          names={(teachers ? school.teachers : school.groups).map(item => item.name)}
          selected={rule.targets} onSelect={targets => onChange({ targets })} />
        {rule.kind === 'course_spacing' && (
          <Scope field="courses" label="课程" names={courseNames}
            selected={rule.courses} onSelect={courses => onChange({ courses })} />
        )}
      </div>
      <div id="ruleImpact" aria-live="polite">
        <Impact rule={rule} result={result} preview={preview} />
      </div>
    </section>
  )
}
