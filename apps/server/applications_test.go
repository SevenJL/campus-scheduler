package main

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func requestForMove(weeks ...int) temporaryRequest {
	return temporaryRequest{Adjustments: []temporaryAdjustment{{DepartmentID: 1, LessonID: "L", Weeks: weeks, Mode: "auto"}}}
}

func requestForLeave(weeks []int, slots []string) temporaryRequest {
	return temporaryRequest{Leave: &temporaryLeave{Teacher: "陈", Weeks: weeks, Slots: slots}}
}

func TestRequestTeacherScope(t *testing.T) {
	v := temporaryFixture()
	move := requestForMove(1)
	locked := requestForMove(2)
	locked.Adjustments[0].LessonID = "L@W2"
	substitute := requestForMove(1)
	substitute.Adjustments[0].Mode = "substitute"
	substitute.Adjustments[0].Substitute = "赵"
	withTeacher := requestForMove(1)
	withTeacher.Adjustments[0].Substitute = "赵"
	empty := requestForMove(1)
	empty.Adjustments[0].DepartmentID = 3
	leave := requestForLeave([]int{2}, []string{"2-1"})
	cancel := requestForLeave([]int{2}, []string{})
	cancel.Leave.Cancel = true
	for _, tc := range []struct {
		name, teacher string
		input         temporaryRequest
	}{
		{"empty", "陈", temporaryRequest{}},
		{"leave for another teacher", "赵", leave},
		{"another teacher's course", "赵", move},
		{"locked course move", "陈", locked},
		{"substitute", "陈", substitute},
		{"auto with substitute", "陈", withTeacher},
		{"unpublished department", "陈", empty},
		{"implicit whole week", "陈", requestForLeave([]int{1}, nil)},
		{"invalid slot", "陈", requestForLeave([]int{1}, []string{"6-1"})},
		{"duplicate week", "陈", requestForMove(2, 2)},
		{"no lesson in week", "陈", requestForMove(4)},
		{"cancel without absence", "陈", cancel},
		{"leave and adjustment", "陈", temporaryRequest{Leave: leave.Leave, Adjustments: move.Adjustments}},
		{"two adjustments", "陈", temporaryRequest{Adjustments: []temporaryAdjustment{move.Adjustments[0], move.Adjustments[0]}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, _, err := inspectRequest(v, tc.teacher, tc.input); err == nil {
				t.Fatal("accepted invalid application")
			}
		})
	}
	v.Departments = v.Departments[:1]
	for _, req := range []temporaryRequest{move, leave} {
		meetings, _, err := inspectRequest(v, "陈", req)
		if err != nil || len(meetings) != 1 {
			t.Fatalf("single department request: %v %v", meetings, err)
		}
	}
	if _, _, err := inspectRequest(jointView{}, "陈", move); err == nil || !strings.Contains(err.Error(), "尚未保存") {
		t.Fatal("unpublished school did not explain why the request cannot be submitted")
	}
}

func TestRequestBaselineIncludesOnlyAffectedMeetings(t *testing.T) {
	v := temporaryFixture()
	req := requestForMove(3, 2)
	meetings, summary, err := inspectRequest(v, "陈", req)
	if err != nil || len(meetings) != 2 || !strings.Contains(summary, "文学") || meetings[0].Week != 2 {
		t.Fatalf("unexpected meetings %v %s %v", meetings, summary, err)
	}
	raw, err := json.Marshal(meetings)
	var restored []requestMeeting
	if err != nil || json.Unmarshal(raw, &restored) != nil || !slices.Equal(restored, meetings) || strings.Contains(string(raw), "001") {
		t.Fatalf("baseline round trip: %s %v", raw, err)
	}
	version := int64(4)
	v.Departments[1].Version = &version
	v.Departments[1].Assignments = json.RawMessage(`{"L":{"day":2,"period":2,"room":"C"}}`)
	v.Departments[0].School = json.RawMessage(strings.Replace(string(v.Departments[0].School), `"weeks":[1,2,3]`, `"weeks":[2,3]`, 1))
	changed, _, err := inspectRequest(v, "陈", req)
	if err != nil || !slices.Equal(changed, meetings) {
		t.Fatal("unrelated department or week made a request stale")
	}
	for _, tc := range []struct{ from, to string }{
		{`"teacher":"陈"`, `"teacher":"赵"`},
		{`"course":"文学"`, `"course":"数学"`},
		{`"weeks":[1,2,3]`, `"weeks":[1,2]`},
	} {
		v := temporaryFixture()
		v.Departments[0].School = json.RawMessage(strings.Replace(string(v.Departments[0].School), tc.from, tc.to, 1))
		changed, _, err := inspectRequest(v, "陈", req)
		if err == nil && slices.Equal(changed, meetings) {
			t.Fatalf("missed relevant edit %s", tc.to)
		}
	}
	v.Departments[0].Assignments = json.RawMessage(strings.Replace(string(v.Departments[0].Assignments), `"room":"A"`, `"room":"B"`, 1))
	changed, _, err = inspectRequest(v, "陈", req)
	if err != nil || slices.Equal(changed, meetings) {
		t.Fatal("missed a room change")
	}
}

