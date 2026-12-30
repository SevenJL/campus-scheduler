package main

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

//go:embed workload.sql
var workloadSchema string

// Department + original lesson series + teaching week identifies one meeting
// even after temporary edits split or move that lesson.
type workKey struct {
	dept   int64
	series string
	week   int
}

type teachingMeeting struct {
	DepartmentID int64  `json:"department_id"`
	Department   string `json:"department"`
	SeriesID     string `json:"series_id"`
	LessonID     string `json:"lesson_id"`
	Course       string `json:"course"`
	Week         int    `json:"week"`
	Day          int    `json:"day"`
	Period       int    `json:"period"`
	Room         string `json:"room"`
	Start        int    `json:"start"`
	End          int    `json:"end"`
	Date         string `json:"date"`
	Original     string `json:"original"`
	Teacher      string `json:"teacher"`
	CoverID      int64  `json:"cover_id,omitempty"`
}

func (m teachingMeeting) key() workKey {
	return workKey{m.DepartmentID, m.SeriesID, m.Week}
}

type teachingCover struct {
	id                        int64
	original, teacher, course string
}

func (v teachingCover) matches(m teachingMeeting) bool {
	return v.id != 0 && v.teacher == m.Teacher && v.course == m.Course
}

func activeCovers(ctx context.Context, tx pgx.Tx, school int64) (map[workKey]teachingCover, error) {
	rows, err := tx.Query(ctx, `SELECT department_id,series_id,week,id,original,teacher,course
		FROM teaching_covers WHERE school_id=$1 AND closed_at IS NULL`, school)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	covers := map[workKey]teachingCover{}
	for rows.Next() {
		var k workKey
		var c teachingCover
		if err = rows.Scan(&k.dept, &k.series, &k.week, &c.id, &c.original, &c.teacher, &c.course); err != nil {
			return nil, err
		}
		covers[k] = c
	}
	return covers, rows.Err()
}

func teachingMeetings(d jointDepartment, cal *termCalendar, covers map[workKey]teachingCover) ([]teachingMeeting, int, error) {
	p, err := readPortalPlan(d)
	if err != nil {
		return nil, 0, err
	}
	var lessons []teachingMeeting
	for _, l := range p.Lessons {
		series := l.SeriesID
		if series == "" {
			series = l.ID
		}
		at := p.placements[l.ID]
		clock := p.Periods[at.Period-1]
		for _, week := range l.Weeks {
			m := teachingMeeting{
				DepartmentID: d.ID, Department: d.Name, SeriesID: series, LessonID: l.ID, Course: l.Course,
				Week: week, Day: at.Day, Period: at.Period, Room: at.Room, Start: clock.Start, End: clock.End,
				Date: cal.teachingDate(week, at.Day), Original: l.Teacher, Teacher: l.Teacher,
			}
			if c := covers[m.key()]; c.matches(m) {
				m.CoverID, m.Original = c.id, c.original
			}
			lessons = append(lessons, m)
		}
	}
	return lessons, p.Weeks, nil
}

