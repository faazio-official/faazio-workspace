package server

import (
	"context"
	"encoding/json"

	"github.com/faazio/server/gateway/internal/platform/db"
)

// grantLimits adapts the 0179 grant_limits column for the approvals gate, which needs the
// requester's amount cap without importing the hierarchy store (the gate stays a security
// middleware, not a second auth store).
type grantLimits struct{ pool *db.Pool }

// GrantLimit returns one integer limit from the user's grant. A missing row, missing pool or absent
// key reports false so the caller applies no cap (the route's own capability gate still applies).
func (g grantLimits) GrantLimit(ctx context.Context, userID, key string) (int64, bool) {
	if g.pool == nil || userID == "" {
		return 0, false
	}
	var raw []byte
	if err := g.pool.QueryRow(ctx, `select grant_limits from admins.portal_users where user_id = $1 and deleted_at is null`, userID).Scan(&raw); err != nil {
		return 0, false
	}
	var limits map[string]any
	if json.Unmarshal(raw, &limits) != nil {
		return 0, false
	}
	switch n := limits[key].(type) {
	case float64:
		return int64(n), true
	case json.Number:
		i, err := n.Int64()
		return i, err == nil
	}
	return 0, false
}
