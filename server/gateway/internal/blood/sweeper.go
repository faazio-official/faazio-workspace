// Expiry sweeper. A blood request carries the requester's chosen shelf life (1, 2, 5 or 7 days);
// once it passes, the row — and the contact/address PII on it — must leave the database, not just
// disappear from the board. `Requests` already hides expired rows on read, so this worker is what
// makes deletion durable without depending on pg_cron being enabled on the database.
//
// It mirrors media.Sweeper: a small interface keeps the loop unit-testable with a fake store.
// Reference: docs/architecture/db-schema.md §blood, monolith-breakdown.md (§3 workers).
package blood

import (
	"context"
	"log/slog"
	"time"
)

const (
	// DefaultPurgeInterval is how often the sweeper runs. Requests expire on whole days, so hourly is
	// far finer than needed while staying cheap (one indexed delete probe).
	DefaultPurgeInterval = time.Hour
	// purgeBatch bounds one pass so a backlog drains in chunks instead of one long lock.
	purgeBatch = 500
)

// purgeStore is the slice of Repo the sweeper needs.
type purgeStore interface {
	PurgeExpired(ctx context.Context, limit int) (int64, error)
}

// Sweeper deletes expired blood requests on an interval.
type Sweeper struct {
	store    purgeStore
	interval time.Duration
	logger   *slog.Logger
}

// NewSweeper builds an expiry sweeper. A nil store disables it (SweepOnce is a no-op).
func NewSweeper(store purgeStore, logger *slog.Logger) *Sweeper {
	if logger == nil {
		logger = slog.Default()
	}
	return &Sweeper{store: store, interval: DefaultPurgeInterval, logger: logger}
}

// Enabled reports whether the sweeper has a store.
func (s *Sweeper) Enabled() bool { return s != nil && s.store != nil }

// SweepOnce runs one purge pass and returns how many rows were deleted.
func (s *Sweeper) SweepOnce(ctx context.Context) (int64, error) {
	if !s.Enabled() {
		return 0, nil
	}
	return s.store.PurgeExpired(ctx, purgeBatch)
}

// Run blocks until ctx is cancelled, sweeping each tick. Safe to call in a goroutine.
func (s *Sweeper) Run(ctx context.Context) {
	if !s.Enabled() {
		s.logger.Info("blood expiry sweeper disabled (no store)")
		return
	}
	s.logger.Info("blood expiry sweeper started", "interval", s.interval.String())
	ticker := time.NewTicker(s.interval)
	defer ticker.Stop()
	// Sweep once at boot so a restart after downtime clears the backlog immediately.
	if n, err := s.SweepOnce(ctx); err != nil {
		s.logger.Warn("blood expiry sweep failed", "err", err)
	} else if n > 0 {
		s.logger.Info("blood requests expired", "count", n)
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if n, err := s.SweepOnce(ctx); err != nil {
				s.logger.Warn("blood expiry sweep failed", "err", err)
			} else if n > 0 {
				s.logger.Info("blood requests expired", "count", n)
			}
		}
	}
}
