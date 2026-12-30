package workbook

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/xuri/excelize/v2"
)

const (
	maxFile     = 4 << 20
	maxUnpacked = 16 << 20
	maxText     = 2 << 20
)

func guide() table {
	t := table{name: "填写说明", header: []string{"项目", "如何填写"}}
	t.add("开始", "可以增删数据行。请保留原工作表名、首行列名和列顺序。所有表合起来是一份完整的排课配置。")
	t.add("名称和编号", "教师、班级、教室名称与任务编号各自唯一。改名后请同步更改所有引用。")
	t.add("学生选课", "每位学生在本院填一行。全校统一使用匿名编号，按文本填写并保留前导零。无需导入姓名。")
	t.add("所属班级", "学生自动参加所属班级的所有课。跨院选课时，在开课学院用同一编号登记，所属班级留空。")
	t.add("选课任务编号", "只列本院教学任务编号，用英文逗号分隔。未填所属班级时至少选一个任务。")
	t.add("个人选修课", "仅按个人选课的任务可留空上课班级，须在学生选课表中至少有一人选择该任务。")
	t.add("教师请假", "每条记录使用唯一编号。可填写多个周次和时段，时段留空表示整周请假。")
	t.add("临时课次", "从原任务拆出的临时任务与原任务使用不同周次。选课名册应保留两者的编号。")
	t.add("列表", "多个值用英文逗号分隔，名称本身含英文逗号时用英文双引号包围。")
	t.add("周次", "从 1 开始，可填 1-16，也可以填 1,3,5,7 或 1-4,6,8。")
	t.add("时段", "星期-大节，例如 2-1 是周二第 1 大节。填入多个时段时用英文逗号分隔。")
	t.add("锁定安排", "任务的锁定星期、锁定大节、锁定教室同时填写或同时清空。星期为 1 至 5。")
	t.add("大节", "从早到晚排列，用 08:30 这样的时间，首个数据行对应第 1 大节。")
	t.add("楼间步行", "行是出发楼，列是到达楼。增删教学楼须同时更改对应行列，同行同列填 0。")
	t.add("课程强度", "每大节 1 至 5 分，未列出的课程默认为 3 分。")
	t.add("规则", "等级填软约束或硬约束，启用填是或否。适用对象留空表示全部。仅同课程间隔可指定课程。")
	t.add("按大节数限制", "班级每日课量、教师每日课量、班级连续上课、教师连续授课填 1 至 10。班级每日空档填 0 至 9。")
	t.add("其他阈值", "同课程间隔填 1 至 4 天，班级每日总强度填 1 至 50 分，教师每周授课天数填 1 至 5 天。")
	t.add("转场阈值", "学生转场余量、教师转场余量填 1 至 60 分钟。")
	t.add("保存", "只接受 .xlsx 文件。导入前请将全部公式粘贴为值。")
	return t
}

// Export creates a template populated with the current school configuration.
func Export(raw json.RawMessage) ([]byte, error) {
	if len(raw) > maxFile {
		return nil, errors.New("排课配置超过 4 MiB，请减少数据")
	}
	var s school
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&s); err != nil || !json.Valid(raw) {
		return nil, errors.New("排课配置格式有误，无法导出")
	}
	tabs, err := s.tables()
	if err != nil {
		return nil, err
	}
	f := excelize.NewFile()
	defer f.Close()
	if err := f.SetSheetName("Sheet1", "填写说明"); err != nil {
		return nil, err
	}
	head, err := f.NewStyle(&excelize.Style{
		Font:      &excelize.Font{Bold: true, Color: "FFFFFF"},
		Fill:      excelize.Fill{Type: "pattern", Color: []string{"4545AC"}, Pattern: 1},
		Alignment: &excelize.Alignment{Vertical: "center"},
	})
	if err != nil {
		return nil, err
	}
	body, err := f.NewStyle(&excelize.Style{NumFmt: 49, Alignment: &excelize.Alignment{Vertical: "center"}})
	if err != nil {
		return nil, err
	}
	if err := writeTable(f, guide(), head, body); err != nil {
		return nil, err
	}
	budget := maxText
	for _, tab := range tabs {
		for _, cells := range append([][]string{tab.header}, tab.rows...) {
			for _, value := range cells {
				budget -= len(value)
			}
		}
		if budget < 0 {
			return nil, errors.New("工作表文本超过 2 MiB，请减少数据")
		}
		if _, err := f.NewSheet(tab.name); err != nil {
			return nil, err
		}
		if err := writeTable(f, tab, head, body); err != nil {
			return nil, err
		}
	}
	buf, err := f.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	if buf.Len() > maxFile {
		return nil, errors.New("工作簿超过 4 MiB，请减少数据")
	}
	return buf.Bytes(), nil
}