// Called while the caller holds the school lock. Only an explicit substitute
// creates a payable assignment. An ordinary import or a historical timetable
// containing two teachers is insufficient evidence to create one.
func recordSubstitutions(ctx context.Context, tx pgx.Tx, school int64, before, after jointView, proposed *temporaryRequest, author string) error {
	covers, err := activeCovers(ctx, tx, school)
	if err != nil {
		return err
	}
	relevant := map[int64]bool{}
	for k := range covers {
		relevant[k.dept] = true
	}
	var edits []temporaryAdjustment
	if proposed != nil {
		for _, a := range proposed.Adjustments {
			if a.Mode == "substitute" {
				relevant[a.DepartmentID] = true
				edits = append(edits, a)
			}
		}
	}
	if len(relevant) == 0 {
		return nil
	}
	// Only departments present in 'after' are touched by this publication.
	updated := map[int64]bool{}
	next := map[workKey]teachingMeeting{}
	for _, d := range after.Departments {
		if !relevant[d.ID] {
			continue
		}
		updated[d.ID] = true
		lessons, _, err := teachingMeetings(d, nil, nil)
		if err != nil {
			return err
		}
		for _, m := range lessons {
			next[m.key()] = m
		}
	}
	var closed []int64
	for k, c := range covers {
		if updated[k.dept] && !c.matches(next[k]) {
			closed = append(closed, c.id)
		}
	}
	if len(closed) > 0 {
		_, err = tx.Exec(ctx, `UPDATE teaching_covers SET closed_at=now(),closed_by=$1 WHERE id=ANY($2::bigint[]) AND closed_at IS NULL`, author, closed)
		if err != nil {
			return err
		}
	}
	if len(edits) == 0 {
		return nil
	}

	// Resolve selected IDs on the old plan before matching their split children.
	byLesson := map[workKey]teachingMeeting{}
	for _, d := range before.Departments {
		if !relevant[d.ID] {
			continue
		}
		lessons, _, err := teachingMeetings(d, nil, covers)
		if err != nil {
			return err
		}
		for _, m := range lessons {
			byLesson[workKey{d.ID, m.LessonID, m.Week}] = m
		}
	}
	var inserted [][]any
	for _, a := range edits {
		for _, w := range a.Weeks {
			previous, ok := byLesson[workKey{a.DepartmentID, a.LessonID, w}]
			m := next[previous.key()]
			if !ok || m.Teacher != a.Substitute || m.Course != previous.Course {
				return errCampusChanged
			}
			if m.Teacher == previous.Original {
				continue
			} // Back to the original instructor.
			inserted = append(inserted, []any{school, m.DepartmentID, m.SeriesID, m.Week, m.Course, previous.Original, m.Teacher, author})
		}
	}
	if len(inserted) == 0 {
		return nil
	}
	_, err = tx.CopyFrom(ctx, pgx.Identifier{"teaching_covers"},
		[]string{"school_id", "department_id", "series_id", "week", "course", "original", "teacher", "assigned_by"}, pgx.CopyFromRows(inserted))
	return err
}

type settlement struct {
	ID             int64           `json:"id"`
	Meeting        teachingMeeting `json:"meeting"`
	Term           string          `json:"term"`
	MinutesPerHour int             `json:"minutes_per_hour"`
	RateCents      int64           `json:"rate_cents"`
	AmountCents    int64           `json:"amount_cents"`
	SettledAt      time.Time       `json:"settled_at"`
	SettledBy      string          `json:"settled_by,omitempty"`
	ReversedAt     *time.Time      `json:"reversed_at,omitempty"`
	ReversedBy     string          `json:"reversed_by,omitempty"`
	Reason         string          `json:"reason,omitempty"`
	Mismatch       bool            `json:"mismatch"`
}

type workloadReport struct {
	Term        string            `json:"term"`
	Revision    string            `json:"revision"`
	Weeks       int               `json:"weeks"`
	Lessons     []teachingMeeting `json:"lessons"`
	Settlements []settlement      `json:"settlements"`
}

func (s *server) workloadRoutes(api *gin.RouterGroup) {
	api.GET("/me/workload", teacherOnly, s.personalWorkload)
	group := api.Group("/schools/:school/workload", s.authorizeSchool)
	group.GET("", s.schoolWorkload)
	group.POST("/settle", canEdit, s.settleWorkload)
	group.POST("/reverse", canEdit, s.reverseWorkload)
}

func (s *server) personalWorkload(c *gin.Context) {
	u := viewer(c)
	if u.SchoolID == nil || u.Binding == "" {
		fail(c, 403, "请使用已绑定的教师账号")
		return
	}
	s.handleWorkload(c, *u.SchoolID, nil)
}

func (s *server) schoolWorkload(c *gin.Context) {
	u := viewer(c)
	switch u.Role {
	case "admin", "editor":
	case "department":
		if u.DepartmentID == nil {
			fail(c, 403, "请先绑定学院")
			return
		}
	default:
		fail(c, 403, "当前账号无权查看教师工作量")
		return
	}
	s.handleWorkload(c, c.GetInt64("school"), nil)
}

