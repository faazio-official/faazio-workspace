package delivery

// Face-gate contract tests: pure unit coverage for the embedding, challenge and go-online gate
// evaluators, plus DB/cache-backed HTTP tests for the enroll → verify lifecycle, stale 6h gate,
// nonce replay/binding, rate limit, availability gate block and active-order non-interruption.
// Integration tests skip cleanly when TEST_DATABASE_URL/TEST_VALKEY_URL are unset.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ---------------------------------------------------------------- fixtures

func unitFaceEmbedding(seed float64) []float64 {
	v := make([]float64, FaceEmbeddingDim)
	for i := range v {
		x := float64(i)
		v[i] = math.Sin(x*1.7+seed) + 0.6*math.Cos(x*0.37+seed*2.1)
	}
	return unitFaceNorm(v)
}

func unitFaceNorm(v []float64) []float64 {
	var sum float64
	for _, x := range v {
		sum += x * x
	}
	norm := math.Sqrt(sum)
	out := make([]float64, len(v))
	for i, x := range v {
		out[i] = x / norm
	}
	return out
}

func unitFaceDot(a, b []float64) float64 {
	var s float64
	for i := range a {
		s += a[i] * b[i]
	}
	return s
}

// unitFaceMix returns a unit vector whose cosine with unit vector a is alpha.
func unitFaceMix(a, b []float64, alpha float64) []float64 {
	proj := unitFaceDot(a, b)
	perp := make([]float64, len(a))
	for i := range b {
		perp[i] = b[i] - proj*a[i]
	}
	perp = unitFaceNorm(perp)
	beta := math.Sqrt(math.Max(0, 1-alpha*alpha))
	out := make([]float64, len(a))
	for i := range out {
		out[i] = alpha*a[i] + beta*perp[i]
	}
	return unitFaceNorm(out)
}

type unitFaceRider struct {
	id, phone string
}

func unitFaceServer(t *testing.T) (*httptest.Server, *pgxpool.Pool) {
	t.Helper()
	pool := testenv.Pool(t)
	testenv.Cache(t)
	repo := New(pool)
	h := NewHandler(repo, testenv.Cache(t), nil, nil, nil, nil, 5)
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	h.Register(r)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv, pool
}

func unitSeedRider(t *testing.T, pool *pgxpool.Pool, tag string, available bool) unitFaceRider {
	t.Helper()
	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	f := unitFaceRider{
		id:    "rider-unit-face-" + tag + "-" + sfx,
		phone: "+9193000" + sfx[len(sfx)-5:],
	}
	if _, err := pool.Exec(t.Context(), `
		insert into delivery.delivery_boys
		  (rider_id, user_id, phone, full_name, state_code, hub_zone, city, pincode,
		   vehicle_type, max_capacity, status, is_available, current_load)
		values ($1,'user-unit-face',$2,'Unit Face Rider','KA','HUB','Bengaluru','560001',
		        'TWO_WHEELER',2,'ACTIVE',$3,0)`, f.id, f.phone, available); err != nil {
		t.Fatalf("seed rider: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_boys where rider_id=$1`, f.id)
	})
	return f
}

func unitFaceReq(t *testing.T, srv *httptest.Server, method, path, phone, role string, body any) (int, []byte) {
	t.Helper()
	var rd *bytes.Reader
	if body == nil {
		rd = bytes.NewReader(nil)
	} else {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		rd = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, srv.URL+path, rd)
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Header.Set("X-Dev-Phone", phone)
	if role != "" {
		req.Header.Set("X-Dev-Role", role)
		req.Header.Set("X-Dev-User", "admin-unit-face")
		req.Header.Set("X-Dev-State", "KA")
	}
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer res.Body.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(res.Body)
	return res.StatusCode, buf.Bytes()
}

func unitFaceJSON[T any](t *testing.T, raw []byte) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatalf("decode %s: %v", string(raw), err)
	}
	return v
}

func unitFaceChallengeNonce(t *testing.T, srv *httptest.Server, phone string) string {
	t.Helper()
	return unitFaceChallengePurpose(t, srv, phone, FacePurposeVerify, "")
}

