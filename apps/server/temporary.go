package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

type temporaryRequest struct {
	Leave       *temporaryLeave       `json:"leave,omitempty"`
	Adjustments []temporaryAdjustment `json:"adjustments,omitempty"`
}

type temporaryLeave struct {
	Teacher string   `json:"teacher"`
	Weeks   []int    `json:"weeks"`
	Slots   []string `json:"slots"`
	Cancel  bool     `json:"cancel,omitempty"`
}

type temporaryPlacement struct {
	Day    int    `json:"day"`
	Period int    `json:"period"`
	Room   string `json:"room"`
}

func (p temporaryPlacement) slot() string { return fmt.Sprintf("%d-%d", p.Day, p.Period) }

type temporaryAdjustment struct {
	DepartmentID int64               `json:"department_id"`
	LessonID     string              `json:"lesson_id"`
	Weeks        []int               `json:"weeks"`
	Mode         string              `json:"mode"`
	Placement    *temporaryPlacement `json:"placement,omitempty"`
	Substitute   string              `json:"substitute,omitempty"`
}

// Only patch the fields involved in an edit. Unknown school properties,
// original allowed slots and pre-existing locks survive round trips.
func temporaryPatch(raw json.RawMessage, fields map[string]any) (json.RawMessage, error) {
	var object map[string]json.RawMessage
	if err := json.Unmarshal(raw, &object); err != nil || object == nil {
		return nil, errors.New("无法读取已保存的课表数据")
	}
	for field, value := range fields {
		if value == nil {
			delete(object, field)
			continue
		}
		encoded, err := json.Marshal(value)
		if err != nil {
			return nil, err
		}
		object[field] = encoded
	}
	return json.Marshal(object)
}

type savedLeave struct {
	Weeks []int    `json:"weeks"`
	Slots []string `json:"slots"`
}

type temporaryLesson struct {
	ID       string              `json:"id"`
	SeriesID string              `json:"series_id"`
	Teacher  string              `json:"teacher"`
	Weeks    []int               `json:"weeks"`
	Allowed  []string            `json:"allowed"`
	Lock     *temporaryPlacement `json:"lock"`
}

type temporarySchool struct {
	Weeks    int               `json:"weeks"`
	Periods  []json.RawMessage `json:"periods"`
	Teachers []json.RawMessage `json:"teachers"`
	Rooms    []struct {
		Name string `json:"name"`
	} `json:"rooms"`
	Lessons  []json.RawMessage   `json:"lessons"`
	Students []registeredStudent `json:"students"`

	slots        []string
	staff        map[string]bool
	order        []string
	lessons      map[string]temporaryLesson
	placements   map[string]temporaryPlacement
	changes      weeklyEdits
	staffChanged bool
}

func readTemporary(d jointDepartment) (*temporarySchool, error) {
	s := &temporarySchool{staff: make(map[string]bool), lessons: make(map[string]temporaryLesson), changes: make(weeklyEdits)}
	if err := json.Unmarshal(d.School, s); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(d.Assignments, &s.placements); err != nil {
		return nil, err
	}
	if s.Weeks < 1 || s.Weeks > 32 || len(s.Periods) < 1 || len(s.Periods) > 10 {
		return nil, errors.New("校历周次或大节数无效")
	}
	for day := 1; day <= 5; day++ {
		for i := range s.Periods {
			s.slots = append(s.slots, fmt.Sprintf("%d-%d", day, i+1))
		}
	}
	for _, raw := range s.Lessons {
		var l temporaryLesson
		if err := json.Unmarshal(raw, &l); err != nil {
			return nil, err
		}
		p, ok := s.placements[l.ID]
		if !ok || len(l.Weeks) == 0 || (l.Lock != nil && p != *l.Lock) {
			return nil, fmt.Errorf("任务「%s」缺少安排或与锁定条件不符", l.ID)
		}
		s.lessons[l.ID] = l
		s.order = append(s.order, l.ID)
	}
	return s, nil
}

func checkTemporaryWeeks(weeks []int, total int) error {
	if len(weeks) == 0 {
		return errors.New("请选择教学周")
	}
	var seen [33]bool
	for _, w := range weeks {
		if w < 1 || w > total || seen[w] {
			return fmt.Errorf("第 %d 周越界或重复", w)
		}
		seen[w] = true
	}
	return nil
}

