package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

type portalPeriod struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

type portalView struct {
	Calendar   *termCalendar  `json:"calendar"`
	SchoolName string         `json:"school_name"`
	Weeks      int            `json:"weeks"`
	Periods    []portalPeriod `json:"periods"`
	Lessons    []portalLesson `json:"lessons"`
	Leave      []savedLeave   `json:"leave"`
}

// Keep the response separate from the stored data. In particular, students
// never receive registration records, class names or staff availability.
type portalLesson struct {
	DepartmentID int64  `json:"department_id"`
	Department   string `json:"department"`
	LessonID     string `json:"lesson_id"`
	Course       string `json:"course"`
	Teacher      string `json:"teacher"`
	Weeks        []int  `json:"weeks"`
	Building     string `json:"building"`
	Locked       bool   `json:"locked"`
	temporaryPlacement
	*portalOptions
}

type portalOptions struct {
	Allowed []string `json:"allowed"`
	Rooms   []string `json:"rooms"`
}

type portalPlan struct {
	Weeks    int            `json:"weeks"`
	Periods  []portalPeriod `json:"periods"`
	Teachers []struct {
		Name  string       `json:"name"`
		Leave []savedLeave `json:"leave"`
	} `json:"teachers"`
	Rooms []struct {
		Name     string `json:"name"`
		Kind     string `json:"kind"`
		Building string `json:"building"`
	} `json:"rooms"`
	Lessons []struct {
		temporaryLesson
		Course string   `json:"course"`
		Kind   string   `json:"kind"`
		Groups []string `json:"groups"`
	} `json:"lessons"`
	Students []registeredStudent `json:"students"`

	placements map[string]temporaryPlacement
	buildings  map[string]string
}

func readPortalPlan(d jointDepartment) (*portalPlan, error) {
	p := &portalPlan{buildings: make(map[string]string)}
	if len(d.School) == 0 {
		return p, nil
	}
	if err := json.Unmarshal(d.School, p); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(d.Assignments, &p.placements); err != nil {
		return nil, err
	}
	for _, room := range p.Rooms {
		p.buildings[room.Name] = room.Building
	}
	for _, l := range p.Lessons {
		pos := p.placements[l.ID]
		if pos.Day < 1 || pos.Day > 5 || pos.Period < 1 || pos.Period > len(p.Periods) ||
			p.Weeks > 32 || checkTemporaryWeeks(l.Weeks, p.Weeks) != nil {
			return nil, errors.New("已保存的课程安排不完整")
		}
	}
	return p, nil
}

var errPortalCalendar = errors.New("你的跨学院课程使用了不同的作息时间，请联系教务核对校历")

