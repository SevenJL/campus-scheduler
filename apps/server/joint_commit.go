package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

// Only the snapshot and its opaque ticket cross the preview/apply boundary.
// Store placement maps, not a second copy of every school's configuration.
type preview struct {
	Versions   []jointVersion
	Placements map[int64]json.RawMessage
}

func (s *server) jointPreview(c *gin.Context) {
	var request struct {
		Versions []jointVersion `json:"versions"`
		Optimize bool           `json:"optimize"`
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
	if err = view.resources(); err != nil {
		problem(c, err)
		return
	}
	if _, err = s.runJoint(ctx, &view, engineInput{Action: "joint", Optimize: request.Optimize}); err != nil {
		fail(c, 422, err.Error())
		return
	}
	placements := make(map[int64]json.RawMessage)
	for _, d := range view.Departments {
		if d.Version != nil {
			placements[d.ID] = d.Assignments
		}
	}
	view.PreviewID = rand.Text()

	save, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	err = pgx.BeginFunc(save, s.db, func(tx pgx.Tx) error {
		if _, err := lockSchool(save, tx, school, author); err != nil {
			return err
		}
		if err := checkCampus(save, tx, school, versions); err != nil {
			return err
		}
		if _, err := tx.Exec(save, `DELETE FROM joint_previews WHERE school_id=$1 AND author=$2 AND id IN
            (SELECT id FROM joint_previews WHERE school_id=$1 AND author=$2 ORDER BY expires_at DESC OFFSET 4)`, school, author); err != nil {
			return err
		}
		_, err := tx.Exec(save, `INSERT INTO joint_previews(id,school_id,author,versions,placements)
            VALUES($1,$2,$3,$4,$5)`, view.PreviewID, school, author, versions, placements)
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
		ID string `json:"preview_id"`
	}
	if !read(c, &request) {
		return
	}
	school, author := c.GetInt64("school"), viewer(c).Username
	ctx := c.Request.Context()
	var proposal preview
	err := s.db.QueryRow(ctx, `SELECT versions,placements FROM joint_previews
        WHERE id=$1 AND school_id=$2 AND author=$3 AND expires_at>now()`, request.ID, school, author).
		Scan(&proposal.Versions, &proposal.Placements)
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
	if !sameVersions(view.versions(), proposal.Versions) {
		problem(c, errCampusChanged)
		return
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
	if err = view.resources(); err != nil {
		problem(c, err)
		return
	}
	// Review exactly the proposed courses. Never re-run optimization after confirmation.
	if _, err = s.runJoint(ctx, &view, engineInput{Action: "joint_review"}); err != nil {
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
            AND author=$3 AND expires_at>clock_timestamp()`, request.ID, school, author)
		if err != nil {
			return err
		}
		if used.RowsAffected() != 1 {
			return errPreviewGone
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
		if _, err = tx.Exec(save, "UPDATE schools SET joint_protected=true WHERE id=$1", school); err != nil {
			return err
		}
		_, err = tx.Exec(save, "DELETE FROM joint_previews WHERE school_id=$1", school)
		return err
	})
	if err != nil {
		problem(c, err)
		return
	}
	view.Protected = true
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
