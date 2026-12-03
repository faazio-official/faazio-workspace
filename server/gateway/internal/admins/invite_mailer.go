package admins

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// InviteMailer delivers a district-admin invite email. The portal deployment owns the SMTP
// transport (nodemailer) because Render's egress blocks outbound SMTP; the gateway only supplies
// the facts.
type InviteMailer interface {
	SendDistrictAdminInvite(ctx context.Context, m DistrictAdminInviteMail) error
}

// DistrictAdminInviteMail is the JSON body the portal's /api/internal/email/district-admin-invite
// route expects (see client/web/platform/src/lib/portal/invite-email.ts).
type DistrictAdminInviteMail struct {
	To           string `json:"to"`
	Name         string `json:"name"`
	DistrictCode string `json:"districtCode"`
	DistrictName string `json:"districtName"`
	InviteURL    string `json:"inviteUrl"`
	ExpiresAt    string `json:"expiresAt,omitempty"`
	Kind         string `json:"kind"`
}

// PortalInviteMailer POSTs invite facts to the portal route with a shared-secret header.
type PortalInviteMailer struct {
	endpoint string
	secret   string
	client   *http.Client
}

// NewPortalInviteMailer returns nil when the endpoint or secret is empty, which disables invite
// email: the caller still returns the copyable one-time link.
func NewPortalInviteMailer(endpoint, secret string) *PortalInviteMailer {
	if strings.TrimSpace(endpoint) == "" || strings.TrimSpace(secret) == "" {
		return nil
	}
	return &PortalInviteMailer{
		endpoint: strings.TrimSpace(endpoint),
		secret:   secret,
		client:   &http.Client{Timeout: 12 * time.Second},
	}
}

func (p *PortalInviteMailer) SendDistrictAdminInvite(ctx context.Context, m DistrictAdminInviteMail) error {
	body, err := json.Marshal(m)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Portal-Email-Key", p.secret)
	res, err := p.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4<<10))
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return fmt.Errorf("admins: invite email failed with status %d", res.StatusCode)
	}
	return nil
}

// InviteNotifier builds the acceptance link and sends the invite email through the portal.
type InviteNotifier struct {
	mailer        InviteMailer
	portalBaseURL string
}

// NewInviteNotifier returns nil when no mailer is configured — callers treat that as "not sent".
func NewInviteNotifier(mailer InviteMailer, portalBaseURL string) *InviteNotifier {
	if mailer == nil || strings.TrimSpace(portalBaseURL) == "" {
		return nil
	}
	return &InviteNotifier{mailer: mailer, portalBaseURL: strings.TrimRight(strings.TrimSpace(portalBaseURL), "/")}
}

// Send delivers one invite email. kind is "invite" or "resend".
func (n *InviteNotifier) Send(
	ctx context.Context,
	to, name, districtCode, token, inviteExpiresAt, kind string,
) error {
	if n == nil {
		return errors.New("invite email not configured")
	}
	mail := DistrictAdminInviteMail{
		To:           to,
		Name:         name,
		DistrictCode: districtCode,
		DistrictName: DistrictName(districtCode),
		InviteURL:    n.portalBaseURL + "/accept-invite/admin?token=" + url.QueryEscape(token),
		ExpiresAt:    inviteExpiresAt,
		Kind:         kind,
	}
	return n.mailer.SendDistrictAdminInvite(ctx, mail)
}

// inviteEmailResult is the non-fatal delivery report returned alongside the invite token.
type inviteEmailResult struct {
	Sent      bool   `json:"sent"`
	Recipient string `json:"recipient,omitempty"`
	Error     string `json:"error,omitempty"`
}

// deliverInviteEmail never fails the request: an unsent email leaves the copyable link as the
// fallback and reports why.
func (h *Handler) deliverInviteEmail(
	ctx context.Context,
	to, name, districtCode, token, inviteExpiresAt, kind string,
) *inviteEmailResult {
	if h.inviteNotifier == nil || token == "" {
		return &inviteEmailResult{Recipient: to, Error: "email_not_configured"}
	}
	if err := h.inviteNotifier.Send(ctx, to, name, districtCode, token, inviteExpiresAt, kind); err != nil {
		return &inviteEmailResult{Recipient: to, Error: "email_failed"}
	}
	return &inviteEmailResult{Sent: true, Recipient: to}
}
