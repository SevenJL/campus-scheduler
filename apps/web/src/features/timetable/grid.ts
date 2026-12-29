import type { Lesson, Placement, Project, School } from '@campus/contracts'
import { days } from '../../lib/format'
import { attends } from './students'

export interface View {
  mode: 'groups' | 'teachers' | 'students'
  owner: string
  week: number
}

export function resolveView(school: School, current?: View): View {
  const week = Math.min(current?.week ?? 1, school.weeks)
  if (current?.mode === 'students' && school.students?.length) {
    const owner = school.students.some(s => s.id === current.owner) ? current.owner : school.students[0].id
    return { mode: 'students', owner, week }
  }
  if (current?.mode === 'teachers') {
    const owner = school.teachers.some(t => t.name === current.owner) ? current.owner : school.teachers[0].name
    return { mode: 'teachers', owner, week }
  }
  if (school.groups.length) {
    const owner = school.groups.find(g => g.name === current?.owner)?.name ?? school.groups[0].name
    return { mode: 'groups', owner, week }
  }
  if (school.students?.length) return { mode: 'students', owner: school.students[0].id, week }
  return { mode: 'teachers', owner: school.teachers[0].name, week }
}
interface Cell {
  lesson: Lesson
  placement: Placement
  color: number
  transfer?: { from: string; minutes: number; spare: number }
}

// Match the directed paths used by scheduler-core, including shorter indirect walks.
export function campusMap(school: School) {
  const walk = school.walk.map(row => row.slice())
  for (let k = 0; k < walk.length; k++) {
    for (const row of walk) {
      for (let j = 0; j < row.length; j++) row[j] = Math.min(row[j], row[k] + walk[k][j])
    }
  }
  const buildings = new Map(school.rooms.map(r => [r.name, school.buildings.indexOf(r.building)]))
  const colors = new Map([...new Set(school.lessons.map(l => l.course))].map((name, i) => [name, i % 8]))
  return { walk, buildings, colors }
}

export function weeklyGrid(
  { school, report }: Project,
  { mode, owner, week }: View,
  { walk, buildings, colors }: ReturnType<typeof campusMap>,
) {
  const cells = school.periods.map(() => days.map((): Cell | null => null))
  const blocked = new Set(mode === 'teachers'
    ? school.teachers.find(t => t.name === owner)?.blocked : [])
  const student = mode === 'students' ? school.students?.find(s => s.id === owner) : undefined
  let count = 0
  let locked = 0
  for (const lesson of school.lessons) {
    if (!lesson.weeks.includes(week)) continue
    if (mode === 'groups' && !lesson.groups.includes(owner)) continue
    if (mode === 'teachers' && lesson.teacher !== owner) continue
    if (mode === 'students' && !attends(student, lesson)) continue
    const placement = report.assignments[lesson.id]
    cells[placement.period - 1][placement.day - 1] = {
      lesson, placement, color: colors.get(lesson.course)!,
    }
    count++
    if (lesson.lock) locked++
  }
  for (let d = 0; d < days.length; d++) {
    let last: Placement | undefined
    for (const row of cells) {
      const cell = row[d]
      if (!cell) continue
      const next = cell.placement
      if (last) {
        const minutes = walk[buildings.get(last.room)!][buildings.get(next.room)!]
        const gap = school.periods[next.period - 1].start - school.periods[last.period - 1].end
        cell.transfer = { from: last.room, minutes, spare: gap - minutes - school.buffer }
      }
      last = next
    }
  }
  return { cells, count, locked, blocked }
}
