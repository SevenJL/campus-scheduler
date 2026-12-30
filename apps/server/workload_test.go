package main

import (
	"encoding/json"
	"testing"
)

func TestWorkloadUnitsAndCalendar(t *testing.T) {
	for _, v := range []struct {
		duration, unit int
		rate, want     int64
	}{
		{80, 45, 6000, 10667}, {80, 45, 0, 0}, {1, 2, 1, 1}, {90, 45, 8000, 16000},
	} {
		if got := coverAmount(teachingMeeting{Start: 480, End: 480 + v.duration}, v.unit, v.rate); got != v.want {
			t.Fatalf("bad rounding for %v: %d", v, got)
		}
	}
	d := jointDepartment{engineDepartment: engineDepartment{ID: 1, Name: "文学院", School: json.RawMessage(temporaryHome),
		Assignments: json.RawMessage(`{"L":{"day":1,"period":1,"room":"东101"},"C":{"day":2,"period":2,"room":"东101"},"D":{"day":1,"period":2,"room":"东101"}}`)}}
	calendar := &termCalendar{Weeks: 2, StartDate: "2026-03-02", Makeups: []makeupDay{{Date: "2026-03-09", Target: "2026-03-14"}}}
	meetings, weeks, err := teachingMeetings(d, calendar, nil)
	if err != nil || weeks != 2 || len(meetings) != 6 {
		t.Fatalf("schedule: %+v %d %v", meetings, weeks, err)
	}
	moved := 0
	for _, m := range meetings {
		if m.Original != m.Teacher || m.CoverID != 0 || m.End-m.Start != 80 {
			t.Fatalf("unexpected credit %+v", m)
		}
		if m.Date == "2026-03-14" {
			moved++
		}
		if m.Date == "2026-03-09" {
			t.Fatal("holiday was counted twice")
		}
	}
	if moved != 2 {
		t.Fatalf("expected two make-ups, got %d", moved)
	}
}

