package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

//go:embed stages.sql
var stageSchema string

var errStagePending = errors.New("仍有学院尚未会签，请等待初审完成后再终审")

type reviewStage struct {
	DepartmentID int64      `json:"department_id"`
	Department   string     `json:"department"`
	Status       string     `json:"status"`
	Reviewer     *string    `json:"reviewer"`
	ReviewedAt   *time.Time `json:"reviewed_at"`
	DecisionNote string     `json:"decision_note"`
}

// A department sees its own summary and vote, with no access to the full
// temporary request, other votes, school review notes or the teacher's login.
type departmentRequest struct {
	ID        int64       `json:"id"`
	Teacher   string      `json:"teacher"`
	Summary   string      `json:"summary"`
	Note      string      `json:"note"`
	CreatedAt time.Time   `json:"created_at"`
	Status    string      `json:"status"`
	Stage     reviewStage `json:"stage"`
}

const stageJSON = `jsonb_build_object(
    'department_id',s.department_id,'department',d.name,'status',s.status,
    'reviewer',s.reviewer,'reviewed_at',s.reviewed_at,'decision_note',s.decision_note)`

const stageList = `COALESCE((SELECT jsonb_agg(` + stageJSON + ` ORDER BY d.id)
    FROM request_stages s JOIN departments d ON d.id=s.department_id
    WHERE s.request_id=schedule_requests.id), '[]'::jsonb)`

const unfinishedStages = `EXISTS(SELECT 1 FROM request_stages s
    WHERE s.request_id=schedule_requests.id AND s.status NOT IN ('approved','skipped'))`

// A leave without affected lessons (often a cancellation after coverage)
// follows the teacher's departments of appointment.
func teachingDepartments(view jointView, teacher string) ([]int64, error) {
	var result []int64
	for _, d := range view.Departments {
		if d.Version == nil {
			continue
		}
		var p struct {
			Teachers []struct {
				Name string `json:"name"`
			} `json:"teachers"`
		}
		if err := json.Unmarshal(d.School, &p); err != nil {
			return nil, err
		}
		for _, t := range p.Teachers {
			if t.Name == teacher {
				result = append(result, d.ID)
				break
			}
		}
	}
	slices.Sort(result)
	return result, nil
}

func stageSummaries(view jointView, teacher string, req temporaryRequest, summary string, meetings []requestMeeting) (map[int64]string, error) {
	result := make(map[int64]string)
	if req.Leave == nil {
		result[req.Adjustments[0].DepartmentID] = summary
		return result, nil
	}
	if len(meetings) == 0 {
		ids, err := teachingDepartments(view, teacher)
		if err != nil {
			return nil, err
		}
		for _, id := range ids {
			result[id] = summary
		}
		return result, nil
	}
	grouped := make(map[int64][]requestMeeting)
	for _, m := range meetings {
		grouped[m.Department] = append(grouped[m.Department], m)
	}
	for id, local := range grouped {
		lines := []string{leaveSummary(req.Leave, len(local))}
		// The baseline is sorted by department, lesson and week.
		for len(local) > 0 {
			m := local[0]
			var weeks []int
			for len(local) > 0 && local[0].Lesson == m.Lesson {
				weeks = append(weeks, local[0].Week)
				local = local[1:]
			}
			lines = append(lines, fmt.Sprintf("%s《%s》%s", requestWeeks(weeks), noticeLabel(m.Course), requestTime(m.Placement)))
		}
		result[id] = strings.Join(lines, "\n")
	}
	return result, nil
}

func createStages(ctx context.Context, tx pgx.Tx, school, id int64, targets map[int64]string) error {
	if len(targets) == 0 {
		return errRequestChanged
	}
	departments := slices.Sorted(maps.Keys(targets))
	summaries := make([]string, len(departments))
	for i, d := range departments {
		summaries[i] = targets[d]
	}
	// A disabled department reviewer still establishes a required stage.
	// The administrator can reactivate or replace the reviewer without
	// invalidating or bypassing previously configured approval routes.
	tag, err := tx.Exec(ctx, `INSERT INTO request_stages(request_id,department_id,summary,status)
        SELECT $1,d.id,x.summary,CASE WHEN EXISTS(
            SELECT 1 FROM accounts a WHERE a.school_id=$2 AND a.department_id=d.id AND a.role='department'
        ) THEN 'pending' ELSE 'skipped' END
        FROM unnest($3::bigint[],$4::text[]) AS x(id,summary)
        JOIN departments d ON d.id=x.id AND d.school_id=$2`, id, school, departments, summaries)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != int64(len(departments)) {
		return errRequestChanged
	}
	return nil
}

