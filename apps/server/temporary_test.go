package main

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// L@W2 already exists in the first department. An ID collision must not
// overwrite it or expand its enrollments when splitting L.
func temporaryFixture() jointView {
	version := int64(1)
	dept := func(id int64, school, assignments string) jointDepartment {
		return jointDepartment{engineDepartment: engineDepartment{ID: id, Name: "测试", School: json.RawMessage(school), Assignments: json.RawMessage(assignments)}, Version: &version}
	}
	return jointView{Departments: []jointDepartment{
		dept(1, `{"weeks":32,"periods":[{},{}],"teachers":[{"name":"陈","prefer":["1-1"]},{"name":"赵"}],"rooms":[{"name":"A"},{"name":"B"}],
            "lessons":[{"id":"L","course":"文学","teacher":"陈","weeks":[1,2,3],"allowed":["1-1","1-2"]},
            {"id":"L@W2","teacher":"陈","weeks":[2,3],"lock":{"day":2,"period":1,"room":"A"}}],
            "students":[{"id":"001","lessons":["L"]},{"id":"002","lessons":["L@W2"]},{"id":"003","group":"一班"}],
            "intensity":{"文学":3}}`,
			`{"L":{"day":1,"period":1,"room":"A"},"L@W2":{"day":2,"period":1,"room":"A"}}`),
		dept(2, `{"weeks":32,"periods":[{},{}],"teachers":[{"name":"陈"},{"name":"林"}],"rooms":[{"name":"C"}],
            "lessons":[{"id":"L","teacher":"陈","weeks":[2,3]}]}`,
			`{"L":{"day":3,"period":2,"room":"C"}}`),
		{engineDepartment: engineDepartment{ID: 3}},
	}}
}

