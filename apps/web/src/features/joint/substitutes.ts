import type { Placement, TemporaryRequest } from '@campus/contracts'
import { campusRoutes, type Entry } from './schedule'
import { adjustmentMap, onLeave, slotOf, taskKey, type TemporaryIndex } from './temporary'

interface Candidate {
  name: string
  sameCourse: boolean
  preferred: boolean
  avoid: boolean
  buffer: number
  margin: number
  daily: number
  days: number
  consecutive: number
  agenda: Map<number, Placement[]>
  peak: number
  load: number
  reason?: string
}

function checkDay(index: TemporaryIndex, routes: ReturnType<typeof campusRoutes>,
  teacher: Candidate, p: Placement, week: number) {
  const schedule = teacher.agenda.get(week) ?? []
  const today = schedule.filter(item => item.day === p.day)
  if (today.some(item => item.period === p.period)) return '同一时段已有课'
  if (today.length >= teacher.daily) return '达到每日上限'
  if (new Set([p.day, ...schedule.map(item => item.day)]).size > teacher.days) return '超过每周授课天数上限'
  teacher.peak = Math.max(teacher.peak, today.length + 1)
  teacher.load += schedule.length

  today.push(p)
  today.sort((a, b) => a.period - b.period)
  let run = 1
  for (let i = 1; i < today.length; i++) {
    const prev = today[i - 1], next = today[i]
    const gap = index.periods[next.period - 1].start - index.periods[prev.period - 1].end
    run = next.period === prev.period + 1 && gap < 60 ? run + 1 : 1
    if (run > teacher.consecutive) return '超过连堂上限'
    if (prev !== p && next !== p) continue
    const from = routes?.rooms.get(prev.room), to = routes?.rooms.get(next.room)
    const walk = routes && from !== undefined && to !== undefined ? routes.walk[from][to] : Infinity
    if (!Number.isFinite(walk)) return '转场路线不明'
    const spare = gap - walk - teacher.buffer - teacher.margin
    if (spare < 0) return '转场还差 ' + (-spare) + ' 分钟'
  }
}

// Only teachers registered by the offering department are eligible. Their
// timetable, hard limits and preferences come from the whole campus.
export function substitutes(index: TemporaryIndex, entry: Entry, weeks: number[], request: TemporaryRequest) {
  const slot = slotOf(entry.assignment)
  const candidates = new Map<string, Candidate>()
  for (const { name } of entry.department.school.teachers) {
    if (name !== entry.lesson.teacher) candidates.set(name, {
      name, sameCourse: false, preferred: false, avoid: false, buffer: 0, margin: 0,
      daily: index.periods.length, days: 5, consecutive: index.periods.length,
      agenda: new Map(), peak: 0, load: 0,
    })
  }
  for (const { school } of index.active) {
    const limits = school.rules.filter(r => r.enabled && r.level === 'hard' && r.kind.startsWith('teacher_'))
    for (const t of school.teachers) {
      const c = candidates.get(t.name)
      if (!c) continue
      if (t.blocked.includes(slot)) c.reason = '教师禁排'
      c.preferred ||= t.prefer.includes(slot)
      c.avoid ||= t.avoid.includes(slot)
      c.buffer = Math.max(c.buffer, school.buffer)
      c.daily = Math.min(c.daily, t.max_daily)
      for (const rule of limits) {
        if (rule.targets.length && !rule.targets.includes(t.name)) continue
        if (rule.kind === 'teacher_daily') c.daily = Math.min(c.daily, rule.limit)
        if (rule.kind === 'teacher_days') c.days = Math.min(c.days, rule.limit)
        if (rule.kind === 'teacher_consecutive') c.consecutive = Math.min(c.consecutive, rule.limit)
        if (rule.kind === 'teacher_margin') c.margin = Math.max(c.margin, rule.limit)
      }
    }
  }

  const selected = new Set(weeks)
  const scheduled = adjustmentMap(request.adjustments ?? [])
  for (const { department, lesson, assignment } of index.tasks.values()) {
    const owner = candidates.get(lesson.teacher)
    if (owner && lesson.course === entry.lesson.course) owner.sameCourse = true
    const changes = scheduled.get(taskKey(department.id, lesson.id))
    for (const week of lesson.weeks) {
      if (!selected.has(week)) continue
      const row = changes?.get(week)
      // An automatic move has no confirmed time yet. The Rust solver will
      // fit it around the fixed substitutions at preview time.
      if (row?.mode === 'auto') continue
      const c = row?.substitute ? candidates.get(row.substitute) : owner
      if (!c) continue
      if (!row && onLeave(index, c.name, week, slotOf(assignment), request.leave)) continue
      if (!c.agenda.has(week)) c.agenda.set(week, [])
      c.agenda.get(week)!.push(row?.placement ?? assignment)
    }
  }
  const routes = campusRoutes(index.active)
  for (const c of candidates.values()) {
    if (c.reason) continue
    for (const week of weeks) {
      const issue = onLeave(index, c.name, week, slot, request.leave)
        ? '教师请假' : checkDay(index, routes, c, entry.assignment, week)
      if (issue) {
        c.reason = '第 ' + week + ' 周' + issue
        break
      }
    }
  }
  const preference = (c: Candidate) => c.avoid ? -1 : c.preferred ? 1 : 0
  const all = [...candidates.values()]
  const available = all.filter(c => !c.reason).sort((a, b) =>
    Number(b.sameCourse) - Number(a.sameCourse) || preference(b) - preference(a)
    || a.peak - b.peak || a.load - b.load || a.name.localeCompare(b.name, 'zh-CN'))
  return { available, excluded: all.filter(c => c.reason) }
}
