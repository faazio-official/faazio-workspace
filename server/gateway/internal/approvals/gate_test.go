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


// TestNewDualControlRoutesParkBeforeTheHandler: the rider settle route and the two destructive
// deletes (seller and a permanent listing delete) now park in the approvals queue instead of
// executing on the requester's own request.
func TestNewDualControlRoutesParkBeforeTheHandler(t *testing.T) {
	cases := []struct {
		method, path string
	}{
		{http.MethodPost, "/delivery/payouts/ord-1/settle"},
		{http.MethodDelete, "/sellers/slr-1"},
		{http.MethodDelete, "/categories/cat-1/permanent"},
	}
	for _, c := range cases {
		store := NewStore(nil, Registry{})
		r := chi.NewRouter()
		r.Use(NewGate(store, r, nil).Middleware())
		reached := false
		handler := func(w http.ResponseWriter, _ *http.Request) {
			reached = true
			w.WriteHeader(http.StatusNoContent)
		}
		r.MethodFunc(c.method, c.path, handler)

		req := httptest.NewRequest(c.method, c.path, strings.NewReader(`{"amountPaisa":10}`))
		req = req.WithContext(auth.WithIdentity(req.Context(), auth.Identity{Role: auth.RoleSuperAdmin, UserID: "pu-1"}))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)

		if reached {
			t.Fatalf("%s %s ran the handler from the requester's request", c.method, c.path)
		}
		// No DB in the test store: the gate must degrade to 503, never execute the action.
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("%s %s: expected 503 when the queue is unavailable, got %d: %s",
				c.method, c.path, rec.Code, rec.Body.String())
		}
	}
}

// TestPayoutRouteWithoutAmountIsRefused: a capped requester may not slip a payout past the limit
// by omitting amountPaisa — the gate answers 422 amount_required instead of skipping the check.
func TestPayoutRouteWithoutAmountIsRefused(t *testing.T) {
	store := NewStore(nil, Registry{})
	r := chi.NewRouter()
	r.Use(NewGate(store, r, fixedLimits{limit: 1000, found: true}).Middleware())
	r.Post("/admin/seller/payouts/{sellerId}/mark-paid", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})

	req := httptest.NewRequest(http.MethodPost, "/admin/seller/payouts/s1/mark-paid", strings.NewReader(`{"cycle":"2024-05"}`))
	req = req.WithContext(auth.WithIdentity(req.Context(), auth.Identity{Role: auth.RoleSuperAdmin, UserID: "pu-1"}))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "amount_required") {
		t.Fatalf("amount-less payout must be refused with 422 amount_required, got %d: %s",
			rec.Code, rec.Body.String())
	}
}

// TestPayoutCapIsPerPayout: a payout at or under the cap still parks (it is never refused for
// being under the limit), and one over it is refused before it reaches the queue.
func TestPayoutCapIsPerPayout(t *testing.T) {
	store := NewStore(nil, Registry{})
	r := chi.NewRouter()
	r.Use(NewGate(store, r, fixedLimits{limit: 1000, found: true}).Middleware())
	r.Post("/admin/delivery/payouts/{orderId}/mark-paid", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})

	build := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/admin/delivery/payouts/o1/mark-paid", strings.NewReader(body))
		req = req.WithContext(auth.WithIdentity(req.Context(), auth.Identity{Role: auth.RoleSuperAdmin, UserID: "pu-1"}))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}

	if rec := build(`{"amountPaisa":1000}`); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("a payout at the cap must park (503 without a DB), got %d: %s", rec.Code, rec.Body.String())
	}
	if rec := build(`{"amountPaisa":1001}`); rec.Code != http.StatusForbidden {
		t.Fatalf("a payout over the cap must be refused 403, got %d: %s", rec.Code, rec.Body.String())
	}
}


// TestCappedDeciderCannotApproveOverCap: the second admin's own maxPayoutAmount is enforced at
// decision time, so a capped approver can never release a payout larger than their own limit.
func TestCappedDeciderCannotApproveOverCap(t *testing.T) {
	capped := auth.Identity{
		Role: auth.RoleDistrictAdmin, UserID: "pu-capped", DistrictCode: "TCH",
		Capabilities: []string{"approvals.decide", "deliveryPayouts.markPaid"},
	}
	limits := fixedLimits{limit: 50_000, found: true}

	if err := checkDeciderCap(context.Background(), limits, capped,
		"payout.rider.markPaid", json.RawMessage(`{"amountPaisa":75000}`)); !errors.Is(err, ErrAmountLimit) {
		t.Fatalf("a payout above the decider's own cap must be refused, got %v", err)
	}
	if err := checkDeciderCap(context.Background(), limits, capped,
		"payout.rider.markPaid", json.RawMessage(`{"amountPaisa":50000}`)); err != nil {
		t.Fatalf("a payout at the decider's cap must be allowed, got %v", err)
	}
	// A non-payout dual-control action is never measured against the money cap.
	if err := checkDeciderCap(context.Background(), limits, capped,
		"seller.delete", json.RawMessage(`{"amountPaisa":990000}`)); err != nil {
		t.Fatalf("a non-payout action must ignore the payout cap, got %v", err)
	}
}

// TestUncappedOwnerCanApproveAnyPayout: a SUPER_ADMIN whose grant carries no maxPayoutAmount (or
// the owner with "*") approves any amount untouched.
func TestUncappedOwnerCanApproveAnyPayout(t *testing.T) {
	owner := auth.Identity{Role: auth.RoleSuperAdmin, UserID: "pu-owner", Capabilities: []string{"*"}}
	big := json.RawMessage(`{"amountPaisa":9000000}`)

	if err := checkDeciderCap(context.Background(), fixedLimits{limit: 1000, found: false}, owner,
		"payout.rider.markPaid", big); err != nil {
		t.Fatalf("an uncapped owner must approve any payout, got %v", err)
	}
	if err := checkDeciderCap(context.Background(), nil, owner,
		"payout.seller.markPaid", big); err != nil {
		t.Fatalf("a nil limit reader must not block the owner, got %v", err)
	}
}

// TestDeciderCapErrorNamesTheAmount: the refusal says which amount broke which limit, so the
// approver knows why the payout could not be released.
func TestDeciderCapErrorNamesTheAmount(t *testing.T) {
	capped := auth.Identity{Role: auth.RoleDistrictAdmin, UserID: "pu-capped"}
	err := checkDeciderCap(context.Background(), fixedLimits{limit: 100, found: true}, capped,
		"payout.seller.markPaid", json.RawMessage(`{"amountPaisa":5000}`))
	if !errors.Is(err, ErrAmountLimit) || !strings.Contains(err.Error(), "5000") {
		t.Fatalf("the refusal must name the amount and the limit, got %v", err)
	}
}
