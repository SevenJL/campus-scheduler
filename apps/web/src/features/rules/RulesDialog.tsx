import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, RotateCcw } from 'lucide-react'
import type { Report, Rule, RuleKind, RuleResult, SchedulerService, School } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { RuleEditor } from './RuleEditor'
import { createRule, forTeacher, isMinimum, kinds, maxRules, options } from './ruleOptions'
import './rules.css'

interface RulesProps {
  school: School
  report: Report
  sample: School
  service: SchedulerService
  onClose: () => void
  onApply: (draft: School) => Promise<void>
}

interface IntensityProps {
  courses: string[]
  values: School['intensity']
  enabled: boolean
  onChange: (values: School['intensity']) => void
  onConfigure: () => void
}

function IntensityPanel({ courses, values, enabled, onChange, onConfigure }: IntensityProps) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const filtered = courses.filter(course => course.toLowerCase().includes(term))
  return (
    <section id="intensityPanel">
      <div className="row">
        <div>
          <strong>每门课的学习强度</strong>
          <p>每大节按 1 至 5 分计，默认 3 分。
            <button className="link" id="configureIntensity" onClick={onConfigure}>
              {enabled ? '查看每日总强度规则' : '尚未启用每日总强度规则，前往设置'}
            </button>
          </p>
        </div>
        <input id="courseQuery" type="search" placeholder="搜索课程" aria-label="搜索课程"
          value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <div id="intensityList">
        {filtered.map(name => (
          <div className="row" key={name}>
            <span>{name}</span>
            <div className="segmented" role="group" aria-label={name + '的学习强度'}>
              {[1, 2, 3, 4, 5].map(score => (
                <button key={score} aria-label={score + ' 分'}
                  aria-pressed={score === (Object.hasOwn(values, name) ? values[name] : 3)}
                  onClick={() => onChange({ ...values, [name]: score })}>{score}</button>
              ))}
            </div>
          </div>
        ))}
        {filtered.length === 0 && <p>没有匹配的课程</p>}
      </div>
    </section>
  )
}

function ruleScope(rule: Rule) {
  const all = forTeacher(rule.kind) ? '全部教师' : '全部班级'
  return [rule.targets.join('、') || all, rule.courses.join('、')].filter(Boolean).join(' · ')
}

