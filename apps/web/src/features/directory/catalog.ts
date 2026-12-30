import type { School } from '@campus/contracts'
import { forTeacher } from '../rules/ruleOptions'
import { maxStudents, studentValidator } from './students'

export const sections = {
  groups: { label: '班级', max: 128, columns: ['班级名称', '人数', '每日上限', '教学任务'] },
  teachers: { label: '教师', max: 256, columns: ['姓名', '每日上限', '禁排时段', '教学任务'] },
  rooms: { label: '教室', max: 128, columns: ['教室名称', '教学楼', '类型', '容量', '禁排时段'] },
  lessons: { label: '教学任务', max: 200, columns: ['编号', '课程', '教师', '班级', '教室类型', '教学周'] },
  students: { label: '学生选课', max: maxStudents, columns: ['学生编号', '所属班级', '选课任务编号', '选课课程'] },
}
export type Section = keyof typeof sections

export function rows(s: School, section: Section) {
  switch (section) {
    case 'groups': return s.groups.map(g => [g.name, g.size + ' 人', g.max_daily + ' 大节',
      s.lessons.filter(l => l.groups.includes(g.name)).length + ' 个'])
    case 'teachers': return s.teachers.map(t => [t.name, t.max_daily + ' 大节', t.blocked.length + ' 个',
      s.lessons.filter(l => l.teacher === t.name).length + ' 个'])
    case 'rooms': return s.rooms.map(r => [r.name, r.building, r.kind, r.capacity + ' 座', r.blocked.length + ' 个'])
    case 'lessons': return s.lessons.map(l => [l.id, l.course, l.teacher, l.groups.join('、') || '仅个人选课', l.kind,
      (l.weeks.length === s.weeks ? '全学期' : l.weeks.join('、')) + (l.lock ? ' · 已锁定' : '')])
    case 'students': {
      const courses = new Map(s.lessons.map(l => [l.id, l.course]))
      return (s.students ?? []).map(student => [student.id, student.group || '无', student.lessons.join('、') || '—',
        student.lessons.map(id => courses.get(id)).join('、') || '仅随班上课'])
    }
  }
}

function targeted(s: School, section: Section, name: string) {
  return s.rules.filter(r => forTeacher(r.kind) === (section === 'teachers') && r.targets.includes(name))
}

export function deletionBlock(s: School, section: Section, i: number) {
  if (section === 'students') return ''
  if (section !== 'groups' && s[section].length === 1) return '至少需要保留一条' + sections[section].label + '记录。'
  if (section === 'lessons') {
    const { id, course } = s.lessons[i]
    if (s.lessons.some(l => l.series_id === id)) return '仍有关联的临时课次，请先处理这些课次。'
    const count = s.students?.filter(student => student.lessons.includes(id)).length
    if (count) return '仍有 ' + count + ' 位学生选择了此任务，请先在「学生选课」修改相应记录。'
    if (s.lessons.some((l, j) => j !== i && l.course === course)) return ''
    const rule = s.rules.find(r => r.courses.includes(course))
    return rule ? '规则「' + rule.id + '」指定了这门课程。请先在约束中心修改适用课程。' : ''
  }
  const name = s[section][i].name
  if (section === 'groups' && s.students?.some(student => student.group === name)) {
    return '仍有学生属于此班级，请先在「学生选课」修改所属班级。'
  }
  const used = s.lessons.filter(l => section === 'teachers' ? l.teacher === name
    : section === 'groups' ? l.groups.includes(name) : l.lock?.room === name)
  if (used.length) {
    return '仍有 ' + used.length + ' 个教学任务使用此' + sections[section].label + '，如「' +
      used[0].id + ' · ' + used[0].course + '」。请先修改相应任务或解除锁定。'
  }
  if (section !== 'rooms') {
    const rule = targeted(s, section, name)[0]
    if (rule) return '规则「' + rule.id + '」引用了此记录。请先在约束中心修改适用范围。'
  }
  return ''
}