func personalSchedule(view jointView, role, binding string) (portalView, error) {
	out := portalView{Periods: []portalPeriod{}, Lessons: []portalLesson{}, Leave: []savedLeave{}}
	relevant := false
	for _, d := range view.Departments {
		if len(d.School) == 0 {
			continue
		}
		p, err := readPortalPlan(d)
		if err != nil {
			return out, err
		}
		var student registeredStudent
		if role == "student" {
			for _, r := range p.Students {
				if r.ID == binding {
					student = r
					break
				}
			}
		}
		start, leaves := len(out.Lessons), len(out.Leave)
		for _, l := range p.Lessons {
			teaches := role == "teacher" && l.Teacher == binding
			attends := student.Group != "" && slices.Contains(l.Groups, student.Group) || slices.Contains(student.Lessons, l.ID)
			if !teaches && !attends {
				continue
			}
			pos := p.placements[l.ID]
			entry := portalLesson{
				DepartmentID: d.ID, Department: d.Name, LessonID: l.ID, Course: l.Course, Teacher: l.Teacher,
				Weeks: l.Weeks, Building: p.buildings[pos.Room], Locked: l.Lock != nil, temporaryPlacement: pos,
			}
			if teaches {
				entry.portalOptions = &portalOptions{Allowed: append([]string{}, l.Allowed...), Rooms: []string{}}
				for _, r := range p.Rooms {
					if r.Kind == l.Kind {
						entry.Rooms = append(entry.Rooms, r.Name)
					}
				}
			}
			out.Lessons = append(out.Lessons, entry)
		}
		if role == "teacher" {
			for _, t := range p.Teachers {
				if t.Name == binding {
					out.Leave = append(out.Leave, t.Leave...)
				}
			}
		}
		// Before the first joint publication, unrelated departments can have
		// different calendars. Only the viewer's own meetings need to agree.
		if start == len(out.Lessons) && leaves == len(out.Leave) {
			if out.Weeks == 0 {
				out.Weeks, out.Periods = p.Weeks, p.Periods
			}
			continue
		}
		if relevant && !slices.Equal(out.Periods, p.Periods) {
			return out, errPortalCalendar
		}
		if !relevant {
			out.Weeks, out.Periods, relevant = p.Weeks, p.Periods, true
		}
		out.Weeks = max(out.Weeks, p.Weeks)
	}
	if len(out.Leave) != 0 {
		// A shared teacher's leave can be recorded in several departments.
		// Reuse temporary edits' union semantics, including whole-week leave.
		calendar := temporarySchool{Weeks: out.Weeks}
		for day := 1; day <= 5; day++ {
			for period := range out.Periods {
				calendar.slots = append(calendar.slots, fmt.Sprintf("%d-%d", day, period+1))
			}
		}
		entries := out.Leave
		out.Leave = []savedLeave{}
		for _, entry := range entries {
			var err error
			out.Leave, _, err = calendar.updateLeave(out.Leave, &temporaryLeave{Weeks: entry.Weeks, Slots: entry.Slots})
			if err != nil {
				return out, err
			}
		}
	}
	return out, nil
}

func (s *server) portal(c *gin.Context) {
	account := viewer(c)
	if account.SchoolID == nil || account.Binding == "" || (account.Role != "teacher" && account.Role != "student") {
		fail(c, 403, "仅已绑定身份的教师或学生可查看个人课表")
		return
	}
	ctx := c.Request.Context()
	view, err := s.campusSnapshot(ctx, *account.SchoolID)
	if err != nil {
		problem(c, err)
		return
	}
	out, err := personalSchedule(view, account.Role, account.Binding)
	if errors.Is(err, errPortalCalendar) {
		fail(c, 422, err.Error())
		return
	}
	if err == nil {
		out.Calendar, err = loadCalendar(ctx, s.db, *account.SchoolID)
	}
	if err == nil {
		err = s.db.QueryRow(ctx, "SELECT name FROM schools WHERE id=$1", *account.SchoolID).Scan(&out.SchoolName)
	}
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, out)
}

type planDigest struct {
	lines []string
	total int
}

func (d *planDigest) add(line string) {
	d.total++
	if len(d.lines) < 8 {
		d.lines = append(d.lines, line)
	}
}

func (d *planDigest) body() string {
	text := strings.Join(d.lines, "\n")
	if extra := d.total - len(d.lines); extra > 0 {
		text += fmt.Sprintf("\n另有 %d 项调整，请查看个人课表。", extra)
	}
	return text
}

type noticeMeeting struct {
	temporaryPlacement
	clock                     portalPeriod
	course, teacher, building string
}

type noticeSeries struct {
	groups []string
	weeks  [33]noticeMeeting
}

type noticeIndex struct {
	series   map[string]*noticeSeries
	byGroup  map[string][]*planDigest
	elective map[string][]*planDigest
}

