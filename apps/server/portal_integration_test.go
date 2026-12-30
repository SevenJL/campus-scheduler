package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func (a jointTestAPI) portalAccount(admin, name, role, binding string, code int) {
	a.t.Helper()
	a.call(admin, "POST", "/users", map[string]any{"school_id": 1, "role": role, "username": name, "password": a.password, "binding": binding}, code, nil)
}
func (a jointTestAPI) portalHome(admin string) {
	a.t.Helper()
	a.call(admin, "POST", "/departments/1/restore", map[string]any{
		"school": json.RawMessage(temporaryHome), "assignments": map[string]jointTestSlot{"L": {1, 1, "东101"}, "C": {2, 2, "东101"}, "D": {1, 2, "东101"}},
	}, 200, nil)
}
func (a jointTestAPI) inbox(token string, count int) []notice {
	a.t.Helper()
	var data []notice
	a.call(token, "GET", "/me/notifications", nil, 200, &data)
	if len(data) != count {
		a.t.Fatalf("wanted %d notifications, got %+v", count, data)
	}
	return data
}
func TestSchoolPortalAndApproval(t *testing.T) {
	a, admin := newJointTest(t)
	a.portalHome(admin)
	a.call(admin, "POST", "/departments/2/restore", map[string]any{"school": json.RawMessage(temporaryAway), "assignments": map[string]jointTestSlot{"L": {1, 2, "西201"}}}, 200, nil)
	a.portalAccount(admin, "missing", "teacher", "", 400)
	a.portalAccount(admin, "unknown", "student", "41", 422)
	a.portalAccount(admin, "spaces", "teacher", " 王老师", 422)
	a.portalAccount(admin, "invalid", "viewer", "王老师", 400)
	a.portalAccount(admin, "student", "student", "000041", 201)
	a.portalAccount(admin, "again", "student", "000041", 409)
	a.portalAccount(admin, "teacher", "teacher", "王老师", 201)
	a.portalAccount(admin, "other", "teacher", "林老师", 201)
	a.portalAccount(admin, "cover", "teacher", "赵老师", 201)
	a.portalAccount(admin, "reader", "viewer", "", 201)
	a.portalAccount(admin, "office", "editor", "", 201)
	pupil, teacher, other, cover, reader, office := a.login("student"), a.login("teacher"), a.login("other"), a.login("cover"), a.login("reader"), a.login("office")
	a.call(admin, "POST", "/users/role", map[string]any{"school_id": 1, "username": "teacher", "role": "editor"}, 409, nil)
	const queue = "/schools/1/requests"
	const requests = "/me/requests"
	const preview = jointTestPath + "/preview"
	const apply = jointTestPath + "/apply"
	for _, token := range []string{pupil, teacher} {
		for _, path := range []string{"/schools", "/users", "/sample", "/departments/1/history", "/departments/1/plans/latest", jointTestPath, queue, queue + "/count"} {
			a.call(token, "GET", path, nil, 403, nil)
		}
		a.call(token, "POST", preview, nil, 403, nil)
	}
	a.call(reader, "GET", queue, nil, 403, nil)
	a.call(reader, "GET", queue+"/count", nil, 403, nil)
	a.call(admin, "GET", "/me/portal", nil, 403, nil)
	a.call(pupil, "POST", requests, nil, 403, nil)
	a.call(pupil, "GET", requests, nil, 403, nil)
	a.call(admin, "POST", "/schools", map[string]string{"name": "他校"}, 201, nil)
	a.call(office, "GET", "/schools/2/requests", nil, 404, nil)
	var raw json.RawMessage
	a.call(pupil, "GET", "/me/portal?binding=other", nil, 200, &raw)
	for _, s := range []string{"阅读", "rooms", "allowed", "students", "groups", "000041", "陈老师"} {
		if strings.Contains(string(raw), s) {
			t.Fatalf("unrelated data in portal: %s", raw)
		}
	}
	if !strings.Contains(string(raw), "写作") || !strings.Contains(string(raw), "科学实验") {
		t.Fatalf("missing cross-campus course: %s", raw)
	}
	var personal struct{ Lessons []struct{ Teacher string } }
	a.call(teacher, "GET", "/me/portal", nil, 200, &personal)
	if len(personal.Lessons) != 1 || personal.Lessons[0].Teacher != "王老师" {
		t.Fatal(personal)
	}
	leave := map[string]any{"teacher": "王老师", "weeks": []int{2}, "slots": []string{"1-1"}}
	body := map[string]any{"temporary": map[string]any{"leave": leave}, "note": "个人原因不公开"}
	a.call(other, "POST", requests, body, 422, nil)
	a.call(teacher, "POST", requests, map[string]any{"temporary": map[string]any{"adjustments": []any{map[string]any{"department_id": 2, "lesson_id": "L", "weeks": []int{2}, "mode": "auto"}}}}, 422, nil)
	before := a.history()
	var r scheduleRequest
	submit := func() {
		a.call(teacher, "POST", requests, body, 201, &r)
		if r.ID == 0 || r.Status != "pending" || r.Author != "teacher" {
			t.Fatalf("unexpected request %+v", r)
		}
	}
	submit()
	a.call(teacher, "POST", requests, body, 409, nil)
	var others []scheduleRequest
	a.call(other, "GET", requests, nil, 200, &others)
	if len(others) != 0 {
		t.Fatal("read another teacher's request")
	}
	var n int
	a.call(office, "GET", queue+"/count", nil, 200, &n)
	if n != 1 {
		t.Fatal("wrong pending count")
	}
	withdraw := fmt.Sprintf("%s/%d/withdraw", requests, r.ID)
	a.call(other, "POST", withdraw, struct{}{}, 409, nil)
	proposal := func() map[string]any {
		b := a.view(office).request()
		b["request_id"] = r.ID
		b["temporary"] = map[string]any{"leave": leave, "adjustments": []any{map[string]any{"department_id": 1, "lesson_id": "L", "mode": "substitute", "substitute": "赵老师", "weeks": []int{2}}}}
		return b
	}
	bad := proposal()
	bad["temporary"] = map[string]any{"leave": leave, "adjustments": []any{map[string]any{"department_id": 1, "lesson_id": "C", "mode": "auto", "weeks": []int{2}}}}
	a.call(office, "POST", preview, bad, 422, nil)
	var plan jointTestView
	a.call(office, "POST", preview, proposal(), 200, &plan)
	a.call(teacher, "POST", withdraw, struct{}{}, 200, nil)
	a.call(office, "POST", apply, plan.approval(), 409, nil)
	a.inbox(teacher, 0)
	submit()
	reject := fmt.Sprintf("%s/%d/reject", queue, r.ID)
	a.call(office, "POST", reject, map[string]string{"decision_note": " "}, 422, nil)
	a.call(office, "POST", reject, map[string]string{"decision_note": "请另选时段"}, 200, nil)
	a.call(office, "POST", reject, map[string]string{"decision_note": "不能重复"}, 409, nil)
	if !strings.Contains(a.inbox(teacher, 1)[0].Body, "请另选时段") {
		t.Fatal("missing rejection reason")
	}
	submit()
	a.call(office, "POST", preview, proposal(), 200, &plan)
	if before != a.history() {
		t.Fatal("pending, withdrawn or rejected request changed the plan")
	}
	a.inbox(pupil, 0)
	decision := plan.approval()
	decision["decision_note"] = strings.Repeat("长", 301)
	a.call(office, "POST", apply, decision, 422, nil)
	decision["decision_note"] = "教务内部回复"
	// Force a failure after the approval has been recorded but before commit.
	if _, err := a.s.db.Exec(t.Context(), "ALTER TABLE notifications ADD CONSTRAINT fail_pupil CHECK(username<>'student')"); err != nil {
		t.Fatal(err)
	}
	a.call(office, "POST", apply, decision, 500, nil)
	if _, err := a.s.db.Exec(t.Context(), "ALTER TABLE notifications DROP CONSTRAINT fail_pupil"); err != nil {
		t.Fatal(err)
	}
	if a.history() != before {
		t.Fatal("notification failure left new plan versions")
	}
	a.inbox(teacher, 1)
	a.call(office, "POST", apply, decision, 200, nil)
	a.call(office, "POST", apply, decision, 409, nil)
	current := a.view(admin)
	weeklyLesson(t, current, 0, "L", 1, "王老师", jointTestSlot{1, 1, "东101"}, true)
	weeklyLesson(t, current, 0, "L", 2, "赵老师", jointTestSlot{1, 1, "东101"}, true)
	var history []scheduleRequest
	a.call(teacher, "GET", requests, nil, 200, &history)
	if len(history) != 3 || history[0].Status != "approved" || history[0].Reviewer == nil || *history[0].Reviewer != "office" || history[1].Status != "rejected" || history[2].Status != "withdrawn" {
		t.Fatalf("incorrect decisions: %+v", history)
	}
	a.inbox(teacher, 3)
	a.inbox(cover, 1)
	a.inbox(other, 0)
	update := a.inbox(pupil, 1)[0]
	if update.ReadAt != nil || !strings.Contains(update.Body, "赵老师") || strings.Contains(update.Body, "个人原因") || strings.Contains(update.Body, "内部回复") {
		t.Fatalf("incorrect message: %+v", update)
	}
	path := fmt.Sprintf("/me/notifications/%d/read", update.ID)
	a.call(teacher, "POST", path, struct{}{}, 404, nil)
	a.call(pupil, "POST", path, struct{}{}, 200, nil)
	a.call(pupil, "POST", path, struct{}{}, 200, nil)
	if a.inbox(pupil, 1)[0].ReadAt == nil {
		t.Fatal("read receipt lost")
	}
}

