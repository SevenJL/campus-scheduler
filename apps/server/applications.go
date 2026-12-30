package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

var (
	errRequestChanged   = errors.New("申请已处理、已撤回或原课表已变化，请刷新后核对申请")
	errDuplicateRequest = errors.New("已有待审批的申请涉及相同周次和课程或请假时段，请先处理或撤回原申请")
)

const requestColumns = `id,school_id,teacher,author,status,temporary,note,summary,
    created_at,reviewed_at,reviewer,decision_note,` + stageList

type scheduleRequest struct {
	ID           int64            `json:"id"`
	SchoolID     int64            `json:"school_id"`
	Teacher      string           `json:"teacher"`
	Author       string           `json:"author"`
	Status       string           `json:"status"`
	Temporary    temporaryRequest `json:"temporary"`
	Note         string           `json:"note"`
	Summary      string           `json:"summary"`
	CreatedAt    time.Time        `json:"created_at"`
	ReviewedAt   *time.Time       `json:"reviewed_at"`
	Reviewer     *string          `json:"reviewer"`
	DecisionNote string           `json:"decision_note"`
	Stages       []reviewStage    `json:"stages"`
}

// Capture only the original meetings affected by this request. Department
// version IDs would invalidate a request even after unrelated edits.
type requestTarget struct {
	Department int64
	Lesson     string
	Week       int
}

type requestMeeting struct {
	requestTarget
	Teacher   string
	Course    string
	Placement temporaryPlacement
	Locked    bool
}

func requestWeeks(weeks []int) string {
	sorted := slices.Clone(weeks)
	slices.Sort(sorted)
	labels := make([]string, len(sorted))
	for i, w := range sorted {
		labels[i] = fmt.Sprint(w)
	}
	return "第 " + strings.Join(labels, "、") + " 周"
}

func requestTime(p temporaryPlacement) string {
	if p.Day < 1 || p.Day > 5 {
		return p.slot()
	}
	return strings.TrimSpace(fmt.Sprintf("周%s第%d大节 %s", []string{"", "一", "二", "三", "四", "五"}[p.Day], p.Period, noticeLabel(p.Room)))
}

func leaveSummary(leave *temporaryLeave, count int) string {
	action, slots := "请假", "整周"
	if leave.Cancel {
		action = "销假"
	}
	if len(leave.Slots) > 0 {
		labels := make([]string, len(leave.Slots))
		for i, slot := range leave.Slots {
			var p temporaryPlacement
			fmt.Sscanf(slot, "%d-%d", &p.Day, &p.Period)
			labels[i] = requestTime(p)
		}
		slots = strings.Join(labels, "、")
	}
	return fmt.Sprintf("%s · %s · %s · 涉及 %d 次课", action, requestWeeks(leave.Weeks), slots, count)
}

