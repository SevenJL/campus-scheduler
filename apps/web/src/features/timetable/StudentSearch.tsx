import './students.css'

interface Props {
  id: string
  ids: string[]
  value: string
  onChange: (id: string) => void
}

export default function StudentSearch({ id, ids, value, onChange }: Props) {
  // Keep the DOM bounded for large campuses. The actual lookup always uses
  // the exact, case-sensitive string and retains leading zeros.
  const matches: string[] = []
  for (const key of ids) {
    if (key.includes(value)) matches.push(key)
    if (matches.length === 40) break
  }
  return (
    <div className="student-search">
      <input type="search" id={id} list={id + 'Options'} aria-label="搜索学生编号"
        placeholder="输入学生编号" autoComplete="off" spellCheck={false} value={value}
        onFocus={event => event.target.select()}
        onChange={event => onChange(event.target.value.trim())} />
      <datalist id={id + 'Options'}>
        {matches.map(key => <option key={key} value={key} />)}
      </datalist>
    </div>
  )
}