func unitFaceChallengePurpose(t *testing.T, srv *httptest.Server, phone, purpose, deviceID string) string {
	t.Helper()
	body := map[string]any{"purpose": purpose}
	if deviceID != "" {
		body["deviceId"] = deviceID
	}
	code, raw := unitFaceReq(t, srv, "POST", "/delivery/face/challenge", phone, "", body)
	if code != http.StatusOK {
		t.Fatalf("challenge: got %d want 200: %s", code, raw)
	}
	return unitFaceJSON[struct {
		Nonce string `json:"nonce"`
	}](t, raw).Nonce
}

func unitFaceEnroll(t *testing.T, srv *httptest.Server, phone string, anchor []float64) {
	t.Helper()
	nonce := unitFaceChallengePurpose(t, srv, phone, FacePurposeRegister, "")
	code, body := unitFaceReq(t, srv, "POST", "/delivery/face/register", phone, "", map[string]any{
		"front": anchor, "left": anchor, "right": anchor,
		"livenessScore": 0.95, "nonce": nonce,
	})
	if code != http.StatusOK {
		t.Fatalf("register: got %d want 200: %s", code, body)
	}
}

// ---------------------------------------------------------------- unit: embedding contract

func TestNormalizeEmbeddingValidation(t *testing.T) {
	short := make([]float64, FaceEmbeddingDim-1)
	if _, err := normalizeEmbedding(short); err == nil {
		t.Fatal("wrong length must be rejected")
	}
	zeros := make([]float64, FaceEmbeddingDim)
	if _, err := normalizeEmbedding(zeros); err == nil {
		t.Fatal("all-zero vector must be rejected")
	}
	nan := unitFaceEmbedding(1)
	nan[7] = math.NaN()
	if _, err := normalizeEmbedding(nan); err == nil {
		t.Fatal("NaN component must be rejected")
	}
	inf := unitFaceEmbedding(1)
	inf[7] = math.Inf(1)
	if _, err := normalizeEmbedding(inf); err == nil {
		t.Fatal("Inf component must be rejected")
	}
	scaled := make([]float64, FaceEmbeddingDim)
	for i := range scaled {
		scaled[i] = 3 * unitFaceEmbedding(1)[i]
	}
	out, err := normalizeEmbedding(scaled)
	if err != nil {
		t.Fatalf("scaled valid vector: %v", err)
	}
	var sum float64
	for _, x := range out {
		sum += float64(x) * float64(x)
	}
	if math.Abs(math.Sqrt(sum)-1) > 1e-5 {
		t.Fatalf("normalized vector norm = %v, want 1", math.Sqrt(sum))
	}
}

func TestValidateIncomingEmbeddingContract(t *testing.T) {
	if err := validateIncomingEmbedding(unitFaceEmbedding(5)); err != nil {
		t.Fatalf("unit vector rejected: %v", err)
	}
	if err := validateIncomingEmbedding(make([]float64, 10)); err == nil {
		t.Fatal("wrong length accepted")
	}
	scale := func(k float64) []float64 {
		v := unitFaceEmbedding(5)
		for i := range v {
			v[i] *= k
		}
		return v
	}
	if err := validateIncomingEmbedding(scale(0.4)); err == nil {
		t.Fatal("non-unit vector (norm < 0.5) accepted")
	}
	if err := validateIncomingEmbedding(scale(1.6)); err == nil {
		t.Fatal("non-unit vector (norm > 1.5) accepted")
	}
	nan := unitFaceEmbedding(5)
	nan[3] = math.NaN()
	if err := validateIncomingEmbedding(nan); err == nil {
		t.Fatal("NaN accepted on the wire")
	}
}

func TestValidateEmbeddingPlausibility(t *testing.T) {
	if err := validateEmbeddingPlausibility(unitFaceF32(unitFaceEmbedding(9))); err != nil {
		t.Fatalf("realistic embedding rejected: %v", err)
	}
	oneHot := make([]float64, FaceEmbeddingDim)
	oneHot[0] = 1
	oneHot32, _ := normalizeEmbedding(oneHot)
	if err := validateEmbeddingPlausibility(oneHot32); err == nil {
		t.Fatal("one-hot vector accepted")
	}
	flat := make([]float64, FaceEmbeddingDim)
	for i := range flat {
		flat[i] = 1
	}
	flat32, _ := normalizeEmbedding(flat)
	if err := validateEmbeddingPlausibility(flat32); err == nil {
		t.Fatal("flat constant vector accepted")
	}
	if err := validateEmbeddingPlausibility(make([]float32, 10)); err == nil {
		t.Fatal("wrong-length vector accepted")
	}
}

