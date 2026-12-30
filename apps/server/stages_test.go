package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestStageScope(t *testing.T) {
	v := temporaryFixture()
	v.Departments[1].School = json.RawMessage(strings.Replace(string(v.Departments[1].School), `"id":"L","teacher"`, `"id":"L","course":"化学","teacher"`, 1))
	route := func(req temporaryRequest) map[int64]string {
		t.Helper()
		ms, summary, err := inspectRequest(v, "陈", req)
		if err != nil {
			t.Fatal(err)
		}
		stages, err := stageSummaries(v, "陈", req, summary, ms)
		if err != nil {
			t.Fatal(err)
		}
		return stages
	}
	both := route(requestForLeave([]int{2, 3}, []string{"1-1", "3-2"}))
	if len(both) != 2 || !strings.Contains(both[1], "文学") || !strings.Contains(both[2], "化学") ||
		strings.Contains(both[1], "化学") || strings.Contains(both[2], "文学") || !strings.Contains(both[1], "涉及 2 次课") {
		t.Fatalf("bad local summaries %v", both)
	}
	for _, req := range []temporaryRequest{requestForMove(1), requestForLeave([]int{1}, []string{"1-1"})} {
		if stages := route(req); len(stages) != 1 || !strings.Contains(stages[1], "文学") {
			t.Fatalf("unrelated reviewers: %v", stages)
		}
	}
	if stages := route(requestForLeave([]int{4}, []string{})); len(stages) != 2 || stages[1] == "" || stages[2] == "" {
		t.Fatalf("missing appointment for leave without classes: %v", stages)
	}
}

