package delivery

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/jackc/pgx/v5"
)

// FaceEmbeddingDim is the MobileFaceNet output width (112x112 RGB in, 192-float L2-normalized out).
const FaceEmbeddingDim = 192

// FaceMatchThreshold is the cosine-similarity floor for a positive verification. 0.72 is the
// documented operating point for MobileFaceNet: above it two captures of one face cluster, below it
// a look-alike or a different person. It is a constant, not configuration, so a phone can never
// loosen its own gate.
const FaceMatchThreshold = 0.72

// 0241 hardening thresholds. Every one of these is a server constant: the device proposes a
// vector, the gateway decides.
const (
	// FaceHardFailThreshold is the severe-mismatch floor: below it the attempt is an immediate
	// hard fail with a blackmark, never a retry.
	FaceHardFailThreshold = 0.55
	// FaceAnchorRefreshThreshold is the similarity to the immutable anchor above which a passing
	// frame may refresh its own pose template. A borderline pass (0.72-0.84) never updates a
	// template, so slow drift cannot poison the reference.
	FaceAnchorRefreshThreshold = 0.85
	// FaceDuplicateThreshold is the cross-rider cosine floor for a duplicate-face flag.
	FaceDuplicateThreshold = 0.82
	// FaceLivenessThreshold is the Silent-Face-Anti-Spoofing (MiniFASNetV2) floor. A frame below
	// it is a printed photo or a replayed screen, not a mismatch.
	FaceLivenessThreshold = 0.80
	// FaceRetrySoftMax is the number of consecutive borderline failures tolerated before the
	// penalty lands: two free retries, the third consecutive miss is a hard fail.
	FaceRetrySoftMax = 2
	// FaceRetryWindow is how long a borderline failure streak is remembered.
	FaceRetryWindow = 3 * time.Minute
	// FaceChallengeTTL is the single-use nonce lifetime.
	FaceChallengeTTL = 60 * time.Second
	// FaceShiftCheckValidity is how fresh the last successful verification must be to go online.
	FaceShiftCheckValidity = 6 * time.Hour
	// FaceRateLimitWindow and FaceRateLimitAttempts cap register/verify calls per rider.
	FaceRateLimitWindow   = 10 * time.Minute
	FaceRateLimitAttempts = 5
	// FaceMinNonZeroComponents, FaceMinStdDev and FaceMaxComponent reject a degenerate vector
	// ([1,0,...,0], a flat constant, or a sentinel) before it can ever be enrolled or matched.
	FaceMinNonZeroComponents = 160
	FaceMinStdDev            = 0.02
	FaceMaxComponent         = 0.65
	// FaceRandomCheckMinOrders and FaceRandomCheckMaxOrders bound the randomized between-order
	// check interval (3..5 delivered orders).
	FaceRandomCheckMinOrders = 3
	FaceRandomCheckMaxOrders = 5
)

// Face codes: the failure code the gateway answers with. A failed attempt returns only the code
// (never the raw score): a score oracle would let an attacker hill-climb a synthetic embedding.
const (
	FaceCodeHardFail      = "HARD_FAIL_PENALTY"
	FaceCodeRetrySoftFail = "RETRY_SOFT_FAIL"
	FaceCodeSpoofDetected = "SPOOF_DETECTED"
	FaceCodeDegenerateVec = "DEGENERATE_VECTOR"
	FaceCodeNonceInvalid  = "NONCE_INVALID"
	FaceCodeNotRegistered = "FACE_NOT_REGISTERED"
	FaceCodeAlreadyEnrol  = "FACE_ALREADY_REGISTERED"
	FaceCodeCheckRequired = "FACE_CHECK_REQUIRED"
	FaceCodeRateLimited   = "RATE_LIMITED"
	FaceCodeReplay        = "REPLAY_REJECTED"
	// Gate reasons stored in delivery_boys.face_check_reason (0241 check constraint).
	FaceCheckReasonShift   = "SHIFT_START"
	FaceCheckReasonRandom  = "RANDOM_MID_SHIFT"
	FaceCheckReasonAdmin   = "ADMIN_RESET"
	FaceCheckReasonPenalty = "PENALTY"
)

var (
	// ErrFaceAlreadyRegistered means the rider already has a reference embedding. Only a Super Admin
	// reset clears it; the rider can never overwrite their own face (a friend cannot take over).
	ErrFaceAlreadyRegistered = errors.New("face already registered")
	// ErrFaceNotRegistered means verify was called before any reference embedding exists.
	ErrFaceNotRegistered = errors.New("face not registered")
	// ErrNonceInvalid means the supplied challenge nonce is unknown, expired or already used.
	ErrNonceInvalid = errors.New("face challenge nonce is invalid")
	// ErrDegenerateVector means the embedding is a fake: wrong shape, non-finite, zero-norm, too
	// sparse, flat, or dominated by one component.
	ErrDegenerateVector = errors.New("face embedding is degenerate")
)

// faceAttemptKeyPrefix mirrors the cache key taxonomy (faazio:v1:<context>:...).
const faceAttemptKeyPrefix = "faazio:v1:delivery:face:attempts:"

// FaceStatusResponse is GET /delivery/face/status. The app-open gate reads it to pick REGISTER or
// VERIFY and to know whether a between-order check is owed.
type FaceStatusResponse struct {
	Registered        bool   `json:"registered"`
	LastVerifiedAt    string `json:"lastVerifiedAt,omitempty"`
	FaceCheckRequired bool   `json:"faceCheckRequired"`
	FaceCheckReason   string `json:"faceCheckReason,omitempty"`
	DuplicateFaceFlag bool   `json:"duplicateFaceFlag"`
}

// FaceChallengeResponse is POST /delivery/face/challenge: a single-use nonce plus the prompt the
// rider must perform. The prompt is server-chosen so a recorded clip of one blink is not reusable.
type FaceChallengeResponse struct {
	Nonce         string `json:"nonce"`
	ChallengeType string `json:"challengeType"`
	Prompt        string `json:"prompt"`
	ExpiresAt     string `json:"expiresAt"`
}

// FacePoseSet is the 3-pose enrollment: the rider turns front, then left, then right, so the
// enrolled identity is not one angle of one photograph.
type FacePoseSet struct {
	Front []float32
	Left  []float32
	Right []float32
}

// FaceRegisterResult is the POST /delivery/face/register answer. It never names the rider a
// duplicate face matched: the applicant must not learn who they look like.
type FaceRegisterResult struct {
	Registered        bool   `json:"registered"`
	RegisteredAt      string `json:"registeredAt"`
	DuplicateFaceFlag bool   `json:"duplicateFaceFlag"`
	FaceCheckRequired bool   `json:"faceCheckRequired"`
	FaceCheckReason   string `json:"faceCheckReason,omitempty"`
}

