package delivery

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"time"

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

var (
	// ErrFaceAlreadyRegistered means the rider already has a reference embedding. Only a Super Admin
	// reset clears it; the rider can never overwrite their own face (a friend cannot take over).
	ErrFaceAlreadyRegistered = errors.New("face already registered")
	// ErrFaceNotRegistered means verify was called before any reference embedding exists.
	ErrFaceNotRegistered = errors.New("face not registered")
)

// FaceStatusResponse is GET /delivery/face/status.
type FaceStatusResponse struct {
	Registered     bool   `json:"registered"`
	LastVerifiedAt string `json:"lastVerifiedAt,omitempty"`
}

// faceEmbeddingRequest is the body of register/verify: the 192-float vector computed on-device.
// No image ever crosses the wire.
type faceEmbeddingRequest struct {
	Embedding []float64 `json:"embedding"`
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

// FaceStatus reports whether the rider has a reference embedding and when it was last verified.
func (r *Repo) FaceStatus(ctx context.Context, riderID string) (bool, *time.Time, error) {
	if err := r.ready(); err != nil {
		return false, nil, err
	}
	var registered bool
	var verified *time.Time
	err := r.pool.QueryRow(ctx, `
		select face_embedding is not null, face_verified_at
		  from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&registered, &verified)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil, ErrNotFound
	}
	return registered, verified, err
}

// RegisterFace locks the rider's reference embedding. It writes only when face_embedding is NULL;
// a second registration is refused so a friend holding the phone cannot replace the owner's face.
func (r *Repo) RegisterFace(ctx context.Context, riderID string, embedding []float32) (time.Time, error) {
	if err := r.ready(); err != nil {
		return time.Time{}, err
	}
	var registeredAt time.Time
	err := r.pool.QueryRow(ctx, `
		update delivery.delivery_boys
		   set face_embedding = $2::real[], face_registered_at = now(), face_verified_at = now(),
		       updated_at = now()
		 where rider_id = $1 and face_embedding is null
		 returning face_registered_at`, riderID, embedding).Scan(&registeredAt)
	if errors.Is(err, pgx.ErrNoRows) {
		// Distinguish "already registered" from "no such rider" without leaking which phones exist.
		var exists bool
		if qerr := r.pool.QueryRow(ctx,
			`select exists(select 1 from delivery.delivery_boys where rider_id=$1)`, riderID).Scan(&exists); qerr != nil {
			return time.Time{}, qerr
		}
		if exists {
			return time.Time{}, ErrFaceAlreadyRegistered
		}
		return time.Time{}, ErrNotFound
	}
	return registeredAt, err
}

// VerifyFace compares an on-device embedding against the stored reference and stamps the successful
// verification. It returns the cosine similarity and whether it met FaceMatchThreshold.
func (r *Repo) VerifyFace(ctx context.Context, riderID string, embedding []float32) (float64, bool, error) {
	if err := r.ready(); err != nil {
		return 0, false, err
	}
	var stored []float32
	err := r.pool.QueryRow(ctx,
		`select face_embedding from delivery.delivery_boys where rider_id=$1`, riderID).Scan(&stored)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, ErrNotFound
	}
	if err != nil {
		return 0, false, err
	}
	if len(stored) == 0 {
		return 0, false, ErrFaceNotRegistered
	}
	similarity := cosineSimilarity(embedding, stored)
	if similarity < FaceMatchThreshold {
		return similarity, false, nil
	}
	if _, err := r.pool.Exec(ctx, `
		update delivery.delivery_boys set face_verified_at = now(), updated_at = now()
		 where rider_id = $1`, riderID); err != nil {
		return similarity, false, err
	}
	return similarity, true, nil
}

// faceStatus handles GET /delivery/face/status.
func (h *Handler) faceStatus(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	registered, verified, err := h.repo.FaceStatus(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	resp := FaceStatusResponse{Registered: registered}
	if verified != nil {
		resp.LastVerifiedAt = verified.UTC().Format(time.RFC3339)
	}
	httpx.JSON(w, http.StatusOK, resp)
}

// registerFace handles POST /delivery/face/register.
func (h *Handler) registerFace(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	var req faceEmbeddingRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	embedding, err := normalizeEmbedding(req.Embedding)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_embedding", err.Error())
		return
	}
	registeredAt, err := h.repo.RegisterFace(r.Context(), rider.RiderID, embedding)
	if errors.Is(err, ErrFaceAlreadyRegistered) {
		httpx.Fail(w, http.StatusConflict, "FACE_ALREADY_REGISTERED",
			"this rider already has a registered face; ask a Super Admin to reset it")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_FACE_REGISTER", rider.RiderID, nil, map[string]any{
		"dimensions": len(embedding),
	})
	httpx.JSON(w, http.StatusOK, map[string]any{
		"registered":   true,
		"registeredAt": registeredAt.UTC().Format(time.RFC3339),
	})
}

// verifyFace handles POST /delivery/face/verify.
func (h *Handler) verifyFace(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	var req faceEmbeddingRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	embedding, err := normalizeEmbedding(req.Embedding)
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_embedding", err.Error())
		return
	}
	similarity, matched, err := h.repo.VerifyFace(r.Context(), rider.RiderID, embedding)
	switch {
	case errors.Is(err, ErrFaceNotRegistered):
		httpx.Fail(w, http.StatusConflict, "FACE_NOT_REGISTERED",
			"register a face before verifying")
		return
	case err != nil:
		h.writeErr(w, err)
		return
	}
	rounded := math.Round(similarity*1000) / 1000
	if !matched {
		_, updated, bmErr := h.repo.ApplyBlackmark(r.Context(), BlackmarkInput{
			RiderID: rider.RiderID,
			Reason:  BlackmarkFaceMismatch,
			Note:    "automatic face verification mismatch",
			ActorID: "system:face-verify",
		})
		if bmErr != nil {
			h.writeErr(w, bmErr)
			return
		}
		h.auditEvent(r.Context(), "DELIVERY_FACE_MISMATCH", rider.RiderID, nil, map[string]any{
			"similarity": rounded,
			"threshold":  FaceMatchThreshold,
		})
		httpx.JSON(w, http.StatusForbidden, map[string]any{
			"error": map[string]any{
				"code":    "FACE_MISMATCH",
				"message": "face did not match the registered rider",
				"details": map[string]any{"orderBlockedUntil": updated.OrderBlockedUntil},
			},
			"similarity":       rounded,
			"threshold":        FaceMatchThreshold,
			"orderBlockedUntil": updated.OrderBlockedUntil,
			"healthScore":       updated.HealthScore,
		})
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"verified":    true,
		"similarity":  rounded,
		"threshold":   FaceMatchThreshold,
		"verifiedAt":  time.Now().UTC().Format(time.RFC3339),
	})
}