// The portal and department reports are filtered before serialization.
// Instructors can see their own payments, never their substitute's rate.
func buildWorkload(ctx context.Context, tx pgx.Tx, school int64, view jointView, u user) (workloadReport, error) {
	report := workloadReport{Lessons: []teachingMeeting{}, Settlements: []settlement{}}
	cal, err := loadCalendar(ctx, tx, school)
	if err != nil {
		return report, err
	}
	if cal != nil {
		report.Term = cal.Name
	}
	covers, err := activeCovers(ctx, tx, school)
	if err != nil {
		return report, err
	}
	current := make(map[int64]teachingMeeting)
	for _, d := range view.Departments {
		if d.Version == nil || u.DepartmentID != nil && *u.DepartmentID != d.ID {
			continue
		}
		lessons, weeks, err := teachingMeetings(d, cal, covers)
		if err != nil {
			return report, err
		}
		for _, m := range lessons {
			if u.Role == "teacher" && m.Original != u.Binding && m.Teacher != u.Binding {
				continue
			}
			report.Weeks = max(report.Weeks, weeks)
			report.Lessons = append(report.Lessons, m)
			if m.CoverID != 0 {
				current[m.CoverID] = m
			}
		}
	}
	rows, err := tx.Query(ctx, `SELECT id,meeting,term,minutes_per_hour,rate_cents,amount_cents,
		settled_at,settled_by,reversed_at,coalesce(reversed_by,''),reason FROM cover_settlements
		WHERE school_id=$1 AND ($2::bigint IS NULL OR department_id=$2)
		AND ($3::text='' OR meeting->>'teacher'=$3) ORDER BY id DESC`, school, u.DepartmentID, u.Binding)
	if err != nil {
		return report, err
	}
	defer rows.Close()
	for rows.Next() {
		var r settlement
		if err = rows.Scan(&r.ID, &r.Meeting, &r.Term, &r.MinutesPerHour, &r.RateCents, &r.AmountCents,
			&r.SettledAt, &r.SettledBy, &r.ReversedAt, &r.ReversedBy, &r.Reason); err != nil {
			return report, err
		}
		if u.Role == "teacher" {
			r.SettledBy, r.ReversedBy, r.Reason = "", "", ""
		}
		r.Mismatch = r.ReversedAt == nil && r.Meeting != current[r.Meeting.CoverID]
		report.Weeks = max(report.Weeks, r.Meeting.Week)
		report.Settlements = append(report.Settlements, r)
	}
	if err = rows.Err(); err != nil {
		return report, err
	}
	if u.Role == "admin" || u.Role == "editor" {
		// Reject confirmations made against any older plan, calendar or ledger.
		hash := sha256.New()
		var calendarVersion int64
		if cal != nil {
			calendarVersion = int64(cal.Version)
		}
		if err = json.NewEncoder(hash).Encode([]any{school, view.versions(), calendarVersion, report.Settlements}); err != nil {
			return report, err
		}
		report.Revision = hex.EncodeToString(hash.Sum(nil))
	}
	return report, nil
}

var errWorkloadChanged = errors.New("课表、校历或结算记录已变化，请刷新后重新核对")

type workloadAction func(context.Context, pgx.Tx, workloadReport) error

func (s *server) handleWorkload(c *gin.Context, school int64, action workloadAction) {
	ctx := c.Request.Context()
	u := viewer(c)
	view, err := s.campusSnapshot(ctx, school)
	if err != nil {
		problem(c, err)
		return
	}
	var report workloadReport
	options := pgx.TxOptions{}
	if action == nil {
		options = pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	}
	err = pgx.BeginTxFunc(ctx, s.db, options, func(tx pgx.Tx) error {
		if action != nil {
			if _, err := lockSchool(ctx, tx, school, u.Username); err != nil {
				return err
			}
		}
		if err := checkCampus(ctx, tx, school, view.versions()); err != nil {
			return err
		}
		var err error
		report, err = buildWorkload(ctx, tx, school, view, u)
		if err != nil {
			return err
		}
		if action != nil {
			return action(ctx, tx, report)
		}
		return nil
	})
	if errors.Is(err, errWorkloadChanged) {
		fail(c, 409, err.Error())
		return
	}
	if err != nil {
		problem(c, err)
		return
	}
	if action != nil {
		c.JSON(200, gin.H{})
		return
	}
	c.JSON(200, report)
}