// Rust validates that the original and all temporary parts have the same
// groups and elective roster. Index the audience once per local series, and
// keep group membership compact instead of expanding every student's weeks.
func (p *portalPlan) noticeIndex(students map[string]*planDigest) noticeIndex {
	index := noticeIndex{make(map[string]*noticeSeries), make(map[string][]*planDigest), make(map[string][]*planDigest)}
	for _, l := range p.Lessons {
		id := l.SeriesID
		if id == "" {
			id = l.ID
		}
		if index.series[id] == nil {
			index.series[id] = &noticeSeries{groups: l.Groups}
		}
		pos := p.placements[l.ID]
		for _, w := range l.Weeks {
			index.series[id].weeks[w] = noticeMeeting{pos, p.Periods[pos.Period-1], l.Course, l.Teacher, p.buildings[pos.Room]}
		}
	}
	for _, student := range p.Students {
		d := students[student.ID]
		if d == nil {
			continue
		}
		if student.Group != "" {
			index.byGroup[student.Group] = append(index.byGroup[student.Group], d)
		}
		for _, id := range student.Lessons {
			if index.series[id] != nil {
				index.elective[id] = append(index.elective[id], d)
			}
		}
	}
	return index
}

func (index noticeIndex) audience(id string, members map[*planDigest]byte, side byte) *noticeSeries {
	s := index.series[id]
	if s == nil {
		return &noticeSeries{}
	}
	for _, group := range s.groups {
		for _, d := range index.byGroup[group] {
			members[d] |= side
		}
	}
	for _, d := range index.elective[id] {
		members[d] |= side
	}
	return s
}

func noticeLabel(s string) string {
	r := []rune(strings.Join(strings.Fields(s), " "))
	if len(r) > 36 {
		return string(r[:36]) + "…"
	}
	return string(r)
}

func (m noticeMeeting) detail() string {
	t := m.clock
	return fmt.Sprintf("周%s第%d大节（%02d:%02d–%02d:%02d）%s %s，%s",
		[]string{"", "一", "二", "三", "四", "五"}[m.Day], m.Period, t.Start/60, t.Start%60, t.End/60, t.End%60,
		noticeLabel(m.building), noticeLabel(m.Room), noticeLabel(m.teacher))
}

type noticeChange struct{ old, next noticeMeeting }

func (change noticeChange) describe(dept string, weeks []string, calendar *termCalendar) string {
	old, next := change.old, change.next
	prefix := noticeLabel(dept) + " 第" + strings.Join(weeks, "、") + "周 "
	if calendar != nil {
		var dates []string
		for _, wk := range weeks {
			w, _ := strconv.Atoi(wk)
			var actual []string
			for _, day := range []int{old.Day, next.Day} {
				if day == 0 {
					continue
				}
				when := calendar.teachingDate(w, day)
				if d, err := time.Parse(time.DateOnly, when); err == nil {
					when += " 周" + []string{"日", "一", "二", "三", "四", "五", "六"}[d.Weekday()]
				}
				if !slices.Contains(actual, when) {
					actual = append(actual, when)
				}
			}
			dates = append(dates, strings.Join(actual, " → "))
		}
		prefix += "（实际日期 " + strings.Join(dates, "、") + "）按原教学日 "
	}
	switch {
	case old.Day == 0:
		return prefix + "新增《" + noticeLabel(next.course) + "》" + next.detail()
	case next.Day == 0:
		return prefix + "移除《" + noticeLabel(old.course) + "》" + old.detail()
	case old.course != next.course:
		return prefix + "《" + noticeLabel(old.course) + "》" + old.detail() + " → 《" + noticeLabel(next.course) + "》" + next.detail()
	default:
		return prefix + "《" + noticeLabel(old.course) + "》" + old.detail() + " → " + next.detail()
	}
}

