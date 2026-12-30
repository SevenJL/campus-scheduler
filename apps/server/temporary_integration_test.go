package main

import (
	"encoding/json"
	"reflect"
	"slices"
	"testing"
)

// The visiting student attends writing at home, then takes the other
// department's elective. The two L IDs intentionally mean different courses.
const temporaryHome = `{
    "title":"文学院","weeks":2,"buffer":2,"rules":[],
    "periods":[{"start":480,"end":560},{"start":575,"end":655}],
    "buildings":["东楼","西楼"],"walk":[[0,12],[8,0]],
    "rooms":[{"name":"东101","building":"东楼","capacity":30,"kind":"讲堂"}],
    "teachers":[{"name":"王老师","max_daily":2},{"name":"林老师","max_daily":2},
                {"name":"陈老师","max_daily":2},{"name":"赵老师","max_daily":2}],
    "groups":[{"name":"一班","max_daily":2,"size":30},{"name":"二班","max_daily":2,"size":20}],
    "students":[{"id":"000041","group":"一班","lessons":[]}],
    "lessons":[
        {"id":"L","course":"写作","groups":["一班"],"teacher":"王老师",
         "kind":"讲堂","weeks":[1,2],"lock":{"day":1,"period":1,"room":"东101"}},
        {"id":"C","course":"逻辑","groups":["一班"],"teacher":"林老师",
         "kind":"讲堂","weeks":[1,2],"allowed":["2-2","3-2"]},
        {"id":"D","course":"阅读","groups":["二班"],"teacher":"陈老师",
         "kind":"讲堂","weeks":[1,2]}],
    "weights":{"teacher":7,"travel":6,"rhythm":5}
}`

const temporaryAway = `{
    "title":"理学院","weeks":2,"buffer":0,"rules":[],
    "periods":[{"start":480,"end":560},{"start":575,"end":655}],
    "buildings":["东楼","西楼"],"walk":[[0,12],[8,0]],
    "rooms":[{"name":"西201","building":"西楼","capacity":1,"kind":"实验室"}],
    "teachers":[{"name":"林老师","max_daily":2},{"name":"陈老师","max_daily":2}],
    "groups":[],"students":[{"id":"000041","lessons":["L"]}],
    "lessons":[{"id":"L","course":"科学实验","groups":[],"teacher":"林老师",
        "kind":"实验室","weeks":[1,2],"allowed":["1-1","1-2","2-1"]}],
    "weights":{"teacher":7,"travel":6,"rhythm":5}
}`

// Check the public result by teaching week without assuming any generated ID format.
func weeklyLesson(t *testing.T, v jointTestView, index int, source string, week int,
	teacher string, slot jointTestSlot, locked bool) string {
	t.Helper()
	dept := v.Departments[index]
	var found string
	for _, raw := range dept.School["lessons"].([]any) {
		l := raw.(map[string]any)
		if l["id"] != source && l["series_id"] != source {
			continue
		}
		if !slices.Contains(l["weeks"].([]any), any(float64(week))) {
			continue
		}
		id := l["id"].(string)
		if found != "" || l["teacher"] != teacher || dept.Assignments[id] != slot || (l["lock"] != nil) != locked {
			t.Fatalf("unexpected department %d, lesson %s, week %d: %+v, placement %+v", dept.ID, source, week, l, dept.Assignments[id])
		}
		found = id
	}
	if found == "" {
		t.Fatalf("missing department %d, lesson %s, week %d", dept.ID, source, week)
	}
	return found
}

