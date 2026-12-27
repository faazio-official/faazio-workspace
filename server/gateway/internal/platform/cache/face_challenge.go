package cache

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

// Face challenge nonces live only in Valkey (no Postgres row). Each nonce is bound to the rider,
// the purpose (REGISTER or VERIFY) and, when the client supplies one, the device. Consume is an
// atomic GETDEL so a nonce is strictly single-use; the key TTL bounds its lifetime.
const faceChallengeKeyPrefix = "faazio:v1:delivery:face:challenge:"

// FaceChallengeKey is the Valkey key for a challenge nonce.
func FaceChallengeKey(nonce string) string { return faceChallengeKeyPrefix + nonce }

// FaceChallengeRecord is the server-side challenge state stored under the nonce key.
type FaceChallengeRecord struct {
	RiderID       string `json:"riderId"`
	Purpose       string `json:"purpose"`
	ChallengeType string `json:"challengeType"`
	DeviceID      string `json:"deviceId,omitempty"`
	ExpiresAt     int64  `json:"expiresAt"`
}

// Face challenge store errors. A caller must fail closed on StoreUnavailable: there is no
// Postgres or in-memory fallback for nonce validation.
var (
	ErrFaceChallengeStoreUnavailable = errors.New("cache: face challenge store unavailable")
	ErrFaceChallengeNotFound         = errors.New("cache: face challenge not found or expired")
	ErrFaceChallengeMismatch         = errors.New("cache: face challenge binding mismatch")
)

// PutFaceChallenge stores a fresh nonce with a TTL. A disabled or unreachable Valkey is an error.
func (c *Cache) PutFaceChallenge(ctx context.Context, nonce string, rec FaceChallengeRecord, ttl time.Duration) error {
	if !c.Enabled() {
		return ErrFaceChallengeStoreUnavailable
	}
	raw, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	ok, err := c.rdb.SetNX(ctx, FaceChallengeKey(nonce), raw, ttl).Result()
	if err != nil {
		return fmt.Errorf("%w: %v", ErrFaceChallengeStoreUnavailable, err)
	}
	if !ok {
		return fmt.Errorf("%w: nonce collision", ErrFaceChallengeStoreUnavailable)
	}
	return nil
}

// ConsumeFaceChallenge atomically reads and deletes the nonce (GETDEL), then verifies the rider,
// purpose and device binding. The nonce is burned even on a mismatch: a caller holding a stolen
// nonce cannot retry it, and the legitimate owner requests a fresh one.
func (c *Cache) ConsumeFaceChallenge(ctx context.Context, nonce, riderID, purpose, deviceID string) (FaceChallengeRecord, error) {
	if !c.Enabled() {
		return FaceChallengeRecord{}, ErrFaceChallengeStoreUnavailable
	}
	raw, err := c.rdb.GetDel(ctx, FaceChallengeKey(nonce)).Bytes()
	if errors.Is(err, redis.Nil) {
		return FaceChallengeRecord{}, ErrFaceChallengeNotFound
	}
	if err != nil {
		return FaceChallengeRecord{}, fmt.Errorf("%w: %v", ErrFaceChallengeStoreUnavailable, err)
	}
	var rec FaceChallengeRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return FaceChallengeRecord{}, ErrFaceChallengeMismatch
	}
	if rec.RiderID != riderID || rec.Purpose != purpose {
		return FaceChallengeRecord{}, ErrFaceChallengeMismatch
	}
	if rec.DeviceID != "" && rec.DeviceID != deviceID {
		return FaceChallengeRecord{}, ErrFaceChallengeMismatch
	}
	return rec, nil
}
