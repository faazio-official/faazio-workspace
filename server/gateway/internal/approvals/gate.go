package approvals

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// bypassKey marks a replayed request as already decided. Only the executor sets it (from a value no
// external request can inject), so an outside caller can never skip the gate.
type bypassKey struct{}

// replayPayload is stored on the approval row: the exact request the decider approved.
type replayPayload struct {
	Method string          `json:"method"`
	Path   string          `json:"path"`
	Body   json.RawMessage `json:"body,omitempty"`
}

// DualControl is one route that must be requested by one admin and approved by another.
type DualControl struct {
	Action     string
	Capability string
}

// dualControlRoutes is the maker–checker surface: rider payouts (per-order and the settle route),
// the rider blacklist, the seller payout mark-paid and the two destructive deletes that used to
// execute alone (seller delete and a permanent listing delete). Every route here must also be in
// the authz map: the gate parks the request before the handler runs.
var dualControlRoutes = map[string]DualControl{
	"POST /admin/seller/payouts/{sellerId}/mark-paid":  {Action: "payout.seller.markPaid", Capability: "payouts.markPaid"},
	"POST /admin/delivery/payouts/{orderId}/mark-paid": {Action: "payout.rider.markPaid", Capability: "deliveryPayouts.markPaid"},
	"POST /delivery/payouts/{orderId}/settle":          {Action: "payout.rider.settle", Capability: "deliveryPayouts.markPaid"},
	"PUT /delivery/boys/{id}/blacklist":                {Action: "rider.blacklist", Capability: "riders.blacklist"},
	"DELETE /sellers/{id}":                             {Action: "seller.delete", Capability: "sellers.delete"},
	"DELETE /categories/{id}/permanent":                {Action: "catalog.delete", Capability: "catalog.delete"},
}

// Gate parks a dual-control request as a pending approval and replays it, unchanged, when a second
// admin approves. It must run after authentication has resolved the identity and after routing (the
// matched pattern drives the lookup).
type Gate struct {
	store  *Store
	router http.Handler
	limits grantLimitReader
}

// grantLimitReader reads the requester's own grant_limits without the gate importing the hierarchy
// package (the composition root adapts it).
type grantLimitReader interface {
	GrantLimit(ctx context.Context, userID, key string) (int64, bool)
}

// NewGate builds the gate. store must already hold a replay executor for each dual-control action.
func NewGate(store *Store, router http.Handler, limits grantLimitReader) *Gate {
	g := &Gate{store: store, router: router, limits: limits}
	for _, dc := range dualControlRoutes {
		dc := dc
		store.registry[dc.Action] = func(ctx context.Context, payload json.RawMessage, decider auth.Identity) error {
			return g.replay(ctx, decider, payload)
		}
	}
	return g
}

// Middleware intercepts the mapped routes.
func (g *Gate) Middleware() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if _, bypassed := r.Context().Value(bypassKey{}).(bool); bypassed {
				next.ServeHTTP(w, r)
				return
			}
			// The gate is a root-level middleware: chi has not routed yet, so RoutePattern is empty.
			// Match the concrete URL path against the registered patterns instead (segment-wise).
			dc, ok := matchDualControl(r.Method, r.URL.Path)
			if !ok {
				next.ServeHTTP(w, r)
				return
			}
			actor, hasActor := auth.IdentityFromContext(r.Context())
			if !hasActor {
				httpx.Fail(w, http.StatusUnauthorized, "unauthenticated", "sign in first")
				return
			}
			body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
			if err != nil {
				httpx.Fail(w, http.StatusBadRequest, "invalid_body", "the request body could not be read")
				return
			}
			_ = r.Body.Close()
			// Amount limits (0179 §6): a requester may not even enter the queue above its own cap.
			// A payout route must state amountPaisa so the cap can be checked — an amount-less
			// payout body used to slip past the limit silently.
			if g.limits != nil {
				if limit, found := g.limits.GrantLimit(r.Context(), actor.UserID, "maxPayoutAmount"); found && limit > 0 {
					amount, ok := payoutAmount(body)
					if isPayoutAction(dc.Action) && !ok {
						httpx.Fail(w, http.StatusUnprocessableEntity, "amount_required",
							"state amountPaisa so the payout limit on your grant can be checked")
						return
					}
					if ok && amount > limit {
						httpx.Fail(w, http.StatusForbidden, "amount_limit_exceeded",
							"this amount exceeds the payout limit on your grant")
						return
					}
				}
			}
			payload, _ := json.Marshal(replayPayload{Method: r.Method, Path: r.URL.Path, Body: json.RawMessage(body)})
			req, err := g.store.Create(r.Context(), actor, dc.Action, dc.Capability, payload)
			if err != nil {
				switch {
				case errors.Is(err, ErrUnknownAction):
					httpx.Fail(w, http.StatusServiceUnavailable, "dual_control_unavailable", "approvals are not configured")
				case errors.Is(err, ErrNotAllowed):
					httpx.Fail(w, http.StatusForbidden, "forbidden", err.Error())
				default:
					httpx.Fail(w, http.StatusServiceUnavailable, "approvals_unavailable", "the approvals queue is unavailable")
				}
				return
			}
			httpx.JSON(w, http.StatusAccepted, map[string]any{
				"approvalId": req.ApprovalID,
				"status":     req.Status,
				"message":    "queued for a second admin's approval",
			})
		})
	}
}

