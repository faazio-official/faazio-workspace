package delivery

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/cache"
)

// The seller→rider pickup handover is a 4-digit code (0194), not a QR: the seller reads it out at the
// counter and the rider types it on the route screen. The code is bound to the pickup stop, stored
// hashed for verification plus plaintext for re-display, and reuses the same 5-attempt cap as the
// customer handover OTP.

const (
	// pickupOTPTTL is how long a seller's pickup code stays valid. Reopening the console inside the
	// window shows the same digits; after it, a fresh code is minted.
	pickupOTPTTL = 2 * time.Hour
	// pickupOTPMin keeps the code in 1000-9999 so it is always four visible digits.
	pickupOTPMin = 1000
	pickupOTPMax = 9999
)

// handoverOTPTTL is the customer handover code's life. It is re-armed every time the rider marks the
// DROP stop AT_CUSTOMER (the moment the code is actually needed) and by the rider's explicit
// "resend" call, so a slow trip can never strand a delivery on an expired code.
const handoverOTPTTL = 30 * time.Minute

var (
	// ErrPickupOTPRequired means no code has been issued for the stop yet (or it was already used).
	ErrPickupOTPRequired = errors.New("delivery: pickup OTP not issued")
	// ErrInvalidPickupOTP is a wrong code for the stop.
	ErrInvalidPickupOTP = errors.New("delivery: invalid pickup OTP")
	// ErrPickupOTPExpired is a code past its 2-hour window.
	ErrPickupOTPExpired = errors.New("delivery: pickup OTP expired")
	// ErrPickupOTPLocked is the 5-attempt cap for the stop.
	ErrPickupOTPLocked = errors.New("delivery: pickup OTP locked")
	// ErrPickupOTPUnavailable is returned when Valkey is down or unconfigured; the handover never
	// falls back to Postgres.
	ErrPickupOTPUnavailable = errors.New("delivery: pickup OTP store unavailable")
)

// IssuePickupHandover returns the seller's pickup code for the order's active delivery job. An
// unexpired code is returned unchanged so reopening the console shows the same digits; otherwise a
// fresh code is minted, persisted and the attempt counter reset.
func (h *Handler) IssuePickupHandover(ctx context.Context, customerOrderID string) (contracts.PickupHandover, error) {
	customerOrderID = strings.TrimSpace(customerOrderID)
	if customerOrderID == "" {
		return contracts.PickupHandover{}, ErrNotFound
	}
	stopID, _, err := h.repo.PickupStopByCustomerOrder(ctx, customerOrderID)
	if err != nil {
		return contracts.PickupHandover{}, err
	}
	code, err := newPickupOTP()
	if err != nil {
		return contracts.PickupHandover{}, err
	}
	rec, err := h.cache.IssuePickupOTP(ctx, stopID, code, hashOTP(code, stopID), pickupOTPTTL)
	if err != nil {
		if errors.Is(err, cache.ErrPickupOTPStoreUnavailable) {
			return contracts.PickupHandover{}, ErrPickupOTPUnavailable
		}
		return contracts.PickupHandover{}, err
	}
	return contracts.PickupHandover{
		CustomerOrderID: customerOrderID,
		StopID:          stopID,
		OTP:             rec.Code,
		ExpiresAt:       rec.ExpiresAt.UTC(),
	}, nil
}

// newPickupOTP returns a crypto-random 4-digit code in 1000-9999.
func newPickupOTP() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(pickupOTPMax-pickupOTPMin+1))
	if err != nil {
		return "", fmt.Errorf("delivery: pickup otp entropy: %w", err)
	}
	return fmt.Sprintf("%d", n.Int64()+pickupOTPMin), nil
}

// storeLabel is the store name a rider message can use; empty labels fall back to plain words.
func storeLabel(store string) string {
	if strings.TrimSpace(store) == "" {
		return "the store"
	}
	return store
}
