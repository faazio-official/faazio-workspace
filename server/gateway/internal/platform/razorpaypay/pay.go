// Package razorpaypay is the platform seam for Razorpay customer payments (order creation for
// the mobile UPI intent + webhook reconciliation). It is domain-free: checkout owns the order
// and the payment ledger, this package only talks to Razorpay.
//
// Secrets are loaded from env and never logged. There is no mock/synthetic mode: when the key
// pair is unset the client is disabled (Enabled() reports false), CreateOrder returns
// ErrUnavailable, and no order is ever fabricated locally. Checkout refuses the request with 503
// rather than pretending a payment succeeded.
package razorpaypay

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// ErrUnavailable is returned when a real action is requested without configured credentials.
var ErrUnavailable = errors.New("razorpaypay: gateway unavailable")

// OrderInput is the minimum needed to create a Razorpay order. Amount is in paisa.
type OrderInput struct {
	AmountPaisa int64
	// Receipt is Razorpay's idempotency-ish reference (the Faazio order id).
	Receipt string
	Notes   map[string]string
}

// Order is the created Razorpay order.
type Order struct {
	ID          string
	AmountPaisa int64
	Currency    string
	Status      string
}

// Gateway is the customer-payment seam used by checkout.
type Gateway interface {
	// Enabled reports whether real Razorpay calls should be made.
	Enabled() bool
	// KeyID is the public Razorpay key id (safe to hand to the client intent).
	KeyID() string
	CreateOrder(ctx context.Context, in OrderInput) (Order, error)
	// VerifyWebhook validates the X-Razorpay-Signature over the raw body.
	VerifyWebhook(body []byte, signature string) bool
}

// New builds a customer-payment gateway from the configured key pair. Empty credentials yield a
// disabled client (`Enabled()` false); it never falls back to a synthetic mock order.
func New(keyID, keySecret, webhookSecret string) Gateway {
	return &Client{
		keyID:         strings.TrimSpace(keyID),
		keySecret:     strings.TrimSpace(keySecret),
		webhookSecret: strings.TrimSpace(webhookSecret),
		baseURL:       "https://api.razorpay.com/v1",
		http:          &http.Client{Timeout: 12 * time.Second},
	}
}

// Client is the real Razorpay customer-payment HTTP client.
type Client struct {
	keyID         string
	keySecret     string
	webhookSecret string
	baseURL       string
	http          *http.Client
}

// Enabled satisfies Gateway.
func (c *Client) Enabled() bool { return c != nil && c.keyID != "" && c.keySecret != "" }

// KeyID satisfies Gateway.
func (c *Client) KeyID() string {
	if c == nil {
		return ""
	}
	return c.keyID
}

// CreateOrder creates a Razorpay order (`order_*`) with auto-capture so a UPI payment settles
// without a second capture call.
func (c *Client) CreateOrder(ctx context.Context, in OrderInput) (Order, error) {
	if !c.Enabled() {
		return Order{}, ErrUnavailable
	}
	if in.AmountPaisa <= 0 {
		return Order{}, ErrUnavailable
	}
	body := map[string]any{
		"amount":          in.AmountPaisa,
		"currency":        "INR",
		"receipt":         in.Receipt,
		"payment_capture": 1,
	}
	if len(in.Notes) > 0 {
		body["notes"] = in.Notes
	}
	var out struct {
		ID       string `json:"id"`
		Amount   int64  `json:"amount"`
		Currency string `json:"currency"`
		Status   string `json:"status"`
	}
	if err := c.do(ctx, http.MethodPost, "/orders", body, &out); err != nil {
		return Order{}, err
	}
	if out.ID == "" {
		return Order{}, errors.New("razorpaypay: order id missing")
	}
	return Order{ID: out.ID, AmountPaisa: out.Amount, Currency: fallback(out.Currency, "INR"), Status: out.Status}, nil
}

// RefundInput is one Razorpay refund request. IdempotencyKey binds a retry to the same logical
// refund (stored in notes and sent as X-Razorpay-Idempotency-Key).
type RefundInput struct {
	PaymentID      string
	AmountPaisa    int64
	IdempotencyKey string
	Reason         string
}

// Refund is the Razorpay refund entity returned by the refund API.
type Refund struct {
	ID          string `json:"id"`
	PaymentID   string `json:"payment_id"`
	Status      string `json:"status"`
	AmountPaisa int64  `json:"amount"`
}

// Refunder is the refund half of the Razorpay seam. Kept separate from Gateway so fakes that only
// implement order creation do not have to implement refunds; the real *Client implements both.
type Refunder interface {
	RefundPayment(ctx context.Context, in RefundInput) (Refund, error)
}

// RefundPayment calls Razorpay's full/partial refund API for a captured payment. The upstream body
// is never surfaced in the error (it may echo payment data).
func (c *Client) RefundPayment(ctx context.Context, in RefundInput) (Refund, error) {
	if !c.Enabled() {
		return Refund{}, ErrUnavailable
	}
	if strings.TrimSpace(in.PaymentID) == "" || in.AmountPaisa <= 0 {
		return Refund{}, errors.New("razorpaypay: refund payment id and amount required")
	}
	body, err := json.Marshal(map[string]any{
		"amount": in.AmountPaisa,
		"notes": map[string]string{
			"idempotency_key": in.IdempotencyKey,
			"reason":          in.Reason,
		},
	})
	if err != nil {
		return Refund{}, err
	}
	path := "/payments/" + url.PathEscape(in.PaymentID) + "/refund"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return Refund{}, err
	}
	req.SetBasicAuth(c.keyID, c.keySecret)
	req.Header.Set("Content-Type", "application/json")
	if in.IdempotencyKey != "" {
		req.Header.Set("X-Razorpay-Idempotency-Key", in.IdempotencyKey)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return Refund{}, fmt.Errorf("razorpaypay: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return Refund{}, fmt.Errorf("razorpaypay: unexpected status %d", res.StatusCode)
	}
	var out Refund
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out); err != nil {
		return Refund{}, err
	}
	if out.ID == "" {
		return Refund{}, errors.New("razorpaypay: refund id missing")
	}
	return out, nil
}

// VerifyWebhook checks the HMAC-SHA256 signature over the raw request body.
func (c *Client) VerifyWebhook(body []byte, signature string) bool {
	if c == nil || c.webhookSecret == "" || signature == "" {
		return false
	}
	mac := hmac.New(sha256.New, []byte(c.webhookSecret))
	mac.Write(body)
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(signature))
}

func (c *Client) do(ctx context.Context, method, path string, payload, out any) error {
	var reader io.Reader
	if payload != nil {
		b, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return err
	}
	req.SetBasicAuth(c.keyID, c.keySecret)
	req.Header.Set("Content-Type", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("razorpaypay: %w", err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		// Never surface the upstream body (may echo credentials/PCI data) — status only.
		return fmt.Errorf("razorpaypay: unexpected status %d", res.StatusCode)
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(out)
}

func fallback(v, def string) string {
	if strings.TrimSpace(v) == "" {
		return def
	}
	return v
}