// Round once per meeting, in integer cents. Do not round fractional credit
// hours before applying the rate.
func coverAmount(m teachingMeeting, minutes int, cents int64) int64 {
	return (int64(m.End-m.Start)*cents + int64(minutes)/2) / int64(minutes)
}

func (s *server) settleWorkload(c *gin.Context) {
	var input struct {
		Revision string  `json:"revision"`
		CoverIDs []int64 `json:"cover_ids"`
		Minutes  int     `json:"minutes_per_hour"`
		Rate     *int64  `json:"rate_cents"`
	}
	if !read(c, &input) {
		return
	}
	if input.Minutes < 1 || input.Minutes > 180 || input.Rate == nil || *input.Rate < 0 || *input.Rate > 10000000 || len(input.CoverIDs) == 0 || len(input.CoverIDs) > 1000 {
		fail(c, 422, "请选择 1 到 1,000 次代课，每课时 1 到 180 分钟，单价 0 到 100,000 元")
		return
	}
	school := c.GetInt64("school")
	author := viewer(c).Username
	s.handleWorkload(c, school, func(ctx context.Context, tx pgx.Tx, r workloadReport) error {
		if r.Revision != input.Revision {
			return errWorkloadChanged
		}
		available := map[int64]teachingMeeting{}
		occupied := map[workKey]bool{}
		for _, entry := range r.Settlements {
			if entry.ReversedAt == nil {
				occupied[entry.Meeting.key()] = true
			}
		}
		for _, m := range r.Lessons {
			if m.CoverID > 0 && !occupied[m.key()] {
				available[m.CoverID] = m
			}
		}
		rows := make([][]any, 0, len(input.CoverIDs))
		for _, id := range input.CoverIDs {
			m, ok := available[id]
			if !ok {
				return errWorkloadChanged
			}
			delete(available, id)
			rows = append(rows, []any{school, id, m.DepartmentID, m.SeriesID, m.Week, r.Term, m, input.Minutes, *input.Rate,
				coverAmount(m, input.Minutes, *input.Rate), author})
		}
		_, err := tx.CopyFrom(ctx, pgx.Identifier{"cover_settlements"},
			[]string{"school_id", "cover_id", "department_id", "series_id", "week", "term", "meeting",
				"minutes_per_hour", "rate_cents", "amount_cents", "settled_by"}, pgx.CopyFromRows(rows))
		return err
	})
}

func (s *server) reverseWorkload(c *gin.Context) {
	var input struct {
		Revision string `json:"revision"`
		ID       int64  `json:"settlement_id"`
		Reason   string `json:"reason"`
	}
	if !read(c, &input) {
		return
	}
	input.Reason = strings.TrimSpace(input.Reason)
	if input.ID < 1 || input.Reason == "" || utf8.RuneCountInString(input.Reason) > 300 || strings.ContainsRune(input.Reason, 0) {
		fail(c, 422, "请指定结算记录并填写 1 至 300 字的冲销原因")
		return
	}
	school := c.GetInt64("school")
	author := viewer(c).Username
	s.handleWorkload(c, school, func(ctx context.Context, tx pgx.Tx, r workloadReport) error {
		if r.Revision != input.Revision {
			return errWorkloadChanged
		}
		tag, err := tx.Exec(ctx, `UPDATE cover_settlements SET reversed_at=now(),reversed_by=$1,reason=$2
			WHERE id=$3 AND school_id=$4 AND reversed_at IS NULL`, author, input.Reason, input.ID, school)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return errWorkloadChanged
		}
		return nil
	})
}