func TestCosineSimilarityThresholdBoundaries(t *testing.T) {
	a := unitFaceEmbedding(11)
	other := unitFaceEmbedding(47)
	cases := []struct {
		name  string
		alpha float64
		pass  bool
	}{
		{"exact match threshold", FaceMatchThreshold, true},
		{"just below match threshold", FaceMatchThreshold - 0.001, false},
		{"just above hard-fail floor", FaceHardFailThreshold + 0.001, true},
		{"just below hard-fail floor", FaceHardFailThreshold - 0.001, false},
		{"high confidence refresh", FaceAnchorRefreshThreshold, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			b := unitFaceMix(a, other, tc.alpha)
			sim := cosineSimilarity(unitFaceF32(a), unitFaceF32(b))
			if tc.pass && sim < tc.alpha-1e-4 {
				t.Fatalf("similarity %.6f unexpectedly below alpha %.6f", sim, tc.alpha)
			}
			if !tc.pass && sim >= tc.alpha+1e-4 {
				t.Fatalf("similarity %.6f unexpectedly above alpha %.6f", sim, tc.alpha)
			}
		})
	}
}

func unitFaceF32(v []float64) []float32 {
	out, _ := normalizeEmbedding(v)
	return out
}

func TestEmbeddingHashAndVectorLiteralStable(t *testing.T) {
	v := unitFaceF32(unitFaceEmbedding(3))
	h1, h2 := embeddingHash(v), embeddingHash(v)
	if h1 != h2 || len(h1) != 64 {
		t.Fatalf("embeddingHash unstable: %q vs %q", h1, h2)
	}
	if !strings.HasPrefix(vectorLiteral(v), "[") || !strings.HasSuffix(vectorLiteral(v), "]") {
		t.Fatalf("vectorLiteral not bracketed: %q", vectorLiteral(v))
	}
}

func TestNormalizeSelfieKey(t *testing.T) {
	for _, bad := range []string{"https://x/y.jpg", "a/../b.jpg", "/abs/path.jpg", "http://x"} {
		if _, err := normalizeSelfieKey(bad); err == nil {
			t.Errorf("selfie key %q accepted", bad)
		}
	}
	good := "private/kyc/face/abc.jpg"
	got, err := normalizeSelfieKey(good)
	if err != nil || got != good {
		t.Fatalf("good key: got %q err %v", got, err)
	}
	if empty, err := normalizeSelfieKey("  "); err != nil || empty != "" {
		t.Fatalf("empty key: got %q err %v", empty, err)
	}
}

func TestChallengePromptMapping(t *testing.T) {
	cases := map[string]string{
		"BLINK":      "Blink once",
		"TURN_LEFT":  "Turn your head slightly left",
		"TURN_RIGHT": "Turn your head slightly right",
		"unknown":    "Blink once",
	}
	for kind, want := range cases {
		if got := challengePrompt(kind); got != want {
			t.Errorf("challengePrompt(%q) = %q, want %q", kind, got, want)
		}
	}
}

// ---------------------------------------------------------------- unit: go-online gate precedence

