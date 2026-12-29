package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5"
)

// Read the public JSON shapes rather than calling the merge implementation.
// All departments deliberately use the same local lesson ID and class name.
type jointTestView struct {
	PreviewID      string   `json:"preview_id"`
	SharedTeachers []string `json:"shared_teachers"`
	SharedRooms    []string `json:"shared_rooms"`
	Protected      bool
	Conflict       string
	Report         *struct{ Assignments map[string]json.RawMessage }
	Departments    []struct {
		ID          int64
		Version     *int64
		School      map[string]any
		Assignments map[string]jointTestSlot
	}
}

type jointTestSlot struct {
	Day    int    `json:"day"`
	Period int    `json:"period"`
	Room   string `json:"room"`
}

func (v jointTestView) request() map[string]any {
	versions := make([]map[string]any, 0, len(v.Departments))
	for _, d := range v.Departments {
		versions = append(versions, map[string]any{"id": d.ID, "version": d.Version})
	}
	return map[string]any{"versions": versions}
}

func (v jointTestView) approval() map[string]string {
	return map[string]string{"preview_id": v.PreviewID}
}

func jointTestSchool(locked bool) json.RawMessage {
	lock := "null"
	if locked {
		lock = `{"day":1,"period":1,"room":"A101"}`
	}
	return json.RawMessage(fmt.Sprintf(`{
        "title":"秋季学期","weeks":2,"periods":[{"start":480,"end":560}],"buffer":0,
        "buildings":["A"],"walk":[[0]],
        "rooms":[{"name":"A101","building":"A","capacity":40,"kind":"讲堂"}],
        "teachers":[{"name":"周老师","max_daily":1}],
        "groups":[{"name":"一班","max_daily":1,"size":30}],
        "lessons":[{"id":"L","course":"数学","groups":["一班"],"teacher":"周老师",
            "kind":"讲堂","weeks":[1,2],"lock":%s}],
        "weights":{"teacher":7,"travel":6,"rhythm":5},"rules":[]
    }`, lock))
}

type jointTestAPI struct {
	t        *testing.T
	s        *server
	router   http.Handler
	password string
}

const jointTestPath = "/schools/1/joint"

func (a jointTestAPI) call(token, method, path string, body any, code int, out any) {
	a.t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		a.t.Fatal(err)
	}
	req := httptest.NewRequestWithContext(a.t.Context(), method, "/api/v1"+path, bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res := httptest.NewRecorder()
	a.router.ServeHTTP(res, req)
	if res.Code != code {
		a.t.Fatalf("%s %s got %d, expected %d: %.300s", method, path, res.Code, code, res.Body.String())
	}
	if out != nil {
		if err := json.Unmarshal(res.Body.Bytes(), out); err != nil {
			a.t.Fatal(err)
		}
	}
}

func (a jointTestAPI) login(name string) string {
	a.t.Helper()
	var result struct{ Token string }
	a.call("", "POST", "/login", map[string]string{"username": name, "password": a.password}, 200, &result)
	return result.Token
}

func (a jointTestAPI) view(token string) jointTestView {
	a.t.Helper()
	var result jointTestView
	a.call(token, "GET", jointTestPath, nil, 200, &result)
	return result
}

func (a jointTestAPI) preview(token string, state jointTestView) jointTestView {
	a.t.Helper()
	var result jointTestView
	a.call(token, "POST", jointTestPath+"/preview", state.request(), 200, &result)
	if result.PreviewID == "" || result.Report == nil || result.Conflict != "" {
		a.t.Fatalf("invalid preview: %s", result.Conflict)
	}
	if !reflect.DeepEqual(result.request(), state.request()) {
		a.t.Fatal("preview changed input versions or omitted a department")
	}
	return result
}

func (a jointTestAPI) restore(token string, dept int, locked bool, day int, base *int64, code int) *int64 {
	a.t.Helper()
	var saved project
	a.call(token, "POST", fmt.Sprintf("/departments/%d/restore", dept), map[string]any{
		"school": jointTestSchool(locked), "base_version": base,
		"assignments": map[string]jointTestSlot{"L": {Day: day, Period: 1, Room: "A101"}},
	}, code, &saved)
	return saved.Version
}

func (a jointTestAPI) history() string {
	a.t.Helper()
	var result string
	if err := a.s.db.QueryRow(a.t.Context(), "SELECT coalesce(jsonb_agg(p ORDER BY id)::text, '[]') FROM plans p").Scan(&result); err != nil {
		a.t.Fatal(err)
	}
	return result
}