func inspectRequest(view jointView, teacher string, req temporaryRequest) ([]requestMeeting, string, error) {
	leave := req.Leave
	var adjustment temporaryAdjustment
	if leave != nil {
		if leave.Teacher != teacher || len(req.Adjustments) != 0 || leave.Slots == nil {
			return nil, "", errors.New("只能为本人请假或销假，请明确选择时段，整周请使用空数组，代课由教务安排")
		}
	} else {
		if len(req.Adjustments) != 1 {
			return nil, "", errors.New("每次请提交一项请假、销假或调课申请")
		}
		adjustment = req.Adjustments[0]
		if (adjustment.Mode != "auto" && adjustment.Mode != "move") || adjustment.Substitute != "" {
			return nil, "", errors.New("教师只能申请自动调课或指定新安排，代课由教务安排")
		}
	}
	meetings := []requestMeeting{}
	var summary string
	participants := 0
	found, changed := false, false
	for _, d := range view.Departments {
		if d.Version == nil {
			continue
		}
		participants++
		if leave == nil && d.ID != adjustment.DepartmentID {
			continue
		}
		plan, err := readTemporary(d)
		if err != nil {
			return nil, "", errors.New("课表数据不完整，请联系教务核对")
		}
		if leave != nil {
			edited, err := plan.prepareStaff(leave)
			if err != nil {
				return nil, "", err
			}
			if !plan.staff[teacher] {
				continue
			}
			found = true
			changed = changed || edited
		} else {
			lesson, ok := plan.lessons[adjustment.LessonID]
			if !ok || lesson.Teacher != teacher {
				continue
			}
			if err := plan.checkAdjustment(adjustment); err != nil {
				return nil, "", err
			}
			if adjustment.Mode == "auto" && len(plan.otherSlots(lesson, plan.placements[lesson.ID])) == 0 {
				return nil, "", errors.New("该任务没有其他允许时段，请联系教务安排代课")
			}
			found = true
		}
		for i, id := range plan.order {
			lesson, p := plan.lessons[id], plan.placements[id]
			if lesson.Teacher != teacher {
				continue
			}
			weeks := adjustment.Weeks
			if leave != nil {
				if len(leave.Slots) > 0 && !slices.Contains(leave.Slots, p.slot()) {
					continue
				}
				weeks = leave.Weeks
			} else if id != adjustment.LessonID {
				continue
			}
			var info struct {
				Course string `json:"course"`
			}
			if err := json.Unmarshal(plan.Lessons[i], &info); err != nil {
				return nil, "", errors.New("课程名称无效，请联系教务核对")
			}
			for _, w := range weeks {
				if slices.Contains(lesson.Weeks, w) {
					meetings = append(meetings, requestMeeting{requestTarget{d.ID, id, w}, teacher, info.Course, p, lesson.Lock != nil})
				}
			}
			if leave == nil {
				target := "自动调课"
				if adjustment.Placement != nil {
					target = requestTime(*adjustment.Placement)
				}
				summary = fmt.Sprintf("%s · %s %s（%s）· %s → %s", requestWeeks(weeks), noticeLabel(d.Name), noticeLabel(info.Course), noticeLabel(id), requestTime(p), target)
			}
		}
	}
	if participants == 0 {
		return nil, "", errors.New("本校尚未保存课表，请联系教务先发布课表")
	}
	if !found {
		return nil, "", errors.New("请核对本人在已保存课表中的教师姓名和授课任务")
	}
	if leave != nil {
		if !changed {
			if leave.Cancel {
				return nil, "", errors.New("所选时段内没有可取消的请假记录")
			}
			return nil, "", errors.New("所选时段已全部请假")
		}
		summary = leaveSummary(leave, len(meetings))
	}
	slices.SortFunc(meetings, func(a, b requestMeeting) int {
		return cmp.Or(cmp.Compare(a.Department, b.Department), cmp.Compare(a.Lesson, b.Lesson), cmp.Compare(a.Week, b.Week))
	})
	return meetings, summary, nil
}

func requestValuesEqual[T cmp.Ordered](a, b []T) bool {
	return len(a) == len(b) && slices.Equal(slices.Sorted(slices.Values(a)), slices.Sorted(slices.Values(b)))
}

// The repair engine handles timetable constraints after this authorization
// check. Leave automatically moves remaining clashes. A standalone move
// must explicitly account for every requested week with no extra meetings.
func matchRequest(req, proposed temporaryRequest, original []requestMeeting) error {
	if leave := req.Leave; leave != nil {
		p := proposed.Leave
		if p == nil || p.Teacher != leave.Teacher || p.Cancel != leave.Cancel || p.Slots == nil ||
			!requestValuesEqual(leave.Weeks, p.Weeks) || !requestValuesEqual(leave.Slots, p.Slots) {
			return errors.New("请假教师、类型、周次和时段必须与申请完全一致")
		}
		if leave.Cancel && len(proposed.Adjustments) != 0 {
			return errors.New("销假审批不能同时调整课程")
		}
	} else if proposed.Leave != nil {
		return errors.New("调课审批不能同时登记请假或销假")
	}
	remaining := make(map[requestTarget]requestMeeting, len(original))
	for _, m := range original {
		remaining[m.requestTarget] = m
	}
	for _, a := range proposed.Adjustments {
		if len(a.Weeks) == 0 {
			return errors.New("请选择本次申请涉及的教学周")
		}
		for _, w := range a.Weeks {
			key := requestTarget{a.DepartmentID, a.LessonID, w}
			m, ok := remaining[key]
			if !ok {
				return errors.New("不能调整申请范围外的任务或重复调整同一周次")
			}
			delete(remaining, key)
			if req.Leave != nil {
				continue
			}
			want := req.Adjustments[0]
			if a.Substitute != "" || (a.Mode != "auto" && a.Mode != "move") {
				return errors.New("本次调课申请不允许更换教师")
			}
			if want.Mode == "move" {
				if a.Mode != "move" || a.Placement == nil || *a.Placement != *want.Placement {
					return errors.New("指定调课须按申请的时段和教室执行")
				}
			} else if a.Mode == "move" && (a.Placement == nil || a.Placement.slot() == m.Placement.slot()) {
				return errors.New("自动调课申请须调整到其他时段")
			}
		}
	}
	if req.Leave == nil && len(remaining) > 0 {
		return errors.New("审批方案未覆盖全部申请周次")
	}
	return nil
}

