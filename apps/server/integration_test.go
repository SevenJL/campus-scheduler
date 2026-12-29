package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func fixture(t *testing.T) (*server, string) {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set TEST_DATABASE_URL to exercise PostgreSQL with the Rust CLI")
	}
	ctx := t.Context()
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal("invalid TEST_DATABASE_URL")
	}
	conn, err := pgx.ConnectConfig(ctx, cfg.ConnConfig.Copy())
	if err != nil {
		t.Fatal(err)
	}
	ns := "campus_test_" + strings.ToLower(rand.Text())
	quoted := pgx.Identifier{ns}.Sanitize()
	if _, err = conn.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cleanup, stop := context.WithTimeout(context.Background(), 10*time.Second)
		defer stop()
		defer conn.Close(cleanup)
		if _, err := conn.Exec(cleanup, "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Error(err)
		}
	})
	cfg.ConnConfig.RuntimeParams["search_path"] = ns
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	bin := "plan"
	if runtime.GOOS == "windows" {
		bin += ".exe"
	}
	engine, err := filepath.Abs(env("SCHEDULER_ENGINE", filepath.Join("..", "..", "target", "release", bin)))
	if err != nil {
		t.Fatal(err)
	}
	password := rand.Text()
	s, err := initialize(ctx, db, engine, password)
	if err != nil {
		t.Fatal(err)
	}
	return s, password
}

