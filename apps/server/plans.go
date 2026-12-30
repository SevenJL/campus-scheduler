package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

var errCalendarLength = errors.New("本院教学周数超出校历，请先延长本校学期或核对课程周次")
var errChanged = errors.New("学院课表已被其他操作更新。请先备份草稿，再重新打开学院并核对最新版本")
var errReadOnly = errors.New("当前账号已无排课权限，本次修改未保存")

type summary struct {
	ID      int64  `json:"id"`
	Title   string `json:"title"`
	SavedAt int64  `json:"saved_at"`
	Rules   int    `json:"rules"`
	Lessons int    `json:"lessons"`
	Author  string `json:"author"`
}

func (s *server) history(c *gin.Context) {
	rows, err := s.db.Query(c.Request.Context(), `SELECT id,school->>'title',floor(extract(epoch from saved_at)*1000)::bigint,
        jsonb_array_length(school->'rules'),jsonb_array_length(school->'lessons'),author
        FROM plans WHERE department_id=$1 ORDER BY id DESC LIMIT 30`, department(c))
	if err != nil {
		problem(c, err)
		return
	}
	result, err := pgx.CollectRows(rows, pgx.RowToStructByPos[summary])
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, result)
}

func (s *server) load(c *gin.Context) {
	var id *int64
	if c.Param("version") != "latest" {
		value, ok := idParam(c, "version")
		if !ok {
			return
		}
		id = &value
	}
	var version int64
	in := engineInput{Action: "review"}
	ctx := c.Request.Context()
	err := s.db.QueryRow(ctx, `SELECT id,school,assignments FROM plans
        WHERE department_id=$1 AND ($2::bigint IS NULL OR id=$2) ORDER BY id DESC LIMIT 1`, department(c), id).
		Scan(&version, &in.School, &in.Assignments)
	if errors.Is(err, pgx.ErrNoRows) {
		raw(c, []byte("null"))
		return
	}
	if err != nil {
		problem(c, err)
		return
	}
	p, err := s.plan(ctx, in)
	if err != nil {
		fail(c, 422, err.Error())
		return
	}
	p.Version = &version
	c.JSON(200, p)
}

// Serialize only the short commit phase, so a slow solve never holds a row lock.
func checkVersion(ctx context.Context, tx pgx.Tx, dept int64, base *int64) error {
	if _, err := tx.Exec(ctx, "SELECT id FROM departments WHERE id=$1 FOR UPDATE", dept); err != nil {
		return err
	}
	var latest *int64
	if err := tx.QueryRow(ctx, "SELECT max(id) FROM plans WHERE department_id=$1", dept).Scan(&latest); err != nil {
		return err
	}
	if (latest == nil) != (base == nil) || (latest != nil && *latest != *base) {
		return errChanged
	}
	return nil
}

type planGuard struct {
	school   int64
	versions []jointVersion
}

// Before a school's first joint publication department edits are independent.
// Afterwards, check them against every other saved plan outside the transaction.
func (s *server) preparePlan(ctx context.Context, dept int64, base *int64, p *project, adjust bool) (planGuard, error) {
	var guard planGuard
	var protected bool
	err := s.db.QueryRow(ctx, `SELECT s.id,s.joint_protected FROM schools s
		JOIN departments d ON d.school_id=s.id WHERE d.id=$1`, dept).Scan(&guard.school, &protected)
	if err != nil || !protected {
		return guard, err
	}
	view, err := s.campusSnapshot(ctx, guard.school)
	if err != nil {
		return guard, err
	}
	guard.versions = view.versions()
	for i := range view.Departments {
		d := &view.Departments[i]
		if d.ID != dept {
			continue
		}
		if (d.Version == nil) != (base == nil) || (base != nil && *d.Version != *base) {
			return guard, errChanged
		}
		d.School = p.School
		d.Assignments, err = reportAssignments(p.Report)
		if err != nil {
			return guard, err
		}
		break
	}
	_, err = s.runJoint(ctx, &view, engineInput{Action: "joint_review"})
	if err != nil && adjust {
		// A new solve may relocate this department only. Never move another
		// department's course, or silently move a course during a restore.
		var reports map[int64]json.RawMessage
		reports, err = s.runJoint(ctx, &view, engineInput{Action: "joint", EditableDepartment: dept})
		if err == nil {
			p.Report = reports[dept]
		}
	}
	if err != nil {
		return guard, fmt.Errorf("%w。%s", errJointConflict, err)
	}
	return guard, nil
}

