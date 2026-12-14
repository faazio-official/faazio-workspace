package search

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/db"
)

// queryLogTimeout bounds one best-effort insert so a slow database can never pile up goroutines.
const queryLogTimeout = 5 * time.Second

// QueryLog writes the customer's search keywords to analytics.user_search_logs (0223). The Super
// Admin User 360 page reads them grouped by vertical, so the row is written for every keyword
// search — a miss (zero results) is logged too, because an unanswered query is the most useful
// signal. Logging is best-effort: it runs off the request path and a failure is only logged.
type QueryLog struct {
	pool *db.Pool
}

// NewQueryLog builds the search log writer. A nil pool disables logging.
func NewQueryLog(pool *db.Pool) *QueryLog { return &QueryLog{pool: pool} }

// Log records one search. It never blocks the caller: the insert runs in its own goroutine with a
// fresh background context, so a cancelled request cannot lose the row and cannot fail the search.
func (l *QueryLog) Log(vertical, query, district, userID string) {
	if l == nil || l.pool == nil {
		return
	}
	query = strings.ToLower(strings.TrimSpace(query))
	if query == "" {
		return
	}
	switch vertical {
	case "MART", "FOOD", "PHARMA", "ALL":
	default:
		vertical = "ALL"
	}
	if len(query) > 200 {
		query = query[:200]
	}
	if len(district) > 32 {
		district = district[:32]
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), queryLogTimeout)
		defer cancel()
		if _, err := l.pool.Exec(ctx, `
			insert into analytics.user_search_logs (user_id, vertical, query_norm, district_code)
			values ($1, $2, $3, $4)`, userID, vertical, query, district); err != nil {
			slog.Warn("search: query log insert failed", "vertical", vertical, "err", err)
		}
	}()
}

// verticalCode maps an app filter to the analytics vertical ('ALL' for a global search).
func verticalCode(app string) string {
	switch app {
	case "MART", "FOOD", "PHARMA":
		return app
	default:
		return "ALL"
	}
}