// FaceVerifyResult is the POST /delivery/face/verify decision. Verified is the only success
// signal; Code is set on every failure and Similarity is meaningful only on a pass.
type FaceVerifyResult struct {
	Verified         bool
	Code             string
	RetriesRemaining int
	BlockedUntil     *time.Time
	Similarity       float64
}

// faceEmbeddingRequest is the body of POST /delivery/face/verify: the 192-float vector computed
// on-device, the liveness score from the local anti-spoofing model and the challenge nonce. No
// image ever crosses the wire.
type faceEmbeddingRequest struct {
	Embedding     []float64 `json:"embedding"`
	LivenessScore float64   `json:"livenessScore"`
	Nonce         string    `json:"nonce"`
	DeviceID      string    `json:"deviceId,omitempty"`
	Pose          string    `json:"pose,omitempty"`
	SelfieKey     string    `json:"selfieKey,omitempty"`
}

// faceRegisterRequest is the body of POST /delivery/face/register: the 3-pose enrollment.
type faceRegisterRequest struct {
	Front         []float64 `json:"front"`
	Left          []float64 `json:"left"`
	Right         []float64 `json:"right"`
	LivenessScore float64   `json:"livenessScore"`
	Nonce         string    `json:"nonce"`
	DeviceID      string    `json:"deviceId,omitempty"`
	SelfieKey     string    `json:"selfieKey,omitempty"`
}

// normalizeEmbedding validates and L2-normalizes a client embedding. A wrong length, a NaN/Inf
// component, or an all-zero vector is a client error, never a stored value.
func normalizeEmbedding(v []float64) ([]float32, error) {
	if len(v) != FaceEmbeddingDim {
		return nil, fmt.Errorf("embedding must have %d components, got %d", FaceEmbeddingDim, len(v))
	}
	out := make([]float32, len(v))
	var sumSquares float64
	for i, x := range v {
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return nil, errors.New("embedding contains a non-finite value")
		}
		out[i] = float32(x)
		sumSquares += x * x
	}
	norm := math.Sqrt(sumSquares)
	if norm < 1e-6 {
		return nil, errors.New("embedding is all zero")
	}
	for i := range out {
		out[i] = float32(float64(out[i]) / norm)
	}
	return out, nil
}

// embeddingHash is the SHA-256 of the canonical embedding literal, stored on every face attempt so
// the same captured payload replayed on a fresh nonce is rejected.
func embeddingHash(v []float32) string {
	sum := sha256.Sum256([]byte(vectorLiteral(v)))
	return hex.EncodeToString(sum[:])
}

// validateIncomingEmbedding enforces the wire contract for client-supplied embeddings: MobileFaceNet
// emits an L2-normalized vector, so a norm far from 1 means a malformed or synthetic payload.
func validateIncomingEmbedding(raw []float64) error {
	if len(raw) != FaceEmbeddingDim {
		return fmt.Errorf("embedding must have %d components, got %d", FaceEmbeddingDim, len(raw))
	}
	var sum float64
	for _, v := range raw {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return errors.New("embedding contains a non-finite value")
		}
		sum += v * v
	}
	norm := math.Sqrt(sum)
	if norm < 0.5 || norm > 1.5 {
		return fmt.Errorf("embedding is not unit-normalized (norm %.3f)", norm)
	}
	return nil
}

// normalizeSelfieKey validates a private-bucket object key (never a public URL). An empty key is
// allowed when an older client does not upload a snapshot.
func normalizeSelfieKey(raw string) (string, error) {
	key := strings.TrimSpace(raw)
	if key == "" {
		return "", nil
	}
	if len(key) > 512 || strings.Contains(key, "://") || strings.Contains(key, "..") ||
		strings.HasPrefix(key, "/") || strings.HasPrefix(key, "http") {
		return "", errors.New("selfieKey must be a private bucket object key, not a URL or path traversal")
	}
	return key, nil
}

// validateEmbeddingPlausibility blocks the fake vectors a replayed or synthesized payload can
// carry: a one-hot sentinel ([1,0,...,0]), a flat constant vector, or a single-component spike.
// A real MobileFaceNet embedding spreads energy across nearly every component, so a sparse, flat
// or one-component-dominated vector is never a face.
func validateEmbeddingPlausibility(v []float32) error {
	if len(v) != FaceEmbeddingDim {
		return fmt.Errorf("%w: expected %d components, got %d", ErrDegenerateVector, FaceEmbeddingDim, len(v))
	}
	nonZero := 0
	var sum, sumSquares float64
	maxAbs := 0.0
	for _, x := range v {
		f := float64(x)
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return fmt.Errorf("%w: non-finite component", ErrDegenerateVector)
		}
		abs := math.Abs(f)
		if abs > 1e-6 {
			nonZero++
		}
		if abs > maxAbs {
			maxAbs = abs
		}
		sum += f
		sumSquares += f * f
	}
	n := float64(len(v))
	if nonZero < FaceMinNonZeroComponents {
		return fmt.Errorf("%w: only %d of %d components are non-zero", ErrDegenerateVector, nonZero, FaceEmbeddingDim)
	}
	mean := sum / n
	variance := sumSquares/n - mean*mean
	if variance < 0 {
		variance = 0
	}
	if math.Sqrt(variance) < FaceMinStdDev {
		return fmt.Errorf("%w: vector is flat (std-dev %.4f)", ErrDegenerateVector, math.Sqrt(variance))
	}
	if maxAbs > FaceMaxComponent {
		return fmt.Errorf("%w: one component dominates (%.4f)", ErrDegenerateVector, maxAbs)
	}
	return nil
}

// cosineSimilarity is the dot product of two unit vectors. Callers pass L2-normalized embeddings, so
// this is the cosine without a second normalization pass.
func cosineSimilarity(a, b []float32) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var dot, na, nb float64
	for i := range a {
		ai, bi := float64(a[i]), float64(b[i])
		dot += ai * bi
		na += ai * ai
		nb += bi * bi
	}
	if na == 0 || nb == 0 {
		return 0
	}
	return dot / (math.Sqrt(na) * math.Sqrt(nb))
}

// vectorLiteral renders an embedding as a pgvector text literal. The gateway never registers a
// pgvector Go type, so the cast `$n::text::vector(192)` is what keeps the driver dependency-free.
func vectorLiteral(v []float32) string {
	var b strings.Builder
	b.WriteByte('[')
	for i, x := range v {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(strconv.FormatFloat(float64(x), 'f', 7, 32))
	}
	b.WriteByte(']')
	return b.String()
}

