package workbook

import (
	"encoding/csv"
	"fmt"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"
)

// Each list cell holds one CSV record. Quoted names keep their commas and
// spaces. Exporting with SetCellStr keeps slot codes such as 1-2 out of Excel's
// date and formula parsers.
func list(values []string) string {
	var b strings.Builder
	w := csv.NewWriter(&b)
	_ = w.Write(values)
	w.Flush()
	return strings.TrimSuffix(b.String(), "\n")
}

func clock(mins int) string { return fmt.Sprintf("%02d:%02d", mins/60, mins%60) }

type row struct {
	sheet         string
	number        int
	header, cells []string
	err           error
}

func (r *row) fail(col int, message string) {
	if r.err == nil {
		r.err = fmt.Errorf("「%s」第 %d 行「%s」%s", r.sheet, r.number, r.header[col], message)
	}
}

func (r *row) text(col int) string {
	s := r.cells[col]
	if strings.TrimSpace(s) == "" {
		r.fail(col, "不能为空")
	}
	return s
}

func (r *row) num(col, low, high int) int {
	v, err := strconv.Atoi(strings.TrimSpace(r.cells[col]))
	if err != nil || v < low || v > high {
		r.fail(col, fmt.Sprintf("应为 %d 至 %d 的整数", low, high))
		return 0
	}
	return v
}

func (r *row) positive(col int) int64 {
	v, err := strconv.ParseUint(strings.TrimSpace(r.cells[col]), 10, 32)
	if err != nil || v == 0 {
		r.fail(col, "应为正整数")
	}
	return int64(v)
}

func (r *row) choice(col int, labels map[string]string) string {
	s := strings.TrimSpace(r.cells[col])
	for code, label := range labels {
		if s == label || s == code {
			return code
		}
	}
	r.fail(col, "取值无效，请参考填写说明")
	return ""
}

func (r *row) items(col int) []string {
	raw := r.cells[col]
	if raw == "" {
		return []string{}
	}
	reader := csv.NewReader(strings.NewReader(raw))
	reader.TrimLeadingSpace = true
	values, err := reader.Read()
	if _, extra := reader.Read(); err != nil || extra != io.EOF {
		r.fail(col, "请将列表写成一行并用英文逗号分隔")
		return nil
	}
	for _, s := range values {
		if strings.TrimSpace(s) == "" {
			r.fail(col, "列表中不能有空项")
		}
	}
	return values
}

var slotCode = regexp.MustCompile("^[1-5]-([1-9]|10)$")

func (r *row) slots(col int) []string {
	items := r.items(col)
	for _, slot := range items {
		if !slotCode.MatchString(slot) {
			r.fail(col, "请用星期-大节表示时段，例如 2-1,3-2")
			break
		}
	}
	return items
}

func (r *row) weeks(col, limit int) []int {
	var weeks []int
	var seen [33]bool
	for _, part := range r.items(col) {
		start, end, hasRange := strings.Cut(part, "-")
		if !hasRange {
			end = start
		}
		a, e1 := strconv.Atoi(strings.TrimSpace(start))
		b, e2 := strconv.Atoi(strings.TrimSpace(end))
		if e1 != nil || e2 != nil || a < 1 || b < a || b > limit {
			r.fail(col, fmt.Sprintf("须在第 1 至 %d 周内，例如 1-4,6,8", limit))
			return nil
		}
		for i := a; i <= b; i++ {
			if seen[i] {
				r.fail(col, fmt.Sprintf("重复填写了第 %d 周", i))
				return nil
			}
			seen[i] = true
			weeks = append(weeks, i)
		}
	}
	if len(weeks) == 0 {
		r.fail(col, "不能为空")
	}
	return weeks
}

func (r *row) time(col int) int {
	raw := strings.TrimSpace(r.cells[col])
	if a, b, ok := strings.Cut(raw, ":"); ok {
		h, e1 := strconv.Atoi(a)
		m, e2 := strconv.Atoi(b)
		if e1 == nil && e2 == nil && len(a) <= 2 && len(b) == 2 && h >= 0 && h <= 24 && m >= 0 && m < 60 && h*60+m <= 1440 {
			return h*60 + m
		}
	} else if days, err := strconv.ParseFloat(raw, 64); err == nil && days >= 0 && days <= 1 {
		// Excel stores native clock values as fractions of a day.
		mins := days * 1440
		if math.Abs(mins-math.Round(mins)) < 1e-6 {
			return int(math.Round(mins))
		}
	}
	r.fail(col, "请用时:分填写时间，例如 08:30")
	return 0
}