function rename(s: School, section: Section, from: string, to: string) {
  const replace = (value: string) => value === from ? to : value
  if (section === 'lessons') {
    // Course filters and intensity belong to the course, not an individual lesson.
    if (s.lessons.some(l => l.course === from)) return
    for (const rule of s.rules) rule.courses = [...new Set(rule.courses.map(replace))]
    if (Object.hasOwn(s.intensity, from)) {
      if (Object.hasOwn(s.intensity, to) && s.intensity[to] !== s.intensity[from]) {
        throw new Error('这两门课的强度不同，请先在约束中心统一分值再合并。')
      }
      s.intensity = { ...s.intensity, [to]: s.intensity[from] }
      delete s.intensity[from]
    }
    return
  }
  for (const l of s.lessons) {
    if (section === 'teachers') l.teacher = replace(l.teacher)
    if (section === 'groups') l.groups = l.groups.map(replace)
    if (section === 'rooms' && l.lock) l.lock.room = replace(l.lock.room)
  }
  if (section === 'groups') {
    for (const student of s.students ?? []) if (student.group === from) student.group = to
  }
  if (section !== 'rooms') {
    for (const rule of targeted(s, section, from)) rule.targets = rule.targets.map(replace)
  }
}

// Each edit is atomic. The solver validates the complete draft when the user applies it.
export function update(school: School, section: Section, i: number, form: FormData) {
  const read = (key: string) => String(form.get(key) ?? '')
  const list = (key: string) => form.getAll(key).map(String)
  if (section === 'students') {
    const student = { id: read('id'), group: read('group') || null, lessons: list('lessons') }
    studentValidator(school, i)(student)
    const students = [...(school.students ?? [])]
    students[i] = student
    return { ...school, students }
  }
  const s = structuredClone(school)
  const name = read(section === 'lessons' ? 'id' : 'name')
  if (!name.trim()) throw new Error('请填写名称或编号。')
  if (s[section].some((item, j) => j !== i && ('id' in item ? item.id : item.name) === name)) {
    throw new Error('「' + name + '」已存在，请使用不同的名称或编号。')
  }
  if (section === 'lessons') {
    const course = read('course')
    const groups = list('groups')
    const weeks = list('weeks').map(Number)
    if (!course.trim()) throw new Error('请填写课程名称。')
    if (!weeks.length) throw new Error('请至少选择一个教学周。')
    const original = s.lessons[i]
    const lock = form.has('keepLock') ? original.lock : null
    const allowed = list('allowed')
    if (lock && allowed.length && !allowed.includes(lock.day + '-' + lock.period)) {
      throw new Error('锁定时间不在可选时段中，请检查时段或解除锁定。')
    }
    s.lessons[i] = { ...original, id: name, course, teacher: read('teacher'), groups, weeks, kind: read('kind'), allowed, lock }
    if (original) {
      const root = original.series_id ?? original.id
      for (const part of s.lessons) {
        if ((part.series_id ?? part.id) !== root) continue
        part.course = course
        part.groups = [...groups]
        if (part.series_id === original.id) part.series_id = name
      }
    }
    if (original && original.id !== name) {
      for (const student of s.students ?? []) {
        student.lessons = student.lessons.map(id => id === original.id ? name : id)
      }
    }
    if (original && course !== original.course) rename(s, section, original.course, course)
  } else {
    const previous = s[section][i]?.name
    if (previous && previous !== name) rename(s, section, previous, name)
    const max_daily = Number(read('max_daily'))
    if (section === 'groups') {
      const size = Number(read('size'))
      const registered = s.students?.filter(student => student.group === name).length ?? 0
      if (size < registered) throw new Error('已有 ' + registered + ' 位学生登记此班级，请核对班级人数。')
      s.groups[i] = { name, size, max_daily }
    }
    if (section === 'teachers') {
      const preferences = s.teachers[i] ?? { blocked: [], prefer: [], avoid: [] }
      s.teachers[i] = { ...preferences, name, max_daily }
    }
    if (section === 'rooms') {
      const kind = read('kind')
      if (!kind.trim()) throw new Error('请填写教室类型。')
      s.rooms[i] = { name, building: read('building'), kind, capacity: Number(read('capacity')), blocked: list('blocked') }
    }
  }
  return s
}
