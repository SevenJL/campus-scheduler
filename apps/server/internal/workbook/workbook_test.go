package workbook

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"
)

func sample(t *testing.T) []byte {
	t.Helper()
	raw, err := os.ReadFile("../../../../examples/school.json")
	if err != nil {
		t.Fatal(err)
	}
	data, err := Export(raw)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func decode(t *testing.T, data []byte) school {
	t.Helper()
	raw, err := Import(data)
	if err != nil {
		t.Fatal(err)
	}
	var s school
	if err = json.Unmarshal(raw, &s); err != nil {
		t.Fatal(err)
	}
	return s
}

func change(t *testing.T, data []byte, edit func(f *excelize.File) error) []byte {
	t.Helper()
	f, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := edit(f); err != nil {
		t.Fatal(err)
	}
	buf, err := f.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestRoundTrip(t *testing.T) {
	s := decode(t, sample(t))
	if s.Rules != nil || len(s.Lessons) != 24 || s.Lessons[0].Lock == nil || s.Lessons[0].Lock.Room != "知远101" ||
		!slices.Equal(s.Teachers[0].Blocked, []string{"3-1", "3-2"}) || s.Walk[1][2] != 11 {
		t.Fatal("sample fields or legacy rule defaults lost")
	}
	s.Title = "=文本"
	s.Lessons[0].ID = "0001"
	s.Lessons[1].SeriesID = "0001"
	s.Teachers[0].Leave = []leaveRecord{{[]int{2, 4}, []string{"1-3"}}, {[]int{6}, []string{}}}
	s.Lessons[0].Groups = []string{`计科,一班`, `软件  一班`, ` "实验班"`}
	s.Intensity = map[string]int{"高等数学": 4, "程序设计实践": 5}
	s.Walk[0][1] = 8 // Directed matrix, not symmetric.
	for _, rules := range [][]rule{{}, {
		{ID: "t", Kind: "teacher_days", Level: "hard", Enabled: false, Limit: 3, Weight: 4, Targets: []string{"林清和"}, Courses: []string{}},
		{ID: "g", Kind: "course_spacing", Level: "soft", Enabled: true, Limit: 2, Weight: 6, Targets: s.Lessons[0].Groups, Courses: []string{"高等数学"}},
	}} {
		s.Rules = &rules
		raw, err := json.Marshal(s)
		if err != nil {
			t.Fatal(err)
		}
		data, err := Export(raw)
		if err != nil {
			t.Fatal(err)
		}
		got := decode(t, data)
		if !reflect.DeepEqual(s, got) {
			t.Fatalf("school changed on round trip\nwant %#v\ngot %#v", s, got)
		}
	}
}

func TestEditableTemplate(t *testing.T) {
	data := change(t, sample(t), func(f *excelize.File) error {
		if err := f.SetCellValue("大节", "A2", 0.375); err != nil {
			return err
		}
		if err := f.SetCellStr("教学任务", "F2", "1-4,6,8"); err != nil {
			return err
		}
		if err := f.SetCellStr("班级", "A4", "实验三班"); err != nil {
			return err
		}
		if err := f.SetCellValue("班级", "B4", 24); err != nil {
			return err
		}
		if err := f.SetCellValue("班级", "C4", 3); err != nil {
			return err
		}
		return f.RemoveRow("教室", 4)
	})
	s := decode(t, data)
	if s.Periods[0].Start != 540 || !slices.Equal(s.Lessons[0].Weeks, []int{1, 2, 3, 4, 6, 8}) || len(s.Groups) != 3 || s.Groups[2].Size != 24 || len(s.Rooms) != 5 {
		t.Fatal("edited cells did not import")
	}
}

func TestStudentEnrollments(t *testing.T) {
	data := sample(t)
	s := decode(t, data)
	s.Lessons[1].ID = "A,01"
	s.Lessons[1].Groups = []string{}
	s.Students = []student{
		{ID: "000017", Group: s.Groups[0].Name, Lessons: []string{}},
		{ID: "000018", Group: s.Groups[0].Name, Lessons: []string{"A,01"}},
		{ID: "外院-01", Lessons: []string{s.Lessons[0].ID, "A,01"}},
	}
	roundTrip := func(s school) {
		t.Helper()
		raw, err := json.Marshal(s)
		if err != nil {
			t.Fatal(err)
		}
		data, err := Export(raw)
		if err != nil {
			t.Fatal(err)
		}
		if got := decode(t, data); !reflect.DeepEqual(s, got) {
			t.Fatalf("school changed on enrollment round trip\nwant %#v\ngot %#v", s, got)
		}
	}
	roundTrip(s)
	s.Groups = []group{}
	s.Lessons = s.Lessons[1:2]
	s.Students = []student{{ID: "001", Lessons: []string{"A,01"}}}
	roundTrip(s)
	legacy := change(t, data, func(f *excelize.File) error { return f.DeleteSheet("学生选课") })
	if !reflect.DeepEqual(decode(t, data), decode(t, legacy)) {
		t.Fatal("old template changed without an enrollment sheet")
	}
}

func TestStudentSheetValidation(t *testing.T) {
	const sheet = "学生选课"
	data := sample(t)
	valid := decode(t, data)
	lesson := valid.Lessons[0].ID
	data = change(t, data, func(f *excelize.File) error {
		return f.SetSheetRow(sheet, "A2", &[]any{"000041", "", lesson})
	})
	for _, tc := range []struct{ cell, value, want string }{
		{"A1", "学号", "第 1 行列名或顺序有误"},
		{"A2", "", "第 2 行「学生编号」不能为空"},
		{"A2", "S 01", "空白或控制字符"},
		{"A2", strings.Repeat("名", 65), "最多 64 个字符"},
		{"A3", "000041", "第 3 行「学生编号」与第 2 行重复"},
		{"C2", "", "至少填写一个任务编号"},
		{"C2", lesson + "," + lesson, "重复填写了任务编号"},
		{"D2", "多余", "包含多余列"},
	} {
		t.Run(tc.cell, func(t *testing.T) {
			edited := change(t, data, func(f *excelize.File) error { return f.SetCellStr(sheet, tc.cell, tc.value) })
			if _, err := Import(edited); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected %q, got %v", tc.want, err)
			}
		})
	}
	far := change(t, data, func(f *excelize.File) error {
		return f.SetSheetRow(sheet, "A10001", &[]any{"000042", valid.Groups[0].Name})
	})
	if s := decode(t, far); len(s.Students) != 2 || s.Students[1].ID != "000042" {
		t.Fatal("valid student row beyond 4096 lost")
	}
}

func TestInvalidTemplate(t *testing.T) {
	data := sample(t)
	for _, tc := range []struct{ sheet, cell, value, want string }{
		{"学期", "B2", "100", "第 2 行「总周数」"},
		{"教师", "A3", "林清和", "第 3 行「姓名」与第 2 行重复"},
		{"教师", "C3", "6-1", "第 3 行「不可用时段」"},
		{"教室", "C3", "四十", "第 3 行「座位数」"},
		{"大节", "A2", "25:10", "第 2 行「开始时间」"},
		{"教学任务", "J2", "", "第 2 行「锁定教室」"},
		{"教学任务", "F2", "1-4,3", "重复填写了第 3 周"},
		{"教学任务", "F2", "1-999999999", "第 2 行「教学周」"},
		{"楼间步行", "A2", "未知楼", "行首的教学楼"},
		{"教学任务", "G1", "别的列", "列名或顺序有误"},
		{"教学任务", "K4", "额外信息", "包含多余列"},
	} {
		t.Run(tc.sheet+tc.cell, func(t *testing.T) {
			changed := change(t, data, func(f *excelize.File) error { return f.SetCellStr(tc.sheet, tc.cell, tc.value) })
			if _, err := Import(changed); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected %q, got %v", tc.want, err)
			}
		})
	}
}

func TestRejectUnsafeOrIncompleteWorkbooks(t *testing.T) {
	data := sample(t)
	for _, tc := range []struct {
		data []byte
		want string
	}{
		{change(t, data, func(f *excelize.File) error { return f.SetCellFormula("教师", "B2", "=1+1") }), "公式"},
		{change(t, data, func(f *excelize.File) error { return f.DeleteSheet("课程强度") }), "课程强度"},
		{make([]byte, maxFile+1), "4 MiB"},
		{[]byte("bad zip"), ".xlsx"},
	} {
		if _, err := Import(tc.data); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Fatalf("expected %q, got %v", tc.want, err)
		}
	}
}