// There are at most 5 days x 10 periods. A per-week mask makes cancelling
// a single slot of a full week precise without losing any other absence.
func (s *temporarySchool) leaveMask(weeks []int, slots []string) (uint64, error) {
	if err := checkTemporaryWeeks(weeks, s.Weeks); err != nil {
		return 0, err
	}
	if len(slots) == 0 {
		return 1<<len(s.slots) - 1, nil
	}
	var mask uint64
	for _, slot := range slots {
		i := slices.Index(s.slots, slot)
		if i < 0 || mask&(1<<i) != 0 {
			return 0, fmt.Errorf("请假时段「%s」无效或重复", slot)
		}
		mask |= 1 << i
	}
	return mask, nil
}

func (s *temporarySchool) updateLeave(entries []savedLeave, change *temporaryLeave) ([]savedLeave, bool, error) {
	var weeks [33]uint64
	for _, entry := range entries {
		mask, err := s.leaveMask(entry.Weeks, entry.Slots)
		if err != nil {
			return nil, false, err
		}
		for _, w := range entry.Weeks {
			weeks[w] |= mask
		}
	}
	mask, err := s.leaveMask(change.Weeks, change.Slots)
	if err != nil {
		return nil, false, err
	}
	before := weeks
	for _, w := range change.Weeks {
		if change.Cancel {
			weeks[w] &^= mask
		} else {
			weeks[w] |= mask
		}
	}
	if before == weeks {
		return entries, false, nil
	}
	var result []savedLeave
	groups := make(map[uint64]int)
	for w, bits := range weeks {
		if bits == 0 {
			continue
		}
		at, ok := groups[bits]
		if !ok {
			slots := []string{}
			if bits != 1<<len(s.slots)-1 {
				for i, slot := range s.slots {
					if bits&(1<<i) != 0 {
						slots = append(slots, slot)
					}
				}
			}
			at = len(result)
			groups[bits] = at
			result = append(result, savedLeave{Slots: slots})
		}
		result[at].Weeks = append(result[at].Weeks, w)
	}
	return result, true, nil
}

func (s *temporarySchool) prepareStaff(change *temporaryLeave) (bool, error) {
	changed := false
	for i, raw := range s.Teachers {
		var t struct {
			Name  string       `json:"name"`
			Leave []savedLeave `json:"leave"`
		}
		if err := json.Unmarshal(raw, &t); err != nil {
			return false, err
		}
		s.staff[t.Name] = true
		if change == nil || t.Name != change.Teacher {
			continue
		}
		entries, edited, err := s.updateLeave(t.Leave, change)
		if err != nil {
			return false, err
		}
		if !edited {
			continue
		}
		fields := map[string]any{"leave": entries}
		if len(entries) == 0 {
			fields["leave"] = nil
		}
		s.Teachers[i], err = temporaryPatch(raw, fields)
		if err != nil {
			return false, err
		}
		changed = true
	}
	return changed, nil
}

func (s *temporarySchool) checkAdjustment(a temporaryAdjustment) error {
	l, exists := s.lessons[a.LessonID]
	if !exists {
		return fmt.Errorf("未找到本院任务「%s」", a.LessonID)
	}
	if err := checkTemporaryWeeks(a.Weeks, s.Weeks); err != nil {
		return err
	}
	for _, w := range a.Weeks {
		if !slices.Contains(l.Weeks, w) {
			return fmt.Errorf("任务「%s」第 %d 周不上课", a.LessonID, w)
		}
	}
	if l.Lock != nil && a.Mode != "substitute" {
		return errors.New("锁定课程仅允许在原地安排代课")
	}
	switch a.Mode {
	case "auto":
		if a.Placement != nil || a.Substitute != "" {
			return errors.New("自动调课不能指定安排或代课教师")
		}
	case "move":
		p := a.Placement
		if p == nil || a.Substitute != "" || !slices.Contains(s.slots, p.slot()) {
			return errors.New("请指定有效的调课时段和教室，不能同时指定代课教师")
		}
		if len(l.Allowed) > 0 && !slices.Contains(l.Allowed, p.slot()) {
			return errors.New("新时段不在该任务的允许时段内")
		}
		if *p == s.placements[l.ID] {
			return errors.New("调课后与原安排完全相同")
		}
		for _, room := range s.Rooms {
			if room.Name == p.Room {
				return nil
			}
		}
		return fmt.Errorf("教室「%s」未在本院登记", p.Room)
	case "substitute":
		if a.Placement != nil || !s.staff[a.Substitute] || a.Substitute == l.Teacher {
			return errors.New("请在原时段、原教室选择本院登记的其他教师代课")
		}
	default:
		return errors.New("调整方式须为 auto、move 或 substitute")
	}
	return nil
}

