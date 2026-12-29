// Canonical objects returned by Rust after serde has populated omitted fields.
// Keep wire keys stable so v0.2 school files and SQLite snapshots still load.
export interface Period { start: number; end: number }
export interface Placement { day: number; period: number; room: string }
export type Assignments = Record<string, Placement>
export interface Weights { teacher: number; travel: number; rhythm: number }
export interface Group { name: string; size: number; max_daily: number }
export interface Student {
  id: string
  group?: string | null
  lessons: string[]
}
export interface StudentMetrics {
  count: number
  cross_department: number
  walking: number
  transitions: number
  tight: number
  idle: number
}
export interface Room {
  name: string
  building: string
  capacity: number
  kind: string
  blocked: string[]
}
export interface Teacher {
  name: string
  blocked: string[]
  prefer: string[]
  avoid: string[]
  max_daily: number
}
export interface Lesson {
  id: string
  course: string
  teacher: string
  groups: string[]
  kind: string
  weeks: number[]
  allowed: string[]
  lock: Placement | null
}
export type RuleKind =
  | 'student_daily' | 'teacher_daily' | 'student_consecutive' | 'teacher_consecutive'
  | 'course_spacing' | 'daily_intensity' | 'student_margin' | 'teacher_margin'
  | 'teacher_days' | 'student_idle'
export type Level = 'hard' | 'soft'
export interface Rule {
  id: string
  kind: RuleKind
  enabled: boolean
  level: Level
  weight: number
  limit: number
  targets: string[]
  courses: string[]
}
export interface School {
  title: string
  weeks: number
  buffer: number
  periods: Period[]
  buildings: string[]
  walk: number[][]
  rooms: Room[]
  teachers: Teacher[]
  groups: Group[]
  students?: Student[]
  lessons: Lesson[]
  weights: Weights
  rules: Rule[]
  intensity: Record<string, number>
}
export interface RuleResult {
  id: string
  violations: number
  affected: number
  penalty: number
  examples: string[]
}
export interface Report {
  teacher_preferences?: {
    name: string
    sessions: number
    preferred: number | null
    avoided: number
    satisfaction: number
  }[]
  students?: StudentMetrics
  assignments: Assignments
  satisfaction: number | null
  worst: number | null
  walking: number
  transitions: number
  tight: number
  idle: number
  notes: string[]
  rule_results: RuleResult[]
  evaluations: number
  elapsed_ms: number
}
export interface Project {
  school: School
  report: Report
  version: number | null
  warning: string | null
}
export interface Summary {
  id: number
  title: string
  saved_at: number
  lessons: number
  rules: number
}

export interface JointDepartment {
  id: number
  name: string
  version: number | null
  school: School | null
  assignments: Assignments | null
}

/** Latest committed plans for one campus, including departments with no plan. */
export interface JointSchedule {
  departments: JointDepartment[]
  shared_teachers: string[]
  shared_rooms: string[]
  report: Report | null
  conflict: string | null
  protected: boolean
}

export interface JointPreview extends JointSchedule {
  preview_id: string
}

/** The UI only depends on this boundary. The desktop adapter supplies local IPC. */
export interface SchedulerService {
  sample(): Promise<School>
  solve(school: School, previous?: Assignments | null, persist?: boolean): Promise<Project>
  inspectRules(school: School, assignments: Assignments): Promise<RuleResult[]>
  listHistory(): Promise<Summary[]>
  loadPlan(id: number | null): Promise<Project | null>
  restorePlan(school: School, assignments: Assignments): Promise<Project>
}
