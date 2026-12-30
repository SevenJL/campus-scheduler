export interface TeachingMeeting {
  department_id: number
  department: string
  series_id: string
  lesson_id: string
  course: string
  week: number
  day: number
  period: number
  room: string
  start: number
  end: number
  date: string
  original: string
  teacher: string
  cover_id?: number
}

export interface Settlement {
  id: number
  meeting: TeachingMeeting
  term: string
  minutes_per_hour: number
  rate_cents: number
  amount_cents: number
  settled_at: string
  settled_by?: string
  reversed_at?: string
  reversed_by?: string
  reason?: string
  mismatch: boolean
}

export interface WorkloadReport {
  term: string
  revision: string
  weeks: number
  lessons: TeachingMeeting[]
  settlements: Settlement[]
}

export interface SettlementInput {
  revision: string
  cover_ids: number[]
  minutes_per_hour: number
  rate_cents: number
}

export interface ReversalInput {
  revision: string
  settlement_id: number
  reason: string
}