// Freeze only the dates the instructor asked about. Changes to an unrelated
// holiday need not invalidate a department's review.
func requestDates(cal *termCalendar, req temporaryRequest, meetings []requestMeeting) ([]string, string) {
	dates := []string{}
	if cal == nil {
		return dates, ""
	}
	var selected [33][6]bool
	if leave := req.Leave; leave != nil {
		for _, w := range leave.Weeks {
			for d := 1; d <= 5; d++ {
				selected[w][d] = len(leave.Slots) == 0 || slices.ContainsFunc(leave.Slots, func(slot string) bool { return strings.HasPrefix(slot, fmt.Sprint(d, "-")) })
			}
		}
	} else {
		for _, m := range meetings {
			selected[m.Week][m.Placement.Day] = true
			if dest := req.Adjustments[0].Placement; dest != nil {
				selected[m.Week][dest.Day] = true
			}
		}
	}
	var shifted []string
	for week, days := range selected {
		for d, include := range days {
			if !include {
				continue
			}
			date := cal.teachingDate(week, d)
			dates = append(dates, date)
			when, err := time.Parse(time.DateOnly, date)
			if err == nil && (when.Weekday() == time.Saturday || when.Weekday() == time.Sunday) {
				shifted = append(shifted, fmt.Sprintf("第%d周周%s → %s（周%s）", week, []string{"", "一", "二", "三", "四", "五"}[d], date, []string{"日", "一", "二", "三", "四", "五", "六"}[when.Weekday()]))
			}
		}
	}
	if len(shifted) == 0 {
		return dates, ""
	}
	return dates, "\n校历补课 · " + strings.Join(shifted, "、")
}

func calendarVersion(c *termCalendar) int64 {
	if c == nil {
		return 0
	}
	return c.Version
}

func (s *server) validateRequest(ctx context.Context, school, id int64, view jointView, proposed temporaryRequest) error {
	var teacher string
	var req temporaryRequest
	var baseline []requestMeeting
	var savedDates []string
	var pending bool
	var departments []int64
	err := s.db.QueryRow(ctx, `SELECT teacher,temporary,baseline,teaching_dates,`+unfinishedStages+`,
        ARRAY(SELECT department_id FROM request_stages s WHERE s.request_id=$1 ORDER BY department_id)
        FROM schedule_requests WHERE id=$1 AND school_id=$2 AND status='pending'`,
		id, school).Scan(&teacher, &req, &baseline, &savedDates, &pending, &departments)
	if errors.Is(err, pgx.ErrNoRows) {
		return errRequestChanged
	}
	if err != nil {
		return errors.New("暂时无法读取申请，请稍后重试")
	}
	if pending {
		return errStagePending
	}
	current, _, err := inspectRequest(view, teacher, req)
	if err != nil || !slices.Equal(current, baseline) {
		return errRequestChanged
	}
	// A pre-v0.10 request has no route. For newer no-class leave requests,
	// a different list of appointments would also change the approvals due.
	if req.Leave != nil && len(current) == 0 && len(departments) > 0 {
		appointments, err := teachingDepartments(view, teacher)
		if err != nil || !slices.Equal(departments, appointments) {
			return errRequestChanged
		}
	}
	if savedDates != nil {
		dates, _ := requestDates(view.Calendar, req, current)
		if !slices.Equal(savedDates, dates) {
			return fmt.Errorf("%w。申请涉及的上课日期已改变，请教师重新提交", errRequestChanged)
		}
	}
	return matchRequest(req, proposed, baseline)
}

// Overlapping weeks for the same course or leave slot must not produce
// competing pending decisions, even if submitted from two clients.
func requestsOverlap(a, b temporaryRequest) bool {
	if a.Leave != nil && b.Leave != nil {
		if !slices.ContainsFunc(a.Leave.Weeks, func(w int) bool { return slices.Contains(b.Leave.Weeks, w) }) {
			return false
		}
		return len(a.Leave.Slots) == 0 || len(b.Leave.Slots) == 0 ||
			slices.ContainsFunc(a.Leave.Slots, func(slot string) bool { return slices.Contains(b.Leave.Slots, slot) })
	}
	if len(a.Adjustments) != 1 || len(b.Adjustments) != 1 {
		return false
	}
	x, y := a.Adjustments[0], b.Adjustments[0]
	return x.DepartmentID == y.DepartmentID && x.LessonID == y.LessonID &&
		slices.ContainsFunc(x.Weeks, func(w int) bool { return slices.Contains(y.Weeks, w) })
}