func TestJointTemporaryAdjustments(t *testing.T) {
	a, admin := newJointTest(t)
	const preview, apply = jointTestPath + "/preview", jointTestPath + "/apply"
	writing := jointTestSlot{Day: 1, Period: 1, Room: "东101"}
	logic := jointTestSlot{Day: 2, Period: 2, Room: "东101"}
	reading := jointTestSlot{Day: 1, Period: 2, Room: "东101"}
	lab := jointTestSlot{Day: 1, Period: 2, Room: "西201"}
	tueLab := jointTestSlot{Day: 2, Period: 1, Room: "西201"}
	a.call(admin, "POST", "/departments/1/restore", map[string]any{
		"school": json.RawMessage(temporaryHome), "assignments": map[string]jointTestSlot{"L": writing, "C": logic, "D": reading},
	}, 200, nil)
	a.call(admin, "POST", "/departments/2/restore", map[string]any{
		"school": json.RawMessage(temporaryAway), "assignments": map[string]jointTestSlot{"L": lab},
	}, 200, nil)
	initial := a.preview(admin, a.view(admin))
	a.call(admin, "POST", apply, initial.approval(), 200, nil)
	current := a.view(admin)
	before := a.history()
	request := func(base jointTestView, leave map[string]any, adjustments ...map[string]any) map[string]any {
		body := base.request()
		temporary := map[string]any{}
		if len(adjustments) > 0 {
			temporary["adjustments"] = adjustments
		}
		if leave != nil {
			temporary["leave"] = leave
		}
		body["temporary"] = temporary
		return body
	}
	leave := map[string]any{"teacher": "林老师", "weeks": []int{2}, "slots": []string{"1-2", "2-2"}}
	adjustment := func(department int, mode string, value any) map[string]any {
		row := map[string]any{"department_id": department, "lesson_id": "L", "weeks": []int{2}, "mode": mode}
		switch mode {
		case "substitute":
			row["substitute"] = value
		case "move":
			row["placement"] = value
		}
		return row
	}
	for key, value := range map[string]any{
		"optimize": true, "keep_schedule": true,
		"enrollment_changes": []map[string]any{{"department_id": 2, "lesson_id": "L", "student_id": "000042", "action": "add"}},
	} {
		body := request(current, leave)
		body[key] = value
		a.call(admin, "POST", preview, body, 422, nil)
	}
	for _, bad := range []map[string]any{
		adjustment(1, "move", jointTestSlot{Day: 4, Period: 1, Room: "东101"}), // locked
		adjustment(2, "substitute", "赵老师"),                                    // not registered here
		adjustment(2, "substitute", "陈老师"),                                    // teaches reading in the other department
		adjustment(2, "move", jointTestSlot{Day: 1, Period: 1, Room: "西201"}), // student's writing class
	} {
		a.call(admin, "POST", preview, request(current, nil, bad), 422, nil)
	}
	var local jointTestView
	a.call(admin, "POST", preview, request(current, nil, adjustment(2, "auto", nil)), 200, &local)
	weeklyLesson(t, local, 1, "L", 1, "林老师", lab, false)
	weeklyLesson(t, local, 1, "L", 2, "林老师", tueLab, false)
	var manual jointTestView
	a.call(admin, "POST", preview, request(current, nil, adjustment(2, "move", tueLab)), 200, &manual)
	weeklyLesson(t, manual, 1, "L", 1, "林老师", lab, false)
	weeklyLesson(t, manual, 1, "L", 2, "林老师", tueLab, false)
	if !reflect.DeepEqual(current.Departments[0], manual.Departments[0]) {
		t.Fatal("manual adjustment changed the other department")
	}
	if _, err := a.s.db.Exec(t.Context(), "UPDATE joint_previews SET expires_at=now()-interval '1 minute'"); err != nil {
		t.Fatal(err)
	}
	a.call(admin, "POST", apply, manual.approval(), 409, nil)

	// A substitute can cover an otherwise immovable class at its exact time and room.
	absence := map[string]any{"teacher": "王老师", "weeks": []int{2}, "slots": []string{}}
	a.call(admin, "POST", preview, request(current, absence), 422, nil)
	var cover jointTestView
	a.call(admin, "POST", preview, request(current, absence, adjustment(1, "substitute", "赵老师")), 200, &cover)
	weeklyLesson(t, cover, 0, "L", 1, "王老师", writing, true)
	weeklyLesson(t, cover, 0, "L", 2, "赵老师", writing, true)
	if !reflect.DeepEqual(current.Departments[1], cover.Departments[1]) || before != a.history() {
		t.Fatal("preview changed the other department or wrote to history")
	}
	a.call(admin, "POST", apply, cover.approval(), 200, nil)
	current = a.view(admin)
	weeklyLesson(t, current, 0, "L", 2, "赵老师", writing, true)
	a.call(admin, "POST", apply, cover.approval(), 409, nil)

	// Both courses taught by 林老师 need a new slot, but only in week 2.
	var proposal jointTestView
	a.call(admin, "POST", preview, request(current, leave), 200, &proposal)
	if proposal.PreviewID == "" || proposal.Report == nil || !reflect.DeepEqual(proposal.request(), current.request()) {
		t.Fatal("invalid temporary preview")
	}
	weeklyLesson(t, proposal, 0, "C", 1, "林老师", logic, false)
	weeklyLesson(t, proposal, 0, "C", 2, "林老师", jointTestSlot{Day: 3, Period: 2, Room: "东101"}, false)
	first := weeklyLesson(t, proposal, 1, "L", 1, "林老师", lab, false)
	second := weeklyLesson(t, proposal, 1, "L", 2, "林老师", tueLab, false)
	for _, week := range []int{1, 2} {
		weeklyLesson(t, proposal, 0, "D", week, "陈老师", reading, false)
	}
	students := proposal.Departments[1].School["students"].([]any)
	student := students[0].(map[string]any)
	selected := student["lessons"].([]any)
	if len(students) != 1 || student["id"] != "000041" || len(selected) != 2 || first == second ||
		!slices.Contains(selected, any(first)) || !slices.Contains(selected, any(second)) {
		t.Fatalf("student failed to follow the split elective: %v", students)
	}
	a.call(admin, "POST", apply, proposal.approval(), 200, nil)
	saved := a.view(admin)
	for i, d := range saved.Departments {
		if !reflect.DeepEqual(d.School, proposal.Departments[i].School) || !reflect.DeepEqual(d.Assignments, proposal.Departments[i].Assignments) {
			t.Fatalf("department %d did not persist the approved proposal", d.ID)
		}
	}
	// The held leave must survive the confirmation and a fresh school read.
	moveBack := adjustment(2, "move", lab)
	moveBack["lesson_id"] = second
	a.call(admin, "POST", preview, request(saved, nil, moveBack), 422, nil)
	leave["cancel"] = true
	var cancelled jointTestView
	a.call(admin, "POST", preview, request(saved, leave), 200, &cancelled)
	a.call(admin, "POST", apply, cancelled.approval(), 200, nil)
	after := a.view(admin)
	a.call(admin, "POST", preview, request(after, nil, moveBack), 200, nil)
	for i, d := range after.Departments[:2] {
		if !reflect.DeepEqual(d.Assignments, saved.Departments[i].Assignments) {
			t.Fatal("cancelling an absence moved a published class")
		}
		for _, raw := range d.School["teachers"].([]any) {
			teacher := raw.(map[string]any)
			if records, _ := teacher["leave"].([]any); teacher["name"] == "林老师" && len(records) != 0 {
				t.Fatal("teacher remained on leave")
			}
		}
	}
}
