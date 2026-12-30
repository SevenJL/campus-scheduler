// campus-server serves the React client and schedules work for the Rust engine.
package main

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed schema.sql
var schema string

type server struct {
	db       *pgxpool.Pool
	engine   string
	sample   json.RawMessage
	wake     chan struct{}
	slots    chan struct{}
	uploads  chan struct{}
	loginMu  sync.Mutex
	attempts map[[32]byte]attempt
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	if err := serve(); err != nil {
		log.Fatal(err)
	}
}

func serve() error {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		return errors.New("请设置 DATABASE_URL 指向专用的 PostgreSQL 数据库")
	}
	db, err := pgxpool.New(ctx, url)
	if err != nil {
		return errors.New("无法解析 PostgreSQL 连接参数")
	}
	defer db.Close()
	binary := "plan"
	if runtime.GOOS == "windows" {
		binary += ".exe"
	}
	engine, err := filepath.Abs(env("SCHEDULER_ENGINE", filepath.Join("target", "release", binary)))
	if err != nil {
		return err
	}
	setup, done := context.WithTimeout(ctx, 30*time.Second)
	defer done()
	s, err := initialize(setup, db, engine, os.Getenv("SCHEDULER_ADMIN_PASSWORD"))
	if err != nil {
		return err
	}
	web := env("SCHEDULER_WEB", filepath.Join("apps", "web", "dist"))
	if _, err := os.Stat(filepath.Join(web, "index.html")); err != nil {
		return errors.New("未找到 React 资源。请先运行 pnpm build 或指定 SCHEDULER_WEB")
	}
	srv := &http.Server{
		Addr: env("SCHEDULER_ADDR", "127.0.0.1:8790"), Handler: s.router(web),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 45 * time.Second,
		IdleTimeout: 60 * time.Second, MaxHeaderBytes: 64 << 10,
	}
	stopped := make(chan error, 1)
	go func() { stopped <- srv.ListenAndServe() }()
	workerDone := make(chan struct{})
	go func() { defer close(workerDone); s.worker(ctx) }()
	log.Printf("知序排课 v0.10.0  http://%s", srv.Addr)
	select {
	case err = <-stopped:
		cancel()
	case <-ctx.Done():
		drain, finish := context.WithTimeout(context.Background(), 10*time.Second)
		defer finish()
		err = srv.Shutdown(drain)
	}
	<-workerDone
	return err
}