func temporaryData(t *testing.T, v jointView, index int) *temporarySchool {
	t.Helper()
	s, err := readTemporary(v.Departments[index])
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestTemporaryLocalRepair(t *testing.T) {
	req := temporaryRequest{
		Leave: &temporaryLeave{Teacher: "陈", Weeks: []int{2}, Slots: []string{"1-1", "2-1", "3-2"}},
		Adjustments: []temporaryAdjustment{
			{DepartmentID: 1, LessonID: "L@W2", Weeks: []int{2}, Mode: "substitute", Substitute: "赵"},
			{DepartmentID: 2, LessonID: "L", Weeks: []int{2}, Mode: "substitute", Substitute: "林"},
			{DepartmentID: 1, LessonID: "L", Weeks: []int{3}, Mode: "move", Placement: &temporaryPlacement{Day: 1, Period: 1, Room: "B"}},
		},
	}
	apply := func() jointView {
		v := temporaryFixture()
		finish, err := v.prepareTemporary(req)
		if err != nil {
			t.Fatal(err)
		}
		home := temporaryData(t, v, 0)
		if !slices.Equal(home.lessons["L@W2-2"].Allowed, []string{"1-2"}) || home.lessons["L"].Lock == nil ||
			home.lessons["L@W3"].Lock.Room != "B" {
			t.Fatal("search conditions missing")
		}
		if err := finish(); err == nil {
			t.Fatal("auto accepted the original slot")
		}
		home.placements["L@W2-2"] = temporaryPlacement{Day: 1, Period: 2, Room: "A"}
		home.placements["L"] = temporaryPlacement{Day: 5, Period: 1, Room: "A"}
		v.Departments[0].Assignments, _ = json.Marshal(home.placements)
		if err := finish(); err == nil {
			t.Fatal("accepted a move outside selected weeks")
		}
		home.placements["L"] = temporaryPlacement{Day: 1, Period: 1, Room: "A"}
		v.Departments[0].Assignments, _ = json.Marshal(home.placements)
		if err := finish(); err != nil {
			t.Fatal(err)
		}
		return v
	}
	v := apply()
	slices.Reverse(req.Adjustments)
	if !reflect.DeepEqual(v, apply()) {
		t.Fatal("request order affected preview replay")
	}
	a, b := temporaryData(t, v, 0), temporaryData(t, v, 1)
	if !slices.Equal(a.lessons["L"].Weeks, []int{1}) || a.lessons["L"].Lock != nil || a.lessons["L@W3"].Lock != nil ||
		!slices.Equal(a.lessons["L@W2-2"].Allowed, []string{"1-1", "1-2"}) || a.lessons["L@W2-2"].SeriesID != "L" {
		t.Fatal("wrong week split or temporary constraints leaked")
	}
	locked := a.lessons["L@W2@W2"]
	if locked.Teacher != "赵" || locked.Lock == nil || *locked.Lock != a.placements["L@W2"] || locked.SeriesID != "L@W2" ||
		b.lessons["L@W2"].Teacher != "林" || b.lessons["L"].Teacher != "陈" {
		t.Fatal("locked or cross-department substitution changed the wrong lesson")
	}
	if !slices.Equal(a.Students[0].Lessons, []string{"L", "L@W2-2", "L@W3"}) ||
		!slices.Equal(a.Students[1].Lessons, []string{"L@W2", "L@W2@W2"}) ||
		a.Students[2].Lessons == nil || len(a.Students[2].Lessons) != 0 {
		t.Fatal("split elective lost attendees or changed class enrollment")
	}
	if !strings.Contains(string(v.Departments[0].School), `"intensity":{"文学":3}`) ||
		!strings.Contains(string(a.Teachers[0]), `"prefer":["1-1"]`) {
		t.Fatal("lost other school/teacher fields")
	}
	for _, s := range []*temporarySchool{a, b} {
		if !strings.Contains(string(s.Teachers[0]), `"leave":[{"weeks":[2],"slots":["1-1","2-1","3-2"]}]`) {
			t.Fatal("shared leave lost")
		}
	}
	// Adjust every occurrence of the root that is still left. Its original
	// ID must remain addressable for subsequent enrollment edits.
	finish, err := v.prepareTemporary(temporaryRequest{Adjustments: []temporaryAdjustment{
		{DepartmentID: 1, LessonID: "L", Weeks: []int{1}, Mode: "substitute", Substitute: "赵"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := finish(); err != nil {
		t.Fatal(err)
	}
	after := temporaryData(t, v, 0)
	if after.lessons["L"].Teacher != "赵" || !reflect.DeepEqual(after.Students, a.Students) {
		t.Fatal("lost root task")
	}
}

func TestTemporaryMoveAllWeeks(t *testing.T) {
	v := temporaryFixture()
	target := temporaryPlacement{Day: 1, Period: 2, Room: "B"}
	all := temporaryAdjustment{DepartmentID: 1, LessonID: "L", Weeks: []int{3, 1, 2}, Mode: "move", Placement: &target}
	finish, err := v.prepareTemporary(temporaryRequest{Adjustments: []temporaryAdjustment{all}})
	if err != nil {
		t.Fatal(err)
	}
	if err = finish(); err != nil {
		t.Fatal(err)
	}
	dept := temporaryData(t, v, 0)
	want := []string{"L", "L@W2-2", "L@W3"}
	if !slices.Equal(dept.Students[0].Lessons, want) {
		t.Fatal("enrollment did not follow the moved weeks")
	}
	for i, id := range want {
		part := dept.lessons[id]
		if !slices.Equal(part.Weeks, []int{i + 1}) || part.Lock != nil || dept.placements[id] != target {
			t.Fatalf("unexpected moved lesson %q: %+v", id, part)
		}
	}
	// Re-edit a child's week in place. Do not create a second series or
	// change its root or siblings when only one meeting is being covered.
	one := temporaryAdjustment{DepartmentID: 1, LessonID: "L@W2-2", Weeks: []int{2}, Mode: "substitute", Substitute: "赵"}
	finish, err = v.prepareTemporary(temporaryRequest{Adjustments: []temporaryAdjustment{one}})
	if err != nil {
		t.Fatal(err)
	}
	if err = finish(); err != nil {
		t.Fatal(err)
	}
	again := temporaryData(t, v, 0)
	if again.lessons["L@W2-2"].SeriesID != "L" || again.lessons["L@W2-2"].Teacher != "赵" ||
		again.lessons["L"].Teacher != "陈" || !reflect.DeepEqual(again.Students, dept.Students) ||
		!reflect.DeepEqual(again.placements, dept.placements) {
		t.Fatal("second change disturbed the series")
	}
}

func TestTemporaryAbsenceCancellation(t *testing.T) {
	v := temporaryFixture()
	update := func(weeks []int, slots []string, cancel bool) []savedLeave {
		change := temporaryRequest{Leave: &temporaryLeave{Teacher: "陈", Weeks: weeks, Slots: slots, Cancel: cancel}}
		finish, err := v.prepareTemporary(change)
		if err != nil {
			t.Fatal(err)
		}
		if err := finish(); err != nil {
			t.Fatal(err)
		}
		if _, err := v.prepareTemporary(change); err == nil {
			t.Fatal("repeated leave operation accepted")
		}
		var teacher struct {
			Leave []savedLeave `json:"leave"`
		}
		if err := json.Unmarshal(temporaryData(t, v, 0).Teachers[0], &teacher); err != nil {
			t.Fatal(err)
		}
		return teacher.Leave
	}
	if got := update([]int{32, 31}, []string{}, false); !reflect.DeepEqual(got, []savedLeave{{Weeks: []int{31, 32}, Slots: []string{}}}) {
		t.Fatalf("unexpected full week: %+v", got)
	}
	got := update([]int{32}, []string{"2-1"}, true)
	if len(got) != 2 || len(got[1].Slots) != 9 || slices.Contains(got[1].Slots, "2-1") {
		t.Fatal("partial cancellation changed other absences")
	}
	if got := update([]int{32}, []string{"2-1", "2-2"}, false); len(got) != 1 || len(got[0].Slots) != 0 {
		t.Fatal("overlap not coalesced")
	}
	if got := update([]int{31, 32}, nil, true); got != nil {
		t.Fatal("last cancellation should remove the field")
	}
}

func TestTemporaryRejectsInvalidBatch(t *testing.T) {
	move := temporaryAdjustment{DepartmentID: 1, LessonID: "L", Weeks: []int{2}, Mode: "move", Placement: &temporaryPlacement{1, 2, "A"}}
	bad := func(req temporaryRequest) {
		t.Helper()
		v := temporaryFixture()
		if _, err := v.prepareTemporary(req); err == nil {
			t.Fatalf("invalid request accepted: %+v", req)
		}
		if !reflect.DeepEqual(v, temporaryFixture()) {
			t.Fatal("rejected batch mutated original plans")
		}
	}
	bad(temporaryRequest{})
	bad(temporaryRequest{Adjustments: make([]temporaryAdjustment, 1001)})
	for _, leave := range []temporaryLeave{
		{"陌生", []int{2}, nil, false}, {"陈", nil, nil, false}, {"陈", []int{0}, nil, false}, {"陈", []int{1, 1}, nil, false},
		{"陈", []int{33}, nil, false}, {"陈", []int{2}, []string{"1-3"}, false}, {"陈", []int{1}, []string{"1-1", "1-1"}, false},
		{"陈", []int{2}, []string{"2-1"}, false}, // locked, no substitute
	} {
		bad(temporaryRequest{Leave: &leave})
	}
	for _, edit := range []func(*temporaryAdjustment){
		func(a *temporaryAdjustment) {}, // duplicate of the first item
		func(a *temporaryAdjustment) { a.DepartmentID = 3 },
		func(a *temporaryAdjustment) { a.DepartmentID = 4 },
		func(a *temporaryAdjustment) { a.LessonID = "no" },
		func(a *temporaryAdjustment) { a.LessonID = "L@W2" },
		func(a *temporaryAdjustment) { a.Weeks = []int{4} },
		func(a *temporaryAdjustment) { a.Mode = "foo" },
		func(a *temporaryAdjustment) { a.Mode = "auto" },
		func(a *temporaryAdjustment) { a.Placement = nil },
		func(a *temporaryAdjustment) { a.Placement = &temporaryPlacement{1, 1, "A"} },
		func(a *temporaryAdjustment) { a.Placement = &temporaryPlacement{1, 2, "C"} },
		func(a *temporaryAdjustment) { a.Placement = &temporaryPlacement{2, 1, "B"} },
		func(a *temporaryAdjustment) { a.Mode = "substitute"; a.Placement = nil; a.Substitute = "陈" },
		func(a *temporaryAdjustment) { a.Mode = "substitute"; a.Placement = nil; a.Substitute = "林" },
	} {
		a := move
		edit(&a)
		bad(temporaryRequest{Adjustments: []temporaryAdjustment{move, a}})
	}
}