func departmentReviewer(c *gin.Context) (user, bool) {
	u := viewer(c)
	if u.Role != "department" || u.DepartmentID == nil || u.SchoolID == nil || department(c) != *u.DepartmentID {
		fail(c, 403, "仅本院教务可查看和处理学院初审")
		return u, false
	}
	return u, true
}

func (s *server) departmentRequests(c *gin.Context) {
	u, ok := departmentReviewer(c)
	if !ok {
		return
	}
	rows, err := s.db.Query(c.Request.Context(), `SELECT r.id,r.teacher,s.summary,r.note,r.created_at,r.status,`+stageJSON+`
        FROM request_stages s JOIN schedule_requests r ON r.id=s.request_id
        JOIN departments d ON d.id=s.department_id AND d.school_id=r.school_id
        WHERE r.school_id=$1 AND s.department_id=$2 AND s.status<>'skipped'
        ORDER BY (s.status='pending') DESC,r.id DESC`, *u.SchoolID, *u.DepartmentID)
	if err != nil {
		problem(c, err)
		return
	}
	data, err := pgx.CollectRows(rows, pgx.RowToStructByPos[departmentRequest])
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, data)
}

func (s *server) reviewDepartment(c *gin.Context) {
	u, ok := departmentReviewer(c)
	if !ok {
		return
	}
	id, ok := idParam(c, "request")
	var input struct {
		Decision     string `json:"decision"`
		DecisionNote string `json:"decision_note"`
	}
	if !ok || !read(c, &input) {
		return
	}
	note := strings.TrimSpace(input.DecisionNote)
	if input.Decision != "approve" && input.Decision != "reject" {
		fail(c, 422, "请选择通过或驳回")
		return
	}
	if invalidRequestNote(note) || (input.Decision == "reject" && note == "") {
		fail(c, 422, "初审意见最多 300 字，驳回时须填写原因")
		return
	}
	ctx := c.Request.Context()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		return decideDepartment(ctx, tx, u, id, input.Decision == "approve", note)
	})
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, gin.H{})
}

func decideDepartment(ctx context.Context, tx pgx.Tx, u user, id int64, approve bool, note string) error {
	school, dept := *u.SchoolID, *u.DepartmentID
	tag, err := tx.Exec(ctx, `SELECT 1 FROM accounts WHERE username=$1 AND school_id=$2 AND department_id=$3
        AND role='department' AND enabled FOR SHARE`, u.Username, school, dept)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return errReadOnly
	}

	// Always lock the parent first. Withdrawal and final review use the same
	// row, so an old tab cannot cast a vote after the request has closed.
	var author, name string
	err = tx.QueryRow(ctx, `SELECT r.author,d.name FROM schedule_requests r
        JOIN request_stages s ON s.request_id=r.id
        JOIN departments d ON d.id=s.department_id AND d.school_id=r.school_id
        WHERE r.school_id=$1 AND r.id=$2 AND s.department_id=$3 AND r.status='pending' AND s.status='pending'
        FOR UPDATE OF r`, school, id, dept).Scan(&author, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return errRequestChanged
	}
	if err != nil {
		return err
	}

	status := "approved"
	if !approve {
		status = "rejected"
	}
	tag, err = tx.Exec(ctx, `UPDATE request_stages SET status=$1,reviewer=$2,decision_note=$3,reviewed_at=clock_timestamp()
        WHERE request_id=$4 AND department_id=$5 AND status='pending'`, status, u.Username, note, id, dept)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return errRequestChanged
	}
	if !approve {
		return decideRequest(ctx, tx, school, id, u.Username, note, "rejected")
	}

	body := fmt.Sprintf("申请 #%d · %s已通过初审。全部学院会签后还需校级终审。", id, noticeLabel(name))
	if note != "" {
		body += "\n初审意见：" + note
	}
	_, err = tx.Exec(ctx, `INSERT INTO notifications(username,title,body) VALUES($1,'学院初审已通过',$2)`, author, body)
	return err
}
