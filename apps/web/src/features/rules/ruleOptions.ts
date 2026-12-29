import type { Rule, RuleKind } from '@campus/contracts'

const daily = '基础数据里的每日上限始终生效。这里可以设定更严格的上限或较低的建议值。'
const consecutive = '只计算连续大节。中间有空档或休息达到 60 分钟，就重新计数。'
const margin = '从课间扣除步行时间和学校的转场缓冲后，至少还要留出多少分钟。'

// Keep input bounds aligned with RuleKind in scheduler-core. Rust decides whether a plan is valid.
function option(name: string, unit: string, min: number, max: number, initial: number, hint: string) {
  return { name, unit, min, max, initial, hint }
}

export const options = {
  student_daily: option('班级每日课量', '大节', 1, 10, 3, daily),
  student_consecutive: option('班级连续上课', '大节', 1, 10, 2, consecutive),
  student_idle: option('班级每日空档', '大节', 0, 9, 0,
    '统计每天首末课之间没有课的完整大节。设为 0 可尽量让课程紧凑。'),
  student_margin: option('学生转场余量', '分钟', 1, 60, 3, margin),
  course_spacing: option('同课程间隔', '天', 1, 4, 2,
    '同班同名课程在同一教学周内至少相隔几天。设为 1 表示不同日，设为 2 则周一后最早排周三。'),
  daily_intensity: option('班级每日总强度', '分', 1, 50, 10,
    '将每天各大节的课程强度相加。可以在「课程强度」中为每门课设置分值。'),
  teacher_daily: option('教师每日课量', '大节', 1, 10, 2, daily),
  teacher_consecutive: option('教师连续授课', '大节', 1, 10, 2, consecutive),
  teacher_days: option('教师每周授课天数', '天', 1, 5, 3,
    '按教学周统计每位教师实际有课的天数，方便集中授课。'),
  teacher_margin: option('教师转场余量', '分钟', 1, 60, 3, margin),
} satisfies Record<RuleKind, ReturnType<typeof option>>

export const kinds = Object.keys(options) as RuleKind[]
export const forTeacher = (kind: RuleKind) => kind.startsWith('teacher_')
export const isMinimum = (kind: RuleKind) => kind.endsWith('_margin') || kind === 'course_spacing'
export const maxRules = 128

export function createRule(existing: Rule[], kind: RuleKind): Rule {
  const ids = new Set(existing.map(r => r.id))
  let n = 1
  while (ids.has('rule-' + n)) n++
  return {
    id: 'rule-' + n, kind, targets: [], courses: [], enabled: true,
    weight: 5, limit: options[kind].initial, level: 'soft',
  }
}
