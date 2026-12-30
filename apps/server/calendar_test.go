package main

import (
	"reflect"
	"slices"
	"strings"
	"testing"
)

func sampleTerm() termCalendar {
	return termCalendar{Name: "春季学期", StartDate: "2027-03-01", Weeks: 2, Holidays: []termHoliday{
		{Name: "闭校", StartDate: "2027-03-06", EndDate: "2027-03-06"},
		{Name: "校庆", StartDate: "2027-03-01", EndDate: "2027-03-01"},
	}}
}

func TestCalendarWeekendAssignment(t *testing.T) {
	input := sampleTerm()
	cal, err := planCalendar(input)
	if err != nil || len(cal.Conflicts) != 0 || !slices.Equal(cal.Makeups, []makeupDay{{"2027-03-01", "2027-03-07", false}}) {
		t.Fatalf("unexpected calendar %+v, %v", cal, err)
	}
	if cal.teachingDate(1, 1) != "2027-03-07" || cal.teachingDate(2, 1) != "2027-03-08" || cal.teachingDate(3, 1) != "" || cal.teachingDate(1, 7) != "" || (*termCalendar)(nil).teachingDate(1, 1) != "" {
		t.Fatal("unexpected teaching day")
	}
	again, err := planCalendar(cal)
	if err != nil || !reflect.DeepEqual(again, cal) {
		t.Fatal("calendar preview should be deterministic")
	}
	// A closer Sunday in the previous week must not displace a same-week Saturday.
	if got := assignWeekends([]int{7}, []int{6, 12}); got[7] != 12 {
		t.Fatal(got)
	}
	// Assigning day 12 to the first holiday would leave day 11 with
	// a cross-week move even though it could have stayed in its own week.
	if got := assignWeekends([]int{4, 11}, []int{12, 19}); got[4] != 19 || got[11] != 12 {
		t.Fatal(got)
	}
	// Both sources need a Saturday. The second nearest choice for day 7
	// beats sending day 11 back to the previous weekend.
	if got := assignWeekends([]int{7, 11}, []int{6, 12}); got[7] != 6 || got[11] != 12 {
		t.Fatal(got)
	}
	if got := assignWeekends([]int{0, 1, 2}, []int{5}); len(got) != 1 || got[2] != 5 {
		t.Fatal(got)
	}
	input.Holidays[1].EndDate = "2027-03-04"
	cal, err = planCalendar(input)
	if err != nil || len(cal.Makeups) != 4 || len(cal.Conflicts) != 1 {
		t.Fatalf("insufficient weekends: %+v", cal)
	}
	input.Makeups = []makeupDay{{"2027-03-01", "2027-03-13", true}}
	input.Holidays[1].EndDate = "2027-03-03"
	cal, err = planCalendar(input)
	if err != nil || len(cal.Conflicts) != 0 || cal.teachingDate(1, 1) != "2027-03-13" {
		t.Fatalf("pin lost: %+v", cal)
	}
	used := map[string]bool{}
	for _, m := range cal.Makeups {
		if used[m.Target] || m.Target == "" || m.Target == "2027-03-06" {
			t.Fatalf("duplicate or blocked day: %+v", cal)
		}
		used[m.Target] = true
	}
	input.Makeups = append(input.Makeups, makeupDay{"2027-03-02", "2027-03-13", true})
	if c, e := planCalendar(input); e != nil || len(c.Conflicts) == 0 {
		t.Fatal("double-booked weekend accepted")
	}
	for _, invalid := range []string{"2027-02-27", "2027-03-06", "2027-03-08", "2027-03-20", "invalid"} {
		input.Makeups = []makeupDay{{"2027-03-01", invalid, true}}
		if c, e := planCalendar(input); e != nil || len(c.Conflicts) == 0 {
			t.Fatalf("bad destination accepted: %s", invalid)
		}
	}
}