// A constrained search input and a persistent school share the exact task
// IDs and weeks. Only the former contains the temporary locks/exclusions.
type temporaryGuard struct {
	school     json.RawMessage
	placements map[string]temporaryPlacement
	auto       map[string]bool
}

func (g temporaryGuard) verify(raw json.RawMessage) error {
	var solved map[string]temporaryPlacement
	if err := json.Unmarshal(raw, &solved); err != nil || len(solved) != len(g.placements) {
		return errors.New("临时调课结果不完整")
	}
	for id, want := range g.placements {
		got, ok := solved[id]
		if !ok || (g.auto[id] && got.slot() == want.slot()) || (!g.auto[id] && got != want) {
			return fmt.Errorf("任务「%s」未遵守局部调课范围或指定安排", id)
		}
	}
	return nil
}

type weeklyEdits map[string]map[int]temporaryAdjustment

// Keep all original IDs reserved, even those of lessons that come later in
// the input. Replay must allocate the same child IDs as the original preview.
func (s *temporarySchool) childID(root string, week int) string {
	base := fmt.Sprintf("%s@W%d", root, week)
	id := base
	for n := 2; ; n++ {
		if _, taken := s.placements[id]; !taken {
			return id
		}
		id = fmt.Sprintf("%s-%d", base, n)
	}
}

func (s *temporarySchool) otherSlots(l temporaryLesson, original temporaryPlacement) []string {
	candidates := l.Allowed
	if len(candidates) == 0 {
		candidates = s.slots
	}
	old := original.slot()
	return slices.DeleteFunc(slices.Clone(candidates), func(slot string) bool { return slot == old })
}

func (s *temporarySchool) expand(d *jointDepartment, leave *temporaryLeave) (temporaryGuard, error) {
	guard := temporaryGuard{placements: s.placements, auto: make(map[string]bool)}
	var persistent, search []json.RawMessage
	copies := make(map[string][]string)
	for index, raw := range s.Lessons {
		l := s.lessons[s.order[index]]
		original := s.placements[l.ID]
		changes := s.changes[l.ID]
		var remaining, selected []int
		for _, w := range l.Weeks {
			_, specified := changes[w]
			absent := leave != nil && !leave.Cancel && leave.Teacher == l.Teacher && slices.Contains(leave.Weeks, w) &&
				(len(leave.Slots) == 0 || slices.Contains(leave.Slots, original.slot()))
			if specified || absent {
				selected = append(selected, w)
			} else {
				remaining = append(remaining, w)
			}
		}
		if len(remaining) > 0 {
			kept := raw
			var err error
			if len(selected) > 0 {
				kept, err = temporaryPatch(raw, map[string]any{"weeks": remaining})
				if err != nil {
					return guard, err
				}
			}
			frozen, err := temporaryPatch(kept, map[string]any{"lock": original})
			if err != nil {
				return guard, err
			}
			persistent = append(persistent, kept)
			search = append(search, frozen)
		}
		slices.Sort(selected)
		root := l.SeriesID
		if root == "" {
			root = l.ID
		}
		for i, w := range selected {
			change, explicit := changes[w]
			if !explicit {
				change.Mode = "auto"
			}
			if change.Mode != "substitute" && l.Lock != nil {
				return guard, fmt.Errorf("任务「%s」第 %d 周已锁定，请指定代课教师", l.ID, w)
			}
			id := l.ID
			fields := map[string]any{"weeks": []int{w}}
			if len(remaining) > 0 || i > 0 {
				id = s.childID(root, w)
				fields["id"], fields["series_id"] = id, root
				copies[l.ID] = append(copies[l.ID], id)
			}
			constraint := make(map[string]any)
			target := original
			switch change.Mode {
			case "substitute":
				fields["teacher"] = change.Substitute
				constraint["lock"] = original
			case "move":
				target = *change.Placement
				constraint["lock"] = target
			case "auto":
				other := s.otherSlots(l, original)
				if len(other) == 0 {
					return guard, fmt.Errorf("任务「%s」第 %d 周没有其他允许时段，请选择代课", l.ID, w)
				}
				constraint["allowed"] = other
				guard.auto[id] = true
			}
			s.placements[id] = target
			part, err := temporaryPatch(raw, fields)
			if err != nil {
				return guard, err
			}
			candidate, err := temporaryPatch(part, constraint)
			if err != nil {
				return guard, err
			}
			persistent = append(persistent, part)
			search = append(search, candidate)
		}
		if len(persistent) > 200 {
			return guard, errors.New("按周拆分后超过本院 200 个教学任务上限")
		}
	}

	fields := map[string]any{"lessons": persistent}
	if s.staffChanged {
		fields["teachers"] = s.Teachers
	}
	if len(copies) > 0 && len(s.Students) > 0 {
		// Class members follow the cloned group list automatically. Other
		// students need explicit references to every split meeting.
		for i, student := range s.Students {
			// A missing lessons field means an empty list for a class member.
			// Rust accepts [] but rejects JSON null.
			if student.Lessons == nil {
				s.Students[i].Lessons = []string{}
			}
			for _, id := range student.Lessons {
				s.Students[i].Lessons = append(s.Students[i].Lessons, copies[id]...)
			}
		}
		fields["students"] = s.Students
	}
	var err error
	guard.school, err = temporaryPatch(d.School, fields)
	if err != nil {
		return guard, err
	}
	fields["lessons"] = search
	d.School, err = temporaryPatch(d.School, fields)
	if err != nil {
		return guard, err
	}
	d.Assignments, err = json.Marshal(s.placements)
	return guard, err
}

