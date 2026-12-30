import type { EnrollmentChange } from '@campus/contracts'
import type { Entry, Participant } from './schedule'

export type ImpactRow = Entry & {
  added: number
  dropped: number
  size: number
  capacity: number
  kind: '改时' | '换教室' | '仅选课' | '代课'
}

const taskKey = (department: number, lesson: string) => department + '/' + lesson

// Count the whole class for seats, but use only known student IDs for the
// distinct head count. One registration can include both kinds of enrollment.
export function impact(records: Entry[], changes: EnrollmentChange[]) {
  const affected = new Set(changes.map(c => c.student_id))
  const deltas = new Map<string, { added: number; dropped: number }>()
  for (const change of changes) {
    const key = taskKey(change.department_id, change.lesson_id)
    const delta = deltas.get(key) ?? { added: 0, dropped: 0 }
    if (change.action === 'add') delta.added++
    else delta.dropped++
    deltas.set(key, delta)
  }

  const rows: ImpactRow[] = []
  const departments = new Map<Participant, Map<string, ImpactRow>>()
  for (const record of records) {
    const { department, lesson, previous, assignment } = record
    const delta = deltas.get(taskKey(department.id, lesson.series_id ?? lesson.id))
    if (!previous && !delta) continue
    const row: ImpactRow = {
      ...record, added: delta?.added ?? 0, dropped: delta?.dropped ?? 0, size: 0, capacity: 0,
      kind: !previous ? '仅选课' : record.previousTeacher !== lesson.teacher ? '代课' :
        previous.day === assignment.day && previous.period === assignment.period ? '换教室' : '改时',
    }
    if (!departments.has(department)) departments.set(department, new Map())
    departments.get(department)!.set(lesson.id, row)
    rows.push(row)
  }

  for (const [{ school }, tasks] of departments) {
    const classes = new Map(school.groups.map(group => [group.name, group.size]))
    const rooms = new Map(school.rooms.map(room => [room.name, room.capacity]))
    const movedGroups = new Set<string>()
    for (const row of tasks.values()) {
      row.capacity = rooms.get(row.assignment.room)!
      for (const group of row.lesson.groups) {
        row.size += classes.get(group)!
        if (row.previous) movedGroups.add(group)
      }
    }
    for (const student of school.students ?? []) {
      if (student.group && movedGroups.has(student.group)) affected.add(student.id)
      for (const key of student.lessons) {
        const row = tasks.get(key)
        if (!row) continue
        if (!student.group || !row.lesson.groups.includes(student.group)) row.size++
        if (row.previous) affected.add(student.id)
      }
    }
  }

  let moved = 0, time = 0, room = 0, covered = 0
  for (const row of rows) {
    if (!row.previous) continue
    moved++
    const attendance = row.size * row.lesson.weeks.length
    if (row.kind === '代课') covered += row.lesson.weeks.length
    else if (row.kind === '改时') time += attendance
    else room += attendance
  }
  return { rows, moved, time, room, covered, affected: affected.size }
}