func TestScheduling(t *testing.T) {
	s, password := fixture(t)
	ctx := t.Context()
	router := s.router("")
	for origin, want := range map[string]int{"http://tauri.localhost": 204, "http://127.0.0.1:1420": 204, "https://example.org": 404} {
		req := httptest.NewRequestWithContext(ctx, "OPTIONS", "/api/v1/login", nil)
		req.Header.Set("Origin", origin)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != want || (res.Header().Get("Access-Control-Allow-Origin") == origin) != (want == 204) {
			t.Fatalf("unexpected desktop CORS response for %s", origin)
		}
	}
	health := httptest.NewRecorder()
	router.ServeHTTP(health, httptest.NewRequestWithContext(ctx, "GET", "/healthz", nil))
	if health.Code != 200 {
		t.Fatal("database health check failed")
	}
	call := func(token, method, path string, body any, code int) json.RawMessage {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequestWithContext(ctx, method, "/api/v1"+path, bytes.NewReader(data))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != code {
			t.Fatalf("%s %s got %d, want %d: %.250s", method, path, w.Code, code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	login := func(name string) string {
		t.Helper()
		var response struct{ Token string }
		raw := call("", "POST", "/login", map[string]any{"username": name, "password": password}, 200)
		if err := json.Unmarshal(raw, &response); err != nil || response.Token == "" {
			t.Fatal("login failed")
		}
		return response.Token
	}
	call("", "GET", "/schools", nil, 401)
	call("", "POST", "/login", map[string]any{"username": "admin", "password": "incorrect"}, 401)
	admin := login("admin")
	account := func(name, role string) any {
		return map[string]any{"username": name, "role": role, "password": password, "school_id": 1}
	}
	for i := 1; i <= 2; i++ {
		call(admin, "POST", "/schools", map[string]any{"name": fmt.Sprintf("学校%d", i)}, 201)
		call(admin, "POST", fmt.Sprintf("/schools/%d/departments", i), map[string]any{"name": "计算机学院"}, 201)
	}
	call(admin, "POST", "/users", account("writer", "admin"), 400)
	call(admin, "POST", "/users", account("writer", "editor"), 201)
	call(admin, "POST", "/users", account("reader", "viewer"), 201)
	editor, reader := login("writer"), login("reader")
	call(editor, "POST", "/users", account("bad", "editor"), 403)
	if data := call(reader, "GET", "/schools", nil, 200); bytes.Contains(data, []byte("学校2")) || !bytes.Contains(data, []byte("学校1")) {
		t.Fatal("school isolation")
	}
	const dept = "/departments/1"
	call(editor, "GET", "/departments/2/history", nil, 404)
	call(reader, "POST", dept+"/jobs", nil, 403)
	call(reader, "POST", dept+"/restore", nil, 403)
	if string(call(reader, "GET", dept+"/plans/latest", nil, 200)) != "null" {
		t.Fatal("new department not empty")
	}
	var demo project
	if err := json.Unmarshal(call(editor, "GET", "/sample", nil, 200), &demo); err != nil {
		t.Fatal(err)
	}
	input := jobInput{School: demo.School}
	call(editor, "POST", dept+"/jobs", input, 202)
	call(editor, "POST", dept+"/jobs", input, 202)
	a, err := s.claimJob(ctx)
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.claimJob(ctx)
	if err != nil || a.id == b.id {
		t.Fatal("worker must claim different jobs")
	}
	if _, err = s.claimJob(ctx); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("leased job taken twice")
	}
	s.consume(ctx, b)
	s.consume(ctx, a)
	if data := call(editor, "GET", dept+"/jobs/1", nil, 200); !bytes.Contains(data, []byte("failed")) || !bytes.Contains(data, []byte("更新")) {
		t.Fatalf("stale job %.150s", data)
	}
	if data := call(editor, "GET", dept+"/jobs/2", nil, 200); !bytes.Contains(data, []byte("succeeded")) {
		t.Fatalf("successful job %.150s", data)
	}
	call(admin, "GET", "/departments/2/jobs/2", nil, 404)
	call(editor, "POST", dept+"/jobs", input, 409)
	var saved project
	if err := json.Unmarshal(call(reader, "GET", dept+"/plans/latest", nil, 200), &saved); err != nil || saved.Version == nil || *saved.Version != 1 {
		t.Fatal("missing latest")
	}
	var report struct{ Assignments json.RawMessage }
	if err := json.Unmarshal(saved.Report, &report); err != nil {
		t.Fatal(err)
	}
	proposal := map[string]any{"school": saved.School, "assignments": report.Assignments}
	call(editor, "POST", dept+"/inspect", proposal, 200)
	call(editor, "POST", dept+"/restore", proposal, 409)
	proposal["base_version"] = 1
	call(editor, "POST", dept+"/restore", proposal, 200)
	proposal["assignments"] = map[string]any{}
	call(editor, "POST", dept+"/restore", proposal, 422)
	input.Base = saved.Version
	input.School = json.RawMessage(`{}`)
	call(editor, "POST", dept+"/jobs", input, 202)
	lost, err := s.claimJob(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.Exec(ctx, "UPDATE jobs SET started_at=now()-interval '2 minutes' WHERE id=$1", lost.id); err != nil {
		t.Fatal(err)
	}
	again, err := s.claimJob(ctx)
	if err != nil || again.id != lost.id || again.attempt != 2 {
		t.Fatal("stalled work not recovered")
	}
	s.consume(ctx, again)
	if data := call(editor, "GET", dept+"/jobs/3", nil, 200); !bytes.Contains(data, []byte("failed")) {
		t.Fatal("bad job succeeded")
	}
	var history []summary
	if err := json.Unmarshal(call(reader, "GET", dept+"/history", nil, 200), &history); err != nil || len(history) != 1 || history[0].Lessons != 24 || history[0].Author != "writer" {
		t.Fatal("history changed")
	}
	call(editor, "POST", dept+"/jobs", jobInput{School: demo.School, Base: saved.Version}, 202)
	delayed, err := s.claimJob(ctx)
	if err != nil {
		t.Fatal(err)
	}
	demote := map[string]any{"username": "writer", "school_id": 1, "role": "viewer"}
	call(reader, "POST", "/users/role", demote, 403)
	call(admin, "POST", "/users/role", demote, 200)
	s.consume(ctx, delayed)
	if result := call(admin, "GET", dept+"/jobs/4", nil, 200); !bytes.Contains(result, []byte(errReadOnly.Error())) {
		t.Fatal("demoted account persisted a queued job")
	}
	call(editor, "GET", "/schools", nil, 401)
	restricted := login("writer")
	call(restricted, "POST", dept+"/jobs", input, 403)
	call(restricted, "POST", "/logout", map[string]any{}, 200)
	call(restricted, "GET", "/schools", nil, 401)
}

func TestBrowser(t *testing.T) {
	if os.Getenv("SCHEDULER_TEST_UI") != "1" {
		t.Skip("set SCHEDULER_TEST_UI=1 to run the production React client")
	}
	s, password := fixture(t)
	ctx, stop := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); s.worker(ctx) }()
	defer func() { stop(); <-done }()
	host := httptest.NewServer(s.router(filepath.Join("..", "web", "dist")))
	defer host.Close()
	cmd := exec.CommandContext(ctx, "node", "--test", "tests/online.test.mjs")
	cmd.Dir = filepath.Join("..", "..")
	cmd.Env = append(os.Environ(), "SCHEDULER_TEST_URL="+host.URL, "SCHEDULER_TEST_PASSWORD="+password)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
}

func TestPasswordBounds(t *testing.T) {
	for _, v := range []string{"123456789", strings.Repeat("a", 73), strings.Repeat("课", 25)} {
		if _, err := hashPassword(v); err == nil {
			t.Fatal("invalid password accepted")
		}
	}
}
