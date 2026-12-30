// Package workbook exchanges editable XLSX files with the scheduling engine.
// It checks the file and cell formats. Rust remains responsible for applying
// the scheduling constraints and checking cross-references.
package workbook

import (
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Missing rules mean "use built-ins", unlike an explicit empty list.
type school struct {
	Title     string         `json:"title"`
	Weeks     int            `json:"weeks"`
	Buffer    int            `json:"buffer"`
	Weights   weights        `json:"weights"`
	Periods   []period       `json:"periods"`
	Buildings []string       `json:"buildings"`
	Walk      [][]int        `json:"walk"`
	Rooms     []room         `json:"rooms"`
	Teachers  []teacher      `json:"teachers"`
	Groups    []group        `json:"groups"`
	Lessons   []lesson       `json:"lessons"`
	Students  []student      `json:"students,omitempty"`
	Rules     *[]rule        `json:"rules,omitempty"`
	Intensity map[string]int `json:"intensity"`
}

type weights struct {
	Teacher int `json:"teacher"`
	Travel  int `json:"travel"`
	Rhythm  int `json:"rhythm"`
}

type period struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

type room struct {
	Name     string   `json:"name"`
	Building string   `json:"building"`
	Capacity int64    `json:"capacity"`
	Kind     string   `json:"kind"`
	Blocked  []string `json:"blocked"`
}

type teacher struct {
	Name     string        `json:"name"`
	MaxDaily int64         `json:"max_daily"`
	Blocked  []string      `json:"blocked"`
	Prefer   []string      `json:"prefer"`
	Avoid    []string      `json:"avoid"`
	Leave    []leaveRecord `json:"leave,omitempty"`
}

type leaveRecord struct {
	Weeks []int    `json:"weeks"`
	Slots []string `json:"slots"`
}

type group struct {
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	MaxDaily int64  `json:"max_daily"`
}

type student struct {
	ID      string   `json:"id"`
	Group   string   `json:"group,omitempty"`
	Lessons []string `json:"lessons"`
}

type placement struct {
	Day    int    `json:"day"`
	Period int    `json:"period"`
	Room   string `json:"room"`
}

type lesson struct {
	ID       string     `json:"id"`
	Course   string     `json:"course"`
	Teacher  string     `json:"teacher"`
	Groups   []string   `json:"groups"`
	Kind     string     `json:"kind"`
	Weeks    []int      `json:"weeks"`
	Allowed  []string   `json:"allowed"`
	Lock     *placement `json:"lock"`
	SeriesID string     `json:"series_id,omitempty"`
}

type rule struct {
	ID      string   `json:"id"`
	Kind    string   `json:"kind"`
	Level   string   `json:"level"`
	Enabled bool     `json:"enabled"`
	Limit   int      `json:"limit"`
	Weight  int      `json:"weight"`
	Targets []string `json:"targets"`
	Courses []string `json:"courses"`
}

var kinds = map[string]string{
	"student_daily": "班级每日课量", "teacher_daily": "教师每日课量",
	"student_consecutive": "班级连续上课", "teacher_consecutive": "教师连续授课",
	"course_spacing": "同课程间隔", "daily_intensity": "班级每日总强度",
	"student_margin": "学生转场余量", "teacher_margin": "教师转场余量",
	"teacher_days": "教师每周授课天数", "student_idle": "班级每日空档",
}
var levels = map[string]string{"hard": "硬约束", "soft": "软约束"}
var switches = map[string]string{"true": "是", "false": "否"}
var policies = map[string]string{"default": "使用默认规则", "none": "停用附加规则"}

type table struct {
	name   string
	header []string
	limit  int
	rows   [][]string
}

func (t table) requiresRows() bool {
	switch t.name {
	case "规则", "课程强度", "学生选课", "班级", "教师请假", "临时课次":
		return false
	}
	return true
}

func template() []table {
	return []table{
		{"学期", []string{"课表名称", "总周数", "转场缓冲（分钟）", "教师权重", "步行权重", "节奏权重", "规则表为空时"}, 1, nil},
		{"教师", []string{"姓名", "每日上限", "不可用时段", "优先时段", "尽量避开时段"}, 256, nil},
		{"班级", []string{"班级名称", "人数", "每日上限"}, 128, nil},
		{"教室", []string{"教室名称", "教学楼", "座位数", "教室类型", "不可用时段"}, 128, nil},
		{"教学任务", []string{"任务编号", "课程名称", "教师", "上课班级", "教室类型", "教学周", "可选时段", "锁定星期", "锁定大节", "锁定教室"}, 200, nil},
		{"学生选课", []string{"学生编号", "所属班级", "选课任务编号"}, 10000, nil},
		{"大节", []string{"开始时间", "结束时间"}, 10, nil},
		{"楼间步行", []string{"出发楼 / 到达楼（分钟）"}, 96, nil},
		{"规则", []string{"规则编号", "规则类型", "等级", "启用", "阈值", "惩罚权重", "适用对象", "适用课程"}, 128, nil},
		{"课程强度", []string{"课程名称", "每大节强度"}, 2048, nil},
		{"教师请假", []string{"记录编号", "教师", "请假周次", "请假时段"}, 8192, nil},
		{"临时课次", []string{"临时任务编号", "原任务编号"}, 200, nil},
	}
}

func (t *table) add(cells ...string) { t.rows = append(t.rows, cells) }

func (s school) tables() ([]table, error) {
	tabs := template()
	n := strconv.Itoa
	wide := func(x int64) string { return strconv.FormatInt(x, 10) }
	for i := range tabs {
		t := &tabs[i]
		switch t.name {
		case "学期":
			policy := policies["none"]
			if s.Rules == nil {
				policy = policies["default"]
			}
			t.add(s.Title, n(s.Weeks), n(s.Buffer), n(s.Weights.Teacher), n(s.Weights.Travel), n(s.Weights.Rhythm), policy)
		case "教师":
			for _, x := range s.Teachers {
				t.add(x.Name, wide(x.MaxDaily), list(x.Blocked), list(x.Prefer), list(x.Avoid))
			}
		case "教师请假":
			for _, x := range s.Teachers {
				for _, entry := range x.Leave {
					weeks := make([]string, len(entry.Weeks))
					for j, w := range entry.Weeks {
						weeks[j] = n(w)
					}
					t.add(n(len(t.rows)+1), x.Name, list(weeks), list(entry.Slots))
				}
			}
		case "临时课次":
			for _, x := range s.Lessons {
				if x.SeriesID != "" {
					t.add(x.ID, x.SeriesID)
				}
			}
		case "班级":
			for _, x := range s.Groups {
				t.add(x.Name, wide(x.Size), wide(x.MaxDaily))
			}
		case "教室":
			for _, x := range s.Rooms {
				t.add(x.Name, x.Building, wide(x.Capacity), x.Kind, list(x.Blocked))
			}
		case "教学任务":
			for _, x := range s.Lessons {
				day, p, room := "", "", ""
				if x.Lock != nil {
					day, p, room = n(x.Lock.Day), n(x.Lock.Period), x.Lock.Room
				}
				weeks := make([]string, len(x.Weeks))
				for j, w := range x.Weeks {
					weeks[j] = n(w)
				}
				t.add(x.ID, x.Course, x.Teacher, list(x.Groups), x.Kind, list(weeks), list(x.Allowed), day, p, room)
			}
		case "学生选课":
			for _, x := range s.Students {
				t.add(x.ID, x.Group, list(x.Lessons))
			}
		case "大节":
			for _, x := range s.Periods {
				t.add(clock(x.Start), clock(x.End))
			}
		case "楼间步行":
			if len(s.Buildings) != len(s.Walk) {
				return nil, errors.New("楼间步行矩阵行数有误")
			}
			t.header = append(t.header, s.Buildings...)
			for j, row := range s.Walk {
				if len(row) != len(s.Buildings) {
					return nil, errors.New("楼间步行矩阵列数有误")
				}
				cells := []string{s.Buildings[j]}
				for _, v := range row {
					cells = append(cells, n(v))
				}
				t.add(cells...)
			}
		case "规则":
			if s.Rules != nil {
				for _, x := range *s.Rules {
					if kinds[x.Kind] == "" || levels[x.Level] == "" {
						return nil, fmt.Errorf("规则「%s」类型或等级有误", x.ID)
					}
					t.add(x.ID, kinds[x.Kind], levels[x.Level], switches[strconv.FormatBool(x.Enabled)], n(x.Limit), n(x.Weight), list(x.Targets), list(x.Courses))
				}
			}
		case "课程强度":
			for _, name := range slices.Sorted(maps.Keys(s.Intensity)) {
				t.add(name, n(s.Intensity[name]))
			}
		}
		if len(t.rows) == 0 && t.requiresRows() {
			return nil, fmt.Errorf("「%s」没有数据", t.name)
		}
		if len(t.rows) > t.limit {
			return nil, fmt.Errorf("「%s」最多支持 %d 行数据", t.name, t.limit)
		}
	}
	return tabs, nil
}

// Parse tables in template order so the semester settings apply before lessons.
func (s *school) read(r *row) {
	text, num, items := r.text, r.num, r.items
	switch r.sheet {
	case "学期":
		s.Title = r.cells[0]
		s.Weeks = num(1, 1, 32)
		s.Buffer = num(2, 0, 1440)
		s.Weights = weights{num(3, 0, 10), num(4, 0, 10), num(5, 0, 10)}
		if r.choice(6, policies) == "none" {
			s.Rules = &[]rule{}
		}
	case "教师":
		s.Teachers = append(s.Teachers, teacher{text(0), r.positive(1), r.slots(2), r.slots(3), r.slots(4), nil})
	case "教师请假":
		text(0)
		name := text(1)
		for i := range s.Teachers {
			if s.Teachers[i].Name == name {
				t := &s.Teachers[i]
				t.Leave = append(t.Leave, leaveRecord{r.weeks(2, s.Weeks), r.slots(3)})
				return
			}
		}
		r.fail(1, "请先在教师表中登记此教师")
	case "临时课次":
		id, root := text(0), text(1)
		child := slices.IndexFunc(s.Lessons, func(x lesson) bool { return x.ID == id })
		parent := slices.IndexFunc(s.Lessons, func(x lesson) bool { return x.ID == root })
		if child < 0 || slices.ContainsFunc(s.Lessons, func(x lesson) bool { return x.SeriesID == id }) {
			r.fail(0, "请填写已登记且不作为其他任务来源的临时任务编号")
		} else if parent < 0 || id == root || s.Lessons[parent].SeriesID != "" {
			r.fail(1, "请填写已登记的原任务编号")
		} else {
			s.Lessons[child].SeriesID = root
		}
	case "班级":
		s.Groups = append(s.Groups, group{text(0), r.positive(1), r.positive(2)})
	case "教室":
		s.Rooms = append(s.Rooms, room{text(0), text(1), r.positive(2), text(3), r.slots(4)})
	case "教学任务":
		x := lesson{text(0), text(1), text(2), items(3), text(4), r.weeks(5, s.Weeks), r.slots(6), nil, ""}
		if r.cells[7] != "" || r.cells[8] != "" || r.cells[9] != "" {
			x.Lock = &placement{num(7, 1, 5), num(8, 1, 10), text(9)}
		}
		s.Lessons = append(s.Lessons, x)
	case "学生选课":
		x := student{ID: text(0), Group: r.cells[1], Lessons: items(2)}
		if utf8.RuneCountInString(x.ID) > 64 || strings.ContainsFunc(x.ID, func(c rune) bool {
			return unicode.IsSpace(c) || unicode.IsControl(c)
		}) {
			r.fail(0, "最多 64 个字符，不能含空白或控制字符")
		}
		if x.Group == "" && len(x.Lessons) == 0 {
			r.fail(2, "未填所属班级时，至少填写一个任务编号")
		}
		seen := make(map[string]bool, len(x.Lessons))
		for _, id := range x.Lessons {
			if seen[id] {
				r.fail(2, "重复填写了任务编号「"+id+"」")
				break
			}
			seen[id] = true
		}
		s.Students = append(s.Students, x)
	case "大节":
		s.Periods = append(s.Periods, period{r.time(0), r.time(1)})
	case "楼间步行":
		i := len(s.Walk)
		if i >= len(s.Buildings) || text(0) != s.Buildings[i] {
			r.fail(0, "行首的教学楼必须与表头的教学楼顺序一致")
			return
		}
		mins := make([]int, len(s.Buildings))
		for j := range mins {
			mins[j] = num(j+1, 0, 1440)
		}
		if mins[i] != 0 {
			r.fail(i+1, "同楼步行时间应为 0")
		}
		s.Walk = append(s.Walk, mins)
	case "规则":
		if s.Rules == nil {
			s.Rules = &[]rule{}
		}
		*s.Rules = append(*s.Rules, rule{
			ID: text(0), Kind: r.choice(1, kinds), Level: r.choice(2, levels),
			Enabled: r.choice(3, switches) == "true", Limit: num(4, 0, 60),
			Weight: num(5, 1, 10), Targets: items(6), Courses: items(7),
		})
	case "课程强度":
		s.Intensity[text(0)] = num(1, 1, 5)
	}
}
