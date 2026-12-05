package media

import (
	"context"
	"log/slog"
	"time"
)

const (
	// purgeQueueInterval bounds how long a seller-purged object waits in R2 after its DB row is gone.
	purgeQueueInterval = time.Minute
	purgeQueueBatch    = 200
)

// purgeQueueStore is the slice of Repo the purge-queue worker needs.
type purgeQueueStore interface {
	QueuedPurges(ctx context.Context, limit int) ([]PurgeObject, error)
	DeleteQueuedPurge(ctx context.Context, bucket, key string) error
}

// PurgeQueueDrainer deletes R2 objects queued by a seller purge. The seller purge is a pure Postgres
// transaction (it cannot call R2), so this worker is the durable second half.
type PurgeQueueDrainer struct {
	repo     purgeQueueStore
	signer   gcSigner
	interval time.Duration
	batch    int
	logger   *slog.Logger
}

// NewPurgeQueueDrainer builds the worker. A nil repo or disabled signer disables it.
func NewPurgeQueueDrainer(repo purgeQueueStore, signer gcSigner, logger *slog.Logger) *PurgeQueueDrainer {
	if logger == nil {
		logger = slog.Default()
	}
	return &PurgeQueueDrainer{
		repo: repo, signer: signer,
		interval: purgeQueueInterval, batch: purgeQueueBatch, logger: logger,
	}
}

// Enabled reports whether the worker can make R2 deletes.
func (d *PurgeQueueDrainer) Enabled() bool {
	return d != nil && d.repo != nil && d.signer != nil && d.signer.Enabled()
}

// DrainOnce deletes one batch of queued R2 objects. A per-object failure leaves its queue row for the
// next pass.
func (d *PurgeQueueDrainer) DrainOnce(ctx context.Context) (int, error) {
	if !d.Enabled() {
		return 0, ErrGCUnavailable
	}
	objects, err := d.repo.QueuedPurges(ctx, d.batch)
	if err != nil {
		return 0, err
	}
	deleted := 0
	for _, obj := range objects {
		if err := ctx.Err(); err != nil {
			return deleted, err
		}
		if err := d.signer.DeleteObject(ctx, obj.Bucket, obj.Key); err != nil {
			d.logger.Warn("media purge queue: r2 delete failed", "bucket", obj.Bucket, "key", obj.Key, "err", err)
			continue
		}
		if err := d.repo.DeleteQueuedPurge(ctx, obj.Bucket, obj.Key); err != nil {
			d.logger.Warn("media purge queue: row delete failed", "bucket", obj.Bucket, "key", obj.Key, "err", err)
			continue
		}
		deleted++
	}
	return deleted, nil
}

// Run blocks until ctx is cancelled, draining once per interval.
func (d *PurgeQueueDrainer) Run(ctx context.Context) {
	if !d.Enabled() {
		d.logger.Info("media purge queue disabled (r2 not configured)")
		return
	}
	d.logger.Info("media purge queue started", "interval", d.interval.String())
	ticker := time.NewTicker(d.interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			n, err := d.DrainOnce(ctx)
			if err != nil {
				d.logger.Warn("media purge queue failed", "err", err)
			} else if n > 0 {
				d.logger.Info("media purge queue drained", "count", n)
			}
		}
	}
}
