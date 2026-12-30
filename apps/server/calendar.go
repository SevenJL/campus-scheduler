package main

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

//go:embed calendar.sql
var calendarSchema string

type termHoliday struct {
	Name      string `json:"name"`
	StartDate string `json:"start_date"`
	EndDate   string `json:"end_date"`
}

type makeupDay struct {
	Date   string `json:"date"`
	Target string `json:"target"`
	Manual bool   `json:"manual"`
}

type termCalendar struct {
	Name      string        `json:"name"`
	StartDate string        `json:"start_date"`
	Weeks     int           `json:"weeks"`
	Version   int64         `json:"version"`
	Holidays  []termHoliday `json:"holidays"`
	Makeups   []makeupDay   `json:"makeups"`
	Conflicts []string      `json:"conflicts"`
}

func loadCalendar(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, school int64) (*termCalendar, error) {
	var cal termCalendar
	err := db.QueryRow(ctx, "SELECT calendar FROM term_calendars WHERE school_id=$1", school).Scan(&cal)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &cal, nil
}

// Weeks and slots in the solver remain teaching weeks. All departments use
// the same one-to-one whole-day mapping, preserving periods, travel and rooms.
func (c *termCalendar) teachingDate(week, day int) string {
	if c == nil || week < 1 || day < 1 || day > 5 || week > c.Weeks {
		return ""
	}
	start, err := time.Parse(time.DateOnly, c.StartDate)
	if err != nil {
		return ""
	}
	date := start.AddDate(0, 0, (week-1)*7+day-1).Format(time.DateOnly)
	index, found := slices.BinarySearchFunc(c.Makeups, date, func(item makeupDay, key string) int { return strings.Compare(item.Date, key) })
	if found {
		return c.Makeups[index].Target
	}
	return date
}

func calendarLabel(value string) bool {
	return value != "" && utf8.RuneCountInString(value) <= 80 && strings.IndexFunc(value, unicode.IsControl) < 0
}

// All inputs are civil dates. UTC arithmetic avoids the host's timezone
// and daylight saving transitions. Manual moves reserve weekends first.
func planCalendar(input termCalendar) (termCalendar, error) {
	c := termCalendar{Name: strings.TrimSpace(input.Name), StartDate: input.StartDate, Weeks: input.Weeks, Version: input.Version,
		Holidays: append([]termHoliday{}, input.Holidays...), Makeups: []makeupDay{}, Conflicts: []string{}}
	if !calendarLabel(c.Name) {
		return c, errors.New("请填写 1 至 80 字的学期名称")
	}
	if c.Weeks < 1 || c.Weeks > 32 || c.Version < 0 {
		return c, errors.New("学期需要 1 至 32 个教学周和有效的版本号")
	}
	start, err := time.Parse(time.DateOnly, c.StartDate)
	if err != nil || start.Weekday() != time.Monday || start.Year() < 1 || start.AddDate(0, 0, c.Weeks*7-1).Year() > 9999 {
		return c, errors.New("请将开学日期设为第一教学周的周一")
	}
	count := c.Weeks * 7
	if len(c.Holidays) > count || len(input.Makeups) > c.Weeks*5 {
		return c, errors.New("假期或补课安排数量超出本学期天数")
	}
	offset := func(label string) int {
		d, e := time.Parse(time.DateOnly, label)
		if e != nil || d.Before(start) || !d.Before(start.AddDate(0, 0, count)) {
			return -1
		}
		return int(d.Sub(start) / (24 * time.Hour))
	}
	label := func(at int) string { return start.AddDate(0, 0, at).Format(time.DateOnly) }
	holiday := make([]bool, count)
	slices.SortFunc(c.Holidays, func(a, b termHoliday) int { return strings.Compare(a.StartDate, b.StartDate) })
	for i := range c.Holidays {
		h := &c.Holidays[i]
		h.Name = strings.TrimSpace(h.Name)
		if !calendarLabel(h.Name) {
			return c, errors.New("请为每个假期填写 1 至 80 字的名称")
		}
		a, b := offset(h.StartDate), offset(h.EndDate)
		if a < 0 || b < a {
			return c, fmt.Errorf("请检查「%s」的起止日期，应在 %s 至 %s 之间", h.Name, c.StartDate, label(count-1))
		}
		for d := a; d <= b; d++ {
			if holiday[d] {
				return c, fmt.Errorf("假期日期重复，请核对 %s", label(d))
			}
			holiday[d] = true
		}
	}

	pinned, used := map[int]string{}, map[int]string{}
	for _, move := range input.Makeups {
		if !move.Manual {
			continue
		}
		source, target := offset(move.Date), offset(move.Target)
		if source < 0 || source%7 >= 5 || !holiday[source] {
			return c, errors.New("请仅为假期内的周一至周五指定补课日")
		}
		if _, exists := pinned[source]; exists {
			return c, fmt.Errorf("%s 只能指定一个补课日", move.Date)
		}
		pinned[source] = move.Target
		switch {
		case target < 0 || target%7 < 5 || holiday[target]:
			c.Conflicts = append(c.Conflicts, move.Date+" 请改选学期内未放假的周六或周日")
		case used[target] != "":
			c.Conflicts = append(c.Conflicts, fmt.Sprintf("%s 与 %s 都指定在 %s 补课，请调整其中一天", used[target], move.Date, move.Target))
		default:
			used[target] = move.Date
		}
	}
	var sources, available []int
	for d := range count {
		if d%7 >= 5 {
			if !holiday[d] && used[d] == "" {
				available = append(available, d)
			}
		} else if _, fixed := pinned[d]; holiday[d] && !fixed {
			sources = append(sources, d)
		}
	}
	auto := assignWeekends(sources, available)
	for d := range count {
		if !holiday[d] || d%7 >= 5 {
			continue
		}
		target, manual := pinned[d]
		if !manual {
			if to, ok := auto[d]; ok {
				target = label(to)
			} else {
				c.Conflicts = append(c.Conflicts, label(d)+" 没有可用的补课日，请调整假期范围或延长学期")
			}
		}
		c.Makeups = append(c.Makeups, makeupDay{Date: label(d), Target: target, Manual: manual})
	}
	return c, nil
}