func TestEvalGoOnlineGateFaceMatrix(t *testing.T) {
	ready := goOnlineGateInput{
		RiderStatus: StatusActive, HasActiveGig: true, HasFix: true, InsideGeofence: true,
	}
	cases := []struct {
		name   string
		mutate func(*goOnlineGateInput)
		status string
		reason string
	}{
		{"ready", func(*goOnlineGateInput) {}, GoOnlineReady, ""},
		{"suspended", func(in *goOnlineGateInput) { in.RiderStatus = StatusSuspended }, GoOnlineSuspended, "rider_is_not_active"},
		{"no gig", func(in *goOnlineGateInput) { in.HasActiveGig = false }, GoOnlineNoActiveGig, "no_booked_gig_for_current_slot"},
		{"no fix", func(in *goOnlineGateInput) { in.HasFix = false }, GoOnlineOutsideGeofence, "outside_login_radius"},
		{"outside geofence", func(in *goOnlineGateInput) { in.InsideGeofence = false }, GoOnlineOutsideGeofence, "outside_login_radius"},
		{"face check required", func(in *goOnlineGateInput) { in.FaceCheckRequired = true }, GoOnlineFaceCheckRequired, "face_check_due"},
		{"no gig wins over face", func(in *goOnlineGateInput) { in.HasActiveGig = false; in.FaceCheckRequired = true }, GoOnlineNoActiveGig, "no_booked_gig_for_current_slot"},
		{"geofence wins over face", func(in *goOnlineGateInput) { in.InsideGeofence = false; in.FaceCheckRequired = true }, GoOnlineOutsideGeofence, "outside_login_radius"},
		{"suspended wins over all", func(in *goOnlineGateInput) {
			in.RiderStatus = StatusSuspended
			in.HasActiveGig = false
			in.HasFix = false
			in.FaceCheckRequired = true
		}, GoOnlineSuspended, "rider_is_not_active"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			in := ready
			tc.mutate(&in)
			status, reason := evalGoOnlineGate(in)
			if status != tc.status || reason != tc.reason {
				t.Fatalf("got (%s, %s), want (%s, %s)", status, reason, tc.status, tc.reason)
			}
		})
	}
}

// ---------------------------------------------------------------- integration: lifecycle

func TestFaceGateEnrollDoesNotStampVerifiedAndVerifyDoes(t *testing.T) {
	srv, pool := unitFaceServer(t)
	rider := unitSeedRider(t, pool, "life", false)
	anchor := unitFaceEmbedding(31)

	// Before enrollment: not registered, not face-blocked.
	code, body := unitFaceReq(t, srv, "GET", "/delivery/face/status", rider.phone, "", nil)
	if code != http.StatusOK {
		t.Fatalf("status before: got %d want 200: %s", code, body)
	}
	st := unitFaceJSON[FaceStatusResponse](t, body)
	if st.Registered || st.FaceCheckRequired {
		t.Fatalf("fresh rider status = %+v, want unregistered and not check-required", st)
	}

	// Enroll with a 3-pose challenge nonce.
	unitFaceEnroll(t, srv, rider.phone, anchor)

	// Enrollment must NOT stamp face_verified_at, and must arm the shift-start check.
	var verifiedAt *time.Time
	var checkRequired bool
	if err := pool.QueryRow(context.Background(), `
		select face_verified_at, face_check_required
		  from delivery.delivery_boys where rider_id=$1`, rider.id).Scan(&verifiedAt, &checkRequired); err != nil {
		t.Fatalf("read rider: %v", err)
	}
	if verifiedAt != nil {
		t.Fatalf("register stamped face_verified_at = %v; only a passing verify may", verifiedAt)
	}
	if !checkRequired {
		t.Fatal("register left face_check_required false; enrollment alone must not open the gate")
	}

	// A second enrollment is refused (no anchor replacement by whoever holds the phone).
	nonce := unitFaceChallengePurpose(t, srv, rider.phone, FacePurposeRegister, "")
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/register", rider.phone, "", map[string]any{
		"front": unitFaceEmbedding(32), "left": unitFaceEmbedding(101), "right": unitFaceEmbedding(202),
		"livenessScore": 0.95, "nonce": nonce,
	})
	if code != http.StatusConflict || !strings.Contains(string(body), FaceCodeAlreadyEnrol) {
		t.Fatalf("second register: got %d want 409 %s: %s", code, FaceCodeAlreadyEnrol, body)
	}

	// Borderline attempt (0.65: between hard-fail floor and match threshold) is a soft fail
	// with no similarity leaked and face_verified_at still null.
	borderline := unitFaceMix(anchor, unitFaceEmbedding(77), 0.65)
	nonce = unitFaceChallengeNonce(t, srv, rider.phone)
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": borderline, "livenessScore": 0.95, "nonce": nonce,
	})
	if code != http.StatusForbidden || !strings.Contains(string(body), FaceCodeRetrySoftFail) {
		t.Fatalf("borderline verify: got %d want 403 %s: %s", code, FaceCodeRetrySoftFail, body)
	}
	var raw map[string]any
	if err := json.Unmarshal(body, &raw); err != nil {
		t.Fatalf("decode failure: %v", err)
	}
	if _, leaked := raw["similarity"]; leaked {
		t.Fatalf("failed verify leaked similarity: %s", body)
	}
	if err := pool.QueryRow(context.Background(), `
		select face_verified_at from delivery.delivery_boys where rider_id=$1`, rider.id).Scan(&verifiedAt); err != nil {
		t.Fatalf("read verified_at after soft fail: %v", err)
	}
	if verifiedAt != nil {
		t.Fatalf("soft fail stamped face_verified_at = %v", verifiedAt)
	}

	// Passing verify with a near-anchor vector sets face_verified_at and clears the gate.
	near := unitFaceMix(anchor, unitFaceEmbedding(78), 0.99)
	nonce = unitFaceChallengeNonce(t, srv, rider.phone)
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": near, "livenessScore": 0.95, "nonce": nonce,
	})
	if code != http.StatusOK {
		t.Fatalf("passing verify: got %d want 200: %s", code, body)
	}
	res := unitFaceJSON[struct {
		Verified bool `json:"verified"`
	}](t, body)
	if !res.Verified {
		t.Fatalf("passing verify body = %s", body)
	}
	if err := pool.QueryRow(context.Background(), `
		select face_verified_at, face_check_required
		  from delivery.delivery_boys where rider_id=$1`, rider.id).Scan(&verifiedAt, &checkRequired); err != nil {
		t.Fatalf("read rider after pass: %v", err)
	}
	if verifiedAt == nil {
		t.Fatal("passing verify did not stamp face_verified_at")
	}
	if checkRequired {
		t.Fatal("passing verify left face_check_required true")
	}
	code, body = unitFaceReq(t, srv, "GET", "/delivery/face/status", rider.phone, "", nil)
	if code != http.StatusOK {
		t.Fatalf("status after: got %d: %s", code, body)
	}
	st = unitFaceJSON[FaceStatusResponse](t, body)
	if !st.Registered || st.FaceCheckRequired || st.LastVerifiedAt == "" {
		t.Fatalf("status after verify = %+v", st)
	}
}

