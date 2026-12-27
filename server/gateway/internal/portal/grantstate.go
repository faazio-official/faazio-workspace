package portal

import (
	"context"
	"errors"

	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/jackc/pgx/v5"
)

// GrantSnapshot is the cached live grant state of one portal login: the grant_version the next
// token mints from and whether the credential is still active.
type GrantSnapshot struct {
	Version int  `json:"v"`
	Active  bool `json:"a"`
}

// GrantState answers the auth middleware's grant_version check from a 2 s Valkey snapshot, falling
// back to one indexed primary-key read. The hierarchy repo invalidates the key the moment a grant
// is created, edited, paused or deleted, so a revoked capability blocks the very next request
// (401 token_stale → the portal refreshes silently) instead of waiting for the token to expire.
type GrantState struct {
	repo  *Repo
	cache *cache.Cache
}

// NewGrantState wires the reader. A nil cache degrades to a live PK read on every request (still
// correct, just one row read per call); a nil repo degrades to "trust the token".
func NewGrantState(repo *Repo, c *cache.Cache) *GrantState {
	return &GrantState{repo: repo, cache: c}
}

// GrantState returns the live grant_version, the active flag and whether the row exists. A read
// error reports found=false so a transient DB blip never signs an operator out mid-shift.
func (g *GrantState) GrantState(ctx context.Context, userID string) (grantVersion int, active bool, found bool, err error) {
	if g == nil || g.repo == nil || userID == "" {
		return 0, false, false, nil
	}
	key := cache.PortalGrant(userID)
	if g.cache != nil && g.cache.Enabled() {
		var snap GrantSnapshot
		if g.cache.GetJSON(ctx, key, &snap) {
			return snap.Version, snap.Active, true, nil
		}
	}
	version, isActive, ok, qerr := g.repo.GrantSnapshot(ctx, userID)
	if qerr != nil || !ok {
		return 0, false, false, qerr
	}
	if g.cache != nil && g.cache.Enabled() {
		g.cache.SetJSON(ctx, key, GrantSnapshot{Version: version, Active: isActive}, cache.TTLPortalGrant)
	}
	return version, isActive, true, nil
}

// GrantSnapshot reads one login's live grant_version + active flag (the token-staleness check).
// A trashed or missing row reports found=false; the middleware then leaves the token alone so a
// soft-deleted login is not signed out twice.
//
// A delegated login (parent_user_id set) inherits its parent's liveness and grant_version: pausing
// or retuning the parent cascades to every child session immediately, and a child whose parent is
// gone is inactive rather than silently trusted.
func (r *Repo) GrantSnapshot(ctx context.Context, userID string) (version int, active, found bool, err error) {
	if err := r.ready(); err != nil {
		return 0, false, false, err
	}
	err = r.pool.QueryRow(ctx, `
		select greatest(u.grant_version, coalesce(p.grant_version, 0)),
		       (u.active and (u.parent_user_id is null or coalesce(p.active, false)))
		  from admins.portal_users u
		  left join admins.portal_users p
		    on p.user_id = u.parent_user_id and p.deleted_at is null
		 where u.user_id = $1 and u.deleted_at is null`, userID).Scan(&version, &active)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, false, nil
	}
	if err != nil {
		return 0, false, false, err
	}
	return version, active, true, nil
}
