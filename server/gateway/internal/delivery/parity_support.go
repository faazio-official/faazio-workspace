package delivery

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/faazio/server/gateway/internal/platform/httpx"
)

type riderSupportTicket struct {
	TicketID  string `json:"ticketId"`
	Subject   string `json:"subject"`
	Body      string `json:"body"`
	Status    string `json:"status"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

type riderSupportTicketRequest struct {
	Subject string `json:"subject"`
	Body    string `json:"body"`
}

type avatarRequest struct {
	AvatarURL string `json:"avatarUrl"`
}

func validateSupportTicket(req riderSupportTicketRequest) (string, bool) {
	subject := strings.TrimSpace(req.Subject)
	body := strings.TrimSpace(req.Body)
	if subject == "" || len(subject) > 200 || len(body) > 2000 {
		return "subject is required (≤ 200 chars) and body must be ≤ 2000 chars", false
	}
	return "", true
}

func validateAvatarURL(raw string) bool {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return true
	}
	if len(raw) > 500 {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return u.Scheme == "https" && u.Host != ""
}

// riderSupportTickets handles GET /delivery/support/tickets: the signed-in rider's own tickets.
func (h *Handler) riderSupportTickets(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	tickets, err := h.repo.riderTickets(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"tickets": tickets})
}

// createRiderSupportTicket handles POST /delivery/support/tickets.
func (h *Handler) createRiderSupportTicket(w http.ResponseWriter, r *http.Request) {
	var req riderSupportTicketRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid ticket payload")
		return
	}
	if msg, ok := validateSupportTicket(req); !ok {
		httpx.Fail(w, http.StatusBadRequest, "invalid_ticket", msg)
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	ticket, err := h.repo.createRiderTicket(r.Context(), rider, strings.TrimSpace(req.Subject), strings.TrimSpace(req.Body))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, ticket)
}

// updateRiderSupportTicket handles PATCH /delivery/support/tickets/{ticketId}: rider may close
// their own ticket only.
func (h *Handler) updateRiderSupportTicket(w http.ResponseWriter, r *http.Request) {
	ticketID := chi.URLParam(r, "ticketId")
	if ticketID == "" {
		httpx.Fail(w, http.StatusBadRequest, "invalid_ticket", "ticket id is required")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	ticket, err := h.repo.closeRiderTicket(r.Context(), rider.RiderID, ticketID)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "ticket not found")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, ticket)
}

// getRiderAvatar handles GET /delivery/me/avatar.
func (h *Handler) getRiderAvatar(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	avatarURL, err := h.repo.riderAvatar(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"avatarUrl": avatarURL})
}

// updateRiderAvatar handles PUT /delivery/me/avatar. Only https URLs are accepted; an empty
// string clears the avatar.
func (h *Handler) updateRiderAvatar(w http.ResponseWriter, r *http.Request) {
	var req avatarRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid avatar payload")
		return
	}
	raw := strings.TrimSpace(req.AvatarURL)
	if !validateAvatarURL(raw) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_avatar", "avatarUrl must be an https URL")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if _, err := h.repo.pool.Exec(r.Context(),
		`update delivery.delivery_boys set avatar_url = $2 where rider_id = $1`,
		rider.RiderID, nullIfEmpty(raw)); err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"avatarUrl": raw})
}

func nullIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func (r *Repo) riderTickets(ctx context.Context, riderID string) ([]riderSupportTicket, error) {
	if err := r.ready(); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		select ticket_id, subject, body, status::text, created_at, updated_at
		  from support.tickets
		 where rider_id = $1
		 order by created_at desc
		 limit 100`, riderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]riderSupportTicket, 0)
	for rows.Next() {
		var t riderSupportTicket
		var created, updated time.Time
		if err := rows.Scan(&t.TicketID, &t.Subject, &t.Body, &t.Status, &created, &updated); err != nil {
			return nil, err
		}
		t.CreatedAt = created.UTC().Format(time.RFC3339)
		t.UpdatedAt = updated.UTC().Format(time.RFC3339)
		out = append(out, t)
	}
	return out, rows.Err()
}

func (r *Repo) createRiderTicket(ctx context.Context, rider Rider, subject, body string) (riderSupportTicket, error) {
	if err := r.ready(); err != nil {
		return riderSupportTicket{}, err
	}
	now := time.Now()
	t := riderSupportTicket{
		TicketID: "tkt-" + shortID(), Subject: subject, Body: body, Status: "OPEN",
		CreatedAt: now.UTC().Format(time.RFC3339), UpdatedAt: now.UTC().Format(time.RFC3339),
	}
	_, err := r.pool.Exec(ctx, `
		insert into support.tickets (ticket_id, user_id, rider_id, subject, body, status, created_at, updated_at)
		values ($1, $2, $3, $4, $5, 'OPEN', $6, $6)`,
		t.TicketID, nullIfEmpty(rider.UserID), rider.RiderID, subject, body, now)
	return t, err
}

func (r *Repo) closeRiderTicket(ctx context.Context, riderID, ticketID string) (riderSupportTicket, error) {
	if err := r.ready(); err != nil {
		return riderSupportTicket{}, err
	}
	var t riderSupportTicket
	var created, updated time.Time
	err := r.pool.QueryRow(ctx, `
		update support.tickets
		   set status = 'CLOSED', updated_at = now()
		 where ticket_id = $1 and rider_id = $2
		returning ticket_id, subject, body, status::text, created_at, updated_at`,
		ticketID, riderID).Scan(&t.TicketID, &t.Subject, &t.Body, &t.Status, &created, &updated)
	if err != nil {
		return riderSupportTicket{}, err
	}
	t.CreatedAt = created.UTC().Format(time.RFC3339)
	t.UpdatedAt = updated.UTC().Format(time.RFC3339)
	return t, nil
}

func (r *Repo) riderAvatar(ctx context.Context, riderID string) (string, error) {
	if err := r.ready(); err != nil {
		return "", err
	}
	var avatar *string
	err := r.pool.QueryRow(ctx, `select avatar_url from delivery.delivery_boys where rider_id = $1`, riderID).Scan(&avatar)
	if err != nil {
		return "", err
	}
	if avatar == nil {
		return "", nil
	}
	return *avatar, nil
}
