import type { Assignments, JointDepartment, JointSchedule, Lesson, Placement, School, Student } from '@campus/contracts'
import { attends } from '../timetable/students'

export type Participant = JointDepartment & { school: School; version: number; assignments: Assignments }
export type Resource = 'teachers' | 'rooms' | 'students'
export type Entry = {
  department: Participant
  lesson: Lesson
  assignment: Placement
  previous?: Placement
  previousTeacher?: string
  color: number
}

export function participants(plan: JointSchedule) {
  return plan.departments.filter((d): d is Participant =>
    d.version != null && d.school != null && d.assignments != null)
}

// Task IDs, course names and class names are local to the department.
export function entries(plan: JointSchedule, base: JointSchedule): Entry[] {
  // An exception has its own local ID but belongs to the same series.
  // Compare by the original teaching week, even on a second adjustment.
  const original = new Map(participants(base).map(d => {
    const sources = new Map<string, Lesson>()
    if (plan !== base) for (const l of d.school.lessons) {
      for (const w of l.weeks) sources.set(w + '/' + (l.series_id ?? l.id), l)
    }
    return [d.id, { assignments: d.assignments, sources }]
  }))
  return participants(plan).flatMap((department, index) =>
    department.school.lessons.map(lesson => {
      const assignment = department.assignments[lesson.id]
      const source = original.get(department.id)
      const before = source?.sources.get(lesson.weeks[0] + '/' + (lesson.series_id ?? lesson.id))
      const old = before && source?.assignments[before.id]
      const changed = old && (old.day !== assignment.day || old.period !== assignment.period ||
        old.room !== assignment.room || before.teacher !== lesson.teacher)
      return { department, lesson, assignment, previous: changed ? old : undefined,
        previousTeacher: changed ? before.teacher : undefined, color: index % 8 }
    }))
}

export function resourceNames(departments: Participant[], mode: 'teachers' | 'rooms', shared: string[]) {
  const registered = new Set(departments.flatMap(d => d.school[mode].map(item => item.name)))
  const first = shared.filter(name => registered.delete(name))
  return [...first, ...registered]
}

// Keep a single reference per registration rather than a copy of all the
// lessons of a class for every one of its students.
export function studentIndex(departments: Participant[]) {
  const roster = new Map<string, Map<number, Student>>()
  for (const d of departments) {
    for (const student of d.school.students ?? []) {
      let registered = roster.get(student.id)
      if (!registered) {
        registered = new Map()
        roster.set(student.id, registered)
      }
      registered.set(d.id, student)
    }
  }
  const shared: string[] = []
  const local: string[] = []
  for (const [id, registrations] of roster) {
    if (registrations.size > 1) shared.push(id)
    else local.push(id)
  }
  return { roster, shared, ids: shared.concat(local) }
}

// Single-department timetables have already passed local checks. Look only at
// students registered by several departments, matching both weekly masks
// and actual periods. An explicit selection may also be a class lesson.
function studentOverlap(all: Entry[], students: ReturnType<typeof studentIndex>) {
  if (!students.shared.length) return
  const schedules = new Map<number, Map<string, { slot: string; weeks: number }>>()
  const groups = new Map<number, Map<string, string[]>>()
  for (const { assignment, department: d, lesson } of all) {
    if (!schedules.has(d.id)) {
      schedules.set(d.id, new Map())
      groups.set(d.id, new Map())
    }
    const { start, end } = d.school.periods[assignment.period - 1]
    const slot = [assignment.day, start, end].join('/')
    const weeks = lesson.weeks.reduce((mask, w) => mask | (1 << (w - 1)), 0)
    schedules.get(d.id)!.set(lesson.id, { slot, weeks })
    for (const group of lesson.groups) {
      const courses = groups.get(d.id)!
      if (!courses.has(group)) courses.set(group, [])
      courses.get(group)!.push(lesson.id)
    }
  }
  for (const id of students.shared) {
    const seen = new Map<string, number>()
    for (const [d, student] of students.roster.get(id)!) {
      const lessons = new Set(student.lessons)
      if (student.group) for (const key of groups.get(d)?.get(student.group) ?? []) lessons.add(key)
      for (const key of lessons) {
        const event = schedules.get(d)?.get(key)
        if (!event) continue
        const occupied = seen.get(event.slot) ?? 0
        const clash = occupied & event.weeks
        if (clash) return { mode: 'students' as const, name: id, week: 32 - Math.clz32(clash & -clash) }
        seen.set(event.slot, occupied | event.weeks)
      }
    }
  }
}

