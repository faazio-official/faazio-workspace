package cache

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

// Seller ↔ rider pickup OTP lives only in Valkey (no QR, no Postgres columns). The value is a
// small JSON record so the seller console can re-display live digits while verification compares
// a hash. Both issue and verify are single Lua scripts so two riders racing the same code can
// never both consume it and the attempt counter cannot be bypassed.

// PickupOTPKey is the code record for a pickup stop.
func PickupOTPKey(stopID string) string { return "faazio:v1:delivery:pickup-otp:" + stopID }

// PickupOTPAttemptsKey bounds wrong guesses per stop.
func PickupOTPAttemptsKey(stopID string) string {
	return "faazio:v1:delivery:pickup-otp:" + stopID + ":attempts"
}

// PickupOTPIssuedKey remembers that a code was issued (longer TTL than the code) so an expired
// code is reported as expired rather than never-issued.
func PickupOTPIssuedKey(stopID string) string {
	return "faazio:v1:delivery:pickup-otp:" + stopID + ":issued"
}

// PickupOTPMaxAttempts is the shared 5-guess cap.
const PickupOTPMaxAttempts = 5

const pickupOTPIssuedGrace = 24 * time.Hour

// ErrPickupOTPStoreUnavailable means Valkey is not configured or the script failed.
var ErrPickupOTPStoreUnavailable = errors.New("cache: pickup OTP store unavailable")

// PickupOTPRecord is what lives at PickupOTPKey. Hash is the server-side salted hash; Code is the
// 4-digit seller display value.
type PickupOTPRecord struct {
	Code      string    `json:"code"`
	Hash      string    `json:"hash"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// PickupOTPVerifyResult is the outcome of an atomic verify-and-consume.
type PickupOTPVerifyResult string

const (
	PickupOTPVerifyOK      PickupOTPVerifyResult = "OK"
	PickupOTPVerifyInvalid PickupOTPVerifyResult = "INVALID"
	PickupOTPVerifyLocked  PickupOTPVerifyResult = "LOCKED"
	PickupOTPVerifyExpired PickupOTPVerifyResult = "EXPIRED"
	PickupOTPVerifyMissing PickupOTPVerifyResult = "MISSING"
)

var pickupOTPIssueScript = redis.NewScript(`
local existing = redis.call('GET', KEYS[1])
if existing then
  return existing
end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
redis.call('DEL', KEYS[2])
redis.call('SET', KEYS[3], '1', 'PX', ARGV[3])
return ARGV[1]
`)

var pickupOTPVerifyScript = redis.NewScript(`
local raw = redis.call('GET', KEYS[1])
if not raw then
  if redis.call('EXISTS', KEYS[3]) == 1 then return 'EXPIRED' end
  return 'MISSING'
end
local rec = cjson.decode(raw)
local attempts = tonumber(redis.call('GET', KEYS[2]) or '0')
if attempts >= tonumber(ARGV[2]) then return 'LOCKED' end
if rec.hash ~= ARGV[1] then
  local n = redis.call('INCR', KEYS[2])
  local pttl = redis.call('PTTL', KEYS[1])
  if pttl > 0 then redis.call('PEXPIRE', KEYS[2], pttl) end
  if n >= tonumber(ARGV[2]) then return 'LOCKED' end
  return 'INVALID'
end
redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
return 'OK'
`)

// IssuePickupOTP returns the live code for stopID, or atomically stores candidate when none is
// live. The returned record is authoritative (reopening the seller console shows the same digits).
func (c *Cache) IssuePickupOTP(ctx context.Context, stopID, candidateCode, candidateHash string, ttl time.Duration) (PickupOTPRecord, error) {
	if !c.Enabled() || stopID == "" || candidateCode == "" {
		return PickupOTPRecord{}, ErrPickupOTPStoreUnavailable
	}
	if ttl <= 0 {
		ttl = 2 * time.Hour
	}
	rec := PickupOTPRecord{
		Code:      candidateCode,
		Hash:      candidateHash,
		ExpiresAt: time.Now().UTC().Add(ttl).Truncate(time.Second),
	}
	raw, err := json.Marshal(rec)
	if err != nil {
		return PickupOTPRecord{}, err
	}
	out, err := pickupOTPIssueScript.Run(ctx, c.rdb, []string{
		PickupOTPKey(stopID), PickupOTPAttemptsKey(stopID), PickupOTPIssuedKey(stopID),
	}, string(raw), ttl.Milliseconds(), (ttl + pickupOTPIssuedGrace).Milliseconds()).Result()
	if err != nil {
		return PickupOTPRecord{}, fmt.Errorf("%w: %v", ErrPickupOTPStoreUnavailable, err)
	}
	s, ok := out.(string)
	if !ok {
		return PickupOTPRecord{}, ErrPickupOTPStoreUnavailable
	}
	var stored PickupOTPRecord
	if err := json.Unmarshal([]byte(s), &stored); err != nil {
		return PickupOTPRecord{}, fmt.Errorf("%w: %v", ErrPickupOTPStoreUnavailable, err)
	}
	return stored, nil
}

// PickupOTPAttempts returns how many wrong guesses have been consumed for stopID so a caller can
// tell "this guess hit the cap" (still an invalid code) from "already locked" (locked out).
func (c *Cache) PickupOTPAttempts(ctx context.Context, stopID string) (int, error) {
	if !c.Enabled() || stopID == "" {
		return 0, ErrPickupOTPStoreUnavailable
	}
	n, err := c.rdb.Get(ctx, PickupOTPAttemptsKey(stopID)).Int()
	if errors.Is(err, redis.Nil) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("%w: %v", ErrPickupOTPStoreUnavailable, err)
	}
	return n, nil
}

// VerifyPickupOTP atomically checks the hash and consumes the code on success. Wrong guesses
// increment the attempt counter (capped at maxAttempts); a consumed or expired code can never be
// replayed because the record is deleted on success and a distinct EXPIRED marker remains.
func (c *Cache) VerifyPickupOTP(ctx context.Context, stopID, candidateHash string) (PickupOTPVerifyResult, error) {
	if !c.Enabled() || stopID == "" {
		return "", ErrPickupOTPStoreUnavailable
	}
	out, err := pickupOTPVerifyScript.Run(ctx, c.rdb, []string{
		PickupOTPKey(stopID), PickupOTPAttemptsKey(stopID), PickupOTPIssuedKey(stopID),
	}, candidateHash, PickupOTPMaxAttempts).Result()
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrPickupOTPStoreUnavailable, err)
	}
	s, ok := out.(string)
	if !ok {
		return "", ErrPickupOTPStoreUnavailable
	}
	return PickupOTPVerifyResult(s), nil
}
