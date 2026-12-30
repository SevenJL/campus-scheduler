package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestDepartmentAccountBoundaries(t *testing.T) {
	a, admin := newJointTest(t)
	a.portalHome(admin)
	a.call(admin, "POST", "/schools", map[string]string{"name": "其他学校"}, 201, nil)
	a.call(admin, "POST", "/schools/2/departments", map[string]string{"name": "外校同名学院"}, 201, nil)
	base := map[string]any{"school_id": 1, "username": "college", "role": "department", "password": a.password}
	a.call(admin, "POST", "/users", base, 400, nil)
	base["department_id"] = 4
	a.call(admin, "POST", "/users", base, 404, nil)
	base["department_id"] = 1
	base["role"] = "editor"
	a.call(admin, "POST", "/users", base, 400, nil)
	for _, role := range []string{"department", "department_viewer"} {
		base["role"], base["username"] = role, role
		a.call(admin, "POST", "/users", base, 201, nil)
		token := a.login(role)
		var schools []struct {
			ID          int
			Departments []struct{ ID int }
		}
		a.call(token, "GET", "/schools", nil, 200, &schools)
		if len(schools) != 1 || schools[0].ID != 1 || len(schools[0].Departments) != 1 || schools[0].Departments[0].ID != 1 {
			t.Fatalf("scope leaked: %+v", schools)
		}
		a.call(token, "GET", "/departments/1/plans/latest", nil, 200, nil)
		a.call(token, "GET", "/departments/1/history", nil, 200, nil)
		for _, path := range []string{"/departments/2/plans/latest", "/departments/4/history", "/schools/2/calendar"} {
			a.call(token, "GET", path, nil, 404, nil)
		}
		for _, path := range []string{"/users", jointTestPath, "/schools/1/requests", "/schools/1/requests/count"} {
			a.call(token, "GET", path, nil, 403, nil)
		}
		a.call(token, "GET", "/schools/1/calendar", nil, 200, nil)
		for _, path := range []string{"/departments/1/restore", "/departments/1/jobs", "/users/access", "/schools/1/calendar", "/schools/1/calendar/preview", jointTestPath + "/apply"} {
			a.call(token, "POST", path, nil, 403, nil)
		}
		a.call(admin, "POST", "/users/role", map[string]any{"role": "editor", "username": role, "school_id": 1}, 409, nil)
		toggle := map[string]any{"username": role, "school_id": 1, "department_id": 2, "enabled": false}
		a.call(admin, "POST", "/users/access", toggle, 409, nil)
		toggle["department_id"] = 1
		a.call(admin, "POST", "/users/access", toggle, 200, nil)
		a.call(token, "GET", "/schools", nil, 401, nil)
		a.call("", "POST", "/login", map[string]string{"username": role, "password": a.password}, 401, nil)
		toggle["enabled"] = true
		a.call(admin, "POST", "/users/access", toggle, 200, nil)
		a.call(token, "GET", "/schools", nil, 401, nil)
		a.call(a.login(role), "GET", "/schools", nil, 200, nil)
	}
}

func TestCalendarGuardsLaterPublication(t *testing.T) {
	a, admin := newJointTest(t)
	a.portalHome(admin)
	a.call(admin, "POST", "/departments/2/restore", map[string]any{
		"school": json.RawMessage(temporaryAway), "assignments": map[string]jointTestSlot{"L": {1, 2, "西201"}},
	}, 200, nil)
	preview := a.preview(admin, a.view(admin))
	cal := termCalendar{Name: "学期", Weeks: 2, StartDate: "2027-03-01", Holidays: []termHoliday{{Name: "校庆", StartDate: "2027-03-01", EndDate: "2027-03-01"}}}
	a.call(admin, "POST", "/schools/1/calendar/preview", cal, 200, &cal)
	a.call(admin, "POST", "/schools/1/calendar", cal, 200, nil)
	a.call(admin, "POST", jointTestPath+"/apply", preview.approval(), 409, nil)
	before := a.history()
	var long map[string]any
	if err := json.Unmarshal(jointTestSchool(true), &long); err != nil {
		t.Fatal(err)
	}
	long["weeks"] = 3
	a.call(admin, "POST", "/departments/3/restore", map[string]any{"school": long, "assignments": map[string]jointTestSlot{"L": {1, 1, "A101"}}}, 409, nil)
	if before != a.history() {
		t.Fatal("accepted a timetable beyond the published term")
	}
}

func TestCalendarRequestDateGuard(t *testing.T) {
	a, admin := newJointTest(t)
	a.portalHome(admin)
	a.portalAccount(admin, "teaching", "teacher", "王老师", 201)
	instructor := a.login("teaching")
	const path = "/schools/1/calendar"
	cal := sampleTerm()
	save := func() {
		t.Helper()
		a.call(admin, "POST", path+"/preview", cal, 200, &cal)
		a.call(admin, "POST", path, cal, 200, &cal)
	}
	save()
	leave := temporaryRequest{Leave: &temporaryLeave{Teacher: "王老师", Weeks: []int{1}, Slots: []string{"1-1"}}}
	var item scheduleRequest
	a.call(instructor, "POST", "/me/requests", map[string]any{"calendar_version": 0, "temporary": leave}, 409, nil)
	a.call(instructor, "POST", "/me/requests", map[string]any{"calendar_version": cal.Version, "temporary": leave}, 201, &item)
	if !strings.Contains(item.Summary, "2027-03-07") {
		t.Fatalf("missing actual date: %s", item.Summary)
	}
	leave.Adjustments = []temporaryAdjustment{{DepartmentID: 1, LessonID: "L", Mode: "substitute", Substitute: "赵老师", Weeks: []int{1}}}
	propose := func(code int) {
		t.Helper()
		input := a.view(admin).request()
		input["request_id"], input["temporary"] = item.ID, leave
		a.call(admin, "POST", jointTestPath+"/preview", input, code, nil)
	}
	cal.Holidays = append(cal.Holidays, termHoliday{"活动日", "2027-03-10", "2027-03-10"})
	save()
	propose(200)
	cal.Makeups[0] = makeupDay{Date: "2027-03-01", Target: "2027-03-14", Manual: true}
	save()
	propose(409)
}