// Provide a shortcut for a double booking, even when it only occurs in a
// later teaching week. Travel times and all other constraints stay in Rust.
export function firstOverlap(all: Entry[], students: ReturnType<typeof studentIndex>) {
  const student = studentOverlap(all, students)
  if (student) return student
  for (const mode of ['teachers', 'rooms'] as const) {
    const occupied = new Set<string>()
    for (const { assignment, department, lesson } of all) {
      const name = mode === 'teachers' ? lesson.teacher : assignment.room
      const { start, end } = department.school.periods[assignment.period - 1]
      for (const week of lesson.weeks) {
        const key = [week, assignment.day, start, end, name].join('/')
        if (occupied.has(key)) return { mode, name, week }
        occupied.add(key)
      }
    }
  }
}

export function weeklyGrid(all: Entry[], mode: Resource, name: string, week: number, departments: Participant[],
  registrations?: Map<number, Student>) {
  const periods = new Map<string, { start: number; end: number; cells: Entry[][] }>()
  const ids = new Set(departments.map(d => d.id))
  // Conflicting calendars still need to render before the user can fix them.
  for (const d of departments) {
    for (const { start, end } of d.school.periods) {
      periods.set(start + '-' + end, { start, end, cells: Array.from({ length: 5 }, () => []) })
    }
  }
  let count = 0
  for (const entry of all) {
    const { department, lesson, assignment } = entry
    if (!ids.has(department.id) || !lesson.weeks.includes(week)) continue
    if (mode === 'teachers' && lesson.teacher !== name) continue
    if (mode === 'rooms' && assignment.room !== name) continue
    if (mode === 'students' && !attends(registrations?.get(department.id), lesson)) continue
    const { start, end } = department.school.periods[assignment.period - 1]
    periods.get(start + '-' + end)!.cells[assignment.day - 1].push(entry)
    count++
  }
  const rows = [...periods.values()].sort((a, b) => a.start - b.start || a.end - b.end)
  return { rows, count }
}

// Used only for a reviewed joint timetable. A shared building joins routes
// between campuses. Unknown connections must never be treated as zero walks.
export function campusRoutes(departments: Participant[]) {
  const buildings = new Set(departments.flatMap(d => d.school.buildings))
  const indexes = new Map([...buildings].map((name, i) => [name, i]))
  const rooms = new Map<string, number>()
  const walk = Array.from(buildings, () => Array<number>(buildings.size).fill(Infinity))
  for (const { school } of departments) {
    const ids = school.buildings.map(b => indexes.get(b)!)
    for (const room of school.rooms) {
      const building = indexes.get(room.building)
      if (building === undefined || (rooms.has(room.name) && rooms.get(room.name) !== building)) return
      rooms.set(room.name, building)
    }
    for (const [i, a] of ids.entries()) {
      for (const [j, b] of ids.entries()) {
        const minutes = school.walk[i]?.[j]
        if (!Number.isFinite(minutes) || minutes < 0 || (walk[a][b] !== Infinity && walk[a][b] !== minutes)) return
        walk[a][b] = minutes
      }
    }
  }
  for (let k = 0; k < walk.length; k++) {
    for (const row of walk) {
      for (let j = 0; j < walk.length; j++) row[j] = Math.min(row[j], row[k] + walk[k][j])
    }
  }
  return { rooms, walk }
}

export interface Transfer { from: string; minutes: number; spare: number; buffer: number }

export function studentWeek(rows: ReturnType<typeof weeklyGrid>['rows'],
  routes: NonNullable<ReturnType<typeof campusRoutes>>, buffer: number) {
  let days = 0
  let idle = 0
  let walking = 0
  const transfers = new Map<Entry, Transfer>()
  const previous = new Map<number, { room: string; period: number; end: number }>()
  for (const row of rows) {
    for (const cell of row.cells) {
      if (!cell.length) continue
      if (cell.length > 1) return
      const { day, room, period } = cell[0].assignment
      const last = previous.get(day)
      if (!last) days++
      else {
        const from = routes.rooms.get(last.room)
        const to = routes.rooms.get(room)
        if (from === undefined || to === undefined) return
        const minutes = routes.walk[from][to]
        const spare = row.start - last.end - minutes - buffer
        if (!Number.isFinite(spare) || spare < 0 || period <= last.period) return
        walking += minutes
        idle += period - last.period - 1
        transfers.set(cell[0], { from: last.room, minutes, spare, buffer })
      }
      previous.set(day, { room, period, end: row.end })
    }
  }
  return { days, idle, walking, transfers }
}
