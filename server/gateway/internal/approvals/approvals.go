// Package approvals is the maker–checker queue (0179 §6). A destructive action with dual control on
// is parked as a pending row and a second admin holding the same capability decides it. The
// requester can never decide their own request, and an unregistered action can never enter the
// queue, so a request row is always executable by the composition root's registry.
package approvals

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"net/http"
)

// Executor runs an approved action's payload. It runs after the decision commits, so a crash between
// decide and execute leaves an approved row for the sweeper/retry rather than a half-run action.
type Executor func(ctx context.Context, payload json.RawMessage, decider auth.Identity) error

// Registry maps action name → executor. The composition root owns the real actions.
type Registry map[string]Executor

// ErrUnknownAction is returned when a request names an action with no registered executor.
var ErrUnknownAction = errors.New("approvals: action is not registered")

// ErrNotAllowed marks a rule violation (self-approval, missing capability).
var ErrNotAllowed = errors.New("approvals: not allowed")

// ErrAmountLimit marks a payout above the decider's own maxPayoutAmount. A capped admin cannot
// wave through a payout larger than the cap on their own grant, even though the requester held.
var ErrAmountLimit = errors.New("approvals: amount exceeds the decider's own payout limit")

// ErrNotFound marks an absent approval.
var ErrNotFound = errors.New("approvals: not found")

// Request is one queue row.
type Request struct {
	ApprovalID    string          `json:"approvalId"`
	Capability    string          `json:"capability"`
	Action        string          `json:"action"`
	Payload       json.RawMessage `json:"payload"`
	RequesterID   string          `json:"requesterId"`
	RequesterRole string          `json:"requesterRole"`
	DistrictCode  string          `json:"districtCode,omitempty"`
	Status        string          `json:"status"`
	DeciderID     string          `json:"deciderId,omitempty"`
	DecidedAt     string          `json:"decidedAt,omitempty"`
	DecisionNote  string          `json:"decisionNote,omitempty"`
	ExecutedAt    string          `json:"executedAt,omitempty"`
	ErrorMessage  string          `json:"errorMessage,omitempty"`
	CreatedAt     string          `json:"createdAt"`
}

// Store is the queue.
type Store struct {
	pool     *db.Pool
	registry Registry
	// limits reads the decider's own grant_limits, so an approving admin is held to the same
	// payout cap the requester was. Nil degrades to "the decider is uncapped".
	limits grantLimitReader
}

// NewStore builds the queue over a fixed registry snapshot.
func NewStore(pool *db.Pool, registry Registry) *Store {
	cp := make(Registry, len(registry))
	for k, v := range registry {
		cp[k] = v
	}
	return &Store{pool: pool, registry: cp}
}

// WithLimits wires the grant_limits reader the decision-time payout cap check needs.
func (s *Store) WithLimits(limits grantLimitReader) *Store {
	s.limits = limits
	return s
}

func (s *Store) ready() error {
	if s.pool == nil {
		return errors.New("approvals: database not configured")
	}
	return nil
}

