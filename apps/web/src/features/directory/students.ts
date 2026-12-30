import type { School, Student } from '@campus/contracts'

export const maxStudents = 10_000
export const csvHeader = '学生编号,所属班级,选课任务编号'

// Batch append and manual edits share the same validation. A student's group
// already reserves a seat for them in each of its lessons.
export function studentValidator(school: School, editedIndex?: number) {
  const sizes = new Map(school.groups.map(g => [g.name, g.size]))
  const tasks = new Map(school.lessons.map(lesson => [lesson.id, lesson]))
  const children = school.lessons.filter(l => l.series_id)
  const ids = new Set<string>()
  const takeSeat = (student: Student) => {
    ids.add(student.id)
    if (student.group) sizes.set(student.group, (sizes.get(student.group) ?? 0) - 1)
  }
  school.students?.forEach((student, index) => { if (index !== editedIndex) takeSeat(student) })
  return (student: Student) => {
    const { id, group, lessons } = student
    if (!id || [...id].length > 64 || /[\s\p{Cc}]/u.test(id)) {
      throw new Error('学生编号需为 1–64 个字符，不能含空白或控制字符。')
    }
    if (ids.has(id)) throw new Error('学生编号「' + id + '」已存在，请检查重复记录或编辑已有记录。')
    if (ids.size >= maxStudents) throw new Error('每个学院最多登记 10,000 位学生。')
    if (!group && !lessons.length) throw new Error('未选所属班级时，请至少选择一个任务。')
    if (group && !sizes.has(group)) throw new Error('找不到班级「' + group + '」。')
    if (group && !sizes.get(group)) throw new Error('「' + group + '」已达登记人数，请先核对班级人数。')
    if (new Set(lessons).size !== lessons.length) throw new Error('同一学生的选课任务编号不能重复。')
    for (const lesson of lessons) {
      if (!tasks.has(lesson)) throw new Error('找不到本院教学任务「' + lesson + '」。')
      const parent = tasks.get(lesson)?.series_id
      if (parent && !lessons.includes(parent)) throw new Error('临时课次请使用原任务编号「' + parent + '」。')
    }
    for (const child of children) {
      if (lessons.includes(child.series_id!) && !lessons.includes(child.id)) lessons.push(child.id)
    }
    takeSeat(student)
  }
}

// Each physical line contains exactly one student. Quoted fields may contain
// commas and doubled quotes. Never coerce identifiers to numbers or trim them.
export function columns(line: string) {
  const fields: string[] = []
  let quoted = false
  let value = ''
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch !== '"') value += ch
      else if (line[i + 1] === '"') { value += '"'; i++ }
      else {
        quoted = false
        if (i + 1 < line.length && line[i + 1] !== ',') throw new Error('结束引号后应为英文逗号或行尾。')
      }
    } else if (ch === '"') {
      if (value) throw new Error('双引号只能出现在字段开头。')
      quoted = true
    } else if (ch === ',') {
      fields.push(value)
      value = ''
    } else value += ch
  }
  if (quoted) throw new Error('请在本行补全双引号。')
  fields.push(value)
  return fields
}

export function readStudents(school: School, csv: string) {
  const [header, ...lines] = csv.replace(/^\uFEFF/, '').split(/\r\n?|\n/)
  const titles = columns(header)
  if (titles.length !== 3 || titles.join(',') !== csvHeader) throw new Error('请使用模板中的三列表头并保持原顺序。')
  const incoming: Student[] = []
  const validate = studentValidator(school)
  for (const [i, line] of lines.entries()) {
    if (!line) continue
    try {
      const fields = columns(line)
      if (fields.length !== 3) throw new Error('每人填写三列，多个任务编号需一起用英文双引号包住。')
      const [id, group, list] = fields
      const student = { id, group: group || null, lessons: list ? list.split(',') : [] }
      validate(student)
      incoming.push(student)
    } catch (e) {
      throw new Error('第 ' + (i + 2) + ' 行 · ' + (e instanceof Error ? e.message : String(e)))
    }
  }
  if (!incoming.length) throw new Error('请在表头下填写至少一位学生。')
  return incoming
}