// replay re-executes the approved request through the real router, carrying the decider's identity
// so every existing audit write, cache purge and validation applies exactly once.
func (g *Gate) replay(ctx context.Context, decider auth.Identity, payload json.RawMessage) error {
	var p replayPayload
	if err := json.Unmarshal(payload, &p); err != nil {
		return err
	}
	if p.Method == "" || !strings.HasPrefix(p.Path, "/") {
		return errBadPayload
	}
	var body io.Reader
	if len(p.Body) > 0 {
		body = bytes.NewReader(p.Body)
	}
	req := httptest.NewRequest(p.Method, p.Path, body)
	req = req.WithContext(auth.WithIdentity(ctx, decider))
	req = req.WithContext(context.WithValue(req.Context(), bypassKey{}, true))
	rec := httptest.NewRecorder()
	g.router.ServeHTTP(rec, req)
	if rec.Code >= 300 {
		return &replayError{status: rec.Code, body: strings.TrimSpace(rec.Body.String())}
	}
	return nil
}

type replayError struct {
	status int
	body   string
}

func (e *replayError) Error() string {
	msg := e.body
	if len(msg) > 300 {
		msg = msg[:300]
	}
	return "replay failed with HTTP " + http.StatusText(e.status) + ": " + msg
}

var errBadPayload = &replayError{status: http.StatusBadRequest, body: "the stored request is malformed"}

// matchDualControl finds the dual-control entry for a concrete request path.
func matchDualControl(method, path string) (DualControl, bool) {
	for key, dc := range dualControlRoutes {
		parts := strings.SplitN(key, " ", 2)
		if len(parts) != 2 || parts[0] != method {
			continue
		}
		if matchPattern(parts[1], path) {
			return dc, true
		}
	}
	return DualControl{}, false
}

// matchPattern compares a chi-style pattern to a concrete path segment by segment; braces match
// exactly one non-empty segment.
func matchPattern(pattern, path string) bool {
	ps := strings.Split(strings.Trim(pattern, "/"), "/")
	xs := strings.Split(strings.Trim(path, "/"), "/")
	if len(ps) != len(xs) {
		return false
	}
	for i := range ps {
		if strings.HasPrefix(ps[i], "{") && strings.HasSuffix(ps[i], "}") {
			if xs[i] == "" {
				return false
			}
			continue
		}
		if ps[i] != xs[i] {
			return false
		}
	}
	return true
}

// isPayoutAction reports whether a dual-control action moves money (a payout mark-paid or the
// rider settle route), so the amount cap is the guardrail that applies to it.
func isPayoutAction(action string) bool {
	return strings.Contains(action, "payout")
}

// payoutAmount extracts an integer amountPaisa from a payout body, if present.
func payoutAmount(body []byte) (int64, bool) {
	var v struct {
		AmountPaisa int64 `json:"amountPaisa"`
	}
	if json.Unmarshal(body, &v) != nil {
		return 0, false
	}
	return v.AmountPaisa, v.AmountPaisa > 0
}
