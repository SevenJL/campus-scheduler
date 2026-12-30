package main

import (
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func portalFixture(split bool) jointView {
	version := int64(1)
	dept := func(id int64, name, school, placements string) jointDepartment {
		return jointDepartment{engineDepartment: engineDepartment{
			ID: id, Name: name, School: json.RawMessage(school), Assignments: json.RawMessage(placements),
		}, Version: &version}
	}
	const calendar = `{"weeks":32,"periods":[{"start":480,"end":570},{"start":600,"end":690}],`
	const staff = `"teachers":[{"name":"张","leave":[{"weeks":[3],"slots":[]}]},{"name":"代","leave":[{"weeks":[6],"slots":["1-2"]}]}],`
	home := calendar + staff + `
		"rooms":[{"name":"A101","kind":"普通","building":"一教"},{"name":"B303","kind":"普通","building":"二教"},{"name":"C","kind":"实验"}],
		"students":[{"id":"001","group":"一班","lessons":["L"]},{"id":"002","group":"一班"},{"id":"003","lessons":["L"]},{"id":"004","lessons":["X"]}],
		"lessons":[{"id":"X","teacher":"代","course":"其他课程","kind":"实验","weeks":[1]},
			{"id":"L","course":"数学","teacher":"张","kind":"普通","groups":["一班"],"weeks":[1,2,4,32],"allowed":["1-1","3-2"]}]}`
	placements := `{"X":{"day":5,"period":2,"room":"C"},"L":{"day":1,"period":1,"room":"A101"}}`
	if split {
		home = strings.ReplaceAll(home, `["L"]`, `["L","S"]`)
		home = strings.Replace(home, `[1,2,4,32]`, `[1,4]`, 1)
		home = strings.TrimSuffix(home, `]}`) + `,
			{"id":"S","series_id":"L","course":"数学","teacher":"代","kind":"普通","groups":["一班"],"weeks":[2,32]}]}`
		placements = strings.TrimSuffix(placements, `}`) + `,"S":{"day":3,"period":2,"room":"B303"}}`
	}
	// Course and group names are department-local even when IDs coincide.
	other := calendar + staff + `
		"rooms":[{"name":"东201","kind":"普通","building":"东楼"}],
		"students":[{"id":"001","lessons":["L"]}],
		"lessons":[{"id":"L","course":"写作","teacher":"张","kind":"普通","groups":["一班"],"weeks":[1],
			"lock":{"day":4,"period":2,"room":"东201"}}]}`
	return jointView{Departments: []jointDepartment{
		{engineDepartment: engineDepartment{ID: 1}},
		dept(2, "理院", home, placements),
		dept(3, "文院", other, `{"L":{"day":4,"period":2,"room":"东201"}}`),
	}}
}

func TestPortalPrivateProjection(t *testing.T) {
	view := portalFixture(true)
	student, err := personalSchedule(view, "student", "001")
	if err != nil || len(student.Lessons) != 3 || student.Weeks != 32 || len(student.Periods) != 2 {
		t.Fatalf("incorrect student timetable: %+v %v", student, err)
	}
	split, elective := student.Lessons[1], student.Lessons[2]
	if split.Teacher != "代" || split.Day != 3 || split.Room != "B303" || split.Building != "二教" ||
		!slices.Equal(split.Weeks, []int{2, 32}) || elective.DepartmentID != 3 || !elective.Locked {
		t.Fatalf("lost temporary teaching or cross-department elective: %+v", student)
	}
	raw, err := json.Marshal(student)
	if err != nil {
		t.Fatal(err)
	}
	for _, private := range []string{"001", "004", "一班", "其他课程", "allowed", "rooms", "groups", "slots", "series_id"} {
		if strings.Contains(string(raw), private) {
			t.Fatalf("student response leaked %q: %s", private, raw)
		}
	}
	if !strings.Contains(string(raw), `"leave":[]`) || !strings.Contains(string(raw), `"day":3,"period":2,"room":"B303"`) {
		t.Fatalf("missing public fields: %s", raw)
	}
	for id, count := range map[string]int{"002": 2, "003": 2, "004": 1, "1": 0} {
		p, err := personalSchedule(view, "student", id)
		if err != nil || len(p.Lessons) != count || p.Lessons == nil {
			t.Fatalf("student %s: %+v %v", id, p, err)
		}
	}

	teacher, err := personalSchedule(view, "teacher", "张")
	if err != nil || len(teacher.Lessons) != 2 ||
		!slices.Equal(teacher.Lessons[0].Allowed, []string{"1-1", "3-2"}) ||
		!slices.Equal(teacher.Lessons[0].Rooms, []string{"A101", "B303"}) ||
		!slices.Equal(teacher.Lessons[1].Rooms, []string{"东201"}) ||
		!reflect.DeepEqual(teacher.Leave, []savedLeave{{Weeks: []int{3}, Slots: []string{}}}) {
		t.Fatalf("wrong teacher, choices or shared leave: %+v %v", teacher, err)
	}
	raw, err = json.Marshal(teacher)
	if err != nil || !strings.Contains(string(raw), `"allowed":[]`) || strings.Contains(string(raw), "代") {
		t.Fatalf("unexpected teacher response: %s %v", raw, err)
	}
}

func TestPortalCalendar(t *testing.T) {
	empty, err := personalSchedule(jointView{}, "student", "001")
	if err != nil || empty.Weeks != 0 || empty.Periods == nil || empty.Leave == nil || empty.Lessons == nil {
		t.Fatalf("expected empty portal: %+v %v", empty, err)
	}
	view := portalFixture(false)
	d := &view.Departments[2]
	d.School = []byte(strings.Replace(string(d.School), "480", "485", 1))
	if _, err = personalSchedule(view, "student", "001"); !errors.Is(err, errPortalCalendar) {
		t.Fatalf("incompatible calendars should not silently mix: %v", err)
	}
	if _, err = personalSchedule(view, "student", "002"); err != nil {
		t.Fatalf("unrelated calendar blocked portal: %v", err)
	}
}

func TestNotifyOnlyChangedWeeksAndAttendees(t *testing.T) {
	before, after := portalFixture(false), portalFixture(true)
	slices.Reverse(after.Departments)
	students := map[string]*planDigest{"001": {}, "002": {}, "003": {}, "004": {}, "张": {}}
	teachers := map[string]*planDigest{"张": {}, "代": {}, "003": {}}
	if err := collectPlanChanges(before, after, teachers, students); err != nil {
		t.Fatal(err)
	}
	for _, d := range []*planDigest{students["001"], students["002"], students["003"], teachers["张"], teachers["代"]} {
		if d.total != 1 {
			t.Fatalf("expected one consolidated notice: %+v", d)
		}
		for _, part := range []string{"理院", "第2、32周", "数学", "周一第1大节", "08:00", "一教 A101", "张", "周三第2大节", "10:00", "二教 B303", "代"} {
			if !strings.Contains(d.body(), part) {
				t.Fatalf("missing %q in %q", part, d.body())
			}
		}
		for _, hidden := range []string{"文院", "写作", "其他课程", "001", "一班", "第1周", "第4周", "新增", "移除", "请假"} {
			if strings.Contains(d.body(), hidden) {
				t.Fatalf("unexpected %q in %q", hidden, d.body())
			}
		}
	}
	if students["004"].total != 0 || students["张"].total != 0 || teachers["003"].total != 0 {
		t.Fatal("unaffected subscriber received a schedule notice")
	}
}

func TestNotifyEnrollmentAndNoop(t *testing.T) {
	before, after := portalFixture(true), portalFixture(true)
	students := map[string]*planDigest{"001": {}, "003": {}, "005": {}}
	teachers := map[string]*planDigest{"张": {}, "代": {}}
	d := &after.Departments[1]
	// Regenerating a temporary ID or editing a leave record is not a move.
	d.School = []byte(strings.ReplaceAll(strings.Replace(string(d.School), `"weeks":[3]`, `"weeks":[5]`, 1), `"S"`, `"T"`))
	d.Assignments = []byte(strings.Replace(string(d.Assignments), `"S"`, `"T"`, 1))
	d.School = []byte(strings.Replace(string(d.School), "003", "005", 1))
	if err := collectPlanChanges(before, after, teachers, students); err != nil {
		t.Fatal(err)
	}
	if students["003"].total != 2 || !strings.Contains(students["003"].body(), "移除") ||
		students["005"].total != 2 || !strings.Contains(students["005"].body(), "新增") ||
		students["001"].total != 0 || teachers["张"].total != 0 || teachers["代"].total != 0 {
		t.Fatalf("wrong enrollment notices: %q %q", students["003"].body(), students["005"].body())
	}
}

func TestNotifyDigestLimit(t *testing.T) {
	var d planDigest
	for range 12 {
		d.add("数学")
	}
	if strings.Count(d.body(), "数学") != 8 || !strings.Contains(d.body(), "另有 4 项调整") {
		t.Fatal(d.body())
	}
}