// Rectangular Hungarian assignment on day offsets. Dummy columns handle
// insufficient weekends. A single cross-week move costs more than the sum
// of all possible date distances (64 weekends x (223 days x 65 + 1)).
// One day's distance in turn costs more than all early-day penalties.
// This keeps as many moves as possible in-week, then minimizes total
// displacement. On ties prefer making up the class after the holiday.
func assignWeekends(sources, available []int) map[int]int {
	result := make(map[int]int)
	if len(sources) == 0 || len(available) == 0 {
		return result
	}
	n, m := len(sources), max(len(sources), len(available))
	cost := func(i, j int) int {
		if j > len(available) {
			return 0
		}
		a, b := sources[i-1], available[j-1]
		d := 65 * (b - a)
		if d < 0 {
			d = 1 - d
		}
		if a/7 != b/7 {
			d += 1_000_000
		}
		return d
	}
	const inf = 1 << 28
	u, v := make([]int, n+1), make([]int, m+1)
	owner, parent := make([]int, m+1), make([]int, m+1)
	for i := 1; i <= n; i++ {
		owner[0] = i
		j := 0
		best, seen := make([]int, m+1), make([]bool, m+1)
		for k := range best {
			best[k] = inf
		}
		for {
			seen[j] = true
			row := owner[j]
			delta, next := inf, 0
			for k := 1; k <= m; k++ {
				if seen[k] {
					continue
				}
				if candidate := cost(row, k) - u[row] - v[k]; candidate < best[k] {
					best[k], parent[k] = candidate, j
				}
				if best[k] < delta {
					delta, next = best[k], k
				}
			}
			for k := range best {
				if seen[k] {
					u[owner[k]] += delta
					v[k] -= delta
				} else {
					best[k] -= delta
				}
			}
			j = next
			if owner[j] == 0 {
				break
			}
		}
		for j != 0 {
			prev := parent[j]
			owner[j] = owner[prev]
			j = prev
		}
	}
	for j, d := range available {
		if i := owner[j+1]; i != 0 {
			result[sources[i-1]] = d
		}
	}
	return result
}

func (s *server) calendarRoutes(api *gin.RouterGroup) {
	group := api.Group("/schools/:school/calendar", s.authorizeSchool)
	group.GET("", s.getCalendar)
	group.POST("/preview", canEdit, s.previewCalendar)
	group.POST("", canEdit, s.saveCalendar)
}

func (s *server) getCalendar(c *gin.Context) {
	cal, err := loadCalendar(c.Request.Context(), s.db, c.GetInt64("school"))
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, cal)
}

var errCalendarChanged = errors.New("校历已更新，请重新读取校历并核对补课日期")

func (s *server) previewCalendar(c *gin.Context) { s.editCalendar(c, false) }
func (s *server) saveCalendar(c *gin.Context)    { s.editCalendar(c, true) }

