import type { JointSchedule, Placement, TeacherLeave, TemporaryAdjustment, TemporaryRequest } from '@campus/contracts'
import { days } from '../../lib/format'
import { entries, participants, type Entry } from './schedule'

export type Leave = NonNullable<TemporaryRequest['leave']>
export const slotOf = (p: Placement) => p.day + '-' + p.period
export const slotLabel = (slot: string) => {
  const [d, p] = slot.split('-')
  return days[Number(d) - 1] + '第 ' + p + ' 大节'
}
export const slotText = (slots: string[]) => slots.length ? slots.map(slotLabel).join('、') : '整周'
export const taskKey = (dept: number, id: string) => dept + '/' + id

export function weekText(weeks: number[]) {
  const sorted = [...weeks].sort((a, b) => a - b)
  const ranges: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]
    while (sorted[i + 1] === sorted[i] + 1) i++
    ranges.push(start === sorted[i] ? String(start) : start + '-' + sorted[i])
  }
  return ranges.join(',')
}

export function parseWeeks(text: string, total: number): { weeks: number[]; error?: string } {
  const weeks = new Set<number>()
  if (!text.trim()) return { weeks: [] }
  for (const token of text.trim().split(/[,，、]/)) {
    const range = token.trim().match(/^(\d+)(?:\s*[-–至]\s*(\d+))?$/)
    if (!range) return { weeks: [], error: '请按 3,5-6 这样的格式填写教学周。' }
    const start = Number(range[1]), end = Number(range[2] ?? start)
    if (start < 1 || end > total || end < start) return { weeks: [], error: '请按升序填写每段周次，范围为 1 至 ' + total + ' 周。' }
    for (let i = start; i <= end; i++) {
      if (weeks.has(i)) return { weeks: [], error: '第 ' + i + ' 周重复，请检查。' }
      weeks.add(i)
    }
  }
  return { weeks: [...weeks].sort((a, b) => a - b) }
}

export function temporaryIndex(current: JointSchedule) {
  const active = participants(current)
  const periods = active[0]?.school.periods ?? []
  const weeks = active[0]?.school.weeks ?? 0
  const consistent = active.every(({ school }) => school.weeks === weeks && school.periods.length === periods.length &&
    school.periods.every((p, i) => p.start === periods[i].start && p.end === periods[i].end))
  const slots = days.flatMap((_, d) => periods.map((_, p) => (d + 1) + '-' + (p + 1)))
  const tasks = new Map(entries(current, current).map(e => [taskKey(e.department.id, e.lesson.id), e]))
  const teachers = new Map<string, TeacherLeave[]>()
  const seen = new Set<string>()
  for (const d of active) {
    for (const t of d.school.teachers) {
      const list = teachers.get(t.name) ?? []
      for (const leave of t.leave ?? []) {
        const key = JSON.stringify([t.name, weekText(leave.weeks), [...leave.slots].sort()])
        if (seen.has(key)) continue
        seen.add(key)
        list.push(leave)
      }
      teachers.set(t.name, list)
    }
  }
  return { active, periods, weeks, slots, teachers, tasks, consistent }
}
export type TemporaryIndex = ReturnType<typeof temporaryIndex>

export function covers(leave: TeacherLeave, week: number, slot: string) {
  return leave.weeks.includes(week) && (!leave.slots.length || leave.slots.includes(slot))
}

export function onLeave(index: TemporaryIndex, name: string, week: number, slot: string, pending?: Leave) {
  if (pending?.teacher === name && covers(pending, week, slot)) return !pending.cancel
  return index.teachers.get(name)?.some(leave => covers(leave, week, slot)) ?? false
}

export function leaveError(index: TemporaryIndex, leave: Leave) {
  if (!index.teachers.has(leave.teacher)) return '请先选择已登记的教师。'
  if (!leave.weeks.length || leave.weeks.some(w => w < 1 || w > index.weeks)) return '请检查请假周次。'
  if (leave.slots.some(s => !index.slots.includes(s))) return '所选时段与当前校历不符。'
  const slots = leave.slots.length ? leave.slots : index.slots
  const changed = leave.weeks.some(week => slots.some(s => onLeave(index, leave.teacher, week, s) === !!leave.cancel))
  if (!changed) return leave.cancel ? '这些时段没有可销的假期。' : '这些时段已经登记请假。'
}

export function adjustmentMap(adjustments: TemporaryAdjustment[]) {
  const byTask = new Map<string, Map<number, TemporaryAdjustment>>()
  for (const row of adjustments) {
    const key = taskKey(row.department_id, row.lesson_id)
    if (!byTask.has(key)) byTask.set(key, new Map())
    for (const week of row.weeks) byTask.get(key)!.set(week, row)
  }
  return byTask
}

export function affectedLessons(index: TemporaryIndex, leave: Leave | undefined, scheduled: ReturnType<typeof adjustmentMap>) {
  const items: { entry: Entry; weeks: number[]; remaining: number[] }[] = []
  if (!leave || leave.cancel) return items
  for (const [key, entry] of index.tasks) {
    if (entry.lesson.teacher !== leave.teacher) continue
    const weeks = entry.lesson.weeks.filter(w => covers(leave, w, slotOf(entry.assignment)))
    if (weeks.length) items.push({ entry, weeks, remaining: weeks.filter(w => !scheduled.get(key)?.has(w)) })
  }
  return items
}

export function adjustmentError(index: TemporaryIndex, row: TemporaryAdjustment, leave?: Leave) {
  const entry = index.tasks.get(taskKey(row.department_id, row.lesson_id))
  if (!entry) return '该学院或任务已不存在。'
  const { lesson, department, assignment } = entry
  const missing = row.weeks.find(w => !lesson.weeks.includes(w))
  if (missing) return '第 ' + missing + ' 周没有这项课，授课周为 ' + weekText(lesson.weeks) + '。'
  if (row.mode === 'substitute') {
    if (!row.substitute) return '请先选择代课教师。'
    if (row.substitute === lesson.teacher || !department.school.teachers.some(t => t.name === row.substitute))
      return '请另选本院已登记的教师。'
    if (row.weeks.some(w => onLeave(index, row.substitute!, w, slotOf(assignment), leave))) return '代课教师在所选时段请假。'
    return
  }
  if (lesson.lock) return '时间和教室已锁定，只能原地代课。'
  const allowed = lesson.allowed.length ? lesson.allowed : index.slots
  if (row.mode === 'auto') {
    const blocked = row.weeks.find(w => !allowed.some(s => s !== slotOf(assignment) && !onLeave(index, lesson.teacher, w, s, leave)))
    if (blocked) return '第 ' + blocked + ' 周没有其他可用授课时段，请考虑原地代课。'
    return
  }
  const target = row.placement
  if (!target || !allowed.includes(slotOf(target))) return '请选择任务允许的时段。'
  if (target.room === assignment.room && slotOf(target) === slotOf(assignment)) return '请更换时间或教室。'
  const room = department.school.rooms.find(r => r.name === target.room)
  if (!room || room.kind !== lesson.kind || room.blocked.includes(slotOf(target))) return '请选择与课程类型匹配且未禁排的教室。'
  if (row.weeks.some(w => onLeave(index, lesson.teacher, w, slotOf(target), leave))) return '教师在调整后的时段请假，请更换时段或选择原地代课。'
}
