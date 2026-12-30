import { useState, type FormEvent } from 'react'
import type { Lesson, School } from '@campus/contracts'
import { Dialog } from '../../components/Dialog'
import { days, time } from '../../lib/format'
import { sections, update, type Section } from './catalog'

interface Props {
  school: School
  section: Section
  index: number
  onClose: () => void
  onSave: (school: School) => void
}

function Slots({ school, value, name }: { school: School; value: string[]; name: 'blocked' | 'allowed' }) {
  const [selected, setSelected] = useState(value)
  return (
    <details className="directory-span">
      <summary>
        {name === 'blocked' ? '教室禁排时段' : '任务可选时段'} · {selected.length ? '已选 ' + selected.length + ' 个'
          : name === 'blocked' ? '无禁排' : '不限'}
      </summary>
      <table className="directory-slots">
        <thead><tr><th scope="col">大节</th>{days.map(day => <th scope="col" key={day}>{day}</th>)}</tr></thead>
        <tbody>
          {school.periods.map((period, i) => (
            <tr key={i}>
              <th scope="row">{time(period)}</th>
              {days.map((day, d) => {
                const key = (d + 1) + '-' + (i + 1)
                return (
                  <td key={key}>
                    <label>
                      <input type="checkbox" aria-label={day + '第 ' + (i + 1) + ' 大节'} value={key} name={name}
                        checked={selected.includes(key)} onChange={e => setSelected(e.target.checked
                          ? [...selected, key] : selected.filter(slot => slot !== key))} />
                    </label>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="link" onClick={() => setSelected([])}>
        {name === 'blocked' ? '清空禁排' : '不限时段'}
      </button>
    </details>
  )
}

function LessonFields({ school, lesson }: { school: School; lesson?: Lesson }) {
  const weeks = Array.from({ length: school.weeks }, (_, i) => i + 1)
  const [selected, setSelected] = useState(lesson?.weeks ?? weeks)
  const kinds = [...new Set(school.rooms.map(r => r.kind))]
  const lock = lesson?.lock
  return (
    <>
      <label>任务编号<input name="id" required defaultValue={lesson?.id} /></label>
      <label>课程名称<input name="course" list="directoryCourses" required defaultValue={lesson?.course} /></label>
      <datalist id="directoryCourses">
        {[...new Set(school.lessons.map(l => l.course))].map(course => <option key={course} value={course} />)}
      </datalist>
      <label>任课教师
        <select name="teacher" defaultValue={lesson?.teacher}>
          {school.teachers.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}
        </select>
      </label>
      <label>教室类型
        <select name="kind" defaultValue={lesson?.kind}>
          {lesson && !kinds.includes(lesson.kind) && <option value={lesson.kind}>{lesson.kind}（暂无教室）</option>}
          {kinds.map(k => <option key={k} value={k}>{k}</option>)}
        </select>
      </label>
      <fieldset className="directory-span">
        <legend>上课班级（可合班）</legend>
        <p className="student-hint">仅供个人选修的任务留空。应用前请在「学生选课」为该任务至少登记一位学生。</p>
        <div className="directory-choices">
          {school.groups.map(g => (
            <label key={g.name}>
              <input name="groups" type="checkbox" value={g.name} defaultChecked={lesson?.groups.includes(g.name)} />
              {g.name} · {g.size} 人
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="directory-span">
        <legend>
          教学周
          <button type="button" className="link" onClick={() => setSelected(weeks)}>全学期</button>
          <button type="button" className="link" onClick={() => setSelected(weeks.filter(w => w % 2))}>单周</button>
          <button type="button" className="link" onClick={() => setSelected(weeks.filter(w => w % 2 === 0))}
            disabled={weeks.length === 1}>双周</button>
          <button type="button" className="link" onClick={() => setSelected([])}>清空</button>
        </legend>
        <div className="directory-choices">
          {weeks.map(w => (
            <label key={w}>
              <input name="weeks" type="checkbox" value={w} checked={selected.includes(w)}
                onChange={e => setSelected(e.target.checked ? [...selected, w] : selected.filter(n => n !== w))} />
              {w}
            </label>
          ))}
        </div>
      </fieldset>
      {lock && (
        <label className="directory-span directory-lock">
          <input name="keepLock" type="checkbox" defaultChecked />
          保留锁定 · {days[lock.day - 1]}第 {lock.period} 大节 · {lock.room}
        </label>
      )}
      <Slots name="allowed" school={school} value={lesson?.allowed ?? []} />
      {lesson && <p className="directory-span">修改编号会同步更新本院学生选课。若原课程名不再使用，课程强度和适用规则将随名称更新。</p>}
    </>
  )
}

function StudentFields({ school, index }: Pick<Props, 'school' | 'index'>) {
  const student = school.students?.[index]
  const [group, setGroup] = useState(student?.group || '')
  const [selected, setSelected] = useState(() => student?.lessons.filter(id =>
    !school.lessons.find(l => l.id === id)?.series_id) ?? [])
  const [query, setQuery] = useState('')
  const keyword = query.trim().toLowerCase()
  const shown = school.lessons.filter(lesson => !lesson.series_id &&
    [lesson.id, lesson.course, lesson.teacher].some(value => value.toLowerCase().includes(keyword)))
  const count = school.lessons.filter(l => !l.series_id && (l.groups.includes(group) || selected.includes(l.id))).length
  return (
    <>
      <label>学生编号
        <input name="id" autoComplete="off" required defaultValue={student?.id} placeholder="全校一致的匿名编号" />
      </label>
      <label>所属班级
        <select name="group" value={group} onChange={e => setGroup(e.target.value)}>
          <option value="">无 · 仅参加所选任务</option>
          {school.groups.map(g => <option key={g.name} value={g.name}>{g.name}</option>)}
        </select>
      </label>
      <p className="directory-span">学生自动参加所属班级的全部任务和所选任务的临时课次。跨院选课请在开课学院用相同编号登记，所属班级留空。请勿填写姓名或证件号。</p>
      <fieldset className="directory-span">
        <legend>选课任务 · 另选 {selected.length} 个，含随班共 {count} 个</legend>
        <input type="search" aria-label="搜索选课任务" placeholder="按编号、课程或教师筛选"
          value={query} onChange={e => setQuery(e.target.value)} />
        {selected.map(id => <input key={id} type="hidden" name="lessons" value={id} />)}
        <div className="directory-choices student-choices">
          {shown.map(lesson => {
            const inherited = lesson.groups.includes(group)
            const picked = selected.includes(lesson.id)
            return (
              <label key={lesson.id}>
                <input type="checkbox" value={lesson.id} checked={picked} disabled={inherited && !picked}
                  onChange={e => setSelected(e.target.checked
                    ? [...selected, lesson.id] : selected.filter(id => id !== lesson.id))} />
                <span>{lesson.id} · {lesson.course} · {lesson.teacher}</span>
                {inherited && <small>已随班</small>}
              </label>
            )
          })}
          {!shown.length && <p>未找到匹配的教学任务。</p>}
        </div>
      </fieldset>
    </>
  )
}

function ResourceFields({ school, section, index }: Pick<Props, 'school' | 'section' | 'index'>) {
  if (section === 'lessons') return <LessonFields school={school} lesson={school.lessons[index]} />
  if (section === 'students') return <StudentFields school={school} index={index} />
  const entry = school[section][index]
  const room = school.rooms[index]
  return (
    <>
      <label>{section === 'teachers' ? '教师姓名' : sections[section].label + '名称'}
        <input name="name" required defaultValue={entry?.name} />
      </label>
      {section !== 'rooms' && (
        <label>每日最多（大节）
          <input type="number" name="max_daily" min="1" required
            max={Math.max(school.periods.length, school[section][index]?.max_daily ?? 1)}
            defaultValue={school[section][index]?.max_daily ?? school.periods.length} />
        </label>
      )}
      {section === 'groups' && <label>班级人数
        <input type="number" required name="size" min="1" max="4294967295" defaultValue={school.groups[index]?.size} />
      </label>}
      {section === 'rooms' && (
        <>
          <label>所在教学楼
            <select name="building" defaultValue={room?.building}>
              {school.buildings.map(b => <option key={b} value={b}>{b}</option>)}
            </select>
          </label>
          <label>教室类型<input name="kind" list="directoryKinds" required defaultValue={room?.kind} /></label>
          <datalist id="directoryKinds">
            {[...new Set(school.rooms.map(r => r.kind))].map(k => <option key={k} value={k} />)}
          </datalist>
          <label>座位数
            <input name="capacity" type="number" min="1" max="4294967295" required defaultValue={room?.capacity} />
          </label>
          <Slots name="blocked" school={school} value={room?.blocked ?? []} />
        </>
      )}
      {entry && <p className="directory-span">更名会同步更新引用这条记录的教学任务、锁定和规则。</p>}
      {section === 'teachers' && <p className="directory-span">应用后可在「教师偏好」中设置优先、避开和不可用时段。</p>}
    </>
  )
}

export default function RecordEditor({ school, section, index, onClose, onSave }: Props) {
  const [error, setError] = useState('')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try {
      onSave(update(school, section, index, new FormData(event.currentTarget)))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  const title = (index === (school[section]?.length ?? 0) ? '新增' : '编辑') + sections[section].label
  return (
    <Dialog id="directoryEditor" title={title} onClose={onClose}>
      <form onSubmit={submit} onChange={() => setError('')}>
        <div className="directory-fields"><ResourceFields school={school} section={section} index={index} /></div>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={onClose}>取消</button>
          <button type="submit" id="saveEntry" className="primary">保存到草稿</button>
        </footer>
      </form>
    </Dialog>
  )
}