// Actions lists the registered action names (the portal shows what can be requested).
func (s *Store) Actions() []string {
	out := make([]string, 0, len(s.registry))
	for k := range s.registry {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// Create parks a request. The action must be registered and the caller must hold its capability.
func (s *Store) Create(ctx context.Context, actor auth.Identity, action, capability string, payload json.RawMessage) (Request, error) {
	if _, ok := s.registry[action]; !ok {
		return Request{}, ErrUnknownAction
	}
	if err := s.ready(); err != nil {
		return Request{}, err
	}
	if capability == "" {
		return Request{}, errors.New("approvals: a capability is required")
	}
	if !actor.HasCapability(capability) {
		return Request{}, fmt.Errorf("%w: capability %s is required", ErrNotAllowed, capability)
	}
	if len(payload) == 0 {
		payload = json.RawMessage(`{}`)
	}
	if !json.Valid(payload) {
		return Request{}, errors.New("approvals: payload is not valid JSON")
	}
	id, err := newID()
	if err != nil {
		return Request{}, err
	}
	var district any
	if actor.DistrictCode != "" {
		district = actor.DistrictCode
	}
	_, err = s.pool.Exec(ctx, `
		insert into admins.approval_requests
		  (approval_id, capability, action, payload, requester_id, requester_role, district_code)
		values ($1, $2, $3, $4, $5, $6, $7)`,
		id, capability, action, string(payload), actor.UserID, actor.Role, district)
	if err != nil {
		return Request{}, err
	}
	return s.Get(ctx, id)
}

// Get returns one approval by id (any authenticated queue reader; the router gates read access).
func (s *Store) Get(ctx context.Context, id string) (Request, error) {
	if err := s.ready(); err != nil {
		return Request{}, err
	}
	row := s.pool.QueryRow(ctx, `select `+cols+` from admins.approval_requests where approval_id = $1`, id)
	r, err := scan(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return Request{}, ErrNotFound
	}
	return r, err
}

// List returns the queue, newest first; status "" means every status.
func (s *Store) List(ctx context.Context, status string) ([]Request, error) {
	if err := s.ready(); err != nil {
		return nil, err
	}
	query := `select ` + cols + ` from admins.approval_requests`
	args := []any{}
	if status != "" {
		query += ` where status = $1`
		args = append(args, status)
	}
	query += ` order by created_at desc limit 200`
	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Request{}
	for rows.Next() {
		r, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Decide approves or rejects a pending request. The decision itself is one atomic update guarded by
// status='pending' and requester_id <> decider, so two concurrent deciders cannot both win.
// Approval does not execute here: the handler executes afterwards and records the outcome.
func (s *Store) Decide(ctx context.Context, actor auth.Identity, id, decision, note string) (Request, error) {
	if err := s.ready(); err != nil {
		return Request{}, err
	}
	if decision != "approve" && decision != "reject" {
		return Request{}, errors.New("approvals: decision must be approve or reject")
	}
	var capability, action string
	var payload []byte
	err := s.pool.QueryRow(ctx, `select capability, action, payload from admins.approval_requests where approval_id = $1`, id).
		Scan(&capability, &action, &payload)
	if errors.Is(err, pgx.ErrNoRows) {
		return Request{}, ErrNotFound
	}
	if err != nil {
		return Request{}, err
	}
	if !actor.HasCapability("approvals.decide") || !actor.HasCapability(capability) {
		return Request{}, fmt.Errorf("%w: you must hold both approvals.decide and %s", ErrNotAllowed, capability)
	}
	// The decider's own payout cap applies too: an approving admin cannot wave through a payout
	// larger than the limit on their own grant. A rejection is never blocked by the cap — the
	// point of rejecting is that the amount is wrong.
	if decision == "approve" {
		if err := checkDeciderCap(ctx, s.limits, actor, action, payload); err != nil {
			return Request{}, err
		}
	}
	next := "rejected"
	if decision == "approve" {
		next = "approved"
	}
	var noteVal any
	if note != "" {
		noteVal = note
	}
	tag, err := s.pool.Exec(ctx, `
		update admins.approval_requests
		   set status = $2, decider_id = $3, decided_at = now(), decision_note = $4
		 where approval_id = $1 and status = 'pending' and requester_id <> $3`,
		id, next, actor.UserID, noteVal)
	if err != nil {
		return Request{}, err
	}
	if tag.RowsAffected() == 0 {
		// Either it is no longer pending, or the decider is the requester. Distinguish honestly.
		cur, gerr := s.Get(ctx, id)
		if gerr != nil {
			return Request{}, gerr
		}
		if cur.RequesterID == actor.UserID {
			return Request{}, fmt.Errorf("%w: you cannot decide your own request", ErrNotAllowed)
		}
		return Request{}, fmt.Errorf("approvals: request is already %s", cur.Status)
	}
	return s.Get(ctx, id)
}

// Execute runs an approved request's registered executor and records the outcome. A nil error marks
// executed_at; a failure is recorded in error_message and the row stays approved so it can be retried.
func (s *Store) Execute(ctx context.Context, actor auth.Identity, req Request) (Request, error) {
	fn, ok := s.registry[req.Action]
	if !ok {
		return req, ErrUnknownAction
	}
	if req.Status != "approved" {
		return req, fmt.Errorf("approvals: request is %s, not approved", req.Status)
	}
	runErr := fn(ctx, req.Payload, actor)
	if runErr != nil {
		_, _ = s.pool.Exec(ctx, `update admins.approval_requests set error_message = $2 where approval_id = $1`, req.ApprovalID, runErr.Error())
		return s.Get(ctx, req.ApprovalID)
	}
	_, err := s.pool.Exec(ctx, `update admins.approval_requests set status = 'executed', executed_at = now(), error_message = null where approval_id = $1`, req.ApprovalID)
	if err != nil {
		return req, err
	}
	return s.Get(ctx, req.ApprovalID)
}

// checkDeciderCap holds an approving admin to their own maxPayoutAmount. The requester's cap is
// checked when the request is parked (gate.go); this is the other half, so a capped approver can
// never release a payout larger than the limit on their own grant. An uncapped approver (no limit
// key on the row, or the owner with "*") passes untouched.
func checkDeciderCap(ctx context.Context, limits grantLimitReader, actor auth.Identity, action string, payload json.RawMessage) error {
	if limits == nil || !isPayoutAction(action) || actor.UserID == "" {
		return nil
	}
	limit, found := limits.GrantLimit(ctx, actor.UserID, "maxPayoutAmount")
	if !found || limit <= 0 {
		return nil
	}
	amount, ok := payoutAmount(payload)
	if !ok {
		// A parked payout with no amount settles the whole balance; there is nothing to compare
		// here, and a capped requester already had to state the amount when it was parked.
		return nil
	}
	if amount > limit {
		return fmt.Errorf("%w: %d paisa is above your %d paisa limit", ErrAmountLimit, amount, limit)
	}
	return nil
}

/* ---------------------------------------------------------------- HTTP */

// Handler is the queue API.
type Handler struct{ store *Store }

// NewHandler builds the API.
func NewHandler(store *Store) *Handler { return &Handler{store: store} }

// Register mounts /admin/approvals.
func (h *Handler) Register(r chi.Router) {
	r.Route("/admin/approvals", func(r chi.Router) {
		r.Use(auth.Require)
		r.Get("/", h.list)
		r.Get("/actions", h.actions)
		r.Post("/", h.create)
		r.Post("/{id}/decide", h.decide)
	})
}

func (h *Handler) actions(w http.ResponseWriter, r *http.Request) {
	httpx.JSON(w, http.StatusOK, map[string]any{"actions": h.store.Actions()})
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	rows, err := h.store.List(r.Context(), r.URL.Query().Get("status"))
	if err != nil {
		h.fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"approvals": rows})
}

type createBody struct {
	Action     string          `json:"action"`
	Capability string          `json:"capability"`
	Payload    json.RawMessage `json:"payload"`
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	actor, ok := auth.IdentityFromContext(r.Context())
	if !ok {
		httpx.Fail(w, http.StatusUnauthorized, "unauthenticated", "sign in first")
		return
	}
	var body createBody
	if !decode(w, r, &body) {
		return
	}
	req, err := h.store.Create(r.Context(), actor, body.Action, body.Capability, body.Payload)
	if err != nil {
		h.fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusAccepted, req)
}

type decideBody struct {
	Decision string `json:"decision"`
	Note     string `json:"note"`
}

func (h *Handler) decide(w http.ResponseWriter, r *http.Request) {
	actor, ok := auth.IdentityFromContext(r.Context())
	if !ok {
		httpx.Fail(w, http.StatusUnauthorized, "unauthenticated", "sign in first")
		return
	}
	var body decideBody
	if !decode(w, r, &body) {
		return
	}
	req, err := h.store.Decide(r.Context(), actor, chi.URLParam(r, "id"), body.Decision, body.Note)
	if err != nil {
		h.fail(w, err)
		return
	}
	if req.Status == "approved" {
		executed, err := h.store.Execute(r.Context(), actor, req)
		if err != nil && !errors.Is(err, ErrUnknownAction) {
			h.fail(w, err)
			return
		}
		req = executed
		if req.ErrorMessage != "" {
			httpx.JSON(w, http.StatusOK, req)
			return
		}
	}
	httpx.JSON(w, http.StatusOK, req)
}

func (h *Handler) fail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		httpx.Fail(w, http.StatusNotFound, "not_found", "not found")
	case errors.Is(err, ErrNotAllowed):
		httpx.Fail(w, http.StatusForbidden, "forbidden", err.Error())
	case errors.Is(err, ErrAmountLimit):
		httpx.Fail(w, http.StatusForbidden, "amount_limit_exceeded", err.Error())
	case errors.Is(err, ErrUnknownAction):
		httpx.Fail(w, http.StatusBadRequest, "unknown_action", "this action has no registered executor")
	default:
		httpx.Fail(w, http.StatusBadRequest, "bad_request", err.Error())
	}
}

const cols = `approval_id, capability, action, payload, requester_id, requester_role,
	coalesce(district_code,''), status, coalesce(decider_id,''), decided_at,
	coalesce(decision_note,''), executed_at, coalesce(error_message,''), created_at`

func scan(row pgx.Row) (Request, error) {
	var r Request
	var payload []byte
	var decided, executed *time.Time
	var created time.Time
	if err := row.Scan(&r.ApprovalID, &r.Capability, &r.Action, &payload, &r.RequesterID,
		&r.RequesterRole, &r.DistrictCode, &r.Status, &r.DeciderID, &decided, &r.DecisionNote,
		&executed, &r.ErrorMessage, &created); err != nil {
		return Request{}, err
	}
	r.Payload = json.RawMessage(payload)
	if decided != nil {
		r.DecidedAt = decided.UTC().Format(time.RFC3339)
	}
	if executed != nil {
		r.ExecutedAt = executed.UTC().Format(time.RFC3339)
	}
	r.CreatedAt = created.UTC().Format(time.RFC3339)
	return r, nil
}

func newID() (string, error) {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "ap-" + hex.EncodeToString(b), nil
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "the request body is not valid JSON for this endpoint")
		return false
	}
	return true
}