func (a jointTestAPI) solve(token string, dept int, input jobInput, want string) {
	a.t.Helper()
	path := fmt.Sprintf("/departments/%d/jobs", dept)
	var receipt struct{ ID int64 }
	a.call(token, "POST", path, input, 202, &receipt)
	task, err := a.s.claimJob(a.t.Context())
	if err != nil || task.id != receipt.ID {
		a.t.Fatalf("failed to claim job %d: %v", receipt.ID, err)
	}
	a.s.consume(a.t.Context(), task)
	var result struct{ Status, Error string }
	a.call(token, "GET", fmt.Sprintf("%s/%d", path, task.id), nil, 200, &result)
	if result.Status != want || (want == "failed" && result.Error == "") {
		a.t.Fatalf("expected job %d to be %s, got %+v", task.id, want, result)
	}
}

func newJointTest(t *testing.T) (jointTestAPI, string) {
	t.Helper()
	s, pass := fixture(t)
	a := jointTestAPI{t, s, s.router(""), pass}
	admin := a.login("admin")
	a.call(admin, "POST", "/schools", map[string]string{"name": "示例大学"}, 201, nil)
	for _, name := range []string{"文学院", "理学院", "工学院"} {
		a.call(admin, "POST", "/schools/1/departments", map[string]string{"name": name}, 201, nil)
	}
	return a, admin
}

func TestJointStaleAndInfeasible(t *testing.T) {
	a, admin := newJointTest(t)
	a.restore(admin, 1, true, 1, nil, 200)
	only := a.view(admin)
	if len(only.Departments) != 3 || only.Conflict == "" || only.Protected {
		t.Fatal("expected one ready and two empty departments")
	}
	a.call(admin, "POST", jointTestPath+"/preview", only.request(), 422, nil)
	id := a.restore(admin, 2, true, 1, nil, 200)
	before := a.history()
	a.call(admin, "POST", jointTestPath+"/preview", a.view(admin).request(), 422, nil)
	if before != a.history() {
		t.Fatal("failed solve modified a snapshot")
	}

	base := a.restore(admin, 2, false, 1, id, 200)
	a.call(admin, "POST", jointTestPath+"/preview", only.request(), 409, nil)
	state := a.view(admin)
	p := a.preview(admin, state)
	a.restore(admin, 2, false, 3, base, 200)
	before = a.history()
	a.call(admin, "POST", jointTestPath+"/apply", p.approval(), 409, nil)
	if before != a.history() {
		t.Fatal("stale approval overwrote a newer timetable")
	}

	// A new version, even in an initially empty college, invalidates the preview.
	p = a.preview(admin, a.view(admin))
	a.restore(admin, 3, false, 1, nil, 200)
	before = a.history()
	a.call(admin, "POST", jointTestPath+"/apply", p.approval(), 409, nil)
	p = a.preview(admin, a.view(admin))
	a.call(admin, "POST", "/schools/1/departments", map[string]string{"name": "新增学院"}, 201, nil)
	a.call(admin, "POST", jointTestPath+"/apply", p.approval(), 409, nil)

	p = a.preview(admin, a.view(admin))
	tag, err := a.s.db.Exec(t.Context(), "UPDATE joint_previews SET expires_at=now()-interval '1 minute' WHERE id=$1", p.PreviewID)
	if err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("could not expire preview: %v", err)
	}
	a.call(admin, "POST", jointTestPath+"/apply", p.approval(), 409, nil)
	if before != a.history() || a.view(admin).Protected {
		t.Fatal("invalid preview was applied")
	}
}