func initialize(ctx context.Context, db *pgxpool.Pool, engine, password string) (*server, error) {
	s := &server{db: db, engine: engine, wake: make(chan struct{}, 1), slots: make(chan struct{}, 3),
		uploads: make(chan struct{}, 2), attempts: make(map[[32]byte]attempt)}
	sample, err := s.run(ctx, engineInput{Action: "sample"})
	if err != nil {
		return nil, fmt.Errorf("Rust 引擎启动检查失败，请先构建 plan 并确认路径 %s。%w", engine, err)
	}
	s.sample = sample
	tx, err := db.Begin(ctx)
	if err != nil {
		return nil, errors.New("无法连接 PostgreSQL，请检查 DATABASE_URL 和数据库状态")
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, schema+"\n"+stageSchema+"\n"+calendarSchema+"\n"+workloadSchema); err != nil {
		return nil, fmt.Errorf("创建数据库表失败。%w", err)
	}
	var exists bool
	if err = tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM accounts WHERE role='admin')").Scan(&exists); err != nil {
		return nil, err
	}
	if !exists {
		hash, e := hashPassword(password)
		if e != nil {
			return nil, fmt.Errorf("首次启动请设置 SCHEDULER_ADMIN_PASSWORD。%w", e)
		}
		if _, err = tx.Exec(ctx, "INSERT INTO accounts(username,password_hash,role) VALUES('admin',$1,'admin')", hash); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *server) router(web string) http.Handler {
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	_ = r.SetTrustedProxies(nil)
	r.Use(gin.CustomRecoveryWithWriter(io.Discard, func(c *gin.Context, _ any) { fail(c, 500, "服务端处理失败") }))
	r.Use(func(c *gin.Context) {
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("Content-Security-Policy", "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'self' data:; object-src 'none'")
		c.Header("Cache-Control", "no-store")
		// Only the packaged desktop client and the local Vite development server need CORS.
		switch origin := c.GetHeader("Origin"); origin {
		case "http://tauri.localhost", "https://tauri.localhost", "tauri://localhost", "http://127.0.0.1:1420":
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Vary", "Origin")
			c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type")
			c.Header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			if c.Request.Method == "OPTIONS" {
				c.AbortWithStatus(204)
				return
			}
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4<<20)
		c.Next()
	})
	if web != "" {
		r.StaticFile("/", filepath.Join(web, "index.html"))
		r.Static("/assets", filepath.Join(web, "assets"))
	}
	r.GET("/healthz", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
		defer cancel()
		if err := s.db.Ping(ctx); err != nil {
			fail(c, 503, "数据库不可用")
			return
		}
		c.JSON(200, gin.H{"status": "ok", "version": "0.10.0"})
	})
	api := r.Group("/api/v1")
	api.POST("/login", s.login)
	api.Use(s.authenticate)
	api.POST("/logout", s.logout)
	me := api.Group("/me", personalOnly)
	me.GET("/portal", s.portal)
	me.GET("/notifications", s.notifications)
	me.POST("/notifications/:notice/read", s.readNotice)
	me.GET("/requests", teacherOnly, s.myRequests)
	me.POST("/requests", teacherOnly, s.submitRequest)
	me.POST("/requests/:request/withdraw", teacherOnly, s.withdrawRequest)

	s.workloadRoutes(api)
	api.Use(staffOnly)
	s.calendarRoutes(api)
	api.GET("/schools/:school/requests/count", s.authorizeSchool, canEdit, s.pendingCount)
	api.GET("/schools/:school/requests", s.authorizeSchool, canEdit, s.schoolRequests)
	api.POST("/schools/:school/requests/:request/reject", s.authorizeSchool, canEdit, s.rejectRequest)
	api.GET("/sample", func(c *gin.Context) { raw(c, s.sample) })
	api.GET("/schools", s.schools)
	api.POST("/schools", adminOnly, s.createSchool)
	api.POST("/schools/:school/departments", adminOnly, s.createDepartment)
	api.GET("/users", adminOnly, s.users)
	api.POST("/users", adminOnly, s.createUser)
	api.POST("/users/role", adminOnly, s.changeRole)
	api.POST("/users/access", adminOnly, s.setDepartmentAccess)
	joint := api.Group("/schools/:school/joint", s.authorizeSchool, schoolWide)
	joint.GET("", s.jointCurrent)
	joint.POST("/preview", canEdit, s.jointPreview)
	joint.POST("/apply", canEdit, s.jointApply)
	d := api.Group("/departments/:department", s.authorizeDepartment)
	d.GET("/requests", s.departmentRequests)
	d.POST("/requests/:request/review", s.reviewDepartment)
	d.GET("/history", s.history)
	d.GET("/plans/:version", s.load)
	d.Use(canEdit)
	d.POST("/jobs", s.submit)
	d.GET("/jobs/:job", s.job)
	d.POST("/inspect", s.inspect)
	d.POST("/restore", s.restore)
	d.POST("/workbook/export", s.exportSheet)
	d.POST("/workbook/import", s.importSheet)
	return r
}

func fail(c *gin.Context, status int, message string) {
	c.AbortWithStatusJSON(status, gin.H{"error": message})
}
func raw(c *gin.Context, value []byte) { c.Data(200, "application/json; charset=utf-8", value) }
func problem(c *gin.Context, err error) {
	var pg *pgconn.PgError
	if errors.Is(err, errCalendarChanged) || errors.Is(err, errStagePending) || errors.Is(err, errCalendarLength) || errors.Is(err, errRequestChanged) || errors.Is(err, errCampusChanged) || errors.Is(err, errPreviewGone) || errors.Is(err, errJointConflict) {
		fail(c, 409, err.Error())
		return
	}
	if errors.Is(err, errReadOnly) {
		fail(c, 403, errReadOnly.Error())
		return
	}
	if errors.Is(err, errChanged) {
		fail(c, 409, errChanged.Error())
		return
	}
	if errors.As(err, &pg) {
		switch pg.Code {
		case "23505":
			if pg.ConstraintName == "personal_identity" {
				fail(c, 409, "该教师或学号已有个人账号")
				return
			}
			fail(c, 409, "该名称已存在")
			return
		case "23503":
			fail(c, 404, "未找到指定学校或学院")
			return
		case "22P05", "22021", "22023", "22003":
			fail(c, 400, "数据包含无效字符或数值")
			return
		}
	}
	log.Printf("request failed: %s %s (%T)", c.Request.Method, c.FullPath(), err)
	fail(c, 500, "无法完成数据库操作，请稍后重试")
}
func read(c *gin.Context, obj any) bool {
	if c.ContentType() != "application/json" {
		fail(c, 415, "请发送 JSON 数据")
		return false
	}
	dec := json.NewDecoder(c.Request.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(obj); err != nil || dec.Decode(new(any)) != io.EOF {
		fail(c, 400, "请检查 JSON 格式、字段及文件大小（最多 4 MiB）")
		return false
	}
	return true
}
func idParam(c *gin.Context, name string) (int64, bool) {
	id, err := strconv.ParseInt(c.Param(name), 10, 64)
	if err != nil || id < 1 {
		fail(c, 400, "编号无效")
		return 0, false
	}
	return id, true
}
func tokenDigest(token string) []byte {
	sum := sha256.Sum256([]byte(strings.TrimPrefix(token, "Bearer ")))
	return sum[:]
}
