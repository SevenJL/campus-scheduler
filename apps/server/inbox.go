package main

import (
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

type notice struct {
	ID        int64      `json:"id"`
	Title     string     `json:"title"`
	Body      string     `json:"body"`
	CreatedAt time.Time  `json:"created_at"`
	ReadAt    *time.Time `json:"read_at"`
}

func (s *server) notifications(c *gin.Context) {
	// Keep all unread notices accessible even after a long absence.
	rows, err := s.db.Query(c.Request.Context(), `SELECT id,title,body,created_at,read_at FROM notifications
		WHERE username=$1 AND (read_at IS NULL OR id IN
			(SELECT id FROM notifications WHERE username=$1 AND read_at IS NOT NULL ORDER BY id DESC LIMIT 100))
		ORDER BY id DESC`, viewer(c).Username)
	if err != nil {
		problem(c, err)
		return
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[notice])
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, items)
}

func (s *server) readNotice(c *gin.Context) {
	id, ok := idParam(c, "notice")
	if !ok {
		return
	}
	tag, err := s.db.Exec(c.Request.Context(), "UPDATE notifications SET read_at=coalesce(read_at,now()) WHERE id=$1 AND username=$2", id, viewer(c).Username)
	if err != nil {
		problem(c, err)
		return
	}
	if tag.RowsAffected() != 1 {
		fail(c, 404, "未找到这条消息")
		return
	}
	c.JSON(200, gin.H{})
}
