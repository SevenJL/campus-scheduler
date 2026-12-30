import { days, saveCsv, time } from '../../lib/format'
import type { Settlement, TeachingMeeting } from './types'

export const keyOf = (m: TeachingMeeting) => JSON.stringify([m.department_id, m.series_id, m.week])
export const minutes = (m: TeachingMeeting) => m.end - m.start
export const hours = (length: number, unit: number) => (length / unit).toFixed(2)
export const weekday = (date: string) => '周' + '日一二三四五六'[new Date(date).getUTCDay()]
export const amount = (m: TeachingMeeting, unit: number, rate: number) =>
  Math.floor((minutes(m) * rate + Math.floor(unit / 2)) / unit)
export const money = (cents: number) => (cents / 100).toFixed(2)
export const status = (r: Settlement) => r.reversed_at ? '已冲销' : r.mismatch ? '需核对' : '已结算'
export const stamp = (date: string) => new Date(date).toLocaleString('zh-CN', { hour12: false })

export function breakdown(lessons: TeachingMeeting[], teacher: string) {
  const rows = new Map<string, { name: string; assigned: number; incoming: number; outgoing: number; taught: number }>()
  function ensure(name: string) {
    let row = rows.get(name)
    if (!row) {
      row = { name, assigned: 0, incoming: 0, outgoing: 0, taught: 0 }
      rows.set(name, row)
    }
    return row
  }
  for (const m of lessons) {
    const length = minutes(m)
    ensure(m.original).assigned += length
    ensure(m.teacher).taught += length
    if (m.cover_id) {
      ensure(m.original).outgoing += length
      ensure(m.teacher).incoming += length
    }
  }
  return Array.from(rows.values()).filter(r => !teacher || r.name === teacher)
    .sort((a, b) => b.taught - a.taught || a.name.localeCompare(b.name, 'zh-CN'))
}

const fields = ['学院', '任务编号', '课程', '教学周', '教学星期', '上课日期', '实际星期', '大节', '时间', '教室', '原授教师', '实排教师', '分钟']
function cells(m: TeachingMeeting) {
  return [m.department, m.lesson_id, m.course, m.week, days[m.day - 1], m.date, m.date ? weekday(m.date) : days[m.day - 1], m.period, time(m),
    m.room, m.original, m.teacher, minutes(m)]
}

export function exportSummary(summary: ReturnType<typeof breakdown>, unit: number) {
  saveCsv([
    ['教师', '原授课时', '代入课时', '代出课时', '实排课时', '实排分钟', '每课时分钟'],
    ...summary.map(r => [r.name, hours(r.assigned, unit), hours(r.incoming, unit), hours(r.outgoing, unit),
      hours(r.taught, unit), r.taught, unit]),
  ], '教师工作量汇总.csv')
}

export function exportMeetings(list: TeachingMeeting[], unit: number) {
  saveCsv([[...fields, '每课时分钟', '课时', '代课登记号'],
    ...list.map(m => [...cells(m), unit, hours(minutes(m), unit), m.cover_id ?? ''])], '教师授课明细.csv')
}

export function exportSettlements(list: Settlement[]) {
  saveCsv([
    ['记录编号', '学期', ...fields, '每课时分钟', '课时', '单价（元）', '金额（元）', '状态', '结算经办', '结算时间', '冲销经办', '冲销时间', '冲销原因'],
    ...list.map(r => [r.id, r.term, ...cells(r.meeting), r.minutes_per_hour, hours(minutes(r.meeting), r.minutes_per_hour),
      money(r.rate_cents), money(r.amount_cents), status(r), r.settled_by ?? '', stamp(r.settled_at),
      r.reversed_by ?? '', r.reversed_at ? stamp(r.reversed_at) : '', r.reason ?? '']),
  ], '代课结算记录.csv')
}
