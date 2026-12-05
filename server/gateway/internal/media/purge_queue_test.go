package media

import (
	"context"
	"errors"
	"testing"
)

type fakeQueueStore struct {
	objects []PurgeObject
	deleted []string
	listErr error
	delErr  error
	limit   int
}

func (f *fakeQueueStore) QueuedPurges(_ context.Context, limit int) ([]PurgeObject, error) {
	f.limit = limit
	return f.objects, f.listErr
}

func (f *fakeQueueStore) DeleteQueuedPurge(_ context.Context, bucket, key string) error {
	if f.delErr != nil {
		return f.delErr
	}
	f.deleted = append(f.deleted, bucket+"/"+key)
	return nil
}

func TestPurgeQueueDrainerDeletesObjectsAndRows(t *testing.T) {
	store := &fakeQueueStore{objects: []PurgeObject{
		{Bucket: "b", Key: "k/1"},
		{Bucket: "b", Key: "k/2"},
	}}
	signer := &fakeSigner{enabled: true}
	d := NewPurgeQueueDrainer(store, signer, nil)

	n, err := d.DrainOnce(context.Background())
	if err != nil {
		t.Fatalf("DrainOnce: %v", err)
	}
	if n != 2 || len(signer.deleted) != 2 || len(store.deleted) != 2 {
		t.Fatalf("n=%d signer=%v rows=%v", n, signer.deleted, store.deleted)
	}
	if store.limit != purgeQueueBatch {
		t.Fatalf("limit = %d, want %d", store.limit, purgeQueueBatch)
	}
}

func TestPurgeQueueDrainerKeepsRowWhenObjectDeleteFails(t *testing.T) {
	store := &fakeQueueStore{objects: []PurgeObject{{Bucket: "b", Key: "k"}}}
	d := NewPurgeQueueDrainer(store, &fakeSigner{enabled: true, err: errors.New("r2 down")}, nil)

	n, err := d.DrainOnce(context.Background())
	if err != nil {
		t.Fatalf("DrainOnce: %v", err)
	}
	if n != 0 || len(store.deleted) != 0 {
		t.Fatalf("expected queue row to survive a failed delete; n=%d rows=%v", n, store.deleted)
	}
}

func TestPurgeQueueDrainerDisabled(t *testing.T) {
	if NewPurgeQueueDrainer(nil, nil, nil).Enabled() {
		t.Fatal("drainer with nil repo/signer must be disabled")
	}
	if _, err := NewPurgeQueueDrainer(nil, nil, nil).DrainOnce(context.Background()); !errors.Is(err, ErrGCUnavailable) {
		t.Fatalf("DrainOnce err = %v, want ErrGCUnavailable", err)
	}
}