func (s *server) editCalendar(c *gin.Context, save bool) {
	var input termCalendar
	if !read(c, &input) {
		return
	}
	next, err := planCalendar(input)
	if err != nil {
		fail(c, 422, err.Error())
		return
	}

	ctx, school, author := c.Request.Context(), c.GetInt64("school"), viewer(c).Username
	current, err := loadCalendar(ctx, s.db, school)
	if err != nil {
		problem(c, err)
		return
	}
	if (current == nil && input.Version != 0) || (current != nil && input.Version != current.Version) {
		fail(c, 409, errCalendarChanged.Error())
		return
	}
	view, err := s.campusSnapshot(ctx, school)
	if err != nil {
		problem(c, err)
		return
	}
	var plans []*portalPlan
	for _, d := range view.Departments {
		if d.Version == nil {
			continue
		}
		plan, err := readPortalPlan(d)
		if err != nil {
			problem(c, err)
			return
		}
		if plan.Weeks > next.Weeks {
			next.Conflicts = append(next.Conflicts, fmt.Sprintf("「%s」课表有 %d 周，请增加校历周数", d.Name, plan.Weeks))
		}
		plans = append(plans, plan)
	}
	if !save {
		c.JSON(200, next)
		return
	}
	if len(next.Conflicts) != 0 {
		fail(c, 422, next.Conflicts[0])
		return
	}
	// Rebuild even after preview. Never trust a client-provided automatic
	// move, a cleared conflict list or an outdated manual override.
	if !slices.Equal(next.Makeups, input.Makeups) {
		fail(c, 422, "请先重新预览并确认全部补课日期")
		return
	}

	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := lockSchool(ctx, tx, school, author); err != nil {
			return err
		}
		if err := checkCampus(ctx, tx, school, view.versions()); err != nil {
			return err
		}
		old, err := loadCalendar(ctx, tx, school)
		if err != nil {
			return err
		}
		if old == nil {
			if next.Version != 0 {
				return errCalendarChanged
			}
		} else {
			if next.Version != old.Version {
				return errCalendarChanged
			}
			if next.Name == old.Name && next.StartDate == old.StartDate && next.Weeks == old.Weeks &&
				slices.Equal(next.Holidays, old.Holidays) && slices.Equal(next.Makeups, old.Makeups) {
				return nil
			}
		}
		next.Version++
		if _, err = tx.Exec(ctx, `INSERT INTO term_calendars(school_id,version,calendar,author) VALUES($1,$2,$3,$4)
			ON CONFLICT (school_id) DO UPDATE SET version=excluded.version,calendar=excluded.calendar,
				author=excluded.author,updated_at=clock_timestamp()`, school, next.Version, next, author); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "DELETE FROM joint_previews WHERE school_id=$1", school); err != nil {
			return err
		}
		return notifyCalendarChanges(ctx, tx, school, plans, old, &next)
	})
	if errors.Is(err, errCalendarChanged) {
		fail(c, 409, err.Error())
		return
	}
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, next)
}

func calendarChanges(old, next *termCalendar) map[int]string {
	lines := make(map[int]string)
	start, _ := time.Parse(time.DateOnly, next.StartDate)
	for w := 1; w <= next.Weeks; w++ {
		for day := 1; day <= 5; day++ {
			source := start.AddDate(0, 0, (w-1)*7+day-1).Format(time.DateOnly)
			before, after := old.teachingDate(w, day), next.teachingDate(w, day)
			if before == "" {
				before = source
			}
			if before == after {
				continue
			}
			d, _ := time.Parse(time.DateOnly, after)
			action := "上课"
			if source != after {
				action = "补课"
			}
			lines[(w-1)*5+day-1] = fmt.Sprintf("第 %d 周周%s课程 · %s → %s（周%s）%s，原时段和教室不变", w,
				[]string{"", "一", "二", "三", "四", "五"}[day], before, after, []string{"日", "一", "二", "三", "四", "五", "六"}[d.Weekday()], action)
		}
	}
	return lines
}

// One line per affected teaching day, regardless of the number of classes
// or departments the recipient attends. Do not broadcast to the entire school.
func notifyCalendarChanges(ctx context.Context, tx pgx.Tx, school int64, plans []*portalPlan, old, next *termCalendar) error {
	changed := calendarChanges(old, next)
	if len(changed) == 0 || len(plans) == 0 {
		return nil
	}
	rows, err := tx.Query(ctx, `SELECT username,role,binding FROM accounts
		WHERE school_id=$1 AND role IN ('teacher','student')`, school)
	if err != nil {
		return err
	}
	defer rows.Close()
	teachers, students := map[string]*planDigest{}, map[string]*planDigest{}
	names := make(map[*planDigest]string)
	for rows.Next() {
		var user, role, binding string
		if err := rows.Scan(&user, &role, &binding); err != nil {
			return err
		}
		id := &planDigest{}
		names[id] = user
		if role == "teacher" {
			teachers[binding] = id
		} else {
			students[binding] = id
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(names) == 0 {
		return nil
	}
	type daySet [32 * 5]bool
	affected := map[*planDigest]*daySet{}
	add := func(id *planDigest, at int) {
		if id == nil {
			return
		}
		if affected[id] == nil {
			affected[id] = &daySet{}
		}
		affected[id][at] = true
	}
	for _, p := range plans {
		index := p.noticeIndex(students)
		for id, series := range index.series {
			var members map[*planDigest]byte
			for w := 1; w <= p.Weeks; w++ {
				meeting := series.weeks[w]
				at := (w-1)*5 + meeting.Day - 1
				if meeting.Day == 0 || changed[at] == "" {
					continue
				}
				if members == nil {
					members = map[*planDigest]byte{}
					index.audience(id, members, 1)
				}
				add(teachers[meeting.teacher], at)
				for member := range members {
					add(member, at)
				}
			}
		}
	}
	batch := make([][]any, 0, len(affected))
	for person, days := range affected {
		for at, include := range days {
			if include {
				person.add(changed[at])
			}
		}
		batch = append(batch, []any{names[person], "校历调整通知", person.body()})
	}
	if len(batch) == 0 {
		return nil
	}
	_, err = tx.CopyFrom(ctx, pgx.Identifier{"notifications"}, []string{"username", "title", "body"}, pgx.CopyFromRows(batch))
	return err
}
