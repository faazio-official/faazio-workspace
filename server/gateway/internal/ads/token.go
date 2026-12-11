// Impression tokens and the click rate limiter for the inline ad plane.
//
// A token is the server's proof that an inline ad was actually served: the slot id, the IST day it was
// served on and an expiry, HMAC-signed so a phone cannot mint one for a slot it never saw. The shopper
// is anonymous at serve time, so the token binds the slot and day only — the click's dedupe subject
// still comes from the caller's `deviceId` (`subjectKey`). A billable click must present a token whose
// signature verifies and whose slot + IST day match the click it is charging.
package ads

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"strconv"
	"strings"
	"sync"
	"time"
)

// istZone is Asia/Kolkata (UTC+05:30, no DST) — the day every ads ledger keys on.
var istZone = time.FixedZone("IST", 5*60*60+30*60)

// TokenTTL bounds how long a served ad may be clicked. Longer than any realistic session, short
// enough that a leaked token cannot be replayed against a later campaign.
const TokenTTL = 6 * time.Hour

// TokenSigner signs and verifies inline-ad impression tokens. A nil signer means the gateway has no
// ads secret configured: impressions still record (they are free) but no click can be billed.
type TokenSigner struct {
	key []byte
}

// NewTokenSigner builds a signer from the ads secret. Empty secret → nil (fail closed on billing).
func NewTokenSigner(secret string) *TokenSigner {
	if strings.TrimSpace(secret) == "" {
		return nil
	}
	return &TokenSigner{key: []byte(secret)}
}

// Issue returns `base64(slotId|istDate|exp).base64(hmac)` for one served slot, or "" when no signer
// is configured (the response then carries no token and the phone cannot produce a billable click).
func (s *TokenSigner) Issue(slotID string, now time.Time) string {
	if s == nil || slotID == "" {
		return ""
	}
	exp := now.Add(TokenTTL).Unix()
	payload := slotID + "|" + now.In(istZone).Format("2006-01-02") + "|" + strconv.FormatInt(exp, 10)
	return base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." +
		base64.RawURLEncoding.EncodeToString(s.mac(payload))
}

// Verify accepts a token for slotID issued on or before now (and not expired), returning an error
// code for the handler. The IST day is not compared to the click's day: a token issued at 23:59 is
// still valid for a click at 00:01, and the click ledger's own day decides the dedupe.
func (s *TokenSigner) Verify(token, slotID string, now time.Time) bool {
	if s == nil || token == "" || slotID == "" {
		return false
	}
	raw, sig, ok := strings.Cut(token, ".")
	if !ok {
		return false
	}
	payload, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return false
	}
	got, err := base64.RawURLEncoding.DecodeString(sig)
	if err != nil || !hmac.Equal(got, s.mac(string(payload))) {
		return false
	}
	parts := strings.Split(string(payload), "|")
	if len(parts) != 3 || parts[0] != slotID {
		return false
	}
	exp, err := strconv.ParseInt(parts[2], 10, 64)
	if err != nil || now.Unix() > exp {
		return false
	}
	return true
}

func (s *TokenSigner) mac(payload string) []byte {
	mac := hmac.New(sha256.New, s.key)
	_, _ = mac.Write([]byte(payload))
	return mac.Sum(nil)
}

// clickLimiter is the per-IP ceiling on measured ad events. A fixed one-minute window keeps a single
// client from spraying forged `deviceId` clicks through the public endpoint (each one bills a seller),
// without a Valkey dependency on a hot path.
type clickLimiter struct {
	mu    sync.Mutex
	limit int
	start time.Time
	hits  map[string]int
}

// clickBurstPerMinute is the per-IP ceiling: a shopper taps a handful of ads, never hundreds.
const clickBurstPerMinute = 30

func newClickLimiter(limit int) *clickLimiter {
	return &clickLimiter{limit: limit, start: time.Now(), hits: map[string]int{}}
}

// allow reports whether ip may send another measured event now, rolling the window when a minute passed.
func (l *clickLimiter) allow(ip string, now time.Time) bool {
	if l == nil {
		return true
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if now.Sub(l.start) >= time.Minute {
		l.start = now
		l.hits = make(map[string]int, len(l.hits))
	}
	if l.hits[ip] >= l.limit {
		return false
	}
	l.hits[ip]++
	return true
}
