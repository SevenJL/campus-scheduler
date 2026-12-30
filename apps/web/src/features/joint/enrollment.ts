import type { EnrollmentChange, JointSchedule, Lesson, Student } from '@campus/contracts'
import { days, time } from '../../lib/format'
import { columns } from '../directory/students'
import { participants, studentIndex, type Participant } from './schedule'

export const changeHeader = '学院,学生编号,任务编号,操作'
export const changeLimit = 5000
export const fileLimit = 4 * 1024 * 1024
export const oversized = 'CSV 文件不能超过 4 MiB，请分批导入。'

export function enrollmentIndex(current: JointSchedule) {
  const active = participants(current)
  const students = studentIndex(active)
  const byName = new Map(active.map(d => [d.name, d.id]))
  const departments = new Map(active.map(d => [d.id, {
    department: d,
    tasks: new Map(d.school.lessons.map(l => [l.id, l])),
    children: d.school.lessons.filter(l => l.series_id),
  }]))
  return { active, students, byName, departments }
}

export type EnrollmentIndex = ReturnType<typeof enrollmentIndex>

export function currentSlot(department: Participant, lesson: Lesson, withRoom = true) {
  const p = department.assignments[lesson.id]
  return days[p.day - 1] + '第 ' + p.period + ' 大节 · ' + time(department.school.periods[p.period - 1]) +
    (withRoom ? ' · ' + p.room : '')
}

export function status(student: Student | undefined, lesson: Lesson) {
  if (student?.group && lesson.groups.includes(student.group)) return '随班课'
  return student?.lessons?.includes(lesson.id) ? '已选' : '未选'
}

// Task numbers are local. JSON tuples distinguish IDs containing punctuation.
export const changeKey = (row: EnrollmentChange) => JSON.stringify([row.department_id, row.student_id, row.lesson_id])

export function checkStudentId(id: string) {
  if (!id || [...id].length > 64 || /[\s\p{Cc}]/u.test(id)) return '学生编号应为 1–64 个字符，不可包含空白或控制字符。'
}

export function checkChange(index: EnrollmentIndex, queued: Set<string>, change: EnrollmentChange) {
  const { department_id: dept, student_id: id, lesson_id: key, action } = change
  if (queued.size >= changeLimit) return '每次最多变更 5,000 条，请分批处理。'
  const issue = checkStudentId(id)
  if (issue) return issue
  const entry = index.departments.get(dept)
  if (!entry) return '请选用已有课表的学院。'
  const lesson = entry.tasks.get(key)
  if (!lesson) return '「' + entry.department.name + '」中找不到任务「' + key + '」。'
  if (lesson.series_id) return '请填写原任务「' + lesson.series_id + '」，关联的临时课次会同步更新。'
  if (queued.has(changeKey(change))) return '同一学生、学院和任务只能变更一次。请先移除已有变更。'
  const registered = status(index.students.roster.get(id)?.get(dept), lesson)
  if (registered === '随班课') return '随班课由所属班级统一安排，无法单独补选或退选。'
  if (action === 'add' && registered === '已选') return '该生已选这项任务，无需补选。'
  if (action === 'drop' && registered !== '已选') return '该生未选这项任务，无法退选。'
}

// A refresh may leave a draft referring to a removed task or a changed roster.
// Keep these rows visible until the operator explicitly removes them.
export function inspectQueue(index: EnrollmentIndex, rows: EnrollmentChange[]) {
  const queued = new Set<string>()
  const invalid = new Map<EnrollmentChange, string>()
  for (const row of rows) {
    const issue = checkChange(index, queued, row)
    if (issue) invalid.set(row, issue)
    queued.add(changeKey(row))
  }
  const valid = invalid.size ? rows.filter(row => !invalid.has(row)) : rows
  return { queued, invalid, valid, summary: summarize(index, valid) }
}

// Validate against the original snapshot regardless of operation order. No
// part of the input is added to the editor until every row has passed.
export function parseChanges(index: EnrollmentIndex, queued: Set<string>, text: string): EnrollmentChange[] {
  if (new TextEncoder().encode(text).length > fileLimit) throw new Error(oversized)
  const [header, ...lines] = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/)
  const titles = columns(header)
  if (titles.length !== 4 || titles.join(',') !== changeHeader) throw new Error('请使用模板中的四列表头，并保持原有顺序。')
  const seen = new Set(queued)
  const rows: EnrollmentChange[] = []
  for (const [i, line] of lines.entries()) {
    if (!line) continue
    try {
      const fields = columns(line)
      if (fields.length !== 4) throw new Error('每行填写四列，一项教学任务占一行。')
      const [name, student_id, lesson_id, operation] = fields
      const department_id = index.byName.get(name)
      if (department_id === undefined) throw new Error('「' + name + '」不存在或尚未保存课表，请核对学院全名。')
      if (operation !== '补选' && operation !== '退选') throw new Error('操作只能填「补选」或「退选」。')
      const row: EnrollmentChange = { department_id, student_id, lesson_id, action: operation === '补选' ? 'add' : 'drop' }
      const issue = checkChange(index, seen, row)
      if (issue) throw new Error(issue)
      seen.add(changeKey(row))
      rows.push(row)
    } catch (error) {
      throw new Error('第 ' + (i + 2) + ' 行 · ' + (error instanceof Error ? error.message : String(error)))
    }
  }
  if (!rows.length) throw new Error('请在表头下填写至少一项变更。')
  return rows
}

export function summarize(index: EnrollmentIndex, changes: EnrollmentChange[]) {
  const ids = new Set<string>()
  const fresh = new Set<string>()
  const remaining = new Map<Student, number>()
  let added = 0
  for (const row of changes) {
    ids.add(row.student_id)
    const registrations = index.students.roster.get(row.student_id)
    if (!registrations) fresh.add(row.student_id)
    const student = registrations?.get(row.department_id)
    if (row.action === 'add') added++
    if (student && !student.group) {
      const tasks = index.departments.get(row.department_id)?.tasks
      const seats = remaining.get(student) ?? student.lessons.filter(id => !tasks?.get(id)?.series_id).length
      remaining.set(student, seats + (row.action === 'add' ? 1 : -1))
    }
  }
  const removed = new Set([...remaining].filter(([, n]) => n === 0).map(([student]) => student))
  return { added, dropped: changes.length - added, students: ids.size, fresh, removed }
}