func TestSinglePortalMoveAndStaleRequest(t *testing.T) {
	a, admin := newJointTest(t)
	a.portalHome(admin)
	a.portalAccount(admin, "teacher", "teacher", "林老师", 201)
	a.portalAccount(admin, "pupil", "student", "000041", 201)
	teacher, pupil := a.login("teacher"), a.login("pupil")
	change := map[string]any{"adjustments": []any{map[string]any{"department_id": 1, "lesson_id": "C", "mode": "move", "weeks": []int{2}, "placement": jointTestSlot{3, 2, "东101"}}}}
	var r scheduleRequest
	a.call(teacher, "POST", "/me/requests", map[string]any{"temporary": change}, 201, &r)
	start := a.view(admin)
	input := start.request()
	input["temporary"], input["request_id"] = change, r.ID
	var preview jointTestView
	a.call(admin, "POST", jointTestPath+"/preview", input, 200, &preview)
	var saved jointTestView
	a.call(admin, "POST", jointTestPath+"/apply", preview.approval(), 200, &saved)
	if saved.Protected {
		t.Fatal("single school should not enable joint protection")
	}
	weeklyLesson(t, saved, 0, "C", 2, "林老师", jointTestSlot{3, 2, "东101"}, false)
	a.inbox(pupil, 1)
	auto := map[string]any{"adjustments": []any{map[string]any{"department_id": 1, "lesson_id": "C", "mode": "auto", "weeks": []int{1}}}}
	a.call(teacher, "POST", "/me/requests", map[string]any{"temporary": auto}, 201, &r)
	a.call(admin, "POST", "/departments/1/restore", map[string]any{"base_version": saved.Departments[0].Version, "school": json.RawMessage(temporaryHome), "assignments": map[string]jointTestSlot{"L": {1, 1, "东101"}, "C": {3, 2, "东101"}, "D": {1, 2, "东101"}}}, 200, nil)
	a.inbox(pupil, 2)
	stale := a.view(admin).request()
	stale["temporary"], stale["request_id"] = auto, r.ID
	a.call(admin, "POST", jointTestPath+"/preview", stale, 409, nil)
}
