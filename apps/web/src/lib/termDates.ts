import type { TermCalendar } from '@campus/contracts'
import { days } from './format'

const dayMs = 86_400_000
const weekdays = [...days, '周六', '周日']

// Civil dates stay in UTC for arithmetic, independent of local clock changes.
export function termDate(cal: TermCalendar, week: number, day: number) {
  const offset = (week - 1) * 7 + day - 1
  return new Date(Date.parse(cal.start_date) + offset * dayMs).toISOString().slice(0, 10)
}

export function sourceDay(cal: TermCalendar, date: string) {
  const offset = (Date.parse(date) - Date.parse(cal.start_date)) / dayMs
  return { week: Math.floor(offset / 7) + 1, day: offset % 7 + 1 }
}

export function todayWeek(cal: TermCalendar) {
  const now = new Date()
  const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
  const { week } = sourceDay(cal, date)
  return week >= 1 && week <= cal.weeks ? week : undefined
}

export function teachingDay(cal: TermCalendar, week: number, day: number) {
  const date = termDate(cal, week, day)
  const actual = cal.makeups.find(move => move.date === date)?.target || date
  return { date: actual, weekday: weekdays[sourceDay(cal, actual).day - 1], moved: actual !== date }
}

export function makeupNotes(cal: TermCalendar, weeks: number[]) {
  return cal.makeups.flatMap(m => {
    const source = sourceDay(cal, m.date)
    if (!weeks.includes(source.week)) return []
    return ['第 ' + source.week + ' 周' + days[source.day - 1] + '的课在 ' + m.target +
      '（' + weekdays[sourceDay(cal, m.target).day - 1] + '）补上']
  })
}

export function weekColumns(cal: TermCalendar | null, week: number) {
  return weekdays.flatMap((day, index) => {
    const weekday = index + 1
    const date = cal ? termDate(cal, week, weekday) : ''
    const from = cal?.makeups.find(m => m.target === date)?.date
    const to = cal?.makeups.find(m => m.date === date)?.target
    const holiday = cal?.holidays.find(h => h.start_date <= date && date <= h.end_date)
    if (weekday > 5 && !from) return []
    const source = cal && from ? sourceDay(cal, from) : { week, day: weekday }
    const note = from ? '补第 ' + source.week + ' 周' + days[source.day - 1] : holiday
      ? holiday.name + (to ? ' · 调至 ' + to : '') : ''
    return [{ day, date, note, from, to, source: holiday ? undefined : source }]
  })
}