func writeTable(f *excelize.File, t table, head, body int) error {
	if err := f.SetPanes(t.name, &excelize.Panes{Freeze: true, YSplit: 1, TopLeftCell: "A2", ActivePane: "bottomLeft"}); err != nil {
		return err
	}
	last, _ := excelize.ColumnNumberToName(len(t.header))
	if err := f.SetColStyle(t.name, "A:"+last, body); err != nil {
		return err
	}
	if err := f.SetRowHeight(t.name, 1, 26); err != nil {
		return err
	}
	widths := make([]float64, len(t.header))
	for i, cells := range append([][]string{t.header}, t.rows...) {
		for j, value := range cells {
			if value == "" {
				continue
			}
			if len(value) > 32767 {
				return fmt.Errorf("「%s」第 %d 行内容过长", t.name, i+1)
			}
			cell, _ := excelize.CoordinatesToCellName(j+1, i+1)
			if err := f.SetCellStr(t.name, cell, value); err != nil {
				return err
			}
			widths[j] = max(widths[j], float64(2*utf8.RuneCountInString(value)+4))
		}
	}
	for j, width := range widths {
		col, _ := excelize.ColumnNumberToName(j + 1)
		width = min(max(width, 16), 50)
		if t.name == "填写说明" && j == 1 {
			width = 120
		}
		if err := f.SetColWidth(t.name, col, col, width); err != nil {
			return err
		}
	}
	return f.SetCellStyle(t.name, "A1", last+"1", head)
}

// Check the archive before Excelize allocates worksheet structures. Streaming
// cells alone can miss formulas when the cached value is empty.
func checkFile(data []byte) error {
	if len(data) > maxFile {
		return errors.New("Excel 文件不能超过 4 MiB")
	}
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(z.File) > 128 {
		return errors.New("请上传标准的 .xlsx 排课工作簿")
	}
	budget := uint64(maxUnpacked)
	seen := map[string]bool{}
	for _, file := range z.File {
		name := strings.ToLower(file.Name)
		if seen[name] || strings.HasSuffix(name, ".bin") || strings.HasPrefix(name, "xl/externallinks/") {
			return errors.New("工作簿含有重复条目、宏或外部链接，请使用原始模板")
		}
		seen[name] = true
		if file.UncompressedSize64 > budget {
			return errors.New("工作簿解压后不能超过 16 MiB")
		}
		budget -= file.UncompressedSize64
		if strings.HasSuffix(name, ".xml") {
			if err := checkXML(file); err != nil {
				return err
			}
		}
	}
	if !seen["xl/workbook.xml"] {
		return errors.New("未找到 Excel 工作簿")
	}
	return nil
}

func checkXML(file *zip.File) error {
	r, err := file.Open()
	if err != nil {
		return errors.New("无法读取工作簿，请另存为 .xlsx 后重试")
	}
	defer r.Close()
	dec := xml.NewDecoder(r)
	cell := ""
	for {
		token, err := dec.Token()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return errors.New("工作簿内容损坏，请另存为 .xlsx 后重试")
		}
		if elem, ok := token.(xml.StartElement); ok {
			switch elem.Name.Local {
			case "c":
				for _, a := range elem.Attr {
					if a.Name.Local == "r" {
						cell = a.Value
					}
				}
			case "f":
				return fmt.Errorf("工作簿含有公式（%s %s），请先粘贴为值", file.Name, cell)
			}
		}
	}
}

