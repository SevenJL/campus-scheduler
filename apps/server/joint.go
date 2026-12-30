package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/gin-gonic/gin"
)

var (
	errCampusChanged = errors.New("学院名单或课表版本已变化。请刷新全校课表后重新试排")
	errPreviewGone   = errors.New("试排已过期、已被使用或不属于当前账号。请重新试排")
	errJointConflict = errors.New("全校课表保护已阻止本次保存")
	errNeedPlans     = errors.New("至少要有两个学院各自保存一份课表，才能全校联合排课")
)

type engineDepartment struct {
	ID          int64           `json:"id"`
	Name        string          `json:"name"`
	School      json.RawMessage `json:"school"`
	Assignments json.RawMessage `json:"assignments"`
}

type jointDepartment struct {
	engineDepartment
	Version *int64 `json:"version"`
}

type jointVersion struct {
	ID      int64  `json:"id"`
	Version *int64 `json:"version"`
}

type jointView struct {
	Calendar    *termCalendar     `json:"calendar"`
	Departments []jointDepartment `json:"departments"`
	Teachers    []string          `json:"shared_teachers"`
	Rooms       []string          `json:"shared_rooms"`
	Report      json.RawMessage   `json:"report"`
	Conflict    *string           `json:"conflict"`
	Protected   bool              `json:"protected"`
	PreviewID   string            `json:"preview_id,omitempty"`
}

type jointResult struct {
	Report      json.RawMessage `json:"report"`
	Departments []struct {
		ID     int64           `json:"id"`
		Report json.RawMessage `json:"report"`
	} `json:"departments"`
}

// One statement gives a single PostgreSQL snapshot, including departments
// with no saved plan. An empty department must never turn into a demo input.
func (s *server) campusSnapshot(ctx context.Context, school int64) (jointView, error) {
	view := jointView{Departments: []jointDepartment{}, Teachers: []string{}, Rooms: []string{}}
	rows, err := s.db.Query(ctx, `SELECT s.joint_protected,coalesce(d.id,0),coalesce(d.name,''),p.id,p.school,p.assignments
        FROM schools s LEFT JOIN departments d ON d.school_id=s.id
        LEFT JOIN LATERAL (SELECT id,school,assignments FROM plans WHERE department_id=d.id
            ORDER BY id DESC LIMIT 1) p ON true WHERE s.id=$1 ORDER BY d.id`, school)
	if err != nil {
		return view, err
	}
	defer rows.Close()
	for rows.Next() {
		var d jointDepartment
		if err := rows.Scan(&view.Protected, &d.ID, &d.Name, &d.Version, &d.School, &d.Assignments); err != nil {
			return view, err
		}
		if d.ID != 0 {
			view.Departments = append(view.Departments, d)
		}
	}
	return view, rows.Err()
}

// Compute shared names even when the old timetable fails Rust review.
func (v *jointView) resources() error {
	type resource struct {
		Name string `json:"name"`
	}
	teachers, rooms := map[string]int{}, map[string]int{}
	for _, d := range v.Departments {
		if d.Version == nil {
			continue
		}
		var school struct {
			Teachers []resource `json:"teachers"`
			Rooms    []resource `json:"rooms"`
		}
		if err := json.Unmarshal(d.School, &school); err != nil {
			return err
		}
		for _, t := range school.Teachers {
			teachers[t.Name]++
		}
		for _, r := range school.Rooms {
			rooms[r.Name]++
		}
	}
	for name, count := range teachers {
		if count > 1 {
			v.Teachers = append(v.Teachers, name)
		}
	}
	for name, count := range rooms {
		if count > 1 {
			v.Rooms = append(v.Rooms, name)
		}
	}
	slices.Sort(v.Teachers)
	slices.Sort(v.Rooms)
	return nil
}

func (v jointView) versions() []jointVersion {
	out := make([]jointVersion, len(v.Departments))
	for i, d := range v.Departments {
		out[i] = jointVersion{ID: d.ID, Version: d.Version}
	}
	return out
}

func sameVersions(a, b []jointVersion) bool {
	if len(a) != len(b) {
		return false
	}
	index := make(map[int64]*int64, len(a))
	for _, row := range a {
		index[row.ID] = row.Version
	}
	for _, row := range b {
		id, ok := index[row.ID]
		if !ok || (id == nil) != (row.Version == nil) || (id != nil && *id != *row.Version) {
			return false
		}
		delete(index, row.ID)
	}
	return len(index) == 0
}

func reportAssignments(report json.RawMessage) (json.RawMessage, error) {
	var r struct {
		Assignments json.RawMessage `json:"assignments"`
	}
	if err := json.Unmarshal(report, &r); err != nil || len(r.Assignments) == 0 || r.Assignments[0] != '{' {
		return nil, errors.New("排课引擎未返回完整的课程安排")
	}
	return r.Assignments, nil
}

// Local IDs stay in their own department. The global report uses namespaced
// IDs and is never written back as a department's assignments.
func (s *server) runJoint(ctx context.Context, v *jointView, in engineInput) (map[int64]json.RawMessage, error) {
	for _, d := range v.Departments {
		if len(d.School) > 0 {
			in.Departments = append(in.Departments, d.engineDepartment)
		}
	}
	if len(in.Departments) == 1 && in.allowSingle {
		// Temporary preparation has already fixed all unaffected lessons.
		d := in.Departments[0]
		local := engineInput{Action: "review", School: d.School, Assignments: d.Assignments}
		if in.Action == "joint" {
			local = engineInput{Action: "solve", School: d.School, Previous: d.Assignments}
		}
		result, err := s.plan(ctx, local)
		if err != nil {
			return nil, err
		}
		assignments, err := reportAssignments(result.Report)
		if err != nil {
			return nil, err
		}
		for i := range v.Departments {
			if v.Departments[i].ID == d.ID {
				v.Departments[i].Assignments = assignments
			}
		}
		v.Report = result.Report
		v.Conflict = nil
		return map[int64]json.RawMessage{d.ID: result.Report}, nil
	}
	if len(in.Departments) < 2 {
		return nil, errNeedPlans
	}
	data, err := s.run(ctx, in)
	if err != nil {
		return nil, err
	}
	var out jointResult
	if err = json.Unmarshal(data, &out); err != nil || len(out.Report) == 0 || len(out.Departments) != len(in.Departments) {
		return nil, errors.New("全校排课结果不完整，请检查服务端的引擎版本")
	}
	reports := make(map[int64]json.RawMessage, len(out.Departments))
	for _, d := range out.Departments {
		reports[d.ID] = d.Report
	}
	for i := range v.Departments {
		d := &v.Departments[i]
		if len(d.School) == 0 {
			continue
		}
		assignments, err := reportAssignments(reports[d.ID])
		if err != nil {
			return nil, fmt.Errorf("%s的排课结果不完整。%w", d.Name, err)
		}
		if in.Action == "joint" {
			d.Assignments = assignments
		}
	}
	v.Report = out.Report
	return reports, nil
}

func (s *server) jointCurrent(c *gin.Context) {
	ctx := c.Request.Context()
	view, err := s.campusSnapshot(ctx, c.GetInt64("school"))
	if err != nil {
		problem(c, err)
		return
	}
	view.Calendar, err = loadCalendar(ctx, s.db, c.GetInt64("school"))
	if err != nil {
		problem(c, err)
		return
	}
	if err = view.resources(); err != nil {
		problem(c, err)
		return
	}
	if _, err = s.runJoint(ctx, &view, engineInput{Action: "joint_review"}); err != nil {
		reason := err.Error()
		view.Conflict = &reason
	}
	c.JSON(200, view)
}