func TestRequestLeaveApproval(t *testing.T) {
	v := temporaryFixture()
	req := requestForLeave([]int{2, 3}, []string{"1-1", "2-1"})
	meetings, summary, err := inspectRequest(v, "陈", req)
	if err != nil || len(meetings) != 4 || !strings.Contains(summary, "周二第1大节") {
		t.Fatalf("%v %s %v", meetings, summary, err)
	}
	substitute := temporaryAdjustment{DepartmentID: 1, LessonID: "L@W2", Weeks: []int{2, 3}, Mode: "substitute", Substitute: "赵"}
	proposed := requestForLeave([]int{3, 2}, []string{"2-1", "1-1"})
	proposed.Adjustments = []temporaryAdjustment{substitute}
	if err := matchRequest(req, proposed, meetings); err != nil {
		t.Fatal(err)
	}
	if _, err := v.prepareTemporary(proposed); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []temporaryRequest{
		requestForLeave([]int{2}, []string{"1-1", "2-1"}),
		requestForLeave([]int{2, 3}, []string{}),
		{Leave: &temporaryLeave{Teacher: "赵", Weeks: req.Leave.Weeks, Slots: req.Leave.Slots}},
		{Leave: req.Leave, Adjustments: []temporaryAdjustment{substitute, substitute}},
		{Leave: req.Leave, Adjustments: []temporaryAdjustment{{DepartmentID: 2, LessonID: "L", Weeks: []int{2}, Mode: "auto"}}},
		{Leave: req.Leave, Adjustments: requestForMove(1).Adjustments},
	} {
		if err := matchRequest(req, invalid, meetings); err == nil {
			t.Fatalf("allowed mismatched leave: %+v", invalid)
		}
	}
	cancel := requestForLeave([]int{2}, []string{"2-1"})
	cancel.Leave.Cancel = true
	current, _, err := inspectRequest(v, "陈", cancel)
	if err != nil || matchRequest(cancel, cancel, current) != nil {
		t.Fatalf("cancellation failed: %v", err)
	}
	if matchRequest(cancel, temporaryRequest{Leave: cancel.Leave, Adjustments: []temporaryAdjustment{substitute}}, current) == nil {
		t.Fatal("cancelled leave included unrelated changes")
	}
}

func TestRequestMoveApproval(t *testing.T) {
	req := requestForMove(1, 2)
	current, _, err := inspectRequest(temporaryFixture(), "陈", req)
	if err != nil {
		t.Fatal(err)
	}
	move := func(day, period int, room string) temporaryRequest {
		r := requestForMove(2, 1)
		r.Adjustments[0].Mode = "move"
		r.Adjustments[0].Placement = &temporaryPlacement{Day: day, Period: period, Room: room}
		return r
	}
	chosen := move(1, 2, "A")
	for _, pair := range [][2]temporaryRequest{{req, req}, {req, chosen}, {chosen, chosen}} {
		if err := matchRequest(pair[0], pair[1], current); err != nil {
			t.Fatal(err)
		}
	}
	substitute := requestForMove(1, 2)
	substitute.Adjustments[0].Mode = "substitute"
	substitute.Adjustments[0].Substitute = "赵"
	for _, pair := range [][2]temporaryRequest{
		{req, requestForMove(1)},
		{req, requestForMove(1, 1, 2)},
		{req, requestForMove(1, 2, 3)},
		{req, move(1, 1, "B")},
		{req, substitute},
		{req, requestForLeave([]int{1, 2}, []string{})},
		{chosen, move(1, 2, "B")},
		{chosen, req},
	} {
		if err := matchRequest(pair[0], pair[1], current); err == nil {
			t.Fatalf("accepted proposal %+v for %+v", pair[1], pair[0])
		}
	}
}

func TestRequestDuplicateAndNoteLimits(t *testing.T) {
	leave := requestForLeave([]int{1, 2}, []string{"1-1"})
	if !requestsOverlap(leave, requestForLeave([]int{2}, []string{})) ||
		requestsOverlap(leave, requestForLeave([]int{2}, []string{"2-1"})) ||
		requestsOverlap(leave, requestForLeave([]int{3}, []string{})) ||
		!requestsOverlap(requestForMove(1, 2), requestForMove(2, 3)) ||
		requestsOverlap(requestForMove(1), requestForMove(2)) {
		t.Fatal("duplicate detection ignored course weeks or leave slots")
	}
	if invalidRequestNote(strings.Repeat("调", 300)) || !invalidRequestNote(strings.Repeat("调", 301)) || !invalidRequestNote("含\x00字符") {
		t.Fatal("incorrect note validation")
	}
}