func sendSeriesChanges(dept string, old, next *noticeSeries, teachers map[string]*planDigest, students []*planDigest, calendar *termCalendar) {
	// Identical moves on several non-consecutive weeks belong in one line.
	var order []noticeChange
	weeks := make(map[noticeChange][]string)
	for w := 1; w <= 32; w++ {
		change := noticeChange{old.weeks[w], next.weeks[w]}
		if change.old == change.next {
			continue
		}
		if weeks[change] == nil {
			order = append(order, change)
		}
		weeks[change] = append(weeks[change], strconv.Itoa(w))
	}
	for _, change := range order {
		a, b := teachers[change.old.teacher], teachers[change.next.teacher]
		if a == nil && b == nil && len(students) == 0 {
			continue
		}
		line := change.describe(dept, weeks[change], calendar)
		if a != nil {
			a.add(line)
		}
		if b != nil && b != a {
			b.add(line)
		}
		for _, d := range students {
			d.add(line)
		}
	}
}

func collectPlanChanges(before, after jointView, teachers, students map[string]*planDigest) error {
	if len(teachers)+len(students) == 0 {
		return nil
	}
	previous := make(map[int64]jointDepartment)
	for _, d := range before.Departments {
		previous[d.ID] = d
	}
	for _, d := range after.Departments {
		was := previous[d.ID]
		if len(was.School) == 0 || (bytes.Equal(was.School, d.School) && bytes.Equal(was.Assignments, d.Assignments)) {
			continue
		}
		oldPlan, err := readPortalPlan(was)
		if err != nil {
			return err
		}
		newPlan, err := readPortalPlan(d)
		if err != nil {
			return err
		}
		old, next := oldPlan.noticeIndex(students), newPlan.noticeIndex(students)
		ids := append(slices.Collect(maps.Keys(old.series)), slices.Collect(maps.Keys(next.series))...)
		slices.Sort(ids)
		for _, id := range slices.Compact(ids) {
			members := make(map[*planDigest]byte)
			a, b := old.audience(id, members, 1), next.audience(id, members, 2)
			// Adding or dropping an elective changes one person's timetable
			// even if neither the class nor its teacher has moved.
			var audience [4][]*planDigest
			for recipient, side := range members {
				audience[side] = append(audience[side], recipient)
			}
			sendSeriesChanges(d.Name, a, b, teachers, audience[3], after.Calendar)
			if len(audience[1]) != 0 {
				sendSeriesChanges(d.Name, a, &noticeSeries{}, nil, audience[1], after.Calendar)
			}
			if len(audience[2]) != 0 {
				sendSeriesChanges(d.Name, &noticeSeries{}, b, nil, audience[2], after.Calendar)
			}
		}
	}
	return nil
}

// The caller's publication transaction owns the notification write. No
// message can become visible for a rejected, failed or rolled-back preview.
func notifyPlanChanges(ctx context.Context, tx pgx.Tx, school int64, before, after jointView) error {
	rows, err := tx.Query(ctx, `SELECT username,role,binding FROM accounts
		WHERE school_id=$1 AND role IN ('teacher','student') AND binding<>''`, school)
	if err != nil {
		return err
	}
	defer rows.Close()
	teachers, students := make(map[string]*planDigest), make(map[string]*planDigest)
	accounts := make(map[string]*planDigest)
	for rows.Next() {
		var name, role, binding string
		if err := rows.Scan(&name, &role, &binding); err != nil {
			return err
		}
		bindings := students
		if role == "teacher" {
			bindings = teachers
		}
		if bindings[binding] == nil {
			bindings[binding] = &planDigest{}
		}
		accounts[name] = bindings[binding]
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := collectPlanChanges(before, after, teachers, students); err != nil {
		return err
	}
	var names, bodies []string
	flush := func() error {
		if len(names) == 0 {
			return nil
		}
		_, err := tx.Exec(ctx, `INSERT INTO notifications(username,title,body)
			SELECT recipient,'课表调整通知',message FROM unnest($1::text[], $2::text[]) AS batch(recipient,message)`, names, bodies)
		names, bodies = names[:0], bodies[:0]
		return err
	}
	for username, d := range accounts {
		if d.total != 0 {
			names, bodies = append(names, username), append(bodies, d.body())
			if len(names) == 500 {
				if err := flush(); err != nil {
					return err
				}
			}
		}
	}
	return flush()
}
