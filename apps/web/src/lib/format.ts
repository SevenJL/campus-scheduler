import type { Assignments, JointSchedule, Period, Project, Report, School } from '@campus/contracts'
import { attends } from '../features/timetable/students'

const decimals = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
export const number = (n: number) => decimals.format(n)
export const pct = (n: number | null) => n == null ? '—' : number(n) + '%'
export const walking = (report: Pick<Report, 'walking' | 'transitions'>) =>
  report.transitions ? number(report.walking) + ' 分' : '—'
export const days = ['周一', '周二', '周三', '周四', '周五']
const clock = (minutes: number) => [Math.floor(minutes / 60), minutes % 60]
  .map(v => String(v).padStart(2, '0')).join(':')
export const time = (period: Period) => clock(period.start) + '–' + clock(period.end)

export function countChanges(previous: Project, current: Project) {
  return current.school.lessons.filter(({ id }) => {
    const a = previous.report.assignments[id]
    const b = current.report.assignments[id]
    return !a || a.day !== b.day || a.period !== b.period || a.room !== b.room
  }).length
}

export function download(text: string | Blob, type: string, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(text instanceof Blob ? text : new Blob([text], { type }))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}

function csvCell(value: string | number) {
  const text = String(value).replaceAll('"', '""')
  const prefix = /^\s*[=+@-]/.test(text) ? "'" : ''
  return '"' + prefix + text + '"'
}

const columns = ['任务编号', '课程', '教师', '班级', '教学周', '星期', '大节', '时间', '教室', '教学楼', '已锁定']

function lessonRows(school: School, assignments: Assignments, studentID?: string) {
  const rooms = new Map(school.rooms.map(room => [room.name, room.building]))
  const student = studentID === undefined ? undefined : school.students?.find(s => s.id === studentID)
  const lessons = studentID === undefined ? school.lessons : school.lessons.filter(l => attends(student, l))
  return lessons.map(lesson => {
    const p = assignments[lesson.id]
    return [
      lesson.id, lesson.course, lesson.teacher, lesson.groups.join('、'), lesson.weeks.join('、'),
      days[p.day - 1], p.period, time(school.periods[p.period - 1]), p.room,
      rooms.get(p.room) ?? '', lesson.lock ? '是' : '否',
    ]
  })
}

export function saveCsv(rows: (string | number)[][], filename: string) {
  download('\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n'),
    'text/csv;charset=utf-8', filename)
}

export function exportCsv({ school, report }: Project, online = false) {
  saveCsv([columns, ...lessonRows(school, report.assignments)], online ? '学院课表.csv' : '全校课表.csv')
}

export function exportJointCsv(plan: JointSchedule, preview: boolean) {
  const rows = plan.departments.flatMap(d => {
    if (!d.school || !d.assignments) return []
    const title = d.school.title
    return lessonRows(d.school, d.assignments).map(row =>
      [d.name, title, d.version ?? '', preview ? '试排未保存' : '已保存', ...row])
  })
  saveCsv([['学院', '学期名称', preview ? '原版本' : '课表版本', '状态', ...columns], ...rows],
    preview ? '全校试排预览.csv' : '全校联合课表.csv')
}

export function exportStudentCsv(studentID: string, departments: {
  name: string; school: School; assignments: Assignments
}[], preview = false) {
  const rows = departments.flatMap(({ name, school, assignments }) =>
    lessonRows(school, assignments, studentID).map(row =>
      [studentID, name, school.title, preview ? '试排未保存' : '当前课表', ...row]))
  saveCsv([['学生编号', '学院', '学期名称', '状态', ...columns], ...rows],
    preview ? '学生试排预览.csv' : '学生个人课表.csv')
}
