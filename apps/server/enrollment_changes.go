package main

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const maxEnrollmentChanges = 5000

type enrollmentChange struct {
	DepartmentID int64  `json:"department_id"`
	StudentID    string `json:"student_id"`
	LessonID     string `json:"lesson_id"`
	Action       string `json:"action"`
}

type registeredStudent struct {
	ID      string   `json:"id"`
	Group   string   `json:"group,omitempty"`
	Lessons []string `json:"lessons"`
}

// Only decode enrollment-related fields. The remaining school configuration
// (including rules, weights and locks) is passed back to Rust unchanged.
type departmentRoster struct {
	school   map[string]json.RawMessage
	lessons  map[string][]string
	children map[string][]string
	parents  map[string]string
	students []registeredStudent
	byID     map[string]int
	changes  []enrollmentChange
}

func readRoster(school json.RawMessage) (*departmentRoster, error) {
	var lessons []struct {
		ID     string   `json:"id"`
		Series string   `json:"series_id"`
		Groups []string `json:"groups"`
	}
	roster := &departmentRoster{children: make(map[string][]string), parents: make(map[string]string)}
	if err := json.Unmarshal(school, &roster.school); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(roster.school["lessons"], &lessons); err != nil {
		return nil, err
	}
	if raw, ok := roster.school["students"]; ok {
		if err := json.Unmarshal(raw, &roster.students); err != nil {
			return nil, err
		}
	}
	roster.lessons = make(map[string][]string, len(lessons))
	for _, lesson := range lessons {
		roster.lessons[lesson.ID] = lesson.Groups
		if lesson.Series != "" {
			roster.children[lesson.Series] = append(roster.children[lesson.Series], lesson.ID)
			roster.parents[lesson.ID] = lesson.Series
		}
	}
	roster.byID = make(map[string]int, len(roster.students))
	for i, student := range roster.students {
		roster.byID[student.ID] = i
		// Rust accepts omitted lessons as an empty list but rejects null.
		if student.Lessons == nil {
			roster.students[i].Lessons = []string{}
		}
	}
	return roster, nil
}

func (r *departmentRoster) validate(change enrollmentChange) error {
	id := change.StudentID
	if id == "" || utf8.RuneCountInString(id) > 64 || strings.ContainsFunc(id, func(c rune) bool { return unicode.IsSpace(c) || unicode.IsControl(c) }) {
		return errors.New("学生编号应为 1 至 64 个字符，不能含空白或控制字符")
	}
	groups, ok := r.lessons[change.LessonID]
	if !ok {
		return fmt.Errorf("本院不存在教学任务「%s」", change.LessonID)
	}
	idx, registered := r.byID[id]
	selected := false
	if registered {
		student := r.students[idx]
		if student.Group != "" && slices.Contains(groups, student.Group) {
			return fmt.Errorf("学生「%s」已随班级「%s」上课，不能单独加选或退选该班课", id, student.Group)
		}
		selected = slices.Contains(student.Lessons, change.LessonID)
	}
	switch change.Action {
	case "add":
		if selected {
			return fmt.Errorf("学生「%s」已选任务「%s」", id, change.LessonID)
		}
	case "drop":
		if !selected {
			return fmt.Errorf("学生「%s」未选任务「%s」，无法退选", id, change.LessonID)
		}
	default:
		return errors.New("选课操作须为 add 或 drop")
	}
	return nil
}

// Every operation was checked against the original roster. Keep the order of
// existing students and lessons, and append additions in a deterministic order.
func (r *departmentRoster) updatedSchool() (json.RawMessage, error) {
	slices.SortFunc(r.changes, func(a, b enrollmentChange) int {
		return cmp.Or(cmp.Compare(a.StudentID, b.StudentID), cmp.Compare(a.LessonID, b.LessonID))
	})
	for _, change := range r.changes {
		idx, ok := r.byID[change.StudentID]
		if !ok {
			idx = len(r.students)
			r.byID[change.StudentID] = idx
			r.students = append(r.students, registeredStudent{ID: change.StudentID})
		}
		student := &r.students[idx]
		if change.Action == "add" {
			student.Lessons = append(student.Lessons, change.LessonID)
		} else {
			i := slices.Index(student.Lessons, change.LessonID)
			student.Lessons = slices.Delete(student.Lessons, i, i+1)
		}
	}
	// A student swapping their only elective must survive until both changes
	// have been applied. Class membership always retains the local record.
	r.students = slices.DeleteFunc(r.students, func(student registeredStudent) bool {
		return student.Group == "" && len(student.Lessons) == 0
	})
	if len(r.students) == 0 {
		delete(r.school, "students")
	} else {
		raw, err := json.Marshal(r.students)
		if err != nil {
			return nil, err
		}
		r.school["students"] = raw
	}
	return json.Marshal(r.school)
}

func (v *jointView) applyEnrollmentChanges(changes []enrollmentChange) error {
	if len(changes) == 0 {
		return nil
	}
	if len(changes) > maxEnrollmentChanges {
		return fmt.Errorf("一次试排最多支持 %d 条选课变更", maxEnrollmentChanges)
	}
	departments := make(map[int64]int, len(v.Departments))
	for i, d := range v.Departments {
		departments[d.ID] = i
	}
	rosters := make(map[int]*departmentRoster)
	type key struct {
		department      int64
		student, lesson string
	}
	seen := make(map[key]int, len(changes))
	for i, change := range changes {
		idx, ok := departments[change.DepartmentID]
		if !ok {
			return fmt.Errorf("选课变更第 %d 条的学院不在本校", i+1)
		}
		d := &v.Departments[idx]
		if d.Version == nil {
			return fmt.Errorf("选课变更第 %d 条的学院「%s」尚未保存课表", i+1, d.Name)
		}
		k := key{change.DepartmentID, change.StudentID, change.LessonID}
		if prior, ok := seen[k]; ok {
			return fmt.Errorf("选课变更第 %d 条与第 %d 条重复，同一学生的同一任务只能变更一次", i+1, prior)
		}
		seen[k] = i + 1
		roster := rosters[idx]
		if roster == nil {
			var err error
			roster, err = readRoster(d.School)
			if err != nil {
				return fmt.Errorf("选课变更第 %d 条无法读取「%s」的选课记录，请核对本院课表", i+1, d.Name)
			}
			rosters[idx] = roster
		}
		if root := roster.parents[change.LessonID]; root != "" {
			return fmt.Errorf("选课变更第 %d 条涉及临时课次，请用原任务「%s」一次调整全部周次", i+1, root)
		}
		if err := roster.validate(change); err != nil {
			return fmt.Errorf("选课变更第 %d 条（%s）：%w", i+1, d.Name, err)
		}
		roster.changes = append(roster.changes, change)
		for _, child := range roster.children[change.LessonID] {
			part := change
			part.LessonID = child
			if err := roster.validate(part); err != nil {
				return fmt.Errorf("选课变更第 %d 条（%s）关联的临时任务无效：%w", i+1, d.Name, err)
			}
			roster.changes = append(roster.changes, part)
		}
	}
	// Validate every row before replacing anything, even in this snapshot.
	updated := slices.Clone(v.Departments)
	for idx, roster := range rosters {
		school, err := roster.updatedSchool()
		if err != nil {
			return err
		}
		updated[idx].School = school
	}
	v.Departments = updated
	return nil
}
