package approvals

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/go-chi/chi/v5"
)

func TestUnknownActionRejectedBeforeTouchingTheStore(t *testing.T) {
	store := NewStore(nil, Registry{"a": func(context.Context, json.RawMessage, auth.Identity) error { return nil }})
	_, err := store.Create(context.Background(), auth.Identity{Role: auth.RoleSuperAdmin}, "nope", "catalog.read", nil)
	if !errors.Is(err, ErrUnknownAction) {
		t.Fatalf("unknown action must be refused before any DB work, got %v", err)
	}
	if got := store.Actions(); len(got) != 1 || got[0] != "a" {
		t.Fatalf("actions must be sorted and copied, got %v", got)
	}
}

type fixedLimits struct {
	limit int64
	found bool
}

func (f fixedLimits) GrantLimit(context.Context, string, string) (int64, bool) {
	return f.limit, f.found
}

func TestGateAmountLimitRefusesBeforeQueueing(t *testing.T) {
	store := NewStore(nil, Registry{})
	r := chi.NewRouter()
	r.Use(NewGate(store, r, fixedLimits{limit: 1000, found: true}).Middleware())
	r.Post("/admin/seller/payouts/{sellerId}/mark-paid", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})

	req := httptest.NewRequest(http.MethodPost, "/admin/seller/payouts/s1/mark-paid",
		strings.NewReader(`{"amountPaisa":5000}`))
	req = req.WithContext(auth.WithIdentity(req.Context(), auth.Identity{Role: auth.RoleSuperAdmin, UserID: "pu-1"}))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "amount_limit_exceeded") {
		t.Fatalf("amount above the grant limit must be refused, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestGateParksValidDualControlRequest(t *testing.T) {
	store := NewStore(nil, Registry{})
	r := chi.NewRouter()
	r.Use(NewGate(store, r, nil).Middleware())
	reached := false
	r.Post("/admin/seller/payouts/{sellerId}/mark-paid", func(w http.ResponseWriter, _ *http.Request) {
		reached = true
		w.WriteHeader(http.StatusNoContent)
	})

	req := httptest.NewRequest(http.MethodPost, "/admin/seller/payouts/s1/mark-paid", strings.NewReader(`{"amountPaisa":10}`))
	req = req.WithContext(auth.WithIdentity(req.Context(), auth.Identity{Role: auth.RoleSuperAdmin, UserID: "pu-1"}))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if reached {
		t.Fatal("the payout handler must not run from the requester's request")
	}
	// No DB in the test store: the gate must degrade to 503, never execute the action.
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when the queue is unavailable, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestGateIsBypassedOnlyByTheExecutorContext(t *testing.T) {
	store := NewStore(nil, Registry{})
	r := chi.NewRouter()
	r.Use(NewGate(store, r, nil).Middleware())
	called := false
	r.Put("/delivery/boys/{id}/blacklist", func(w http.ResponseWriter, _ *http.Request) {
		called = true
		w.WriteHeader(http.StatusNoContent)
	})

	req := httptest.NewRequest(http.MethodPut, "/delivery/boys/r1/blacklist", nil)
	req = req.WithContext(auth.WithIdentity(req.Context(), auth.Identity{Role: auth.RoleSuperAdmin, UserID: "pu-1"}))
	req = req.WithContext(context.WithValue(req.Context(), bypassKey{}, true))
	r.ServeHTTP(httptest.NewRecorder(), req)
	if !called {
		t.Fatal("the executor's replay must reach the real handler")
	}
}