func persist(ctx context.Context, tx pgx.Tx, dept int64, author string, base *int64, p *project, guard planGuard) error {
	protected, err := lockSchool(ctx, tx, guard.school, author)
	if err != nil {
		return err
	}
	if protected {
		if guard.versions == nil {
			return errCampusChanged
		}
		if err = checkCampus(ctx, tx, guard.school, guard.versions); err != nil {
			return err
		}
	}
	if err = checkVersion(ctx, tx, dept, base); err != nil {
		return err
	}
	assignments, err := reportAssignments(p.Report)
	if err != nil {
		return err
	}
	calendar, err := loadCalendar(ctx, tx, guard.school)
	if err != nil {
		return err
	}
	if calendar != nil {
		var term struct {
			Weeks int `json:"weeks"`
		}
		if err = json.Unmarshal(p.School, &term); err != nil {
			return err
		}
		if term.Weeks > calendar.Weeks {
			return errCalendarLength
		}
	}
	p.Version, err = writePlan(ctx, tx, dept, author, base, p.School, assignments)
	if err != nil || (base != nil && *base == *p.Version) {
		return err
	}

	// The previous latest version survives the 30-version retention limit.
	old := jointDepartment{Version: base}
	old.ID = dept
	err = tx.QueryRow(ctx, `SELECT d.name,p.school,p.assignments FROM departments d
		LEFT JOIN plans p ON p.id=$1 AND p.department_id=d.id WHERE d.id=$2`, base, dept).Scan(&old.Name, &old.School, &old.Assignments)
	if err != nil {
		return err
	}
	next := jointDepartment{engineDepartment{dept, old.Name, p.School, assignments}, p.Version}
	before, after := jointView{Departments: []jointDepartment{old}, Calendar: calendar}, jointView{Departments: []jointDepartment{next}, Calendar: calendar}
	if err = recordSubstitutions(ctx, tx, guard.school, before, after, nil, author); err != nil {
		return err
	}
	return notifyPlanChanges(ctx, tx, guard.school, before, after)
}

// Caller holds the school lock and has checked the base version.
func writePlan(ctx context.Context, tx pgx.Tx, dept int64, author string, base *int64, school, assignments json.RawMessage) (*int64, error) {
	var id int64
	if base != nil {
		var same bool
		err := tx.QueryRow(ctx, `SELECT school=$2::jsonb AND assignments=$3::jsonb FROM plans WHERE id=$1`, *base, school, assignments).Scan(&same)
		if err != nil {
			return nil, err
		}
		if same {
			return base, nil
		}
	}
	if err := tx.QueryRow(ctx, `INSERT INTO plans (department_id,author,school,assignments) VALUES ($1,$2,$3,$4)
        RETURNING id`, dept, author, school, assignments).Scan(&id); err != nil {
		return nil, err
	}
	_, err := tx.Exec(ctx, `DELETE FROM plans WHERE id IN
        (SELECT id FROM plans WHERE department_id=$1 ORDER BY id DESC OFFSET 30)`, dept)
	return &id, err
}

func (s *server) restore(c *gin.Context) {
	var input struct {
		School      json.RawMessage `json:"school"`
		Assignments json.RawMessage `json:"assignments"`
		Base        *int64          `json:"base_version"`
	}
	if !read(c, &input) {
		return
	}
	p, err := s.plan(c.Request.Context(), engineInput{Action: "review", School: input.School, Assignments: input.Assignments})
	if err != nil {
		fail(c, 422, err.Error())
		return
	}
	guard, err := s.preparePlan(c.Request.Context(), department(c), input.Base, &p, false)
	if err != nil {
		problem(c, err)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
	defer cancel()
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		return persist(ctx, tx, department(c), viewer(c).Username, input.Base, &p, guard)
	})
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, p)
}