// normalizeCredential uppercases and strips every space from a DL / RC / account number, so the
// same document always hashes to the same value (uniqueness is a SQL partial unique index).
func normalizeCredential(raw string) string {
	return strings.Join(strings.Fields(strings.ToUpper(strings.TrimSpace(raw))), "")
}

// credentialHash returns the SHA-256 hex of the normalized document plus its masked tail. The raw
// number is transient: only the hash and the last four characters are stored.
func credentialHash(raw string) (hash, masked string) {
	norm := normalizeCredential(raw)
	if norm == "" {
		return "", ""
	}
	sum := sha256.Sum256([]byte(norm))
	tail := norm
	if len(tail) > 4 {
		tail = tail[len(tail)-4:]
	}
	return hex.EncodeToString(sum[:]), "••••" + tail
}

// isUniqueViolation reports a Postgres unique-constraint conflict (23505). The message check
// matches the convention used elsewhere in this package (overhaul.go).
func isUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "23505") || strings.Contains(strings.ToLower(msg), "duplicate key")
}

// ---------------------------------------------------------------- repo

// FaceGateState is the server-owned face gate state for one rider.
type FaceGateState struct {
	Registered        bool
	VerifiedAt        *time.Time
	CheckRequired     bool
	CheckReason       string
	DuplicateFaceFlag bool
}

// FaceStatus reports whether the rider has a reference embedding, when it was last verified and
// whether the server requires a check before the next action.
func (r *Repo) FaceStatus(ctx context.Context, riderID string) (FaceGateState, error) {
	if err := r.ready(); err != nil {
		return FaceGateState{}, err
	}
	var st FaceGateState
	err := r.pool.QueryRow(ctx, `
		select face_embedding_anchor is not null,
		       face_verified_at,
		       face_check_required,
		       face_check_reason,
		       duplicate_face_flag
		  from delivery.delivery_boys where rider_id=$1`, riderID).
		Scan(&st.Registered, &st.VerifiedAt, &st.CheckRequired, &st.CheckReason, &st.DuplicateFaceFlag)
	if errors.Is(err, pgx.ErrNoRows) {
		return FaceGateState{}, ErrNotFound
	}
	return st, err
}

// Face challenge purposes: a nonce minted for one purpose cannot be consumed for the other.
const (
	FacePurposeRegister = "REGISTER"
	FacePurposeVerify   = "VERIFY"
)

// FaceModelVersion labels the on-device embedding + liveness model pair in the audit row.
const FaceModelVersion = "mobilefacenet-192+tflite-minifasnetv2"

// validFacePurpose reports whether a requested challenge purpose is REGISTER or VERIFY.
func validFacePurpose(p string) bool {
	return p == FacePurposeRegister || p == FacePurposeVerify
}

// issueFaceChallenge mints a single-use nonce (60 s TTL) with a random challenge the rider must
// perform. The challenge is server-chosen so a recorded blink video is not reusable. The nonce
// and its rider/purpose/device binding live only in Valkey (atomic GETDEL consume); a disabled or
// unreachable store returns cache.ErrFaceChallengeStoreUnavailable and the caller fails closed.
func (h *Handler) issueFaceChallenge(ctx context.Context, riderID, purpose, deviceID string) (FaceChallengeResponse, error) {
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return FaceChallengeResponse{}, err
	}
	nonce := hex.EncodeToString(raw)
	kindByte := make([]byte, 1)
	if _, err := rand.Read(kindByte); err != nil {
		return FaceChallengeResponse{}, err
	}
	kind := []string{"BLINK", "TURN_LEFT", "TURN_RIGHT"}[int(kindByte[0])%3]
	expires := time.Now().Add(FaceChallengeTTL)
	rec := cache.FaceChallengeRecord{
		RiderID:       riderID,
		Purpose:       purpose,
		ChallengeType: kind,
		DeviceID:      deviceID,
		ExpiresAt:     expires.Unix(),
	}
	if err := h.cache.PutFaceChallenge(ctx, nonce, rec, FaceChallengeTTL); err != nil {
		return FaceChallengeResponse{}, err
	}
	return FaceChallengeResponse{
		Nonce:         nonce,
		ChallengeType: kind,
		Prompt:        challengePrompt(kind),
		ExpiresAt:     expires.UTC().Format(time.RFC3339),
	}, nil
}

// challengePrompt is the exact instruction the rider is shown for a challenge type.
func challengePrompt(kind string) string {
	switch kind {
	case "TURN_LEFT":
		return "Turn your head slightly left"
	case "TURN_RIGHT":
		return "Turn your head slightly right"
	default:
		return "Blink once"
	}
}

// nonceHash is the irreversible audit fingerprint of a challenge nonce (never the raw nonce).
func nonceHash(nonce string) string {
	if nonce == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(nonce))
	return hex.EncodeToString(sum[:])
}

// consumeFaceChallenge burns the challenge nonce in Valkey (atomic GETDEL). Replay, expiry,
// wrong rider/purpose/device and an unknown nonce are one nonce-invalid answer; an unreachable
// store is a 503 and never bypasses validation. The challenge type feeds the audit row.
func (h *Handler) consumeFaceChallenge(w http.ResponseWriter, ctx context.Context, riderID, purpose, nonce, deviceID string, liveness float64) (string, bool) {
	rec, cerr := h.cache.ConsumeFaceChallenge(ctx, nonce, riderID, purpose, deviceID)
	switch {
	case cerr == nil:
		return rec.ChallengeType, true
	case errors.Is(cerr, cache.ErrFaceChallengeNotFound), errors.Is(cerr, cache.ErrFaceChallengeMismatch):
		if lerr := logFaceAttempt(ctx, h.repo, riderID, purpose, "", liveness, math.NaN(), "NONCE_INVALID",
			faceLogMeta{NonceHash: nonceHash(nonce)}); lerr != nil {
			h.writeErr(w, lerr)
			return "", false
		}
		httpx.Fail(w, http.StatusForbidden, FaceCodeNonceInvalid,
			"this challenge has expired or was already used; request a new one")
		return "", false
	default:
		httpx.Fail(w, http.StatusServiceUnavailable, "challenge_store_unavailable",
			"face challenge verification is temporarily unavailable; try again")
		return "", false
	}
}

// faceScoreArg turns an optional score into a nullable SQL argument (NaN or a negative
// similarity means "not measured").
func faceScoreArg(v float64) any {
	if math.IsNaN(v) || v < -1 {
		return nil
	}
	return v
}