func TestJointPublishAndProtect(t *testing.T) {
	a, admin := newJointTest(t)
	a.call(admin, "POST", "/schools", map[string]string{"name": "另一大学"}, 201, nil)
	a.call(admin, "POST", "/schools/1/departments", map[string]string{"name": "空学院"}, 201, nil)
	for name, role := range map[string]string{"writer": "editor", "reader": "viewer"} {
		a.call(admin, "POST", "/users", map[string]any{"username": name, "role": role, "password": a.password, "school_id": 1}, 201, nil)
	}
	editor, reader := a.login("writer"), a.login("reader")
	a.call("", "GET", jointTestPath, nil, 401, nil)
	a.call(editor, "GET", "/schools/2/joint", nil, 404, nil)
	a.call(editor, "POST", "/schools/2/joint/preview", nil, 404, nil)
	for dept := 1; dept <= 3; dept++ {
		a.restore(admin, dept, dept == 1, 1, nil, 200)
	}
	before := a.history()
	current := a.view(reader)
	if current.Conflict == "" || current.Protected || current.Report != nil || len(current.Departments) != 4 {
		t.Fatal("expected existing collision")
	}
	if !reflect.DeepEqual(current.SharedTeachers, []string{"周老师"}) || !reflect.DeepEqual(current.SharedRooms, []string{"A101"}) {
		t.Fatal("wrong shared resources")
	}
	a.call(reader, "POST", jointTestPath+"/preview", current.request(), 403, nil)
	p := a.preview(editor, current)
	if len(p.Report.Assignments) != 3 {
		t.Fatal("global report lost duplicate local lesson IDs")
	}
	proposed := map[int64]jointTestSlot{}
	occupied := map[int]bool{}
	for _, d := range p.Departments {
		if d.ID == 4 {
			if d.Version != nil || d.Assignments != nil || d.School != nil {
				t.Fatal("empty department given a timetable")
			}
			continue
		}
		slot := d.Assignments["L"]
		if d.Version == nil || d.School == nil || len(d.Assignments) != 1 || slot.Day < 1 || slot.Day > 5 || slot.Period != 1 || slot.Room != "A101" || occupied[slot.Day] {
			t.Fatalf("infeasible preview %+v", slot)
		}
		occupied[slot.Day] = true
		proposed[d.ID] = slot
	}
	if proposed[1].Day != 1 || len(proposed) != 3 {
		t.Fatal("missing department or moved locked lesson")
	}
	a.call(reader, "POST", jointTestPath+"/apply", p.approval(), 403, nil)
	a.call(admin, "POST", jointTestPath+"/apply", p.approval(), 409, nil)
	a.call(editor, "POST", "/schools/2/joint/apply", p.approval(), 404, nil)
	if before != a.history() {
		t.Fatal("preview or permission check wrote to history")
	}

	// Both unlocked departments must move. A fixture-only partial index lets the
	// first insert succeed and forces the second one to fail inside the transaction.
	ctx := t.Context()
	if _, err := a.s.db.Exec(ctx, "CREATE UNIQUE INDEX stop_second_write ON plans(author) WHERE author='writer'"); err != nil {
		t.Fatal(err)
	}
	a.call(editor, "POST", jointTestPath+"/apply", p.approval(), 409, nil)
	if before != a.history() || a.view(reader).Protected {
		t.Fatal("failed publication partially saved")
	}
	if _, err := a.s.db.Exec(ctx, "DROP INDEX stop_second_write"); err != nil {
		t.Fatal(err)
	}
	var applied jointTestView
	a.call(editor, "POST", jointTestPath+"/apply", p.approval(), 200, &applied)
	saved := a.view(reader)
	if !applied.Protected || !saved.Protected || saved.Conflict != "" || saved.Report == nil || !reflect.DeepEqual(saved.Departments, applied.Departments) {
		t.Fatal("saved snapshot differs from apply response")
	}
	var base *int64
	for _, d := range saved.Departments {
		if d.ID == 4 {
			if d.Version != nil || d.Assignments != nil {
				t.Fatal("empty department received a version")
			}
			continue
		}
		if d.Assignments["L"] != proposed[d.ID] || d.Version == nil {
			t.Fatal("did not apply the exact preview")
		}
		if d.ID == 2 {
			base = d.Version
		}
	}
	if base == nil || a.history() == before {
		t.Fatal("no new version was saved")
	}
	before = a.history()
	a.call(editor, "POST", jointTestPath+"/apply", p.approval(), 409, nil)
	a.restore(editor, 2, false, 1, base, 409)
	a.solve(editor, 2, jobInput{School: jointTestSchool(true), Base: base}, "failed")
	if before != a.history() {
		t.Fatal("conflicting restore, replay or locked job modified the joint plan")
	}

	// Both edits validate against the same free day. Commit department 2
	// between department 4's preflight and write, without relying on timing.
	day := 1
	for occupied[day] {
		day++
	}
	assignments := json.RawMessage(fmt.Sprintf(`{"L":{"day":%d,"period":1,"room":"A101"}}`, day))
	proposal, err := a.s.plan(ctx, engineInput{Action: "review", School: jointTestSchool(false), Assignments: assignments})
	if err != nil {
		t.Fatal(err)
	}
	guard, err := a.s.preparePlan(ctx, 4, nil, &proposal, false)
	if err != nil {
		t.Fatal(err)
	}
	a.restore(editor, 2, false, day, base, 200)
	before = a.history()
	err = pgx.BeginFunc(ctx, a.s.db, func(tx pgx.Tx) error {
		return persist(ctx, tx, 4, "writer", nil, &proposal, guard)
	})
	if !errors.Is(err, errCampusChanged) || before != a.history() {
		t.Fatalf("did not reject concurrent cross-department edit: %v", err)
	}

	// The same independent solution would now conflict. The single-department
	// job may rearrange its own unlocked lesson, but cannot move its neighbours.
	prior := a.view(reader)
	a.solve(editor, 4, jobInput{School: jointTestSchool(false), Previous: assignments}, "succeeded")
	fresh := a.view(reader)
	if !fresh.Protected || fresh.Conflict != "" || len(fresh.Departments) != 4 {
		t.Fatal("invalid result after local repair")
	}
	for i, d := range fresh.Departments {
		if d.ID == 4 {
			if d.Version == nil || d.Assignments["L"].Day == day {
				t.Fatal("new department still overlaps a booked slot")
			}
		} else if !reflect.DeepEqual(d, prior.Departments[i]) {
			t.Fatalf("local repair changed department %d", d.ID)
		}
	}
}
