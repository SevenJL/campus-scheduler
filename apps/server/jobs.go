package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

type jobInput struct {
	School   json.RawMessage `json:"school"`
	Previous json.RawMessage `json:"previous"`
	Base     *int64          `json:"base_version"`
}
type claim struct {
	id, dept int64
	attempt  int
	author   string
	base     *int64
	request  json.RawMessage
}

var errFull = errors.New("本学院排队任务过多，请稍后再试")

func (s *server) submit(c *gin.Context) {
	var input jobInput
	if !read(c, &input) {
		return
	}
	if len(input.School) == 0 || input.School[0] != '{' {
		fail(c, 400, "缺少学校配置")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
	defer cancel()
	var id int64
	dept := department(c)
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if err := checkVersion(ctx, tx, dept, input.Base); err != nil {
			return err
		}
		var active int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM jobs WHERE department_id=$1 AND status IN ('queued','running')`, dept).Scan(&active); err != nil {
			return err
		}
		if active >= 8 {
			return errFull
		}
		return tx.QueryRow(ctx, `INSERT INTO jobs(department_id,author,base_version,request)
            VALUES($1,$2,$3,$4) RETURNING id`, dept, viewer(c).Username, input.Base, input).Scan(&id)
	})
	if errors.Is(err, errFull) {
		fail(c, 429, err.Error())
		return
	}
	if err != nil {
		problem(c, err)
		return
	}
	select {
	case s.wake <- struct{}{}:
	default:
	}
	c.JSON(202, gin.H{"id": id, "status": "queued"})
}

func (s *server) job(c *gin.Context) {
	id, ok := idParam(c, "job")
	if !ok {
		return
	}
	var status string
	var result json.RawMessage
	var message *string
	err := s.db.QueryRow(c.Request.Context(), `SELECT status,result,error FROM jobs WHERE id=$1 AND department_id=$2`,
		id, department(c)).Scan(&status, &result, &message)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(c, 404, "任务不存在或已过期")
		return
	}
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, gin.H{"id": id, "status": status, "project": result, "error": message})
}

// Atomically claim one request. A worker lost to a crash can be replaced after
// one minute. The attempt counter prevents a stale worker from publishing results.
func (s *server) claimJob(ctx context.Context) (claim, error) {
	var j claim
	err := s.db.QueryRow(ctx, `WITH candidate AS (
        SELECT id FROM jobs WHERE status='queued' OR (status='running' AND started_at<now()-interval '1 minute')
        ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE jobs j SET status='running',started_at=clock_timestamp(),attempt=attempt+1
      FROM candidate c WHERE c.id=j.id RETURNING j.id,department_id,author,base_version,request,attempt`).
		Scan(&j.id, &j.dept, &j.author, &j.base, &j.request, &j.attempt)
	return j, err
}

func (s *server) consume(ctx context.Context, j claim) {
	var input jobInput
	var p project
	var guard planGuard
	var err error
	switch {
	case j.attempt > 3:
		err = errors.New("任务反复中断，请重新提交")
	case json.Unmarshal(j.request, &input) != nil:
		err = errors.New("排课数据格式有误")
	default:
		work, stop := context.WithTimeout(ctx, 48*time.Second)
		defer stop()
		p, err = s.plan(work, engineInput{Action: "solve", School: input.School, Previous: input.Previous})
		if err == nil {
			guard, err = s.preparePlan(work, j.dept, j.base, &p, true)
			if err != nil && !errors.Is(err, errJointConflict) && !errors.Is(err, errChanged) {
				err = errors.New("无法核对其他学院当前课表，请稍后重试")
			}
		}
	}
	if ctx.Err() != nil {
		return
	}
	save, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	if err == nil {
		err = pgx.BeginFunc(save, s.db, func(tx pgx.Tx) error {
			var current int
			if e := tx.QueryRow(save, "SELECT attempt FROM jobs WHERE id=$1 AND status='running' FOR UPDATE", j.id).Scan(&current); e != nil {
				return e
			}
			if current != j.attempt {
				return nil
			}
			if e := persist(save, tx, j.dept, j.author, j.base, &p, guard); e != nil {
				return e
			}
			_, e := tx.Exec(save, "UPDATE jobs SET status='succeeded',result=$2,request=NULL WHERE id=$1", j.id, p)
			return e
		})
		if err != nil && !errors.Is(err, errChanged) && !errors.Is(err, errReadOnly) && !errors.Is(err, errCampusChanged) {
			log.Printf("job %d commit failed (%T)", j.id, err)
			err = errors.New("未能保存本次结果，请重新打开学院检查最新课表")
		}
	}
	if err != nil {
		if _, e := s.db.Exec(save, `UPDATE jobs SET status='failed', error=$3, request=NULL WHERE id=$1 AND attempt=$2 AND status='running'`, j.id, j.attempt, err.Error()); e != nil {
			log.Printf("job %d completion deferred (%T)", j.id, e)
		}
	}
	// Keep a bounded polling window, independently of the 30-version history.
	_, _ = s.db.Exec(save, `DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE department_id=$1
        AND status IN ('succeeded','failed') ORDER BY id DESC OFFSET 30)`, j.dept)
}

func (s *server) worker(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	var cleanup time.Time
	for ctx.Err() == nil {
		probe, cancel := context.WithTimeout(ctx, 5*time.Second)
		if time.Now().After(cleanup) {
			_, _ = s.db.Exec(probe, "DELETE FROM joint_previews WHERE expires_at<=now()")
			cleanup = time.Now().Add(5 * time.Minute)
		}
		j, err := s.claimJob(probe)
		cancel()
		if err == nil {
			s.consume(ctx, j)
			continue
		}
		if !errors.Is(err, pgx.ErrNoRows) && ctx.Err() == nil {
			log.Printf("queue unavailable (%T)", err)
		}
		select {
		case <-s.wake:
		case <-ticker.C:
		case <-ctx.Done():
			return
		}
	}
}
