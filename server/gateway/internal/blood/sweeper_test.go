package blood

import (
	"context"
	"errors"
	"testing"
)

// fakePurgeStore records calls so the sweeper's contract can be checked without a database.
type fakePurgeStore struct {
	calls  int
	limit  int
	rows   int64
	err    error
	onCall func()
}

func (f *fakePurgeStore) PurgeExpired(_ context.Context, limit int) (int64, error) {
	f.calls++
	f.limit = limit
	if f.onCall != nil {
		f.onCall()
	}
	return f.rows, f.err
}

func TestSweeperPurgesWithBatchLimit(t *testing.T) {
	store := &fakePurgeStore{rows: 3}
	s := NewSweeper(store, nil)

	n, err := s.SweepOnce(context.Background())
	if err != nil {
		t.Fatalf("SweepOnce: %v", err)
	}
	if n != 3 {
		t.Fatalf("deleted = %d, want 3", n)
	}
	if store.calls != 1 {
		t.Fatalf("store calls = %d, want 1", store.calls)
	}
	if store.limit != purgeBatch {
		t.Fatalf("batch limit = %d, want %d", store.limit, purgeBatch)
	}
}

// A nil store means "no database configured": the sweeper must stay a no-op rather than panic, the
// same way the media GC sweeper disables itself.
func TestSweeperDisabledWithoutStore(t *testing.T) {
	s := NewSweeper(nil, nil)
	if s.Enabled() {
		t.Fatal("Enabled() must be false without a store")
	}
	if n, err := s.SweepOnce(context.Background()); n != 0 || err != nil {
		t.Fatalf("disabled SweepOnce = (%d, %v), want (0, nil)", n, err)
	}
}

// A sweep error must surface to the caller so Run can log it, and must not be swallowed.
func TestSweeperPropagatesError(t *testing.T) {
	boom := errors.New("boom")
	s := NewSweeper(&fakePurgeStore{err: boom}, nil)
	if _, err := s.SweepOnce(context.Background()); !errors.Is(err, boom) {
		t.Fatalf("err = %v, want %v", err, boom)
	}
}

// Run must sweep immediately on start (so a restart after downtime clears the backlog) and stop on
// cancellation instead of leaking the goroutine.
func TestSweeperRunSweepsOnStartAndStops(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	store := &fakePurgeStore{rows: 1, onCall: func() { cancel() }}
	go func() {
		defer close(done)
		NewSweeper(store, nil).Run(ctx)
	}()
	<-done
	if store.calls != 1 {
		t.Fatalf("boot sweep calls = %d, want 1", store.calls)
	}
}
