import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const cli = join(import.meta.dirname, '..', 'target', 'release', process.platform === 'win32' ? 'plan.exe' : 'plan')
const count = 10_000
const days = [1, 1, 2, 2, 3, 4, 5]
const weeks = Array.from({ length: 16 }, (_, i) => i + 1)

function run(request) {
  const output = execFileSync(cli, ['--request'], {
    input: JSON.stringify(request), encoding: 'utf8', maxBuffer: 16 << 20, windowsHide: true,
  })
  const result = JSON.parse(output)
  assert.equal(result.error, undefined, result.error)
  return result.data
}

// Seven courses, each with four parallel sections. The two departments
// independently scheduled their Monday and Tuesday classes in the same slot.
function department(index) {
  const school = {
    title: 'Department ' + index, weeks: weeks.length, buffer: 3,
    periods: [{ start: 480, end: 570 }, { start: 590, end: 680 }],
    buildings: ['Main'], walk: [[0]], rooms: [], teachers: [],
    groups: [], lessons: [], students: [], weights: { teacher: 7, travel: 6, rhythm: 5 }, rules: [],
  }
  const assignments = {}
  for (let k = index; k < days.length; k += 2) {
    const day = days[k]
    for (let section = 0; section < 4; section++) {
      const id = 'K' + k + '-' + section
      const room = 'R' + id
      const teacher = 'T' + id
      school.rooms.push({ name: room, kind: id, capacity: 3000, building: 'Main' })
      school.teachers.push({ name: teacher, max_daily: 2, prefer: [day + '-' + (index + 1)] })
      school.lessons.push({ id, course: 'K' + k, teacher, groups: [], kind: id,
        weeks, allowed: [day + '-1', day + '-2'] })
      assignments[id] = { day, period: 1, room }
    }
  }
  for (let i = 0; i < count; i++) {
    // An odd multiplier permutes all 4^7 combinations without repeating.
    const lessons = []
    for (let k = index; k < days.length; k += 2) lessons.push('K' + k + '-' + ((i * 173) >> (2 * k) & 3))
    school.students.push({ id: 'S' + i, lessons })
  }
  return { id: index + 1, name: school.title, school, assignments }
}

test('10,000 distinct cross-department elective combinations have no weekly conflicts', () => {
  const departments = [department(0), department(1)]
  const plan = run({ action: 'joint', departments, optimize: true })
  for (const d of departments) {
    d.assignments = plan.departments.find(p => p.id === d.id).report.assignments
  }
  const { report } = run({ action: 'joint_review', departments })
  assert.equal(report.students.count, count)
  assert.equal(report.students.cross_department, count)
  assert.equal(report.students.transitions, 2 * count * weeks.length)
  assert.equal(report.students.idle, 0)
  const combinations = new Set()
  for (let i = 0; i < count; i++) {
    const slots = new Set()
    const choices = []
    for (const d of departments) {
      for (const key of d.school.students[i].lessons) {
        const { day, period } = d.assignments[key]
        slots.add(day + '-' + period)
        choices.push(key)
      }
    }
    // All sections meet in every week, so each student needs seven unique slots.
    assert.equal(slots.size, 7, 'overlap for S' + i)
    combinations.add(choices.join('/'))
  }
  assert.equal(combinations.size, count)
})