func TestCalendarBoundaries(t *testing.T) {
	for _, edit := range []func(*termCalendar){
		func(c *termCalendar) { c.Name = "  " },
		func(c *termCalendar) { c.StartDate = "2027-02-29" },
		func(c *termCalendar) { c.StartDate = "2027-03-02" },
		func(c *termCalendar) { c.Weeks = 33 },
		func(c *termCalendar) { c.Holidays[0].StartDate = c.StartDate },
		func(c *termCalendar) { c.Holidays[0].EndDate = "2027-03-05" },
		func(c *termCalendar) { c.Holidays[0].EndDate = "2027-03-15" },
		func(c *termCalendar) { c.Makeups = []makeupDay{{"2027-03-02", "2027-03-07", true}} },
	} {
		c := sampleTerm()
		edit(&c)
		if _, e := planCalendar(c); e == nil {
			t.Fatalf("invalid term accepted: %+v", c)
		}
	}
	c, err := planCalendar(termCalendar{Name: "测试", StartDate: "2024-02-26", Weeks: 2, Holidays: []termHoliday{{"闰日", "2024-02-29", "2024-02-29"}}})
	if err != nil || c.teachingDate(1, 4) != "2024-03-02" {
		t.Fatalf("leap day: %+v %v", c, err)
	}
	c, err = planCalendar(termCalendar{Name: "测试", StartDate: "2029-12-31", Weeks: 2})
	if err != nil || c.teachingDate(2, 5) != "2030-01-11" {
		t.Fatal("cross-year term")
	}
}

func TestCalendarPublication(t *testing.T) {
	a, admin := newJointTest(t)
	a.portalHome(admin)
	a.portalAccount(admin, "campus-reader", "viewer", "", 201)
	a.portalAccount(admin, "campus-editor", "editor", "", 201)
	a.portalAccount(admin, "writing", "teacher", "王老师", 201)
	a.portalAccount(admin, "logic", "teacher", "林老师", 201)
	a.portalAccount(admin, "pupil", "student", "000041", 201)
	reader, editor := a.login("campus-reader"), a.login("campus-editor")
	teacher, other, pupil := a.login("writing"), a.login("logic"), a.login("pupil")
	const path = "/schools/1/calendar"
	const preview = path + "/preview"
	var cal *termCalendar
	a.call(reader, "GET", path, nil, 200, &cal)
	if cal != nil {
		t.Fatal("unexpected initial calendar")
	}
	a.call(pupil, "GET", path, nil, 403, nil)
	a.call(reader, "POST", preview, sampleTerm(), 403, nil)
	a.call(reader, "POST", path, sampleTerm(), 403, nil)
	a.call(admin, "POST", "/schools", map[string]string{"name": "其他学校"}, 201, nil)
	a.call(editor, "GET", "/schools/2/calendar", nil, 404, nil)
	short := sampleTerm()
	short.Weeks = 1
	a.call(editor, "POST", preview, short, 200, &cal)
	if len(cal.Conflicts) == 0 {
		t.Fatal("truncated semester accepted")
	}
	a.call(editor, "POST", path, cal, 422, nil)
	before := a.history()
	a.call(editor, "POST", preview, sampleTerm(), 200, &cal)
	if len(cal.Conflicts) > 0 || cal.Version != 0 {
		t.Fatalf("bad preview %+v", cal)
	}
	a.inbox(pupil, 0)
	a.call(editor, "POST", path, sampleTerm(), 422, nil)
	stale := *cal
	var saved termCalendar
	a.call(editor, "POST", path, cal, 200, &saved)
	if saved.Version != 1 {
		t.Fatalf("unexpected revision: %+v", saved)
	}
	a.call(admin, "POST", path, stale, 409, nil)
	a.call(reader, "GET", path, nil, 200, &cal)
	if !reflect.DeepEqual(saved, *cal) {
		t.Fatal("persisted calendar differs from preview")
	}
	a.call(editor, "POST", path, cal, 200, nil)
	if !strings.Contains(a.inbox(pupil, 1)[0].Body, "2027-03-07") {
		t.Fatal("missing makeup notice")
	}
	a.inbox(teacher, 1)
	a.inbox(other, 0)
	cal.Makeups = []makeupDay{{"2027-03-01", "2027-03-13", true}}
	a.call(editor, "POST", preview, cal, 200, &saved)
	a.call(admin, "POST", path, saved, 200, &cal)
	if cal.teachingDate(1, 1) != "2027-03-13" || cal.Version != 2 {
		t.Fatal("manual update missing")
	}
	a.inbox(pupil, 2)
	a.inbox(other, 0)
	cal.Holidays, cal.Makeups = nil, nil
	a.call(admin, "POST", path, cal, 200, nil)
	if !strings.Contains(a.inbox(teacher, 3)[0].Body, "2027-03-01") {
		t.Fatal("missing notice after removing a holiday")
	}
	if before != a.history() {
		t.Fatal("calendar publication rewrote a department plan")
	}
}
