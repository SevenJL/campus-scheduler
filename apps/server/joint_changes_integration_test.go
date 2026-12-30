package main

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

// Each department has a Monday morning class called L. Neither teacher nor
// room is shared. The only cross-department constraint comes from adding 000042.
func TestJointEnrollmentChanges(t *testing.T) {
	a, admin := newJointTest(t)
	home := strings.Replace(homeClass, `"capacity":30`, `"capacity":31`, 1)
	away := strings.NewReplacer(`"capacity":1`, `"capacity":2`, "000041", "000042").Replace(visitingElective)
	for dept, school := range []string{home, away} {
		a.solve(admin, dept+1, jobInput{School: json.RawMessage(school)}, "succeeded")
	}
	initial := a.preview(admin, a.view(admin))
	a.call(admin, "POST", jointTestPath+"/apply", initial.approval(), 200, nil)
	state := a.view(admin)
	if !state.Protected || state.Departments[1].Assignments["L"].Period != 1 {
		t.Fatal("expected two initially non-conflicting simultaneous lessons in a protected school")
	}
	for name, role := range map[string]string{"editor1": "editor", "reader1": "viewer"} {
		a.call(admin, "POST", "/users", map[string]any{
			"username": name, "password": a.password, "role": role, "school_id": 1,
		}, 201, nil)
	}
	editor, viewer := a.login("editor1"), a.login("reader1")
	a.call(admin, "POST", "/schools", map[string]string{"name": "另一所大学"}, 201, nil)
	a.call(admin, "POST", "/schools/2/departments", map[string]string{"name": "外校学院"}, 201, nil)
	a.restore(admin, 4, false, 1, nil, 200)

	change := func(dept int, student, action string) map[string]any {
		return map[string]any{"department_id": dept, "student_id": student, "lesson_id": "L", "action": action}
	}
	request := func(base jointTestView, keep bool, changes ...map[string]any) map[string]any {
		body := base.request()
		body["enrollment_changes"] = changes
		body["keep_schedule"] = keep
		return body
	}
	const preview, apply = jointTestPath + "/preview", jointTestPath + "/apply"
	before := a.history()
	visit := change(1, "000042", "add")
	newStudent := change(2, "000043", "add")
	for _, bad := range []map[string]any{
		visit, change(1, "000042", "drop"), change(1, "000041", "drop"), // duplicate pair or class lesson
		change(2, "000042", "add"), change(2, "000043", "drop"), // already enrolled or absent
		change(3, "000043", "add"), change(4, "000043", "add"), // empty or foreign department
	} {
		var response struct{ Error string }
		a.call(editor, "POST", preview, request(state, false, visit, bad), 422, &response)
		if !strings.Contains(response.Error, "第 2 条") {
			t.Fatalf("expected an error at the second row, got %s", response.Error)
		}
	}
	// Dropping the last attendee of a pure elective or overfilling a room
	// must fail at preview, even when all individual operations are well formed.
	a.call(editor, "POST", preview, request(state, false, change(2, "000042", "drop")), 422, nil)
	a.call(editor, "POST", preview, request(state, false, visit, change(1, "000043", "add")), 422, nil)
	a.call(viewer, "POST", preview, request(state, false, visit), 403, nil)
	a.call(editor, "POST", preview, request(state, true, visit), 422, nil)
	invalid := request(state, true, newStudent)
	invalid["optimize"] = true
	a.call(editor, "POST", preview, invalid, 422, nil)

	var proposal jointTestView
	a.call(editor, "POST", preview, request(state, false, visit, newStudent), 200, &proposal)
	if proposal.PreviewID == "" || proposal.Report == nil || proposal.Conflict != "" ||
		!reflect.DeepEqual(proposal.request(), state.request()) ||
		!reflect.DeepEqual(proposal.Departments[0].Assignments, state.Departments[0].Assignments) ||
		proposal.Departments[1].Assignments["L"] != (jointTestSlot{Day: 1, Period: 2, Room: "西201"}) {
		t.Fatal("the visitor's locked class must stay in place while the other department moves")
	}
	hasGuest := func(v jointTestView, index int, id string) bool {
		rows, _ := v.Departments[index].School["students"].([]any)
		for _, row := range rows {
			student, _ := row.(map[string]any)
			if student["id"] == id && reflect.DeepEqual(student["lessons"], []any{"L"}) {
				return true
			}
		}
		return false
	}
	if !hasGuest(proposal, 0, "000042") || !hasGuest(proposal, 1, "000043") {
		t.Fatal("proposal omitted the visitor or the new anonymous ID")
	}
	// A v0.6 server uses the public ID as the storage key. It must not be
	// able to confirm only the placements from a new enrollment preview.
	var visibleToLegacy bool
	if err := a.s.db.QueryRow(t.Context(), "SELECT EXISTS(SELECT 1 FROM joint_previews WHERE id=$1)",
		proposal.PreviewID).Scan(&visibleToLegacy); err != nil || visibleToLegacy {
		t.Fatalf("legacy ticket lookup must reject enrollment previews: %v", err)
	}
	a.call(viewer, "POST", apply, proposal.approval(), 403, nil)
	a.call(admin, "POST", apply, proposal.approval(), 409, nil)
	a.call(editor, "POST", apply, map[string]any{
		"preview_id": proposal.PreviewID, "enrollment_changes": []any{change(1, "000042", "drop")},
	}, 400, nil)
	if before != a.history() {
		t.Fatal("preview or rejected approval wrote changes to history")
	}

	// The first write changes only enrollment, the second also changes time.
	// A failed second insert must roll back both the roster and the ticket.
	if _, err := a.s.db.Exec(t.Context(), "CREATE UNIQUE INDEX fail_move ON plans(author) WHERE author='editor1'"); err != nil {
		t.Fatal(err)
	}
	a.call(editor, "POST", apply, proposal.approval(), 409, nil)
	if before != a.history() {
		t.Fatal("partial enrollment changes survived a failed publication")
	}
	if _, err := a.s.db.Exec(t.Context(), "DROP INDEX fail_move"); err != nil {
		t.Fatal(err)
	}
	a.call(editor, "POST", apply, proposal.approval(), 200, nil)
	saved := a.view(admin)
	for i, d := range saved.Departments {
		if !reflect.DeepEqual(d.School, proposal.Departments[i].School) ||
			!reflect.DeepEqual(d.Assignments, proposal.Departments[i].Assignments) {
			t.Fatalf("department %d differs from its approved proposal", d.ID)
		}
	}

	// A concurrent roster-only revision also invalidates a pending approval.
	var drops jointTestView
	unenroll := request(saved, true, change(1, "000042", "drop"), change(2, "000043", "drop"))
	a.call(editor, "POST", preview, unenroll, 200, &drops)
	for i, d := range state.Departments {
		if !reflect.DeepEqual(d.School, drops.Departments[i].School) ||
			!reflect.DeepEqual(saved.Departments[i].Assignments, drops.Departments[i].Assignments) {
			t.Fatal("withdrawal must restore original rosters without moving any lesson")
		}
	}
	other := saved.Departments[1]
	other.School["students"] = []map[string]any{
		{"id": "000042", "lessons": []string{"L"}},
		{"id": "000044", "lessons": []string{"L"}},
	}
	a.call(admin, "POST", "/departments/2/restore", map[string]any{
		"base_version": other.Version, "school": other.School, "assignments": other.Assignments,
	}, 200, nil)
	before = a.history()
	a.call(editor, "POST", apply, drops.approval(), 409, nil)
	if before != a.history() {
		t.Fatal("a stale withdrawal overwrote a newer enrollment")
	}

	// Refresh and take the free place in the same batch as the withdrawal.
	// The server must consider the final capacity even though "add" comes first.
	swap := request(a.view(editor), true, change(2, "000039", "add"),
		change(2, "000044", "drop"), change(1, "000042", "drop"))
	var updated jointTestView
	a.call(editor, "POST", preview, swap, 200, &updated)
	a.call(editor, "POST", apply, updated.approval(), 200, nil)
	final := a.view(editor)
	if !reflect.DeepEqual(final.Departments[0].School, state.Departments[0].School) ||
		!hasGuest(final, 1, "000039") || hasGuest(final, 1, "000044") || !hasGuest(final, 1, "000042") ||
		!reflect.DeepEqual(final.Departments[1].Assignments, saved.Departments[1].Assignments) {
		t.Fatal("roster replacement changed a class, lost a registration or moved a lesson")
	}
}