func TestFaceGateStaleSixHourRule(t *testing.T) {
	srv, pool := unitFaceServer(t)
	repo := New(pool)
	rider := unitSeedRider(t, pool, "stale", false)
	unitFaceEnroll(t, srv, rider.phone, unitFaceEmbedding(41))

	// Fresh (< 6h): not due and the request writes nothing.
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_boys
		   set face_verified_at = now() - interval '5 hours', face_check_required = false
		 where rider_id=$1`, rider.id); err != nil {
		t.Fatalf("set fresh verified_at: %v", err)
	}
	due, err := repo.ArmShiftStartCheckIfStale(context.Background(), rider.id)
	if err != nil {
		t.Fatalf("fresh check: %v", err)
	}
	if due {
		t.Fatal("fresh verification (5h) was treated as stale")
	}

	// Stale (7h): due, and the gate is armed in the DB.
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_boys
		   set face_verified_at = now() - interval '7 hours', face_check_required = false
		 where rider_id=$1`, rider.id); err != nil {
		t.Fatalf("set stale verified_at: %v", err)
	}
	due, err = repo.ArmShiftStartCheckIfStale(context.Background(), rider.id)
	if err != nil {
		t.Fatalf("stale check: %v", err)
	}
	if !due {
		t.Fatal("verification older than 6h was not treated as stale")
	}
	var checkRequired bool
	var reason string
	if err := pool.QueryRow(context.Background(), `
		select face_check_required, face_check_reason
		  from delivery.delivery_boys where rider_id=$1`, rider.id).Scan(&checkRequired, &reason); err != nil {
		t.Fatalf("read armed rider: %v", err)
	}
	if !checkRequired || reason != FaceCheckReasonShift {
		t.Fatalf("armed rider = required:%v reason:%q, want true %q", checkRequired, reason, FaceCheckReasonShift)
	}
	status, _ := evalGoOnlineGate(goOnlineGateInput{
		RiderStatus: StatusActive, HasActiveGig: true, HasFix: true, InsideGeofence: true,
		FaceCheckRequired: true,
	})
	if status != GoOnlineFaceCheckRequired {
		t.Fatalf("go-online gate status = %s, want %s", status, GoOnlineFaceCheckRequired)
	}
}