// Prepare an isolated snapshot. Call finish after solving (or attaching the
// approved placements on replay) and before exact campus review or storage.
func (v *jointView) prepareTemporary(req temporaryRequest) (func() error, error) {
	if req.Leave == nil && len(req.Adjustments) == 0 {
		return nil, errors.New("请先登记请假、销假或临时调课")
	}
	if len(req.Adjustments) > 1000 {
		return nil, errors.New("一次最多调整 1,000 条任务")
	}
	if req.Leave != nil && strings.TrimSpace(req.Leave.Teacher) == "" {
		return nil, errors.New("请填写请假教师姓名")
	}
	plan := slices.Clone(v.Departments)
	schools := make(map[int64]*temporarySchool)
	found, changed := false, false
	for _, d := range plan {
		if d.Version == nil {
			continue
		}
		s, err := readTemporary(d)
		if err != nil {
			return nil, fmt.Errorf("「%s」读取课表失败。%w", d.Name, err)
		}
		s.staffChanged, err = s.prepareStaff(req.Leave)
		if err != nil {
			return nil, fmt.Errorf("「%s」%w", d.Name, err)
		}
		if req.Leave != nil && s.staff[req.Leave.Teacher] {
			found = true
		}
		changed = changed || s.staffChanged
		schools[d.ID] = s
	}
	if len(schools) == 0 {
		return nil, errors.New("请先保存学院课表")
	}
	if req.Leave != nil {
		if !found {
			return nil, errors.New("请假教师未在参与排课的学院登记")
		}
		if !changed {
			if req.Leave.Cancel {
				return nil, errors.New("选定周次和时段内没有可取消的请假记录")
			}
			return nil, errors.New("选定周次和时段已全部请假，无需重复登记")
		}
	}
	for i, a := range req.Adjustments {
		s := schools[a.DepartmentID]
		if s == nil {
			return nil, fmt.Errorf("调课第 %d 条的学院不在本校或尚未保存课表", i+1)
		}
		if err := s.checkAdjustment(a); err != nil {
			return nil, fmt.Errorf("调课第 %d 条。%w", i+1, err)
		}
		edits := s.changes
		if edits[a.LessonID] == nil {
			edits[a.LessonID] = make(map[int]temporaryAdjustment)
		}
		for _, w := range a.Weeks {
			if _, ok := edits[a.LessonID][w]; ok {
				return nil, fmt.Errorf("调课第 %d 条的任务「%s」第 %d 周重复调整", i+1, a.LessonID, w)
			}
			edits[a.LessonID][w] = a
		}
	}

	total := 0
	guards := make([]temporaryGuard, len(plan))
	for i, d := range plan {
		if d.Version == nil {
			continue
		}
		guard, err := schools[d.ID].expand(&plan[i], req.Leave)
		if err != nil {
			return nil, fmt.Errorf("「%s」%w", d.Name, err)
		}
		guards[i] = guard
		total += len(guard.placements)
	}
	if total > 1000 {
		return nil, errors.New("按周拆分后超过全校 1,000 个教学任务上限")
	}
	v.Departments = plan
	return func() error {
		for i, d := range v.Departments {
			if d.Version == nil {
				continue
			}
			if err := guards[i].verify(d.Assignments); err != nil {
				return fmt.Errorf("「%s」%w", d.Name, err)
			}
		}
		for i, guard := range guards {
			if guard.school != nil {
				v.Departments[i].School = guard.school
			}
		}
		return nil
	}, nil
}