// logFaceAttempt writes one immutable audit row outside a transaction (the nonce-invalid and
// degenerate-vector paths, where there is nothing to commit).
func logFaceAttempt(ctx context.Context, r *Repo, riderID, mode, challengeType string, liveness, similarity float64, outcome string, meta ...faceLogMeta) error {
	m := faceLogMeta{}
	if len(meta) > 0 {
		m = meta[0]
	}
	version := m.ModelVersion
	if version == "" {
		version = FaceModelVersion
	}
	_, err := r.pool.Exec(ctx, `
		insert into delivery.face_verification_logs
		  (log_id, rider_id, mode, challenge_type, liveness_score, similarity, outcome, embedding_hash, selfie_key, nonce_hash, model_version)
		values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
		"fv-"+shortID(), riderID, mode, challengeType,
		faceScoreArg(liveness), faceScoreArg(similarity), outcome, m.Hash, m.SelfieKey, m.NonceHash, version)
	return err
}

// logFaceAttemptTx is the in-transaction variant so a decision and its audit row commit together.
func logFaceAttemptTx(ctx context.Context, tx pgx.Tx, riderID, mode, challengeType string, liveness, similarity float64, outcome string, meta ...faceLogMeta) error {
	m := faceLogMeta{}
	if len(meta) > 0 {
		m = meta[0]
	}
	version := m.ModelVersion
	if version == "" {
		version = FaceModelVersion
	}
	_, err := tx.Exec(ctx, `
		insert into delivery.face_verification_logs
		  (log_id, rider_id, mode, challenge_type, liveness_score, similarity, outcome, embedding_hash, selfie_key, nonce_hash, model_version)
		values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
		"fv-"+shortID(), riderID, mode, challengeType,
		faceScoreArg(liveness), faceScoreArg(similarity), outcome, m.Hash, m.SelfieKey, m.NonceHash, version)
	return err
}

