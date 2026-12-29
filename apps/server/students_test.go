package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

// The two departments share only an anonymous student. The home department
// supplies their class, the host department supplies just the elective.
const homeClass = `{
    "title":"文学院","weeks":2,"buffer":2,"rules":[],
    "periods":[{"start":480,"end":560},{"start":575,"end":655}],
    "buildings":["东楼","西楼"],"walk":[[0,12],[8,0]],
    "rooms":[{"name":"东101","building":"东楼","capacity":30,"kind":"讲堂"}],
    "teachers":[{"name":"王老师","max_daily":2}],
    "groups":[{"name":"文学一班","max_daily":2,"size":30}],
    "students":[{"id":"000041","group":"文学一班","lessons":[]}],
    "lessons":[{"id":"L","course":"写作","groups":["文学一班"],"teacher":"王老师",
        "kind":"讲堂","weeks":[1,2],"lock":{"day":1,"period":1,"room":"东101"}}],
    "weights":{"teacher":7,"travel":6,"rhythm":5}
}`

const visitingElective = `{
    "title":"理学院","weeks":2,"buffer":0,"rules":[],
    "periods":[{"start":480,"end":560},{"start":575,"end":655}],
    "buildings":["东楼","西楼"],"walk":[[0,12],[8,0]],
    "rooms":[{"name":"西201","building":"西楼","capacity":1,"kind":"实验室"}],
    "teachers":[{"name":"林老师","max_daily":2,"prefer":["1-1"]}],
    "groups":[],"students":[{"id":"000041","lessons":["L"]}],
    "lessons":[{"id":"L","course":"科学实验","groups":[],"teacher":"林老师",
        "kind":"实验室","weeks":[1,2],"allowed":["1-1","1-2"]}],
    "weights":{"teacher":7,"travel":6,"rhythm":5}
}`

func (a jointTestAPI) enrollmentWorkbook(token, dept, school string) json.RawMessage {
	a.t.Helper()
	path := "/api/v1/departments/" + dept + "/workbook/"
	post := func(action, contentType string, data []byte) []byte {
		a.t.Helper()
		req := httptest.NewRequestWithContext(a.t.Context(), "POST", path+action, bytes.NewReader(data))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", contentType)
		res := httptest.NewRecorder()
		a.router.ServeHTTP(res, req)
		if res.Code != 200 {
			a.t.Fatalf("workbook %s got %d: %.300s", action, res.Code, res.Body.String())
		}
		return res.Body.Bytes()
	}
	book := post("export", "application/json", []byte(`{"school":`+school+`}`))
	return post("import", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", book)
}

func TestCrossDepartmentEnrollment(t *testing.T) {
	a, admin := newJointTest(t)
	home := a.enrollmentWorkbook(admin, "1", homeClass)
	away := a.enrollmentWorkbook(admin, "2", visitingElective)
	mon1 := jointTestSlot{Day: 1, Period: 1, Room: "东101"}
	clash := jointTestSlot{Day: 1, Period: 1, Room: "西201"}
	mon2 := jointTestSlot{Day: 1, Period: 2, Room: "西201"}
	restore := func(dept string, school json.RawMessage, slot jointTestSlot, base *int64, status int) string {
		t.Helper()
		var result struct{ Error string }
		a.call(admin, "POST", "/departments/"+dept+"/restore", map[string]any{
			"school": school, "assignments": map[string]jointTestSlot{"L": slot}, "base_version": base,
		}, status, &result)
		return result.Error
	}
	restore("1", home, mon1, nil, 200)
	restore("2", away, clash, nil, 200)
	current := a.view(admin)
	if !strings.Contains(current.Conflict, "学生") || !strings.Contains(current.Conflict, "000041") ||
		len(current.SharedTeachers) != 0 || len(current.SharedRooms) != 0 || current.Report != nil {
		t.Fatalf("expected a student-only conflict after XLSX round trip: %s", current.Conflict)
	}

	// A 15-minute break minus 12 minutes of walking and the larger 2-minute
	// buffer leaves one minute. This student has one tight transfer per week.
	type snapshot struct {
		jointTestView
		Report struct{ Students map[string]float64 }
	}
	check := func(v snapshot) {
		t.Helper()
		want := map[string]float64{"count": 1, "cross_department": 1, "walking": 12, "transitions": 2, "tight": 2, "idle": 0}
		for key, expected := range want {
			if got, ok := v.Report.Students[key]; !ok || got != expected {
				t.Fatalf("expected students.%s=%v, got %+v", key, expected, v.Report.Students)
			}
		}
		if len(v.Departments) != 3 || v.Departments[0].Assignments["L"] != mon1 ||
			v.Departments[1].Assignments["L"] != mon2 || v.Departments[2].Version != nil || v.Conflict != "" {
			t.Fatalf("expected only the visiting elective to move: %s", v.Conflict)
		}
	}
	before := a.history()
	request := current.request()
	request["optimize"] = true
	var proposed, applied, saved snapshot
	a.call(admin, "POST", jointTestPath+"/preview", request, 200, &proposed)
	check(proposed)
	if proposed.PreviewID == "" || a.history() != before {
		t.Fatal("missing preview or premature write")
	}
	a.call(admin, "POST", jointTestPath+"/apply", proposed.approval(), 200, &applied)
	check(applied)
	a.call(admin, "GET", jointTestPath, nil, 200, &saved)
	check(saved)
	if !saved.Protected || !reflect.DeepEqual(saved.Departments, applied.Departments) {
		t.Fatal("published enrollment timetable was not protected or did not persist")
	}

	base := saved.Departments[1].Version
	before = a.history()
	if message := restore("2", away, clash, base, 409); !strings.Contains(message, "000041") {
		t.Fatalf("restore failed for the wrong reason: %s", message)
	}
	// A locally feasible fixed elective cannot override the student's class.
	fixed := json.RawMessage(strings.Replace(visitingElective, `"allowed":["1-1","1-2"]`, `"lock":{"day":1,"period":1,"room":"西201"}`, 1))
	a.solve(admin, 2, jobInput{School: fixed, Base: base}, "failed")
	if before != a.history() {
		t.Fatal("conflicting enrollment restore or edit wrote to history")
	}
	// Given the same original conflict without the lock, the job can repair
	// only the elective, even if its teacher prefers the overlapping period.
	a.solve(admin, 2, jobInput{School: away, Base: base, Previous: json.RawMessage(`{"L":{"day":1,"period":1,"room":"西201"}}`)}, "succeeded")
	var repaired snapshot
	a.call(admin, "GET", jointTestPath, nil, 200, &repaired)
	check(repaired)
	if !reflect.DeepEqual(repaired.Departments[0], saved.Departments[0]) {
		t.Fatal("single-department repair changed the home timetable")
	}
}