func TestFaceGateAvailabilityRouteRefusesSelfGoOnline(t *testing.T) {
	srv, pool := unitFaceServer(t)
	rider := unitSeedRider(t, pool, "avail", false)

	// The legacy availability route never bypasses the ordered gate.
	code, body := unitFaceReq(t, srv, "PUT", "/delivery/availability", rider.phone, "", map[string]any{"available": true})
	if code != http.StatusConflict || !strings.Contains(string(body), "use_go_online_gate") {
		t.Fatalf("available=true: got %d want 409 use_go_online_gate: %s", code, body)
	}
	// Going offline stays allowed.
	code, body = unitFaceReq(t, srv, "PUT", "/delivery/availability", rider.phone, "", map[string]any{"available": false})
	if code != http.StatusOK {
		t.Fatalf("available=false: got %d want 200: %s", code, body)
	}
}

func TestFaceGateNonceBindingReplayAndExpiry(t *testing.T) {
	srv, pool := unitFaceServer(t)
	rider := unitSeedRider(t, pool, "nonce", false)
	other := unitSeedRider(t, pool, "nonce2", false)
	anchor := unitFaceEmbedding(51)
	unitFaceEnroll(t, srv, rider.phone, anchor)
	near := unitFaceMix(anchor, unitFaceEmbedding(52), 0.99)

	// Fresh nonce consumed by one verify; replaying it fails.
	usedNonce := unitFaceChallengeNonce(t, srv, rider.phone)
	code, body := unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": near, "livenessScore": 0.95, "nonce": usedNonce,
	})
	if code != http.StatusOK {
		t.Fatalf("first verify: got %d want 200: %s", code, body)
	}
	// Replay with a different vector so the embedding-hash replay check does not mask this.
	otherNear := unitFaceMix(anchor, unitFaceEmbedding(53), 0.99)
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": otherNear, "livenessScore": 0.95, "nonce": usedNonce,
	})
	if code != http.StatusForbidden || !strings.Contains(string(body), FaceCodeNonceInvalid) {
		t.Fatalf("nonce reuse: got %d want 403 %s: %s", code, FaceCodeNonceInvalid, body)
	}

	// A nonce minted for another rider cannot be used by this rider.
	foreign := unitFaceChallengeNonce(t, srv, other.phone)
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": unitFaceMix(anchor, unitFaceEmbedding(54), 0.99), "livenessScore": 0.95, "nonce": foreign,
	})
	if code != http.StatusForbidden || !strings.Contains(string(body), FaceCodeNonceInvalid) {
		t.Fatalf("foreign nonce: got %d want 403 %s: %s", code, FaceCodeNonceInvalid, body)
	}

	// An expired nonce is refused (simulate expiry by deleting the Valkey key, as TTL would).
	expired := unitFaceChallengeNonce(t, srv, rider.phone)
	vc := testenv.Cache(t)
	testenv.RequireCache(t, vc)
	if err := vc.Client().Del(context.Background(), cache.FaceChallengeKey(expired)).Err(); err != nil {
		t.Fatalf("expire nonce: %v", err)
	}
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": unitFaceMix(anchor, unitFaceEmbedding(55), 0.99), "livenessScore": 0.95, "nonce": expired,
	})
	if code != http.StatusForbidden || !strings.Contains(string(body), FaceCodeNonceInvalid) {
		t.Fatalf("expired nonce: got %d want 403 %s: %s", code, FaceCodeNonceInvalid, body)
	}

	// Missing nonce is rejected before any matching.
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": unitFaceMix(anchor, unitFaceEmbedding(56), 0.99), "livenessScore": 0.95,
	})
	if code != http.StatusForbidden || !strings.Contains(string(body), FaceCodeNonceInvalid) {
		t.Fatalf("missing nonce: got %d want 403 %s: %s", code, FaceCodeNonceInvalid, body)
	}
}