export default function RulesDialog({ school, report, sample, service, onClose, onApply }: RulesProps) {
  const [draft, setDraft] = useState(school)
  const [selected, setSelected] = useState(0)
  const [intensity, setIntensity] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const [check, setCheck] = useState<{ preview: boolean; items: RuleResult[] } | null>(
    { preview: false, items: report.rule_results },
  )
  const request = useRef(0)
  const selectedButton = useRef<HTMLButtonElement>(null)
  const courseNames = useMemo(() => [...new Set(school.lessons.map(l => l.course))], [school.lessons])
  const rows = useMemo(() => new Map(check?.items.map(r => [r.id, r])), [check])
  const active = draft.rules.filter(rule => rule.enabled)
  const hitCount = active.filter(rule => rows.get(rule.id)?.violations).length
  const intensityIndex = draft.rules.findIndex(rule => rule.kind === 'daily_intensity' && rule.enabled)
  const atLimit = draft.rules.length >= maxRules
  const current = draft.rules[selected]
  const status = hitCount ? hitCount + ' 条规则未完全满足'
    : active.length ? '已满足全部启用规则' : '未启用附加规则'

  useEffect(() => {
    selectedButton.current?.scrollIntoView({ block: 'nearest' })
  }, [current?.id, intensity])

  function edit(fields: Partial<School>) {
    // An edit supersedes any in-flight check, even if the same rule remains selected.
    request.current++
    setChecking(false)
    setCheck(null)
    setError('')
    setDraft({ ...draft, ...fields })
  }

  function replaceRule(index: number, change: Partial<Rule>) {
    edit({ rules: draft.rules.map((rule, i) => i === index ? { ...rule, ...change } : rule) })
  }

  function addRule(kind: RuleKind) {
    if (atLimit) {
      setError('最多可设置 128 条规则，请先删除一条。')
      return
    }
    edit({ rules: [...draft.rules, createRule(draft.rules, kind)] })
    setSelected(draft.rules.length)
  }

  function removeRule() {
    const rules = draft.rules.filter((_, index) => index !== selected)
    edit({ rules })
    setSelected(Math.max(0, Math.min(selected, rules.length - 1)))
  }

  function configureIntensity() {
    setIntensity(false)
    const index = intensityIndex >= 0 ? intensityIndex : draft.rules.findIndex(rule => rule.kind === 'daily_intensity')
    if (index < 0) addRule('daily_intensity')
    else setSelected(index)
  }

  async function inspect() {
    const id = ++request.current
    setChecking(true)
    setError('')
    try {
      const items = await service.inspectRules(draft, report.assignments)
      if (id !== request.current) return
      setCheck({ preview: true, items })
      if (intensity && intensityIndex >= 0) setSelected(intensityIndex)
      setIntensity(false)
    } catch (err) {
      if (id === request.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (id === request.current) setChecking(false)
    }
  }

  const toolbar = (
    <div className="segmented" role="group" aria-label="设置内容">
      <button id="rulesTab" aria-pressed={!intensity} onClick={() => setIntensity(false)}>排课规则</button>
      <button id="intensityTab" aria-pressed={intensity} onClick={() => setIntensity(true)}>课程强度</button>
    </div>
  )

  return (
    <Dialog id="rulesDialog" title="约束中心" onClose={onClose} toolbar={toolbar}>
      {intensity ? (
        <IntensityPanel courses={courseNames} values={draft.intensity}
          enabled={intensityIndex >= 0}
          onChange={values => edit({ intensity: values })} onConfigure={configureIntensity} />
      ) : (
        <div id="rulesPanel">
          <section aria-label="规则列表">
            <div className="row">
              <strong id="rulesCount">已启用 {active.length} / {draft.rules.length}</strong>
              <button id="ruleAdd" disabled={atLimit} title={atLimit ? '最多可设置 128 条规则' : undefined}
                onClick={() => addRule(kinds.find(kind => !draft.rules.some(r => r.kind === kind)) ?? 'student_daily')}>
                <Plus size={15} />新增规则
              </button>
            </div>
            <div id="rulesList">
              {draft.rules.map((rule, index) => {
                const { name, unit } = options[rule.kind]
                const scope = ruleScope(rule)
                const count = rows.get(rule.id)?.violations
                const impact = !rule.enabled ? '已停用' : count == null ? '待检查'
                  : count ? count.toLocaleString('zh-CN') + ' 次' : '符合'
                return (
                  <div className="rule-item" data-index={index} data-enabled={rule.enabled} key={rule.id}>
                    <button role="switch" aria-label={'启用第 ' + (index + 1) + ' 条' + name}
                      aria-checked={rule.enabled} onClick={() => replaceRule(index, { enabled: !rule.enabled })} />
                    <button className="rule-select" aria-pressed={index === selected}
                      ref={index === selected ? selectedButton : null} onClick={() => setSelected(index)}>
                      <b>{name} <small>{rule.level === 'soft' ? '软' : '硬'}</small></b>
                      <span title={scope}>{isMinimum(rule.kind) ? '≥' : '≤'} {rule.limit} {unit} · {scope}</span>
                      <em className={count && rule.enabled ? 'rule-warn' : ''}>{impact}</em>
                    </button>
                  </div>
                )
              })}
            </div>
            <button className="link" id="rulesReset" onClick={() => setResetting(true)}>
              <RotateCcw size={14} />恢复默认规则
            </button>
          </section>
          {current ? (
            <RuleEditor key={current.id} rule={current} school={draft} courseNames={courseNames}
              result={rows.get(current.id)} preview={!!check?.preview}
              onChange={fields => replaceRule(selected, fields)} onDelete={removeRule} />
          ) : (
            <section id="noRules">
              <h3>尚未设置规则</h3>
              <p>教师禁排、时段冲突、每日上限、教室要求与转场可达性仍然生效。</p>
            </section>
          )}
        </div>
      )}
      <footer>
        <span id="rulesStatus" role="status">
          {check ? (check.preview ? '草稿试算 · 课表未变' : '当前课表') + ' · ' + status
            : '草稿已修改，可先检查现有课表。'}
        </span>
        <button className="close" onClick={onClose}>取消</button>
        <button id="inspectRules" title="按草稿规则检查现有安排，不移动课程" disabled={checking}
          onClick={inspect}>{checking ? '检查中…' : '检查当前课表'}</button>
        <button id="applyRules" className="primary" disabled={checking}
          onClick={() => onApply(draft)}>应用并排课</button>
      </footer>
      {resetting && (
        <Dialog id="confirmRulesReset" title="恢复默认规则？" onClose={() => setResetting(false)}>
          <p>这将替换草稿中的全部规则，课程强度保持不变。点击「应用并排课」后生效。</p>
          <footer>
            <button className="close" onClick={() => setResetting(false)}>取消</button>
            <button className="primary" id="confirmReset" onClick={() => {
              edit({ rules: sample.rules })
              setSelected(0)
              setResetting(false)
            }}>恢复默认规则</button>
          </footer>
        </Dialog>
      )}
      {error && (
        <Dialog id="rulesError" title="无法完成规则检查" onClose={() => setError('')}>
          <p>{error}</p>
          <footer><button className="primary" onClick={() => setError('')}>返回修改</button></footer>
        </Dialog>
      )}
    </Dialog>
  )
}
