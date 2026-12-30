package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"time"

	"github.com/SevenJL/campus-scheduler/server/internal/workbook"
	"github.com/gin-gonic/gin"
)

type engineInput struct {
	allowSingle        bool               // Temporary changes can also use the single-department solver.
	Action             string             `json:"action"`
	School             json.RawMessage    `json:"school,omitempty"`
	Assignments        json.RawMessage    `json:"assignments,omitempty"`
	Previous           json.RawMessage    `json:"previous,omitempty"`
	Departments        []engineDepartment `json:"departments,omitempty"`
	EditableDepartment int64              `json:"editable_department,omitempty"`
	Optimize           bool               `json:"optimize,omitempty"`
}

type project struct {
	School  json.RawMessage `json:"school"`
	Report  json.RawMessage `json:"report"`
	Version *int64          `json:"version"`
	Warning *string         `json:"warning"`
}

// Use a named field so io.Copy cannot bypass Write via bytes.Buffer.ReadFrom.
type limitBuffer struct{ data bytes.Buffer }

func (b *limitBuffer) Write(p []byte) (int, error) {
	if b.data.Len()+len(p) > 16<<20 {
		return 0, errors.New("结果超过限制")
	}
	return b.data.Write(p)
}

func (s *server) run(parent context.Context, in engineInput) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(parent, 20*time.Second)
	defer cancel()
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	case <-ctx.Done():
		return nil, errors.New("排课引擎繁忙，请稍后再试")
	}
	body, err := json.Marshal(in)
	if err != nil {
		return nil, errors.New("输入格式有误")
	}
	cmd := exec.CommandContext(ctx, s.engine, "--request")
	// The worker needs only the request, never the server's database credentials.
	cmd.Env = []string{}
	cmd.Stdin = bytes.NewReader(body)
	var output limitBuffer
	cmd.Stdout = &output
	cmd.WaitDelay = time.Second
	if err = cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, errors.New("排课超时或已中断，未保存任何修改")
		}
		return nil, errors.New("排课引擎不可用或结果过大，请检查服务配置和输入数据")
	}
	var envelope struct {
		Data  json.RawMessage `json:"data"`
		Error string          `json:"error"`
	}
	if err = json.Unmarshal(output.data.Bytes(), &envelope); err != nil {
		return nil, errors.New("排课响应格式无效")
	}
	if envelope.Error != "" {
		return nil, errors.New(envelope.Error)
	}
	if len(envelope.Data) == 0 {
		return nil, errors.New("排课引擎未返回结果")
	}
	return envelope.Data, nil
}

func (s *server) plan(ctx context.Context, in engineInput) (project, error) {
	var p project
	data, err := s.run(ctx, in)
	if err != nil {
		return p, err
	}
	if err = json.Unmarshal(data, &p); err != nil || len(p.School) == 0 || len(p.Report) == 0 {
		return p, errors.New("排课结果不完整")
	}
	return p, nil
}

func (s *server) inspect(c *gin.Context) {
	var in struct {
		School      json.RawMessage `json:"school"`
		Assignments json.RawMessage `json:"assignments"`
	}
	if !read(c, &in) {
		return
	}
	out, err := s.run(c.Request.Context(), engineInput{Action: "inspect", School: in.School, Assignments: in.Assignments})
	if err != nil {
		fail(c, 422, err.Error())
		return
	}
	raw(c, out)
}

func (s *server) reserveUpload(c *gin.Context) bool {
	select {
	case s.uploads <- struct{}{}:
		return true
	default:
		fail(c, 429, "正在处理其他表格，请稍后重试")
		return false
	}
}

func (s *server) importSheet(c *gin.Context) {
	if !s.reserveUpload(c) {
		return
	}
	defer func() { <-s.uploads }()
	data, err := io.ReadAll(c.Request.Body)
	if err != nil {
		fail(c, 413, "无法读取文件，请上传 4 MiB 以内的 .xlsx")
		return
	}
	school, err := workbook.Import(data)
	if err != nil {
		fail(c, 422, err.Error())
		return
	}
	validated, err := s.run(c.Request.Context(), engineInput{Action: "validate", School: school})
	if err != nil {
		fail(c, 422, err.Error())
		return
	}
	if len(validated) > 3<<20 {
		fail(c, 413, "展开后的排课配置过大，请缩减文件内容")
		return
	}
	raw(c, validated)
}
func (s *server) exportSheet(c *gin.Context) {
	if !s.reserveUpload(c) {
		return
	}
	defer func() { <-s.uploads }()
	var in struct {
		School json.RawMessage `json:"school"`
	}
	if !read(c, &in) {
		return
	}
	validated, err := s.run(c.Request.Context(), engineInput{Action: "validate", School: in.School})
	if err != nil {
		fail(c, 422, err.Error())
		return
	}
	data, err := workbook.Export(validated)
	if err != nil {
		fail(c, 422, err.Error())
		return
	}
	c.Header("Content-Disposition", `attachment; filename="campus.xlsx"`)
	c.Data(200, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data)
}