func requestTeacher(c *gin.Context) (user, bool) {
	u := viewer(c)
	if u.Role != "teacher" || u.SchoolID == nil || strings.TrimSpace(u.Binding) == "" {
		fail(c, 403, "仅已绑定身份的教师可管理本人的申请")
		return u, false
	}
	return u, true
}

func requestReviewer(c *gin.Context) bool {
	u := viewer(c)
	if u.Role == "admin" || (u.Role == "editor" && u.SchoolID != nil && *u.SchoolID == c.GetInt64("school")) {
		return true
	}
	fail(c, 403, "仅本校排课员和管理员可审批教师申请")
	return false
}

func invalidRequestNote(note string) bool {
	return utf8.RuneCountInString(note) > 300 || strings.ContainsRune(note, 0)
}

func (s *server) submitRequest(c *gin.Context) {
	u, ok := requestTeacher(c)
	if !ok {
		return
	}
	var input struct {
		CalendarVersion *int64           `json:"calendar_version"`
		Temporary       temporaryRequest `json:"temporary"`
		Note            string           `json:"note"`
	}
	if !read(c, &input) {
		return
	}
	input.Note = strings.TrimSpace(input.Note)
	if invalidRequestNote(input.Note) {
		fail(c, 422, "申请说明请控制在 300 字以内，不能包含空字符")
		return
	}
	ctx, school := c.Request.Context(), *u.SchoolID
	view, err := s.campusSnapshot(ctx, school)
	if err != nil {
		problem(c, err)
		return
	}
	baseline, summary, err := inspectRequest(view, u.Binding, input.Temporary)
	if err != nil {
		fail(c, 422, err.Error())
		return
	}
	targets, err := stageSummaries(view, u.Binding, input.Temporary, summary, baseline)
	if err != nil {
		problem(c, err)
		return
	}
	var created scheduleRequest
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// Match the publication lock order. After the school lock, the
		// snapshot and pending queue remain stable until the insert.
		account, err := tx.Exec(ctx, `SELECT 1 FROM accounts WHERE username=$1 AND role='teacher' AND enabled
            AND school_id=$2 AND binding=$3 FOR SHARE`, u.Username, school, u.Binding)
		if err != nil {
			return err
		}
		if account.RowsAffected() != 1 {
			return errReadOnly
		}
		if _, err := tx.Exec(ctx, "SELECT 1 FROM schools WHERE id=$1 FOR UPDATE", school); err != nil {
			return err
		}
		if err := checkCampus(ctx, tx, school, view.versions()); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT temporary FROM schedule_requests
            WHERE author=$1 AND school_id=$2 AND status='pending'`, u.Username, school)
		if err != nil {
			return err
		}
		pending, err := pgx.CollectRows(rows, pgx.RowTo[temporaryRequest])
		if err != nil {
			return err
		}
		for _, other := range pending {
			if requestsOverlap(input.Temporary, other) {
				return errDuplicateRequest
			}
		}
		cal, err := loadCalendar(ctx, tx, school)
		if err != nil {
			return err
		}
		if input.CalendarVersion != nil && *input.CalendarVersion != calendarVersion(cal) {
			return errCalendarChanged
		}
		dates, hint := requestDates(cal, input.Temporary, baseline)
		for id := range targets {
			targets[id] += hint
		}
		var id int64
		err = tx.QueryRow(ctx, `INSERT INTO schedule_requests(school_id,teacher,author,temporary,note,summary,baseline,teaching_dates)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, school, u.Binding, u.Username, input.Temporary, input.Note, summary+hint, baseline, dates).Scan(&id)
		if err != nil {
			return err
		}
		if err = createStages(ctx, tx, school, id, targets); err != nil {
			return err
		}
		rows, err = tx.Query(ctx, "SELECT "+requestColumns+" FROM schedule_requests WHERE id=$1", id)
		if err != nil {
			return err
		}
		created, err = pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[scheduleRequest])
		return err
	})
	if errors.Is(err, errDuplicateRequest) {
		fail(c, 409, err.Error())
		return
	}
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(201, created)
}

