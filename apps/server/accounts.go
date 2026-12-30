package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"
)

type user struct {
	Username     string `json:"username"`
	Role         string `json:"role"`
	SchoolID     *int64 `json:"school_id"`
	Binding      string `json:"binding,omitempty"`
	DepartmentID *int64 `json:"department_id,omitempty"`
	Enabled      bool   `json:"enabled"`
}
type attempt struct {
	start time.Time
	count int
}

func viewer(c *gin.Context) user      { return c.MustGet("account").(user) }
func department(c *gin.Context) int64 { return c.MustGet("department").(int64) }
func adminOnly(c *gin.Context) {
	if viewer(c).Role != "admin" {
		fail(c, 403, "仅管理员可管理账号、学校和学院")
	}
}
func hashPassword(password string) ([]byte, error) {
	if utf8.RuneCountInString(strings.TrimSpace(password)) < 10 || len(password) > 72 {
		return nil, errors.New("密码至少 10 个非首尾空白字符，最多 72 字节")
	}
	return bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
}

// Limit expensive password checks without trusting forwarded IP headers.
func (s *server) allowLogin(ip string) bool {
	s.loginMu.Lock()
	defer s.loginMu.Unlock()
	now := time.Now()
	if len(s.attempts) > 2048 {
		for k, v := range s.attempts {
			if now.Sub(v.start) >= time.Minute {
				delete(s.attempts, k)
			}
		}
	}
	key := sha256.Sum256([]byte(ip))
	a, exists := s.attempts[key]
	if !exists && len(s.attempts) > 2048 {
		return false
	}
	if now.Sub(a.start) >= time.Minute {
		a = attempt{start: now}
	}
	a.count++
	s.attempts[key] = a
	return a.count <= 30
}
func (s *server) login(c *gin.Context) {
	if !s.allowLogin(c.ClientIP()) {
		fail(c, 429, "登录请求过于频繁，请稍后重试")
		return
	}
	var input struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
	if !read(c, &input) {
		return
	}
	ctx := c.Request.Context()
	var account user
	var hash []byte
	err := s.db.QueryRow(ctx, "SELECT username,role,school_id,coalesce(binding,''),department_id,enabled,password_hash FROM accounts WHERE username=$1 AND enabled", strings.TrimSpace(input.Username)).
		Scan(&account.Username, &account.Role, &account.SchoolID, &account.Binding, &account.DepartmentID, &account.Enabled, &hash)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		problem(c, err)
		return
	}
	if errors.Is(err, pgx.ErrNoRows) {
		// Spend the same password hashing cost for an unknown account.
		_, _ = bcrypt.GenerateFromPassword([]byte("invalid account"), bcrypt.DefaultCost)
		fail(c, 401, "账号或密码有误")
		return
	}
	if len(input.Password) > 72 || bcrypt.CompareHashAndPassword(hash, []byte(input.Password)) != nil {
		fail(c, 401, "账号或密码有误")
		return
	}
	var nonce [32]byte
	_, _ = rand.Read(nonce[:])
	token := base64.RawURLEncoding.EncodeToString(nonce[:])
	_, err = s.db.Exec(ctx, `WITH expired AS (DELETE FROM sessions WHERE expires_at<=now())
        INSERT INTO sessions(digest,username,expires_at) VALUES($1,$2,now()+interval '12 hours')`, tokenDigest(token), account.Username)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, gin.H{"token": token, "user": account})
}

func (s *server) authenticate(c *gin.Context) {
	header := c.GetHeader("Authorization")
	if !strings.HasPrefix(header, "Bearer ") || len(header) != 50 {
		fail(c, 401, "请先登录")
		return
	}
	var account user
	err := s.db.QueryRow(c.Request.Context(), `SELECT username,role,school_id,coalesce(binding,''),department_id,enabled FROM sessions JOIN accounts USING(username)
        WHERE digest=$1 AND expires_at>now() AND enabled`, tokenDigest(header)).Scan(&account.Username, &account.Role, &account.SchoolID, &account.Binding, &account.DepartmentID, &account.Enabled)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(c, 401, "登录已失效，请重新登录")
		return
	}
	if err != nil {
		problem(c, err)
		return
	}
	c.Set("account", account)
}
func (s *server) logout(c *gin.Context) {
	_, err := s.db.Exec(c.Request.Context(), "DELETE FROM sessions WHERE digest=$1", tokenDigest(c.GetHeader("Authorization")))
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, gin.H{})
}