func TestStageWorkflow(t *testing.T) {
	a, admin := newJointTest(t)
	a.portalHome(admin)
	a.call(admin, "POST", "/departments/2/restore", map[string]any{
		"school": json.RawMessage(temporaryAway), "assignments": map[string]jointTestSlot{"L": {1, 2, "西201"}},
	}, 200, nil)
	a.portalAccount(admin, "instructor", "teacher", "林老师", 201)
	teacher := a.login("instructor")
	add := func(name, role string, department int) string {
		t.Helper()
		a.call(admin, "POST", "/users", map[string]any{"username": name, "password": a.password, "role": role, "school_id": 1, "department_id": department}, 201, nil)
		return a.login(name)
	}
	home := add("home", "department", 1)
	reader := add("observer", "department_viewer", 2)
	const queue1 = "/departments/1/requests"
	const queue2 = "/departments/2/requests"
	const mine = "/me/requests"
	const preview = jointTestPath + "/preview"
	const apply = jointTestPath + "/apply"
	a.call(home, "GET", queue2, nil, 404, nil)
	a.call(home, "GET", "/schools/1/requests", nil, 403, nil)
	a.call(reader, "GET", queue2, nil, 403, nil)
	a.call(admin, "GET", queue1, nil, 403, nil)
	a.call(teacher, "GET", queue1, nil, 403, nil)

	leave := temporaryRequest{Leave: &temporaryLeave{Teacher: "林老师", Weeks: []int{2}, Slots: []string{"1-2", "2-2"}}}
	var r scheduleRequest
	submit := func() {
		t.Helper()
		a.call(teacher, "POST", mine, map[string]any{"temporary": leave, "note": "请安排调课"}, 201, &r)
		if r.Status != "pending" || len(r.Stages) != 2 || r.Stages[0].Status != "pending" || r.Stages[0].Department != "文学院" {
			t.Fatalf("missing stages: %+v", r)
		}
	}
	check := func(overall, first, second string) {
		t.Helper()
		var requests []scheduleRequest
		a.call(teacher, "GET", mine, nil, 200, &requests)
		if len(requests) == 0 || requests[0].ID != r.ID || requests[0].Status != overall || len(requests[0].Stages) != 2 ||
			requests[0].Stages[0].Status != first || requests[0].Stages[1].Status != second {
			t.Fatalf("invalid stage history: %+v", requests)
		}
	}
	path := func(queue string) string { return fmt.Sprintf("%s/%d/review", queue, r.ID) }
	proposal := func() map[string]any {
		input := a.view(admin).request()
		input["request_id"], input["temporary"] = r.ID, leave
		return input
	}
	approve := map[string]string{"decision": "approve", "decision_note": "本院同意"}
	reject := map[string]string{"decision": "reject", "decision_note": "本院时段待协调"}
	before := a.history()
	submit()
	check("pending", "pending", "skipped")
	a.call(reader, "POST", path(queue2), approve, 403, nil)
	a.call(teacher, "POST", fmt.Sprintf("%s/%d/withdraw", mine, r.ID), struct{}{}, 200, nil)
	check("withdrawn", "cancelled", "skipped")
	a.call(home, "POST", path(queue1), approve, 409, nil)

	away := add("away", "department", 2)
	access := func(enabled bool) {
		t.Helper()
		a.call(admin, "POST", "/users/access", map[string]any{"username": "away", "school_id": 1, "department_id": 2, "enabled": enabled}, 200, nil)
	}
	access(false)
	submit()
	check("pending", "pending", "pending")
	a.call(away, "POST", path(queue2), approve, 401, nil)
	a.call(home, "POST", path(queue2), approve, 404, nil)
	a.call(home, "POST", path(queue1), map[string]string{"decision": "reject"}, 422, nil)
	a.call(home, "POST", path(queue1), map[string]string{"decision": "approve", "decision_note": strings.Repeat("长", 301)}, 422, nil)
	a.call(home, "POST", path(queue1), reject, 200, nil)
	check("rejected", "rejected", "cancelled")
	access(true)
	away = a.login("away")
	a.call(away, "POST", path(queue2), approve, 409, nil)
	a.call(admin, "POST", preview, proposal(), 409, nil)
	var records json.RawMessage
	a.call(away, "GET", queue2, nil, 200, &records)
	for _, needle := range []string{"本院时段待协调", "入院", "文学院", "逻辑", "instructor", "home", "temporary", "baseline"} {
		if strings.Contains(string(records), needle) {
			t.Fatalf("other department's data in %s", records)
		}
	}
	var local []departmentRequest
	if err := json.Unmarshal(records, &local); err != nil || len(local) != 1 || local[0].Note != "请安排调课" || !strings.Contains(local[0].Summary, "科学实验") ||
		!strings.Contains(local[0].Summary, "涉及 1 次课") || local[0].Stage.DepartmentID != 2 {
		t.Fatalf("unexpected local projection: %s %v", records, err)
	}

	submit()
	check("pending", "pending", "pending")
	// Two browser tabs submit the same vote. One update and one message must win.
	codes := make(chan int, 2)
	for range 2 {
		go func() {
			req := httptest.NewRequestWithContext(t.Context(), "POST", "/api/v1"+path(queue1), strings.NewReader(`{"decision":"approve","decision_note":"初审通过"}`))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+home)
			res := httptest.NewRecorder()
			a.router.ServeHTTP(res, req)
			codes <- res.Code
		}()
	}
	results := []int{<-codes, <-codes}
	slices.Sort(results)
	if !slices.Equal(results, []int{200, 409}) {
		t.Fatalf("duplicate decision statuses: %v", results)
	}
	check("pending", "approved", "pending")
	a.inbox(teacher, 2)
	a.call(admin, "POST", preview, proposal(), 409, nil)
	err := pgx.BeginFunc(t.Context(), a.s.db, func(tx pgx.Tx) error {
		return approveRequest(t.Context(), tx, 1, r.ID, "admin", "")
	})
	if !errors.Is(err, errStagePending) {
		t.Fatalf("final approval bypassed a required vote: %v", err)
	}
	a.call(home, "POST", path(queue1), reject, 409, nil)
	access(false)
	a.call(away, "POST", path(queue2), approve, 401, nil)
	replacement := add("replacement", "department", 2)
	a.call(replacement, "POST", path(queue2), approve, 200, nil)
	check("pending", "approved", "approved")
	a.inbox(teacher, 3)
	var plan jointTestView
	a.call(admin, "POST", preview, proposal(), 200, &plan)
	if before != a.history() {
		t.Fatal("department votes or preview changed published timetable")
	}
	a.call(home, "POST", apply, plan.approval(), 403, nil)
	a.call(admin, "POST", apply, plan.approval(), 200, nil)
	check("approved", "approved", "approved")
	var audit []scheduleRequest
	a.call(admin, "GET", "/schools/1/requests", nil, 200, &audit)
	if len(audit) != 3 || audit[0].Reviewer == nil || *audit[0].Reviewer != "admin" || audit[0].Stages[0].DecisionNote != "初审通过" ||
		audit[0].Stages[1].Reviewer == nil || *audit[0].Stages[1].Reviewer != "replacement" || audit[0].Stages[1].ReviewedAt == nil {
		t.Fatalf("incomplete audit: %+v", audit)
	}
	if before == a.history() {
		t.Fatal("approval did not change any timetable")
	}
}
