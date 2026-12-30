package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

// Store the enrollment delta alongside the exact placement maps. Applying a
// ticket always replays that delta against the same department versions.
type preview struct {
	Versions   []jointVersion
	Placements map[int64]json.RawMessage
	Changes    []enrollmentChange
	Temporary  *temporaryRequest
	RequestID  *int64
}

// Older servers look up the public ticket verbatim and only replay placements.
// Keep their tickets usable, but make enrollment tickets invisible to them.
const enrollmentPrefix = "enrollment."
const temporaryPrefix = "weekly."
const approvalPrefix = "approval."

func previewKey(id string) string {
	if strings.HasPrefix(id, approvalPrefix) || strings.HasPrefix(id, enrollmentPrefix) || strings.HasPrefix(id, temporaryPrefix) {
		return hex.EncodeToString(tokenDigest(id))
	}
	return id
}

func (s *server) jointPreview(c *gin.Context) {
	var request struct {
		Versions     []jointVersion     `json:"versions"`
		Optimize     bool               `json:"optimize"`
		KeepSchedule bool               `json:"keep_schedule"`
		Changes      []enrollmentChange `json:"enrollment_changes"`
		Temporary    *temporaryRequest  `json:"temporary"`
		RequestID    *int64             `json:"request_id"`
	}
	if !read(c, &request) {
		return
	}
	ctx := c.Request.Context()
	school, author := c.GetInt64("school"), viewer(c).Username
	view, err := s.campusSnapshot(ctx, school)
	if err != nil {
		problem(c, err)
		return
	}
	versions := view.versions()
	if !sameVersions(versions, request.Versions) {
		problem(c, errCampusChanged)
		return
	}
	if request.KeepSchedule && request.Optimize {
		fail(c, 422, "保持原课表和优化师生体验不能同时启用")
		return
	}
	if request.Temporary != nil && (request.KeepSchedule || request.Optimize || len(request.Changes) != 0) {
		fail(c, 422, "临时调课需单独试排，请先完成选课变更并关闭其他试排模式")
		return
	}
	if request.RequestID != nil {
		if *request.RequestID < 1 || request.Temporary == nil {
			fail(c, 422, "请使用申请对应的临时调课清单")
			return
		}
		view.Calendar, err = loadCalendar(ctx, s.db, school)
		if err != nil {
			problem(c, err)
			return
		}
		if err = s.validateRequest(ctx, school, *request.RequestID, view, *request.Temporary); err != nil {
			if errors.Is(err, errRequestChanged) || errors.Is(err, errStagePending) {
				problem(c, err)
			} else {
				fail(c, 422, err.Error())
			}
			return
		}
	}
	if err = view.applyEnrollmentChanges(request.Changes); err != nil {
		fail(c, 422, err.Error())
		return
	}
	var finish func() error
	if request.Temporary != nil {
		finish, err = view.prepareTemporary(*request.Temporary)
		if err != nil {
			fail(c, 422, err.Error())
			return
		}
	}
	if err = view.resources(); err != nil {
		problem(c, err)
		return
	}
	input := engineInput{Action: "joint", Optimize: request.Optimize, allowSingle: request.Temporary != nil}
	if request.KeepSchedule {
		input.Action = "joint_review"
	}
	if _, err = s.runJoint(ctx, &view, input); err != nil {
		fail(c, 422, err.Error())
		return
	}
	if finish != nil {
		// Only the search input carries temporary locks. Review the exact
		// resulting timetable with the original allowed slots and locks.
		if err = finish(); err == nil {
			_, err = s.runJoint(ctx, &view, engineInput{Action: "joint_review", allowSingle: true})
		}
		if err != nil {
			fail(c, 422, err.Error())
			return
		}
	}
	placements := make(map[int64]json.RawMessage)
	for _, d := range view.Departments {
		if d.Version != nil {
			placements[d.ID] = d.Assignments
		}
	}
	view.PreviewID = rand.Text()
	if request.RequestID != nil {
		view.PreviewID = approvalPrefix + view.PreviewID
	} else if request.Temporary != nil {
		view.PreviewID = temporaryPrefix + view.PreviewID
	} else if len(request.Changes) > 0 {
		view.PreviewID = enrollmentPrefix + view.PreviewID
	}

	save, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	err = pgx.BeginFunc(save, s.db, func(tx pgx.Tx) error {
		if _, err := lockSchool(save, tx, school, author); err != nil {
			return err
		}
		if err := checkCampus(save, tx, school, versions); err != nil {
			return err
		}
		cal, e := loadCalendar(save, tx, school)
		if e != nil {
			return e
		}
		if request.RequestID != nil && calendarVersion(cal) != calendarVersion(view.Calendar) {
			return errCalendarChanged
		}
		view.Calendar = cal
		if _, err := tx.Exec(save, `DELETE FROM joint_previews WHERE school_id=$1 AND author=$2 AND id IN
            (SELECT id FROM joint_previews WHERE school_id=$1 AND author=$2 ORDER BY expires_at DESC OFFSET 4)`, school, author); err != nil {
			return err
		}
		_, err := tx.Exec(save, `INSERT INTO joint_previews(id,school_id,author,versions,placements,enrollment_changes,temporary_request,request_id)
            VALUES($1,$2,$3,$4,$5,coalesce($6::jsonb,'[]'::jsonb),$7,$8)`, previewKey(view.PreviewID), school, author, versions, placements, request.Changes, request.Temporary, request.RequestID)
		return err
	})
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, view)
}

