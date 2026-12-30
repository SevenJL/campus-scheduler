package main

import (
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func enrollmentChangeFixture() jointView {
	version := int64(7)
	department := func(id int64, school string) jointDepartment {
		return jointDepartment{engineDepartment: engineDepartment{ID: id, Name: fmt.Sprintf("学院%d", id), School: json.RawMessage(school)}, Version: &version}
	}
	return jointView{Departments: []jointDepartment{
		department(1, `{"lessons":[{"id":"A","groups":["甲"]},{"id":"B"},{"id":"C"}],"rules":[{"weight":6}],
            "students":[{"id":"0001","group":"甲","lessons":["B"]},{"id":"0002","lessons":["B"]},{"id":"0003","lessons":["C"]},{"id":"0004","group":"甲"}]}`),
		department(2, `{"lessons":[{"id":"A","groups":["甲"]},{"id":"B"}]}`),
		{engineDepartment: engineDepartment{ID: 3, Name: "空学院"}},
	}}
}

func TestEnrollmentChangesReplayAndReorder(t *testing.T) {
	before := enrollmentChangeFixture()
	edits := []enrollmentChange{
		{1, "0001", "B", "drop"}, // Keep the class.
		{1, "0002", "C", "add"},
		{1, "0002", "B", "drop"}, // Swap a sole elective.
		{1, "0003", "C", "drop"}, // Remove only this department's registration.
		{2, "0003", "A", "add"},
		{2, "5000", "B", "add"},
		{2, "0001", "A", "add"}, // Group membership is local.
		{2, "5000", "A", "add"},
	}
	view := before
	if err := view.applyEnrollmentChanges(edits); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(before, enrollmentChangeFixture()) {
		t.Fatal("modified pre-preview roster")
	}
	serialized, err := json.Marshal(edits)
	if err != nil {
		t.Fatal(err)
	}
	var replay []enrollmentChange
	if err := json.Unmarshal(serialized, &replay); err != nil {
		t.Fatal(err)
	}
	slices.Reverse(replay)
	if err := before.applyEnrollmentChanges(replay); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(before, view) {
		t.Fatal("roster depends on edit order")
	}
	expected := [][]registeredStudent{
		{{"0001", "甲", []string{}}, {"0002", "", []string{"C"}}, {"0004", "甲", []string{}}},
		{{"0001", "", []string{"A"}}, {"0003", "", []string{"A"}}, {"5000", "", []string{"A", "B"}}},
	}
	for i, students := range expected {
		var school struct {
			Students []registeredStudent
			Rules    json.RawMessage
		}
		if err := json.Unmarshal(view.Departments[i].School, &school); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(school.Students, students) {
			t.Errorf("department %d students: %+v", i+1, school.Students)
		}
		if i == 0 && string(school.Rules) != `[{"weight":6}]` {
			t.Error("unrelated rules changed")
		}
	}
}

func TestEnrollmentChangesRejectAtomicBatch(t *testing.T) {
	first := enrollmentChange{2, "0001", "A", "add"}
	for _, invalid := range []enrollmentChange{
		first, {2, "0001", "A", "drop"},
		{1, "", "B", "add"}, {1, "a　b", "B", "add"}, {1, "a\x7f", "A", "add"}, {1, strings.Repeat("生", 65), "A", "add"},
		{1, "0001", "A", "add"}, {1, "0001", "A", "drop"},
		{1, "0001", "B", "add"}, {1, "0001", "C", "drop"},
		{1, "0001", "C", "replace"}, {2, "0001", "C", "add"},
		{3, "0001", "A", "add"}, {4, "0001", "A", "add"},
	} {
		view := enrollmentChangeFixture()
		err := view.applyEnrollmentChanges([]enrollmentChange{first, invalid})
		if err == nil || !strings.Contains(err.Error(), "第 2 条") {
			t.Fatalf("expected row 2 error for %+v, got %v", invalid, err)
		}
		if !reflect.DeepEqual(view, enrollmentChangeFixture()) {
			t.Fatal("partial roster changes")
		}
	}
}

func TestEnrollmentChangesLimit(t *testing.T) {
	view := enrollmentChangeFixture()
	if err := view.applyEnrollmentChanges(nil); err != nil {
		t.Fatal(err)
	}
	edits := make([]enrollmentChange, 5001)
	for i := range edits {
		edits[i] = enrollmentChange{2, fmt.Sprintf("%06d", i), "B", "add"}
	}
	if err := view.applyEnrollmentChanges(edits); err == nil || !strings.Contains(err.Error(), "5000") {
		t.Fatalf("unexpected limit error: %v", err)
	}
	edits[0].StudentID = strings.Repeat("生", 64)
	if err := view.applyEnrollmentChanges(edits[:5000]); err != nil {
		t.Fatal(err)
	}
	roster, err := readRoster(view.Departments[1].School)
	if err != nil || len(roster.students) != 5000 {
		t.Fatalf("expected 5000 new students: %v", err)
	}
}