func (s *server) authorizeDepartment(c *gin.Context) {
	id, ok := idParam(c, "department")
	if !ok {
		return
	}
	var granted bool
	err := s.db.QueryRow(c.Request.Context(), `SELECT EXISTS(SELECT 1 FROM departments WHERE id=$1 AND ($2::bigint IS NULL OR school_id=$2) AND ($3::bigint IS NULL OR id=$3))`, id, viewer(c).SchoolID, viewer(c).DepartmentID).Scan(&granted)
	if err != nil {
		problem(c, err)
		return
	}
	if !granted {
		fail(c, 404, "找不到该学院")
		return
	}
	c.Set("department", id)
}

func personalOnly(c *gin.Context) {
	switch viewer(c).Role {
	case "teacher", "student":
	default:
		fail(c, 403, "请使用教师或学生个人账号登录")
	}
}
func teacherOnly(c *gin.Context) {
	if viewer(c).Role != "teacher" {
		fail(c, 403, "仅教师可管理本人申请")
	}
}
func staffOnly(c *gin.Context) {
	switch viewer(c).Role {
	case "admin", "editor", "viewer", "department", "department_viewer":
	default:
		fail(c, 403, "个人账号只能访问本人课表和消息")
	}
}

func schoolWide(c *gin.Context) {
	if viewer(c).DepartmentID != nil {
		fail(c, 403, "学院账号仅能访问本院数据")
	}
}

func canEdit(c *gin.Context) {
	if role := viewer(c).Role; role != "admin" && role != "editor" {
		fail(c, 403, "当前账号只有查看权限")
	}
}

func (s *server) authorizeSchool(c *gin.Context) {
	id, ok := idParam(c, "school")
	if !ok {
		return
	}
	var allowed bool
	err := s.db.QueryRow(c.Request.Context(), `SELECT EXISTS(SELECT 1 FROM schools
        WHERE id=$1 AND ($2::bigint IS NULL OR id=$2))`, id, viewer(c).SchoolID).Scan(&allowed)
	if err != nil {
		problem(c, err)
		return
	}
	if !allowed {
		fail(c, 404, "找不到该学校")
		return
	}
	c.Set("school", id)
}

func (s *server) users(c *gin.Context) {
	rows, err := s.db.Query(c.Request.Context(), "SELECT username,role,school_id,coalesce(binding,''),department_id,enabled FROM accounts ORDER BY username")
	if err != nil {
		problem(c, err)
		return
	}
	result, err := pgx.CollectRows(rows, pgx.RowToStructByPos[user])
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, result)
}

func (s *server) createUser(c *gin.Context) {
	var input struct {
		user
		Password string `json:"password"`
	}
	if !read(c, &input) {
		return
	}
	input.Username = strings.TrimSpace(input.Username)
	personal := input.Role == "teacher" || input.Role == "student"
	scoped := input.Role == "department" || input.Role == "department_viewer"
	input.Enabled = true
	length := utf8.RuneCountInString(input.Username)
	if length < 2 || length > 60 || input.SchoolID == nil || *input.SchoolID < 1 ||
		(!personal && !scoped && input.Role != "editor" && input.Role != "viewer") || strings.ContainsRune(input.Username+input.Binding, 0) {
		fail(c, 400, "请指定学校、访问权限及 2 至 60 字的账号")
		return
	}
	if scoped != (input.DepartmentID != nil) || (scoped && *input.DepartmentID < 1) {
		fail(c, 400, "仅学院教务和学院只读账号需指定所属学院")
		return
	}
	if personal != (input.Binding != "") || (personal && strings.TrimSpace(input.Binding) == "") {
		fail(c, 400, "仅教师和学生账号需要绑定教师姓名或匿名学号")
		return
	}
	hash, err := hashPassword(input.Password)
	if err != nil {
		fail(c, 400, err.Error())
		return
	}
	ctx := c.Request.Context()
	// Restrict new personal accounts to identifiers in the school's current plans.
	tag, err := s.db.Exec(ctx, `INSERT INTO accounts(username,role,school_id,password_hash,binding,department_id)
		SELECT $1,$2,$3,$4,nullif($5::text,''),$6
		WHERE $5='' OR EXISTS (
			SELECT FROM departments d CROSS JOIN LATERAL
				(SELECT school FROM plans WHERE department_id=d.id ORDER BY id DESC LIMIT 1) p
			WHERE d.school_id=$3 AND CASE WHEN $2='teacher'
				THEN p.school->'teachers' @> jsonb_build_array(jsonb_build_object('name',$5::text))
				ELSE p.school->'students' @> jsonb_build_array(jsonb_build_object('id',$5::text))
			END)`, input.Username, input.Role, input.SchoolID, hash, input.Binding, input.DepartmentID)
	if err == nil && tag.RowsAffected() == 0 {
		fail(c, 422, "本校最新课表中找不到对应教师姓名或匿名学号，请先保存学院数据并核对绑定信息")
		return
	}
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(201, input.user)
}