func (s *server) jointApply(c *gin.Context) {
	var request struct {
		ID           string `json:"preview_id"`
		DecisionNote string `json:"decision_note"`
	}
	if !read(c, &request) {
		return
	}
	school, author := c.GetInt64("school"), viewer(c).Username
	ctx := c.Request.Context()
	var proposal preview
	key := previewKey(request.ID)
	err := s.db.QueryRow(ctx, `SELECT versions,placements,enrollment_changes,temporary_request,request_id FROM joint_previews
        WHERE id=$1 AND school_id=$2 AND author=$3 AND expires_at>now()`, key, school, author).
		Scan(&proposal.Versions, &proposal.Placements, &proposal.Changes, &proposal.Temporary, &proposal.RequestID)
	if errors.Is(err, pgx.ErrNoRows) {
		problem(c, errPreviewGone)
		return
	}
	if err != nil {
		problem(c, err)
		return
	}
	view, err := s.campusSnapshot(ctx, school)
	if err != nil {
		problem(c, err)
		return
	}
	request.DecisionNote = strings.TrimSpace(request.DecisionNote)
	if invalidRequestNote(request.DecisionNote) || (request.DecisionNote != "" && proposal.RequestID == nil) {
		fail(c, 422, "仅审批申请时可填写意见，最多 300 字")
		return
	}
	before := view
	before.Departments = slices.Clone(view.Departments)
	if !sameVersions(view.versions(), proposal.Versions) {
		problem(c, errCampusChanged)
		return
	}
	if err = view.applyEnrollmentChanges(proposal.Changes); err != nil {
		problem(c, errPreviewGone)
		return
	}
	var finish func() error
	if proposal.Temporary != nil {
		finish, err = view.prepareTemporary(*proposal.Temporary)
		if err != nil {
			problem(c, errPreviewGone)
			return
		}
	}
	for i := range view.Departments {
		d := &view.Departments[i]
		if d.Version != nil {
			assignments, ok := proposal.Placements[d.ID]
			if !ok {
				problem(c, errPreviewGone)
				return
			}
			d.Assignments = assignments
		}
	}
	if finish != nil {
		if err = finish(); err != nil {
			problem(c, errPreviewGone)
			return
		}
	}
	if err = view.resources(); err != nil {
		problem(c, err)
		return
	}
	// Review exactly the proposed courses. Never re-run optimization after confirmation.
	if _, err = s.runJoint(ctx, &view, engineInput{Action: "joint_review", allowSingle: proposal.Temporary != nil}); err != nil {
		fail(c, 422, err.Error())
		return
	}

	save, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	err = pgx.BeginFunc(save, s.db, func(tx pgx.Tx) error {
		if _, err := lockSchool(save, tx, school, author); err != nil {
			return err
		}
		if err := checkCampus(save, tx, school, proposal.Versions); err != nil {
			return err
		}
		used, err := tx.Exec(save, `DELETE FROM joint_previews WHERE id=$1 AND school_id=$2
            AND author=$3 AND expires_at>clock_timestamp()`, key, school, author)
		if err != nil {
			return err
		}
		if used.RowsAffected() != 1 {
			return errPreviewGone
		}
		if proposal.RequestID != nil {
			if err := approveRequest(save, tx, school, *proposal.RequestID, author, request.DecisionNote); err != nil {
				return err
			}
		}
		for i := range view.Departments {
			d := &view.Departments[i]
			if d.Version == nil {
				continue
			}
			version, err := writePlan(save, tx, d.ID, author, d.Version, d.School, d.Assignments)
			if err != nil {
				return err
			}
			d.Version = version
		}
		view.Calendar, err = loadCalendar(save, tx, school)
		if err != nil {
			return err
		}
		before.Calendar = view.Calendar
		if err = recordSubstitutions(save, tx, school, before, view, proposal.Temporary, author); err != nil {
			return err
		}
		if err = notifyPlanChanges(save, tx, school, before, view); err != nil {
			return err
		}
		if len(proposal.Placements) >= 2 {
			if _, err = tx.Exec(save, "UPDATE schools SET joint_protected=true WHERE id=$1", school); err != nil {
				return err
			}
			view.Protected = true
		}
		_, err = tx.Exec(save, "DELETE FROM joint_previews WHERE school_id=$1", school)
		return err
	})
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, view)
}

// All publication paths acquire the account and school in the same order.
// FOR UPDATE also serializes a department's foreign-key check on its school.
func lockSchool(ctx context.Context, tx pgx.Tx, school int64, author string) (bool, error) {
	var writable bool
	if err := tx.QueryRow(ctx, `SELECT role='admin' OR (role='editor' AND school_id=$2)
        FROM accounts WHERE username=$1 FOR SHARE`, author, school).Scan(&writable); err != nil {
		return false, err
	}
	if !writable {
		return false, errReadOnly
	}
	var protected bool
	err := tx.QueryRow(ctx, "SELECT joint_protected FROM schools WHERE id=$1 FOR UPDATE", school).Scan(&protected)
	return protected, err
}

// Compare a fresh snapshot after obtaining the school lock. This catches a
// newly created department as well as a change in one of the original plans.
func checkCampus(ctx context.Context, tx pgx.Tx, school int64, versions []jointVersion) error {
	rows, err := tx.Query(ctx, `SELECT d.id,(SELECT max(id) FROM plans WHERE department_id=d.id)
        FROM departments d WHERE d.school_id=$1 ORDER BY d.id`, school)
	if err != nil {
		return err
	}
	current, err := pgx.CollectRows(rows, pgx.RowToStructByPos[jointVersion])
	if err != nil {
		return err
	}
	if !sameVersions(current, versions) {
		return errCampusChanged
	}
	return nil
}