// TestFaceGatePurposeAndDeviceBinding pins the 0274 Valkey nonce binding: a nonce minted for one
// purpose (REGISTER) cannot be consumed by the other (VERIFY), and a device-bound nonce cannot be
// consumed from another device.
func TestFaceGatePurposeAndDeviceBinding(t *testing.T) {
	srv, pool := unitFaceServer(t)
	rider := unitSeedRider(t, pool, "binding", false)
	anchor := unitFaceEmbedding(71)
	unitFaceEnroll(t, srv, rider.phone, anchor)
	near := unitFaceMix(anchor, unitFaceEmbedding(72), 0.99)

	// A REGISTER nonce cannot verify; a VERIFY nonce cannot register.
	regNonce := unitFaceChallengePurpose(t, srv, rider.phone, FacePurposeRegister, "")
	code, body := unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": near, "livenessScore": 0.95, "nonce": regNonce,
	})
	if code != http.StatusForbidden || !strings.Contains(string(body), FaceCodeNonceInvalid) {
		t.Fatalf("register nonce on verify: got %d want 403 %s: %s", code, FaceCodeNonceInvalid, body)
	}
	verifyNonce := unitFaceChallengePurpose(t, srv, rider.phone, FacePurposeVerify, "")
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/register", rider.phone, "", map[string]any{
		"front": anchor, "left": unitFaceEmbedding(102), "right": unitFaceEmbedding(203),
		"livenessScore": 0.95, "nonce": verifyNonce,
	})
	if code != http.StatusForbidden || !strings.Contains(string(body), FaceCodeNonceInvalid) {
		t.Fatalf("verify nonce on register: got %d want 403 %s: %s", code, FaceCodeNonceInvalid, body)
	}

	// A device-bound nonce cannot be consumed from another device.
	bound := unitFaceChallengePurpose(t, srv, rider.phone, FacePurposeVerify, "device-A")
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": near, "livenessScore": 0.95, "nonce": bound, "deviceId": "device-B",
	})
	if code != http.StatusForbidden || !strings.Contains(string(body), FaceCodeNonceInvalid) {
		t.Fatalf("device-bound nonce from other device: got %d want 403 %s: %s", code, FaceCodeNonceInvalid, body)
	}
	// The mismatch burned the nonce; even the right device cannot reuse it.
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": near, "livenessScore": 0.95, "nonce": bound, "deviceId": "device-A",
	})
	if code != http.StatusForbidden || !strings.Contains(string(body), FaceCodeNonceInvalid) {
		t.Fatalf("burned nonce reuse: got %d want 403 %s: %s", code, FaceCodeNonceInvalid, body)
	}
	// The right device with a fresh bound nonce passes.
	fresh := unitFaceChallengePurpose(t, srv, rider.phone, FacePurposeVerify, "device-A")
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": near, "livenessScore": 0.95, "nonce": fresh, "deviceId": "device-A",
	})
	if code != http.StatusOK {
		t.Fatalf("device-bound fresh verify: got %d want 200: %s", code, body)
	}
}

func TestFaceGateInvalidVectorRejectedOnWire(t *testing.T) {
	srv, pool := unitFaceServer(t)
	rider := unitSeedRider(t, pool, "wirevec", false)
	nonce := unitFaceChallengePurpose(t, srv, rider.phone, FacePurposeRegister, "")

	// A non-unit vector (norm 2.0, outside the accepted 0.5..1.5 band) must be refused.
	nonUnit := unitFaceEmbedding(61)
	for i := range nonUnit {
		nonUnit[i] *= 2.0
	}
	code, body := unitFaceReq(t, srv, "POST", "/delivery/face/register", rider.phone, "", map[string]any{
		"front": nonUnit, "left": unitFaceEmbedding(101), "right": unitFaceEmbedding(202),
		"livenessScore": 0.95, "nonce": nonce,
	})
	if code != http.StatusBadRequest || !strings.Contains(string(body), FaceCodeDegenerateVec) {
		t.Fatalf("non-unit register: got %d want 400 %s: %s", code, FaceCodeDegenerateVec, body)
	}
	short := make([]float64, 10)
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/register", rider.phone, "", map[string]any{
		"front": short, "left": unitFaceEmbedding(101), "right": unitFaceEmbedding(202),
		"livenessScore": 0.95, "nonce": nonce,
	})
	if code != http.StatusBadRequest || !strings.Contains(string(body), FaceCodeDegenerateVec) {
		t.Fatalf("short register: got %d want 400 %s: %s", code, FaceCodeDegenerateVec, body)
	}
	// Enroll then verify with a one-hot vector: degenerate, never matched.
	unitFaceEnroll(t, srv, rider.phone, unitFaceEmbedding(62))
	oneHot := make([]float64, FaceEmbeddingDim)
	oneHot[0] = 1
	nonce = unitFaceChallengeNonce(t, srv, rider.phone)
	code, body = unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": oneHot, "livenessScore": 0.95, "nonce": nonce,
	})
	if code != http.StatusBadRequest || !strings.Contains(string(body), FaceCodeDegenerateVec) {
		t.Fatalf("one-hot verify: got %d want 400 %s: %s", code, FaceCodeDegenerateVec, body)
	}
}