func TestWorkloadLedgerAndScope(t *testing.T) {
	a, admin := newJointTest(t)
	a.portalHome(admin)
	a.call(admin, "POST", "/departments/2/restore", map[string]any{"school": json.RawMessage(temporaryAway), "assignments": map[string]jointTestSlot{"L": {1, 2, "西201"}}}, 200, nil)
	a.portalAccount(admin, "workcover", "teacher", "赵老师", 201)
	a.portalAccount(admin, "workbase", "teacher", "王老师", 201)
	a.portalAccount(admin, "workreader", "viewer", "", 201)
	a.portalAccount(admin, "workstudent", "student", "000041", 201)
	a.portalAccount(admin, "workoffice", "editor", "", 201)
	for _, role := range []string{"department", "department_viewer"} {
		a.call(admin, "POST", "/users", map[string]any{"username": role, "password": a.password, "school_id": 1, "department_id": 2, "role": role}, 201, nil)
	}
	cover, base, office, dept := a.login("workcover"), a.login("workbase"), a.login("workoffice"), a.login("department")
	const path = "/schools/1/workload"
	const me = "/me/workload"
	for _, user := range []string{cover, base, a.login("workreader"), a.login("workstudent"), a.login("department_viewer")} {
		a.call(user, "GET", path, nil, 403, nil)
		a.call(user, "POST", path+"/settle", nil, 403, nil)
	}
	a.call(dept, "POST", path+"/reverse", nil, 403, nil)
	a.call(dept, "POST", path+"/settle", nil, 403, nil)
	a.call(office, "GET", me, nil, 403, nil)
	get := func(token, route string) workloadReport {
		t.Helper()
		var result workloadReport
		a.call(token, "GET", route, nil, 200, &result)
		return result
	}
	sub := func(id, teacher string) {
		t.Helper()
		req := a.view(admin).request()
		req["temporary"] = temporaryRequest{Adjustments: []temporaryAdjustment{{DepartmentID: 1, LessonID: id, Weeks: []int{2}, Mode: "substitute", Substitute: teacher}}}
		var planned jointTestView
		a.call(admin, "POST", jointTestPath+"/preview", req, 200, &planned)
		a.call(admin, "POST", jointTestPath+"/apply", planned.approval(), 200, nil)
	}
	sub("L", "赵老师")
	report := get(office, path)
	mine := get(cover, me)
	if len(report.Lessons) != 8 || len(mine.Lessons) != 1 || mine.Lessons[0].CoverID < 1 || mine.Lessons[0].Original != "王老师" {
		t.Fatalf("incorrect teaching load %+v", mine)
	}
	m := mine.Lessons[0]
	confirm := func(revision string, ids []int64, code int) {
		t.Helper()
		a.call(office, "POST", path+"/settle", map[string]any{"revision": revision, "cover_ids": ids, "minutes_per_hour": 45, "rate_cents": 6000}, code, nil)
	}
	confirm(report.Revision, []int64{m.CoverID, m.CoverID}, 409)
	confirm(report.Revision, []int64{m.CoverID}, 200)
	confirm(report.Revision, []int64{m.CoverID}, 409)
	report = get(admin, path)
	confirm(report.Revision, []int64{m.CoverID}, 409)
	if len(report.Settlements) != 1 || report.Settlements[0].AmountCents != 10667 || report.Settlements[0].Mismatch || report.Settlements[0].SettledBy != "workoffice" {
		t.Fatalf("incorrect settlement %+v", report.Settlements)
	}
	if visible := get(dept, path); len(visible.Lessons) != 2 || len(visible.Settlements) != 0 || visible.Lessons[0].DepartmentID != 2 {
		t.Fatalf("unrelated department data leaked %+v", visible)
	}
	if outgoing := get(base, me); len(outgoing.Lessons) != 2 || len(outgoing.Settlements) != 0 {
		t.Fatalf("unrelated payments leaked %+v", outgoing)
	}
	if paid := get(cover, me); len(paid.Settlements) != 1 || paid.Settlements[0].SettledBy != "" {
		t.Fatal("incorrect personal settlement visibility")
	}

	// Reassign the same split meeting. Credit goes to the latest substitute
	// only after the previous settlement is reconciled.
	sub(m.LessonID, "陈老师")
	later := get(office, path)
	if len(later.Settlements) != 1 || !later.Settlements[0].Mismatch {
		t.Fatalf("payment mismatch hidden %+v", later)
	}
	var newCover teachingMeeting
	for _, item := range later.Lessons {
		if item.CoverID != 0 {
			newCover = item
		}
	}
	if newCover.CoverID == 0 || newCover.CoverID == m.CoverID || newCover.Teacher != "陈老师" || newCover.Original != "王老师" {
		t.Fatalf("broken origin: %+v", newCover)
	}
	confirm(later.Revision, []int64{newCover.CoverID}, 409)
	reverse := func(revision, reason string, code int) {
		t.Helper()
		a.call(admin, "POST", path+"/reverse", map[string]any{"revision": revision, "settlement_id": report.Settlements[0].ID, "reason": reason}, code, nil)
	}
	reverse(report.Revision, "早期快照", 409)
	reverse(later.Revision, "   ", 422)
	reverse(later.Revision, "改由陈老师授课", 200)
	reversed := get(admin, path)
	if reversed.Settlements[0].ReversedAt == nil || reversed.Settlements[0].Reason != "改由陈老师授课" || reversed.Settlements[0].ReversedBy != "admin" {
		t.Fatal("missing reversal audit")
	}
	reverse(reversed.Revision, "再次冲销", 409)
	confirm(reversed.Revision, []int64{newCover.CoverID}, 200)
	sub(newCover.LessonID, "王老师")
	final := get(admin, path)
	for _, m := range final.Lessons {
		if m.CoverID != 0 || m.Teacher != m.Original {
			t.Fatalf("restoring original left a payable entry: %+v", m)
		}
	}
	if len(final.Settlements) != 2 || !final.Settlements[0].Mismatch || final.Settlements[1].Mismatch {
		t.Fatalf("invalid audit history: %+v", final.Settlements)
	}
}