// Import validates and decodes the template without saving a version.
func Import(data []byte) (json.RawMessage, error) {
	if err := checkFile(data); err != nil {
		return nil, err
	}
	f, err := excelize.OpenReader(bytes.NewReader(data), excelize.Options{
		UnzipSizeLimit: maxUnpacked, UnzipXMLSizeLimit: maxUnpacked, RawCellValue: true,
	})
	if err != nil {
		return nil, errors.New("无法打开工作簿，请使用未加密的 .xlsx 模板")
	}
	defer f.Close()
	tabs := template()
	sheets := f.GetSheetList()
	for _, name := range sheets {
		if name != "填写说明" && !slices.ContainsFunc(tabs, func(t table) bool { return t.name == name }) {
			return nil, fmt.Errorf("无法识别工作表「%s」，请保留原工作表名", name)
		}
	}
	s := school{Groups: []group{}, Intensity: map[string]int{}}
	budget := maxText
	for _, tab := range tabs {
		// These sheets were added after the first template.
		if (tab.name == "学生选课" || tab.name == "教师请假" || tab.name == "临时课次") && !slices.Contains(sheets, tab.name) {
			continue
		}
		if err := readTable(f, tab, &s, &budget); err != nil {
			return nil, err
		}
	}
	return json.Marshal(s)
}

func readTable(f *excelize.File, t table, s *school, budget *int) error {
	it, err := f.Rows(t.name)
	if err != nil {
		return fmt.Errorf("找不到工作表「%s」，请使用完整的排课模板", t.name)
	}
	defer it.Close()
	seen := map[string]int{}
	n := 0
	for it.Next() {
		n++
		if n > max(4096, t.limit+1) {
			return fmt.Errorf("「%s」存在过多空行，请删除多余行", t.name)
		}
		cells, err := it.Columns(excelize.Options{RawCellValue: true})
		if err != nil {
			return fmt.Errorf("「%s」第 %d 行无法读取", t.name, n)
		}
		for _, v := range cells {
			*budget -= len(v)
			if *budget < 0 || len(v) > 32767 {
				return fmt.Errorf("「%s」第 %d 行数据过长", t.name, n)
			}
		}
		if n == 1 {
			if t.name == "楼间步行" && len(cells) >= 2 && len(cells) <= 97 {
				s.Buildings = cells[1:]
				t.header = append(t.header, s.Buildings...)
			}
			if !slices.Equal(cells, t.header) {
				return fmt.Errorf("「%s」第 1 行列名或顺序有误，请参照原模板", t.name)
			}
			continue
		}
		if !slices.ContainsFunc(cells, func(v string) bool { return v != "" }) {
			continue
		}
		if len(seen) >= t.limit {
			return fmt.Errorf("「%s」最多支持 %d 行数据", t.name, t.limit)
		}
		if len(cells) > len(t.header) {
			return fmt.Errorf("「%s」第 %d 行包含多余列", t.name, n)
		}
		if prev := seen[cells[0]]; prev != 0 {
			return fmt.Errorf("「%s」第 %d 行「%s」与第 %d 行重复", t.name, n, t.header[0], prev)
		}
		seen[cells[0]] = n
		cells = append(cells, make([]string, len(t.header)-len(cells))...)
		r := row{sheet: t.name, number: n, header: t.header, cells: cells}
		s.read(&r)
		if r.err != nil {
			return r.err
		}
	}
	if err := it.Error(); err != nil {
		return fmt.Errorf("「%s」工作表不完整", t.name)
	}
	if n == 0 {
		return fmt.Errorf("「%s」缺少表头", t.name)
	}
	if t.requiresRows() && len(seen) == 0 {
		return fmt.Errorf("「%s」没有数据", t.name)
	}
	if t.name == "楼间步行" && len(s.Walk) != len(s.Buildings) {
		return errors.New("「楼间步行」数据行数须等于教学楼数量")
	}
	return nil
}