func (s *server) listRequests(c *gin.Context, school int64, owner *user) {
	query := `SELECT ` + requestColumns + ` FROM schedule_requests WHERE school_id=$1`
	args := []any{school}
	if owner != nil {
		query += " AND author=$2 AND teacher=$3"
		args = append(args, owner.Username, owner.Binding)
	}
	rows, err := s.db.Query(c.Request.Context(), query+` ORDER BY (status='pending') DESC,id DESC`, args...)
	if err != nil {
		problem(c, err)
		return
	}
	requests, err := pgx.CollectRows(rows, pgx.RowToStructByPos[scheduleRequest])
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, requests)
}

func (s *server) myRequests(c *gin.Context) {
	if u, ok := requestTeacher(c); ok {
		s.listRequests(c, *u.SchoolID, &u)
	}
}

func (s *server) schoolRequests(c *gin.Context) {
	if requestReviewer(c) {
		s.listRequests(c, c.GetInt64("school"), nil)
	}
}

// Poll the badge without sending personal notes or the full history.
func (s *server) pendingCount(c *gin.Context) {
	if !requestReviewer(c) {
		return
	}
	var count int64
	err := s.db.QueryRow(c.Request.Context(), `SELECT count(*) FROM schedule_requests
        WHERE school_id=$1 AND status='pending'`, c.GetInt64("school")).Scan(&count)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, count)
}

func (s *server) withdrawRequest(c *gin.Context) {
	u, ok := requestTeacher(c)
	if !ok {
		return
	}
	id, ok := idParam(c, "request")
	if !ok || !read(c, &struct{}{}) {
		return
	}
	ctx := c.Request.Context()
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE schedule_requests SET status='withdrawn',reviewed_at=clock_timestamp()
            WHERE id=$1 AND school_id=$2 AND author=$3 AND teacher=$4 AND status='pending'`,
			id, *u.SchoolID, u.Username, u.Binding)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return errRequestChanged
		}
		return cancelStages(ctx, tx, id)
	})
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, gin.H{})
}

func (s *server) rejectRequest(c *gin.Context) {
	if !requestReviewer(c) {
		return
	}
	id, ok := idParam(c, "request")
	var input struct {
		DecisionNote string `json:"decision_note"`
	}
	if !ok || !read(c, &input) {
		return
	}
	note := strings.TrimSpace(input.DecisionNote)
	if note == "" || invalidRequestNote(note) {
		fail(c, 422, "请填写 1 至 300 字的驳回理由")
		return
	}
	ctx, school, reviewer := c.Request.Context(), c.GetInt64("school"), viewer(c).Username
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := lockSchool(ctx, tx, school, reviewer); err != nil {
			return err
		}
		return decideRequest(ctx, tx, school, id, reviewer, note, "rejected")
	})
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, gin.H{})
}

// Called inside the same transaction that publishes all department plans.
func approveRequest(ctx context.Context, tx pgx.Tx, school, id int64, reviewer, note string) error {
	var pending bool
	err := tx.QueryRow(ctx, `SELECT `+unfinishedStages+` FROM schedule_requests
        WHERE school_id=$1 AND id=$2 AND status='pending' FOR UPDATE`, school, id).Scan(&pending)
	if errors.Is(err, pgx.ErrNoRows) {
		return errRequestChanged
	}
	if err != nil {
		return err
	}
	if pending {
		return errStagePending
	}
	return decideRequest(ctx, tx, school, id, reviewer, strings.TrimSpace(note), "approved")
}

func cancelStages(ctx context.Context, tx pgx.Tx, id int64) error {
	_, err := tx.Exec(ctx, `UPDATE request_stages SET status='cancelled',reviewed_at=clock_timestamp()
        WHERE request_id=$1 AND status='pending'`, id)
	return err
}

func decideRequest(ctx context.Context, tx pgx.Tx, school, id int64, reviewer, note, status string) error {
	var author, summary string
	err := tx.QueryRow(ctx, `UPDATE schedule_requests SET status=$3,reviewer=$4,decision_note=$5,reviewed_at=clock_timestamp()
        WHERE school_id=$1 AND id=$2 AND status='pending' RETURNING author,summary`, school, id, status, reviewer, note).Scan(&author, &summary)
	if errors.Is(err, pgx.ErrNoRows) {
		return errRequestChanged
	}
	if err != nil {
		return err
	}
	title := "排课申请已通过"
	if status == "rejected" {
		if err = cancelStages(ctx, tx, id); err != nil {
			return err
		}
		title = "排课申请已驳回"
	}
	body := fmt.Sprintf("申请 #%d · %s", id, summary)
	if note != "" {
		body += "\n教务意见：" + note
	}
	_, err = tx.Exec(ctx, `INSERT INTO notifications(username,title,body) VALUES($1,$2,$3)`, author, title, body)
	return err
}