func TestFaceGateRateLimitAfterFiveFailures(t *testing.T) {
	pool := testenv.Pool(t)
	c := testenv.Cache(t)
	testenv.RequireCache(t, c)
	repo := New(pool)
	h := NewHandler(repo, c, nil, nil, nil, nil, 5)
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	h.Register(r)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)

	rider := unitSeedRider(t, pool, "ratelimit", false)
	// Each call with an empty nonce fails with 403 NONCE_INVALID without refunding; five calls
	// consume the budget and the sixth is answer 429 RATE_LIMITED.
	for i := 0; i < FaceRateLimitAttempts; i++ {
		code, body := unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
			"embedding": unitFaceEmbedding(71), "livenessScore": 0.95,
		})
		if code != http.StatusForbidden {
			t.Fatalf("attempt %d: got %d want 403: %s", i+1, code, body)
		}
	}
	code, body := unitFaceReq(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": unitFaceEmbedding(72), "livenessScore": 0.95,
	})
	if code != http.StatusTooManyRequests || !strings.Contains(string(body), FaceCodeRateLimited) {
		t.Fatalf("6th attempt: got %d want 429 %s: %s", code, FaceCodeRateLimited, body)
	}
}

func TestFaceGateBlocksNextAcceptButNotActiveOrder(t *testing.T) {
	srv, pool := unitFaceServer(t)
	rider := unitSeedRider(t, pool, "accept", true)
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_boys
		   set face_check_required = true, face_check_reason = $2
		 where rider_id=$1`, rider.id, FaceCheckReasonShift); err != nil {
		t.Fatalf("arm gate: %v", err)
	}

	// Accepting the NEXT offer is blocked while the face gate is armed.
	code, body := unitFaceReq(t, srv, "POST", "/delivery/"+rider.id+"-noorder/accept", rider.phone, "", nil)
	if code != http.StatusForbidden || !strings.Contains(string(body), FaceCodeCheckRequired) {
		t.Fatalf("accept with armed gate: got %d want 403 %s: %s", code, FaceCodeCheckRequired, body)
	}

	// An in-flight order on this rider is untouched by the gate (accept guard only fires on a
	// new accept and never cancels or mutates an assigned/in-progress order).
	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	orderID := "dlv-face-active-" + sfx
	if _, err := pool.Exec(context.Background(), `
		insert into delivery.delivery_orders
		  (order_id, customer_order_id, store_id, rider_id, status, route_sequence,
		   payment_method, payment_required, payment_received)
		values ($1,$2,'store-face',$3,'ASSIGNED'::delivery_order_status,'[]'::jsonb,'COD',false,false)`,
		orderID, "cust-"+sfx, rider.id); err != nil {
		t.Fatalf("seed active order: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_orders where order_id=$1`, orderID)
	})
	// A face status read and an armed gate must leave the assigned order's status intact.
	if code, body := unitFaceReq(t, srv, "GET", "/delivery/face/status", rider.phone, "", nil); code != http.StatusOK {
		t.Fatalf("status with active order: got %d: %s", code, body)
	}
	var status string
	if err := pool.QueryRow(context.Background(), `
		select status::text from delivery.delivery_orders where order_id=$1`, orderID).Scan(&status); err != nil {
		t.Fatalf("read active order: %v", err)
	}
	if status != "ASSIGNED" {
		t.Fatalf("active order status changed to %q by the face gate", status)
	}
}
