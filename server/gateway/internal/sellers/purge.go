// Seller deletion drainer. A seller parked in PENDING_DELETION by the Super Admin stays readable but
// cannot sell; once their last live order reaches a terminal status the whole account is purged
// (0193). The terminal-order event triggers a drain inline, and this worker retries every
// drainInterval so a missed event can never strand an account.
package sellers

import (
	"context"
	"log/slog"
	"time"
)

// drainInterval is how often the stranded-deletion sweep runs. Minutes matter here: the seller's
// storefront and catalogue are already hidden, so the sweep only bounds how long orphan rows live.
const drainInterval = 5 * time.Minute

// Drainer purges queued seller deletions whose live orders have all finished.
type Drainer struct {
	repo   *Repo
	every  time.Duration
	logger *slog.Logger
}

// NewDrainer builds the deletion drainer. A nil repo disables it.
func NewDrainer(repo *Repo, every time.Duration, logger *slog.Logger) *Drainer {
	if logger == nil {
		logger = slog.Default()
	}
	if every <= 0 {
		every = drainInterval
	}
	return &Drainer{repo: repo, every: every, logger: logger}
}

// Enabled reports whether the drainer has a repo.
func (d *Drainer) Enabled() bool { return d != nil && d.repo != nil }

// DrainOnce purges every queued seller whose live orders are finished and returns the count.
func (d *Drainer) DrainOnce(ctx context.Context) (int, error) {
	if !d.Enabled() {
		return 0, nil
	}
	return d.repo.DrainPendingDeletions(ctx)
}

// Run blocks until ctx is cancelled, sweeping once per interval. Safe in a goroutine.
func (d *Drainer) Run(ctx context.Context) {
	if !d.Enabled() {
		return
	}
	d.logger.Info("seller deletion drain started", "interval", d.every.String())
	ticker := time.NewTicker(d.every)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			n, err := d.DrainOnce(ctx)
			if err != nil {
				d.logger.Warn("seller deletion drain failed", "err", err)
			} else if n > 0 {
				d.logger.Info("sellers purged", "count", n)
			}
		}
	}
}