// RegisterFace enrolls the rider's 3-pose baseline: the front embedding becomes the permanent
// anchor (and the legacy 0203 face_embedding copy) and all three poses become secondary
// templates. It refuses a second registration so a friend holding the phone cannot replace the
// owner's face, and it flags a duplicate face against another rider's anchor (pgvector). It
// never stamps face_verified_at: only a real passing /verify may, so enrolment alone never
// satisfies the shift gate.
func (r *Repo) RegisterFace(ctx context.Context, riderID string, poses FacePoseSet, liveness float64, challengeType, nonce string, selfieKey ...string) (FaceRegisterResult, error) {
	if err := r.ready(); err != nil {
		return FaceRegisterResult{}, err
	}
	selfie := ""
	if len(selfieKey) > 0 {
		k, err := normalizeSelfieKey(selfieKey[0])
		if err != nil {
			return FaceRegisterResult{}, err
		}
		selfie = k
	}
	regHash := embeddingHash(poses.Front)
	// The 3-pose enrollment is the identity: no pose, no registration.
	for _, v := range [][]float32{poses.Front, poses.Left, poses.Right} {
		if err := validateEmbeddingPlausibility(v); err != nil {
			return FaceRegisterResult{}, err
		}
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return FaceRegisterResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var alreadyRegistered bool
	err = tx.QueryRow(ctx, `
		select face_embedding_anchor is not null from delivery.delivery_boys
		 where rider_id=$1 for update`, riderID).Scan(&alreadyRegistered)
	if errors.Is(err, pgx.ErrNoRows) {
		return FaceRegisterResult{}, ErrNotFound
	}
	if err != nil {
		return FaceRegisterResult{}, err
	}
	if alreadyRegistered {
		return FaceRegisterResult{}, ErrFaceAlreadyRegistered
	}

	// The nonce was already consumed atomically in Valkey by the handler (consumeFaceChallenge);
	// only the challenge type travels here for the audit row.
	front := vectorLiteral(poses.Front)
	left := vectorLiteral(poses.Left)
	right := vectorLiteral(poses.Right)

	// Cross-rider duplicate search over the permanent anchor. The applicant is not told who
	// matched; only the flag travels back to the app.
	var matchedRiderID string
	err = tx.QueryRow(ctx, `
		select rider_id from delivery.delivery_boys
		 where rider_id <> $1
		   and face_embedding_anchor is not null
		   and 1 - (face_embedding_anchor <=> $2::text::vector(192)) >= $3
		 order by face_embedding_anchor <=> $2::text::vector(192)
		 limit 1`, riderID, front, FaceDuplicateThreshold).Scan(&matchedRiderID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return FaceRegisterResult{}, err
	}
	duplicate := matchedRiderID != ""

	var registeredAt time.Time
	err = tx.QueryRow(ctx, `
		update delivery.delivery_boys
		   set face_embedding = string_to_array(trim(both '[]' from $2::text), ',')::real[],
		       face_embedding_anchor = $2::text::vector(192),
		       face_registered_at = now(),
		       duplicate_face_flag = $3,
		       duplicate_face_match_rider_id = nullif($4,''),
		       face_check_required = true,
		       face_check_reason = $5,
		       face_consecutive_fails = 0,
		       face_retry_window_until = null,
		       updated_at = now()
		 where rider_id = $1 and face_embedding_anchor is null and face_embedding is null
		 returning face_registered_at`,
		riderID, front, duplicate, matchedRiderID, FaceCheckReasonShift).Scan(&registeredAt)
	if errors.Is(err, pgx.ErrNoRows) {
		// Distinguish "already registered" from "no such rider" without leaking which phones exist.
		var exists bool
		if qerr := tx.QueryRow(ctx,
			`select exists(select 1 from delivery.delivery_boys where rider_id=$1)`, riderID).Scan(&exists); qerr != nil {
			return FaceRegisterResult{}, qerr
		}
		if exists {
			return FaceRegisterResult{}, ErrFaceAlreadyRegistered
		}
		return FaceRegisterResult{}, ErrNotFound
	}
	if err != nil {
		return FaceRegisterResult{}, err
	}

	// The legacy real[] column keeps the front pose, and the secondary table holds all three
	// poses. Only secondary poses are ever refreshed later: the anchor is immutable.
	for _, pose := range []struct {
		name string
		vec  string
	}{{"FRONT", front}, {"LEFT", left}, {"RIGHT", right}} {
		if _, err := tx.Exec(ctx, `
			insert into delivery.rider_face_embeddings
			  (embedding_id, rider_id, pose, embedding, source, similarity_to_anchor)
			values ($1,$2,$3,$4::text::vector(192),'ENROLL',1.0)
			on conflict (rider_id, pose) do update
			   set embedding = excluded.embedding,
			       source = excluded.source,
			       similarity_to_anchor = excluded.similarity_to_anchor,
			       created_at = now()`,
			"fe-"+shortID(), riderID, pose.name, pose.vec); err != nil {
			return FaceRegisterResult{}, err
		}
	}

	nonceHashHex := nonceHash(nonce)
	if err := logFaceAttemptTx(ctx, tx, riderID, "REGISTER", challengeType, liveness, math.NaN(), "PASS", faceLogMeta{Hash: regHash, SelfieKey: selfie, NonceHash: nonceHashHex}); err != nil {
		return FaceRegisterResult{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return FaceRegisterResult{}, err
	}
	return FaceRegisterResult{
		Registered:        true,
		RegisteredAt:      registeredAt.UTC().Format(time.RFC3339),
		DuplicateFaceFlag: duplicate,
		FaceCheckRequired: true,
		FaceCheckReason:   FaceCheckReasonShift,
	}, nil
}

// VerifyFace compares an on-device embedding against the permanent anchor and the secondary pose
// templates, applies the liveness and anti-spoofing gates, and walks the fair penalty ladder. On
// a passing frame with liveness and a similarity to the immutable anchor of at least
// FaceAnchorRefreshThreshold it refreshes that pose's secondary template — never the anchor, so a
// slow drift can never poison the identity reference. A borderline pass (0.72-0.84) updates
// nothing.
func (r *Repo) VerifyFace(ctx context.Context, riderID string, candidate []float32, pose string, liveness float64, challengeType, nonce string, selfieKey ...string) (FaceVerifyResult, error) {
	if err := r.ready(); err != nil {
		return FaceVerifyResult{}, err
	}
	selfie := ""
	if len(selfieKey) > 0 {
		k, err := normalizeSelfieKey(selfieKey[0])
		if err != nil {
			return FaceVerifyResult{}, err
		}
		selfie = k
	}
	verifyHash := embeddingHash(candidate)
	meta := faceLogMeta{Hash: verifyHash, SelfieKey: selfie, NonceHash: nonceHash(nonce)}
	if err := validateEmbeddingPlausibility(candidate); err != nil {
		return FaceVerifyResult{}, err
	}
	if pose != "FRONT" && pose != "LEFT" && pose != "RIGHT" {
		pose = "FRONT"
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return FaceVerifyResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	cand := vectorLiteral(candidate)
	var (
		hasAnchor   bool
		consecutive int
		retryWindow *time.Time
		anchorSim   float64
	)
	err = tx.QueryRow(ctx, `
		select face_embedding_anchor is not null,
		       face_consecutive_fails,
		       face_retry_window_until,
		       coalesce(1 - (face_embedding_anchor <=> $2::text::vector(192)), -1)
		  from delivery.delivery_boys where rider_id=$1 for update`, riderID, cand).
		Scan(&hasAnchor, &consecutive, &retryWindow, &anchorSim)
	if errors.Is(err, pgx.ErrNoRows) {
		return FaceVerifyResult{}, ErrNotFound
	}
	if err != nil {
		return FaceVerifyResult{}, err
	}
	if !hasAnchor {
		return FaceVerifyResult{}, ErrFaceNotRegistered
	}

	// Reject a replayed captured embedding reused with a fresh nonce within 24 hours. Only
	// VERIFY rows count: the enrollment (REGISTER) row carries the anchor's own hash, and the
	// first legitimate verify against that anchor must not be rejected for matching it.
	var replayed bool
	if err := tx.QueryRow(ctx, `
		select exists(
			select 1 from delivery.face_verification_logs
			 where rider_id=$1 and embedding_hash=$2 and mode='VERIFY'
			   and outcome in ('PASS','RETRY_SOFT_FAIL','HARD_FAIL_PENALTY')
			   and created_at > now() - interval '24 hours')`, riderID, verifyHash).Scan(&replayed); err != nil {
		return FaceVerifyResult{}, err
	}
	if replayed {
		if err := logFaceAttemptTx(ctx, tx, riderID, "VERIFY", challengeType, liveness, math.NaN(), FaceCodeReplay, meta); err != nil {
			return FaceVerifyResult{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return FaceVerifyResult{}, err
		}
		return FaceVerifyResult{Verified: false, Code: FaceCodeReplay}, nil
	}

	// The decision is the best match over the anchor and every stored pose template, so an
	// off-axis capture (a left turn under a helmet) is not a false rejection.
	var secondarySim float64
	if err := tx.QueryRow(ctx, `
		select coalesce(max(1 - (embedding <=> $2::text::vector(192))), -1)
		  from delivery.rider_face_embeddings where rider_id=$1`, riderID, cand).Scan(&secondarySim); err != nil {
		return FaceVerifyResult{}, err
	}

	// The nonce was already consumed atomically in Valkey by the handler (consumeFaceChallenge);
	// the challenge type travels here for the audit row.
	similarity := anchorSim
	if secondarySim > similarity {
		similarity = secondarySim
	}
	now := time.Now().UTC()

	// A liveness failure or a severe mismatch is an immediate hard fail: no free retry.
	spoofed := liveness < FaceLivenessThreshold
	severe := !spoofed && similarity < FaceHardFailThreshold
	if spoofed || severe {
		note := "automatic face verification mismatch"
		outcome := "HARD_FAIL_PENALTY"
		if spoofed {
			note = "automatic face liveness failure"
			outcome = "SPOOF_DETECTED"
		}
		blockedUntil, err := applyFacePenaltyTx(ctx, tx, riderID, note, "system:face-verify")
		if err != nil {
			return FaceVerifyResult{}, err
		}
		if err := logFaceAttemptTx(ctx, tx, riderID, "VERIFY", challengeType, liveness, similarity, outcome); err != nil {
			return FaceVerifyResult{}, err
		}
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_boys
			   set face_consecutive_fails = 0, face_retry_window_until = null,
			       face_check_required = true, face_check_reason = $2,
			       face_check_due_at = now(), updated_at = now()
			 where rider_id=$1`, riderID, FaceCheckReasonPenalty); err != nil {
			return FaceVerifyResult{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return FaceVerifyResult{}, err
		}
		code := FaceCodeHardFail
		if spoofed {
			code = FaceCodeSpoofDetected
		}
		return FaceVerifyResult{Code: code, BlockedUntil: blockedUntil}, nil
	}

	// Borderline mismatch: two free retries inside a 3-minute window. Only the third consecutive
	// miss (or a miss after the window lapsed) lands the penalty.
	if similarity < FaceMatchThreshold {
		fails := 1
		if retryWindow != nil && retryWindow.After(now) {
			fails = consecutive + 1
		}
		if fails > FaceRetrySoftMax {
			blockedUntil, err := applyFacePenaltyTx(ctx, tx, riderID, "repeated face verification mismatch",
				"system:face-verify")
			if err != nil {
				return FaceVerifyResult{}, err
			}
			if err := logFaceAttemptTx(ctx, tx, riderID, "VERIFY", challengeType, liveness, similarity, "HARD_FAIL_PENALTY"); err != nil {
				return FaceVerifyResult{}, err
			}
			if _, err := tx.Exec(ctx, `
				update delivery.delivery_boys
				   set face_consecutive_fails = 0, face_retry_window_until = null,
				       face_check_required = true, face_check_reason = $2,
				       face_check_due_at = now(), updated_at = now()
				 where rider_id=$1`, riderID, FaceCheckReasonPenalty); err != nil {
				return FaceVerifyResult{}, err
			}
			if err := tx.Commit(ctx); err != nil {
				return FaceVerifyResult{}, err
			}
			return FaceVerifyResult{Code: FaceCodeHardFail, BlockedUntil: blockedUntil}, nil
		}
		window := now.Add(FaceRetryWindow)
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_boys
			   set face_consecutive_fails = $2, face_retry_window_until = $3, updated_at = now()
			 where rider_id=$1`, riderID, fails, window); err != nil {
			return FaceVerifyResult{}, err
		}
		if err := logFaceAttemptTx(ctx, tx, riderID, "VERIFY", challengeType, liveness, similarity, "RETRY_SOFT_FAIL"); err != nil {
			return FaceVerifyResult{}, err
		}
		if err := tx.Commit(ctx); err != nil {
			return FaceVerifyResult{}, err
		}
		return FaceVerifyResult{
			Code:             FaceCodeRetrySoftFail,
			RetriesRemaining: FaceRetrySoftMax - (fails - 1),
		}, nil
	}

	// Pass. The anchor never moves; only a high-confidence frame may refresh its own pose
	// template, and only when the similarity was measured against the anchor itself.
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_boys
		   set face_verified_at = $2,
		       face_consecutive_fails = 0,
		       face_retry_window_until = null,
		       face_check_required = false,
		       face_check_reason = '',
		       face_check_due_at = null,
		       updated_at = now()
		 where rider_id=$1`, riderID, now); err != nil {
		return FaceVerifyResult{}, err
	}
	if anchorSim >= FaceAnchorRefreshThreshold {
		if _, err := tx.Exec(ctx, `
			insert into delivery.rider_face_embeddings
			  (embedding_id, rider_id, pose, embedding, source, similarity_to_anchor)
			values ($1,$2,$3,$4::text::vector(192),'HIGH_CONFIDENCE_REFRESH',$5)
			on conflict (rider_id, pose) do update
			   set embedding = excluded.embedding,
			       source = excluded.source,
			       similarity_to_anchor = excluded.similarity_to_anchor`,
			"fe-"+shortID(), riderID, pose, cand, anchorSim); err != nil {
			return FaceVerifyResult{}, err
		}
	}
	if err := logFaceAttemptTx(ctx, tx, riderID, "VERIFY", challengeType, liveness, similarity, "PASS", meta); err != nil {
		return FaceVerifyResult{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return FaceVerifyResult{}, err
	}
	return FaceVerifyResult{
		Verified:         true,
		RetriesRemaining: FaceRetrySoftMax,
		Similarity:       similarity,
	}, nil
}

// applyFacePenaltyTx records the FACE_MISMATCH blackmark (-40 health, +24h order block, +24h
// incentive restriction) inside the caller's transaction. The incentive restriction is the 24h
// face penalty itself, never the 7-day severe-admin window: an honest rider is not locked out of
// incentives for a week over one bad frame.
func applyFacePenaltyTx(ctx context.Context, tx pgx.Tx, riderID, note, actor string) (*time.Time, error) {
	var health int
	err := tx.QueryRow(ctx, `select health_score from delivery.delivery_boys where rider_id=$1 for update`, riderID).Scan(&health)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	newHealth, delta, blockUntil, _, _ := assessBlackmark(health, BlackmarkFaceMismatch, now)
	restrictUntil := now.Add(FaceMismatchBlockHours * time.Hour)
	bmID := "bm-" + shortID()
	if _, err := tx.Exec(ctx, `
		insert into delivery.rider_blackmarks
		  (blackmark_id, rider_id, order_id, reason, note, health_delta, created_by)
		values ($1,$2,null,$3,$4,$5,$6)`,
		bmID, riderID, BlackmarkFaceMismatch, note, delta, actor); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_boys
		   set health_score = $2,
		       order_blocked_until = case
		         when order_blocked_until is null or order_blocked_until < $3 then $3
		         else order_blocked_until end,
		       incentive_restricted_until = case
		         when incentive_restricted_until is null or incentive_restricted_until < $4 then $4
		         else incentive_restricted_until end,
		       updated_at = now()
		 where rider_id=$1`, riderID, newHealth, blockUntil, restrictUntil); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `
		insert into delivery.rider_health_events (event_id, rider_id, delta, reason, ref_id, created_by)
		values ($1,$2,$3,$4,$5,$6)`,
		"he-"+shortID(), riderID, -delta, BlackmarkFaceMismatch, bmID, actor); err != nil {
		return nil, err
	}
	return blockUntil, nil
}

// ResetFace is the Super Admin recovery path: it clears the enrolled anchor, the legacy
// embedding and every secondary pose template, and arms a face check with reason ADMIN_RESET.
// The rider must re-enroll (3 poses) and then pass a real verification.
func (r *Repo) ResetFace(ctx context.Context, riderID string) (Rider, error) {
	if err := r.ready(); err != nil {
		return Rider{}, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Rider{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, `
		update delivery.delivery_boys
		   set face_embedding = null,
		       face_embedding_anchor = null,
		       face_registered_at = null,
		       face_verified_at = null,
		       face_check_required = true,
		       face_check_reason = $2,
		       face_check_due_at = now(),
		       face_consecutive_fails = 0,
		       face_retry_window_until = null,
		       duplicate_face_flag = false,
		       duplicate_face_match_rider_id = null,
		       updated_at = now()
		 where rider_id=$1`, riderID, FaceCheckReasonAdmin)
	if err != nil {
		return Rider{}, err
	}
	if tag.RowsAffected() == 0 {
		return Rider{}, ErrNotFound
	}
	if _, err := tx.Exec(ctx, `delete from delivery.rider_face_embeddings where rider_id=$1`, riderID); err != nil {
		return Rider{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Rider{}, err
	}
	return r.riderByID(ctx, r.pool, riderID)
}

// scheduleMidShiftFaceCheckTx counts a completed delivery and, when the rider's randomized
// interval is reached, arms a between-order check. The interval is re-rolled from 3..5 orders so
// a rider cannot time an evasion around a fixed cadence.
func scheduleMidShiftFaceCheckTx(ctx context.Context, tx pgx.Tx, riderID string) error {
	var since, next int
	err := tx.QueryRow(ctx, `
		select orders_since_face_check, next_face_check_after_orders
		  from delivery.delivery_boys where rider_id=$1 for update`, riderID).Scan(&since, &next)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if next < FaceRandomCheckMinOrders || next > FaceRandomCheckMaxOrders {
		next = FaceRandomCheckMinOrders
	}
	since++
	if since < next {
		if _, err := tx.Exec(ctx, `
			update delivery.delivery_boys
			   set orders_since_face_check = $2, updated_at = now()
			 where rider_id=$1`, riderID, since); err != nil {
			return err
		}
		return nil
	}
	raw := make([]byte, 1)
	if _, err := rand.Read(raw); err != nil {
		return err
	}
	span := FaceRandomCheckMaxOrders - FaceRandomCheckMinOrders + 1
	nextOrders := FaceRandomCheckMinOrders + int(raw[0])%span
	if _, err := tx.Exec(ctx, `
		update delivery.delivery_boys
		   set orders_since_face_check = 0,
		       next_face_check_after_orders = $2,
		       face_check_required = true,
		       face_check_reason = $3,
		       face_check_due_at = now(),
		       updated_at = now()
		 where rider_id=$1`, riderID, nextOrders, FaceCheckReasonRandom); err != nil {
		return err
	}
	return nil
}

// ---------------------------------------------------------------- handlers

// faceStatus handles GET /delivery/face/status.
func (h *Handler) faceStatus(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentFaceEnroller(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	st, err := h.repo.FaceStatus(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	resp := FaceStatusResponse{
		Registered:        st.Registered,
		FaceCheckRequired: st.CheckRequired,
		FaceCheckReason:   st.CheckReason,
		DuplicateFaceFlag: st.DuplicateFaceFlag,
	}
	if st.VerifiedAt != nil {
		resp.LastVerifiedAt = st.VerifiedAt.UTC().Format(time.RFC3339)
	}
	httpx.JSON(w, http.StatusOK, resp)
}

// faceChallenge handles POST /delivery/face/challenge: a single-use nonce plus a server-chosen
// challenge the rider must perform in the captured frame. The nonce lives in Valkey only; an
// unreachable store answers 503 and never issues a challenge without a burnable record.
func (h *Handler) faceChallenge(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentFaceEnroller(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	var req struct {
		Purpose  string `json:"purpose"`
		DeviceID string `json:"deviceId"`
	}
	if r.Body != nil {
		raw, rerr := io.ReadAll(r.Body)
		if rerr != nil {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
			return
		}
		if len(strings.TrimSpace(string(raw))) > 0 {
			if derr := json.Unmarshal(raw, &req); derr != nil {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
				return
			}
		}
	}
	purpose := strings.TrimSpace(req.Purpose)
	if purpose == "" {
		purpose = FacePurposeVerify
	}
	if !validFacePurpose(purpose) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_purpose", "purpose must be REGISTER or VERIFY")
		return
	}
	challenge, err := h.issueFaceChallenge(r.Context(), rider.RiderID, purpose, strings.TrimSpace(req.DeviceID))
	if err != nil {
		if errors.Is(err, cache.ErrFaceChallengeStoreUnavailable) {
			httpx.Fail(w, http.StatusServiceUnavailable, "challenge_store_unavailable",
				"face challenge verification is temporarily unavailable; try again")
			return
		}
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, challenge)
}

// allowFaceAttempt applies the per-rider attempt budget (5 attempts / 10 minutes). A disabled
// Valkey returns 0 from Incr, which the cache package documents as "unlimited": the limiter never
// locks an honest rider out of a live shift while the counter store is down.
func (h *Handler) allowFaceAttempt(ctx context.Context, riderID string) bool {
	n, err := h.cache.Incr(ctx, faceAttemptKeyPrefix+riderID, FaceRateLimitWindow)
	if err != nil {
		return true
	}
	if n <= 0 {
		return true
	}
	return n <= FaceRateLimitAttempts
}

// refundFaceAttempt returns the budget spent by a call that succeeded, so honest register and
// verify calls never lock a rider out; only failed attempts count toward the 5/10-minute cap.
func (h *Handler) refundFaceAttempt(ctx context.Context, riderID string) {
	if _, err := h.cache.IncrBy(ctx, faceAttemptKeyPrefix+riderID, -1, FaceRateLimitWindow); err != nil {
		return
	}
}

// faceRateLimited answers the 429 shape shared by register and verify.
func faceRateLimited(w http.ResponseWriter) {
	httpx.JSON(w, http.StatusTooManyRequests, map[string]any{
		"ok":         false,
		"code":       FaceCodeRateLimited,
		"retryAfter": int(FaceRateLimitWindow / time.Second),
	})
}

// registerFace handles POST /delivery/face/register: 3-pose enrollment with a single-use nonce.
func (h *Handler) registerFace(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentFaceEnroller(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !h.allowFaceAttempt(r.Context(), rider.RiderID) {
		faceRateLimited(w)
		return
	}
	var req faceRegisterRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	nonce := strings.TrimSpace(req.Nonce)
	if nonce == "" {
		httpx.Fail(w, http.StatusForbidden, FaceCodeNonceInvalid, "a challenge nonce is required")
		return
	}
	for _, raw := range [][]float64{req.Front, req.Left, req.Right} {
		if berr := validateIncomingEmbedding(raw); berr != nil {
			httpx.Fail(w, http.StatusBadRequest, FaceCodeDegenerateVec, berr.Error())
			return
		}
	}
	front, err := normalizeEmbedding(req.Front)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, FaceCodeDegenerateVec, err.Error())
		return
	}
	left, err := normalizeEmbedding(req.Left)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, FaceCodeDegenerateVec, err.Error())
		return
	}
	right, err := normalizeEmbedding(req.Right)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, FaceCodeDegenerateVec, err.Error())
		return
	}
	for _, v := range [][]float32{front, left, right} {
		if perr := validateEmbeddingPlausibility(v); perr != nil {
			if lerr := logFaceAttempt(r.Context(), h.repo, rider.RiderID, "REGISTER", "",
				req.LivenessScore, math.NaN(), "DEGENERATE_VECTOR"); lerr != nil {
				h.writeErr(w, lerr)
				return
			}
			httpx.Fail(w, http.StatusBadRequest, FaceCodeDegenerateVec, perr.Error())
			return
		}
	}
	selfieKey, serr := normalizeSelfieKey(req.SelfieKey)
	if serr != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_selfie_key", serr.Error())
		return
	}
	challengeType, ok := h.consumeFaceChallenge(w, r.Context(), rider.RiderID, FacePurposeRegister, nonce, req.DeviceID, req.LivenessScore)
	if !ok {
		return
	}
	result, err := h.repo.RegisterFace(r.Context(), rider.RiderID,
		FacePoseSet{Front: front, Left: left, Right: right}, req.LivenessScore, challengeType, nonce, selfieKey)
	switch {
	case errors.Is(err, ErrFaceAlreadyRegistered):
		httpx.Fail(w, http.StatusConflict, FaceCodeAlreadyEnrol,
			"this rider already has a registered face; ask a Super Admin to reset it")
		return
	case errors.Is(err, ErrNonceInvalid):
		if lerr := logFaceAttempt(r.Context(), h.repo, rider.RiderID, "REGISTER", "",
			req.LivenessScore, math.NaN(), "NONCE_INVALID"); lerr != nil {
			h.writeErr(w, lerr)
			return
		}
		httpx.Fail(w, http.StatusForbidden, FaceCodeNonceInvalid,
			"this challenge has expired or was already used; request a new one")
		return
	case errors.Is(err, ErrDegenerateVector):
		if lerr := logFaceAttempt(r.Context(), h.repo, rider.RiderID, "REGISTER", "",
			req.LivenessScore, math.NaN(), "DEGENERATE_VECTOR"); lerr != nil {
			h.writeErr(w, lerr)
			return
		}
		httpx.Fail(w, http.StatusBadRequest, FaceCodeDegenerateVec, err.Error())
		return
	case err != nil:
		h.writeErr(w, err)
		return
	}
	h.refundFaceAttempt(r.Context(), rider.RiderID)
	h.auditEvent(r.Context(), "DELIVERY_FACE_REGISTER", rider.RiderID, nil, map[string]any{
		"dimensions":      len(front),
		"duplicateFace":   result.DuplicateFaceFlag,
		"faceCheckNeeded": result.FaceCheckRequired,
	})
	httpx.JSON(w, http.StatusOK, result)
}