// A role change and invalidation of existing sessions must commit together.
func (s *server) changeRole(c *gin.Context) {
	var target user
	if !read(c, &target) {
		return
	}
	if target.DepartmentID != nil || target.Binding != "" || target.SchoolID == nil || (target.Role != "viewer" && target.Role != "editor") {
		fail(c, 400, "只能调整本校排课员与只读账号的权限")
		return
	}
	var name string
	err := s.db.QueryRow(c.Request.Context(), `WITH changed AS (
		UPDATE accounts SET role=$1 WHERE username=$2 AND school_id=$3 AND role IN ('editor','viewer') AND role<>$1
		RETURNING username
	), revoked AS (
		DELETE FROM sessions USING changed WHERE sessions.username=changed.username
	) SELECT username FROM changed`, target.Role, target.Username, target.SchoolID).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(c, 409, "账号或权限已变更，请刷新列表后重试")
		return
	}
	if err != nil {
		problem(c, err)
		return
	}
	target.Enabled = true
	c.JSON(200, target)
}

// Disable or restore a scoped account without reassigning historical reviews.
// Approval nodes always stay with the department, including while it is unstaffed.
func (s *server) setDepartmentAccess(c *gin.Context) {
	var input struct {
		Username     string `json:"username"`
		SchoolID     int64  `json:"school_id"`
		DepartmentID int64  `json:"department_id"`
		Enabled      *bool  `json:"enabled"`
	}
	if !read(c, &input) {
		return
	}
	if input.Enabled == nil || input.DepartmentID < 1 || input.SchoolID < 1 {
		fail(c, 400, "请核对学院账号及启停状态")
		return
	}
	var u user
	err := s.db.QueryRow(c.Request.Context(), `WITH changed AS (
		UPDATE accounts SET enabled=$4 WHERE username=$1 AND school_id=$2 AND department_id=$3
		AND role IN ('department','department_viewer') AND enabled<>$4
		RETURNING username,role,school_id,department_id,enabled
	), revoked AS (
		DELETE FROM sessions USING changed WHERE sessions.username=changed.username
	) SELECT * FROM changed`, input.Username, input.SchoolID, input.DepartmentID, *input.Enabled).Scan(&u.Username, &u.Role, &u.SchoolID, &u.DepartmentID, &u.Enabled)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(c, 409, "学院账号或状态已变化，请刷新后重试")
		return
	}
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, u)
}

func (s *server) schools(c *gin.Context) {
	var result []byte
	err := s.db.QueryRow(c.Request.Context(), `SELECT coalesce(jsonb_agg(item ORDER BY id),'[]') FROM (
        SELECT s.id,jsonb_build_object('id',s.id,'name',s.name,'departments',
            coalesce(jsonb_agg(jsonb_build_object('id',d.id,'name',d.name) ORDER BY d.id)
                FILTER (WHERE d.id IS NOT NULL),'[]')) AS item
        FROM schools s LEFT JOIN departments d ON d.school_id=s.id AND ($2::bigint IS NULL OR d.id=$2)
        WHERE ($1::bigint IS NULL OR s.id=$1) GROUP BY s.id) a`, viewer(c).SchoolID, viewer(c).DepartmentID).Scan(&result)
	if err != nil {
		problem(c, err)
		return
	}
	raw(c, result)
}
func entityName(c *gin.Context) string {
	var input struct {
		Name string `json:"name"`
	}
	if !read(c, &input) {
		return ""
	}
	name := strings.TrimSpace(input.Name)
	if name == "" || utf8.RuneCountInString(name) > 100 {
		fail(c, 400, "名称需要 1 至 100 个字符")
		return ""
	}
	return name
}
func (s *server) createSchool(c *gin.Context) {
	name := entityName(c)
	if name == "" {
		return
	}
	var id int64
	err := s.db.QueryRow(c.Request.Context(), "INSERT INTO schools(name) VALUES($1) RETURNING id", name).Scan(&id)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(201, gin.H{"id": id, "name": name, "departments": []any{}})
}
func (s *server) createDepartment(c *gin.Context) {
	school, ok := idParam(c, "school")
	if !ok {
		return
	}
	name := entityName(c)
	if name == "" {
		return
	}
	var id int64
	err := s.db.QueryRow(c.Request.Context(), "INSERT INTO departments(school_id,name) VALUES($1,$2) RETURNING id", school, name).Scan(&id)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(201, gin.H{"id": id, "name": name})
}