// verifyFace handles POST /delivery/face/verify. A failed attempt answers only the generic
// { ok: false, code, retriesRemaining, blockedUntil } shape: the raw similarity is never
// returned on a failure, so a rider cannot hill-climb a synthetic vector against the gate.
func (h *Handler) verifyFace(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !h.allowFaceAttempt(r.Context(), rider.RiderID) {
		faceRateLimited(w)
		return
	}
	var req faceEmbeddingRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	nonce := strings.TrimSpace(req.Nonce)
	if nonce == "" {
		httpx.Fail(w, http.StatusForbidden, FaceCodeNonceInvalid, "a challenge nonce is required")
		return
	}
	if berr := validateIncomingEmbedding(req.Embedding); berr != nil {
		httpx.Fail(w, http.StatusBadRequest, FaceCodeDegenerateVec, berr.Error())
		return
	}
	embedding, err := normalizeEmbedding(req.Embedding)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, FaceCodeDegenerateVec, err.Error())
		return
	}
	if perr := validateEmbeddingPlausibility(embedding); perr != nil {
		if lerr := logFaceAttempt(r.Context(), h.repo, rider.RiderID, "VERIFY", "",
			req.LivenessScore, math.NaN(), "DEGENERATE_VECTOR"); lerr != nil {
			h.writeErr(w, lerr)
			return
		}
		httpx.Fail(w, http.StatusBadRequest, FaceCodeDegenerateVec, perr.Error())
		return
	}
	selfieKey, serr := normalizeSelfieKey(req.SelfieKey)
	if serr != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_selfie_key", serr.Error())
		return
	}
	challengeType, ok := h.consumeFaceChallenge(w, r.Context(), rider.RiderID, FacePurposeVerify, nonce, req.DeviceID, req.LivenessScore)
	if !ok {
		return
	}
	result, err := h.repo.VerifyFace(r.Context(), rider.RiderID, embedding,
		strings.ToUpper(strings.TrimSpace(req.Pose)), req.LivenessScore, challengeType, nonce, selfieKey)
	switch {
	case errors.Is(err, ErrFaceNotRegistered):
		httpx.Fail(w, http.StatusConflict, FaceCodeNotRegistered, "register a face before verifying")
		return
	case errors.Is(err, ErrNonceInvalid):
		if lerr := logFaceAttempt(r.Context(), h.repo, rider.RiderID, "VERIFY", "",
			req.LivenessScore, math.NaN(), "NONCE_INVALID"); lerr != nil {
			h.writeErr(w, lerr)
			return
		}
		httpx.Fail(w, http.StatusForbidden, FaceCodeNonceInvalid,
			"this challenge has expired or was already used; request a new one")
		return
	case errors.Is(err, ErrDegenerateVector):
		if lerr := logFaceAttempt(r.Context(), h.repo, rider.RiderID, "VERIFY", "",
			req.LivenessScore, math.NaN(), "DEGENERATE_VECTOR"); lerr != nil {
			h.writeErr(w, lerr)
			return
		}
		httpx.Fail(w, http.StatusBadRequest, FaceCodeDegenerateVec, err.Error())
		return
	case err != nil:
		h.writeErr(w, err)
		return
	}
	if !result.Verified {
		body := map[string]any{
			"ok":               false,
			"code":             result.Code,
			"retriesRemaining": result.RetriesRemaining,
		}
		if result.BlockedUntil != nil {
			body["blockedUntil"] = result.BlockedUntil.UTC().Format(time.RFC3339)
		}
		h.auditEvent(r.Context(), "DELIVERY_FACE_"+result.Code, rider.RiderID, nil, map[string]any{
			"code": result.Code,
		})
		httpx.JSON(w, http.StatusForbidden, body)
		return
	}
	h.refundFaceAttempt(r.Context(), rider.RiderID)
	httpx.JSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"verified":         true,
		"verifiedAt":       time.Now().UTC().Format(time.RFC3339),
		"retriesRemaining": result.RetriesRemaining,
		"similarity":       math.Round(result.Similarity*1000) / 1000,
	})
}
