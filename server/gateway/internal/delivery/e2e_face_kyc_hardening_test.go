//go:build e2e

package delivery

// End-to-end attack and hardening simulations for 0241 (face KYC hardening): fake-vector
// registration, nonce replay, rate limiting, threshold oracle check, foreign document keys,
// duplicate riders and credentials, template poisoning, the fair penalty ladder, the random
// mid-shift gate and the reversible admin lifecycle. Every case drives the real HTTP handler
// against real Postgres + pgvector + Valkey.
//
// Run: TEST_DATABASE_URL=... TEST_VALKEY_URL=... go test -tags e2e -count=1 ./internal/delivery/
// Skips cleanly when either env var is absent (testenv.Pool / testenv.Cache).

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ---------------------------------------------------------------- fixtures

// testEmbedding builds a deterministic, L2-normalized, PLAUSIBLE 192-float embedding (spread
// across every component, std-dev well above 0.02, no dominant component). Two different seeds
// are near-orthogonal, so a cosine between them can be dialled exactly with mixEmbedding.
func testEmbedding(seed float64) []float64 {
	v := make([]float64, FaceEmbeddingDim)
	for i := range v {
		x := float64(i)
		v[i] = math.Sin(x*1.7+seed) + 0.6*math.Cos(x*0.37+seed*2.1)
	}
	return normalizeFloat(v)
}

func normalizeFloat(v []float64) []float64 {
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

func dotFloat(a, b []float64) float64 {
	var s float64
	for i := range a {
		s += a[i] * b[i]
	}
	return s
}

// mixEmbedding returns a unit vector whose cosine with the unit vector a is exactly alpha: b is
// orthogonalized against a first, so the similarity is controlled, not accidental.
func mixEmbedding(a, b []float64, alpha float64) []float64 {
	proj := dotFloat(a, b)
	perp := make([]float64, len(a))
	for i := range b {
		perp[i] = b[i] - proj*a[i]
	}
	perp = normalizeFloat(perp)
	out := make([]float64, len(a))
	beta := math.Sqrt(math.Max(0, 1-alpha*alpha))
	for i := range out {
		out[i] = alpha*a[i] + beta*perp[i]
	}
	return normalizeFloat(out)
}

func oneHotEmbedding() []float64 {
	v := make([]float64, FaceEmbeddingDim)
	v[0] = 1
	return v
}

func flatEmbedding() []float64 {
	v := make([]float64, FaceEmbeddingDim)
	for i := range v {
		v[i] = 1
	}
	return normalizeFloat(v)
}

type faceChallengeResp struct {
	Nonce         string `json:"nonce"`
	ChallengeType string `json:"challengeType"`
	Prompt        string `json:"prompt"`
	ExpiresAt     string `json:"expiresAt"`
}

// e2eDo is the hardening suite's thin wrapper over the shared e2e request helper.
func e2eDo(t *testing.T, srv *httptest.Server, method, path, phone, role string, body any) (int, []byte) {
	t.Helper()
	return e2eReq(t, srv, method, path, phone, role, body)
}

func faceChallenge(t *testing.T, srv *httptest.Server, phone string) faceChallengeResp {
	return faceChallengePurpose(t, srv, phone, FacePurposeVerify)
}

func faceChallengePurpose(t *testing.T, srv *httptest.Server, phone, purpose string) faceChallengeResp {
	t.Helper()
	code, body := e2eDo(t, srv, "POST", "/delivery/face/challenge", phone, "", map[string]any{"purpose": purpose})
	if code != http.StatusOK {
		t.Fatalf("challenge: got %d want 200: %s", code, body)
	}
	return decode[faceChallengeResp](t, body)
}

// seedFaceRider inserts an ACTIVE rider and enrolls a 3-pose face through the real endpoints,
// returning the rider and the anchor embedding that was enrolled.
func seedFaceRider(t *testing.T, pool *pgxpool.Pool, srv *httptest.Server, tag string) (e2eRider, []float64) {
	t.Helper()
	rider := seedRider(t, pool, tag)
	anchor := testEmbedding(float64(len(tag)) + 11)
	return seedFaceRiderWithAnchor(t, pool, srv, rider, anchor)
}

// seedFaceRiderWithAnchor enrolls a caller-supplied front anchor for a rider that already exists.
func seedFaceRiderWithAnchor(t *testing.T, pool *pgxpool.Pool, srv *httptest.Server, rider e2eRider, anchor []float64) (e2eRider, []float64) {
	t.Helper()
	ch := faceChallengePurpose(t, srv, rider.phone, FacePurposeRegister)
	code, body := e2eDo(t, srv, "POST", "/delivery/face/register", rider.phone, "", map[string]any{
		"front": anchor, "left": testEmbedding(101), "right": testEmbedding(202),
		"livenessScore": 0.95, "nonce": ch.Nonce,
	})
	if code != http.StatusOK {
		t.Fatalf("face register: got %d want 200: %s", code, body)
	}
	return rider, anchor
}

// verifyWith runs one /delivery/face/verify attempt with a fresh challenge nonce.
func verifyWith(t *testing.T, srv *httptest.Server, phone string, emb []float64, liveness float64) (int, []byte) {
	t.Helper()
	ch := faceChallenge(t, srv, phone)
	return e2eDo(t, srv, "POST", "/delivery/face/verify", phone, "", map[string]any{
		"embedding": emb, "livenessScore": liveness, "nonce": ch.Nonce,
	})
}

// seedMediaAsset inserts one private KYC media asset owned by ownerID and returns (id, key).
func seedMediaAsset(t *testing.T, pool *pgxpool.Pool, ownerID string) (string, string) {
	t.Helper()
	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	id := "img-e2e-" + sfx
	key := "private/kyc/e2e-" + sfx + ".jpg"
	if _, err := pool.Exec(context.Background(), `
		insert into media.assets
		  (id, owner_type, owner_id, kind, bucket, r2_key, mime, bytes, status, created_by)
		values ($1,'KYC',$2,'PRIVATE','private',$3,'image/jpeg',1024,'ACTIVE',$2)`,
		id, ownerID, key); err != nil {
		t.Fatalf("seed media asset: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from media.assets where id=$1`, id)
	})
	return id, key
}

// registrationPayload builds a complete TN application with real district + owned documents.
func registrationPayload(t *testing.T, pool *pgxpool.Pool, phone, dl, rc, bank string, ownerID string) map[string]any {
	t.Helper()
	docs := []map[string]any{}
	for _, dt := range []string{"AADHAAR", "AADHAAR_BACK", "PAN", "PAN_BACK", "SELFIE",
		"DL_FRONT", "DL_BACK", "RC_FRONT", "RC_BACK", "INSURANCE_FRONT", "INSURANCE_BACK"} {
		id, key := seedMediaAsset(t, pool, ownerID)
		docs = append(docs, map[string]any{"docType": dt, "fileKey": key, "assetId": id})
	}
	chequeID, chequeKey := seedMediaAsset(t, pool, ownerID)
	return map[string]any{
		"fullName": "E2E Hardening", "email": "e2e.hardening@example.com",
		// hubZone carries the delivery.zones zone_code (0245): the seeded zone for district TTC
		// is zone_code = district_code, so the state/zone pair is a real active row.
		"stateCode": "TN", "districtCode": "TTC", "hubZone": "TTC",
		"address": "12 Test Street", "city": "Tiruchirappalli", "pincode": "620001",
		"emergencyContact": "9876543210", "vehicleType": "TWO_WHEELER", "maxCapacity": 2,
		"phone": phone, "dlNumber": dl, "rcNumber": rc,
		"documents": docs,
		"bank": map[string]any{
			"accountName": "E2E Hardening", "accountNumber": bank,
			"ifsc": "HDFC0001234", "chequeKey": chequeKey, "chequeAssetId": chequeID,
		},
	}
}

// ---------------------------------------------------------------- A. fake vectors

func TestE2EFakeVectorAttack(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider, _ := seedFaceRider(t, pool, srv, "fakevec")

	// A one-hot sentinel ([1,0,...,0]) and a flat constant vector are not faces: both are
	// rejected as DEGENERATE_VECTOR before any similarity is computed.
	for name, emb := range map[string][]float64{
		"one-hot": oneHotEmbedding(),
		"flat":    flatEmbedding(),
	} {
		code, body := verifyWith(t, srv, rider.phone, emb, 0.95)
		if code != http.StatusBadRequest || !strings.Contains(string(body), "DEGENERATE_VECTOR") {
			t.Fatalf("%s verify: got %d want 400 DEGENERATE_VECTOR: %s", name, code, body)
		}
	}

	// The same guard runs on enrollment: a fake 3-pose enrollment cannot mint an anchor.
	fresh := seedRider(t, pool, "fakevec-reg")
	ch := faceChallengePurpose(t, srv, fresh.phone, FacePurposeRegister)
	code, body := e2eDo(t, srv, "POST", "/delivery/face/register", fresh.phone, "", map[string]any{
		"front": oneHotEmbedding(), "left": testEmbedding(3), "right": testEmbedding(4),
		"livenessScore": 0.95, "nonce": ch.Nonce,
	})
	if code != http.StatusBadRequest || !strings.Contains(string(body), "DEGENERATE_VECTOR") {
		t.Fatalf("one-hot register: got %d want 400 DEGENERATE_VECTOR: %s", code, body)
	}
	var anchorNull bool
	if err := pool.QueryRow(context.Background(), `
		select face_embedding_anchor is null from delivery.delivery_boys where rider_id=$1`,
		fresh.riderID).Scan(&anchorNull); err != nil {
		t.Fatalf("read anchor: %v", err)
	}
	if !anchorNull {
		t.Fatal("a rejected fake vector still minted the anchor")
	}
}

// ---------------------------------------------------------------- B. nonce replay

func TestE2ENonceReplayAndExpiry(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider, anchor := seedFaceRider(t, pool, srv, "replay")

	ch := faceChallenge(t, srv, rider.phone)
	payload := map[string]any{"embedding": anchor, "livenessScore": 0.95, "nonce": ch.Nonce}
	code, body := e2eDo(t, srv, "POST", "/delivery/face/verify", rider.phone, "", payload)
	if code != http.StatusOK {
		t.Fatalf("first verify: got %d want 200: %s", code, body)
	}
	// Replaying the same nonce is refused: the challenge is single-use.
	code, body = e2eDo(t, srv, "POST", "/delivery/face/verify", rider.phone, "", payload)
	if code != http.StatusForbidden || !strings.Contains(string(body), "NONCE_INVALID") {
		t.Fatalf("replay: got %d want 403 NONCE_INVALID: %s", code, body)
	}

	// An expired nonce is refused too (simulate expiry by deleting the Valkey key, as TTL would).
	ch2 := faceChallenge(t, srv, rider.phone)
	vc := testenv.Cache(t)
	testenv.RequireCache(t, vc)
	if err := vc.Client().Del(context.Background(), cache.FaceChallengeKey(ch2.Nonce)).Err(); err != nil {
		t.Fatalf("expire nonce: %v", err)
	}
	code, body = e2eDo(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": anchor, "livenessScore": 0.95, "nonce": ch2.Nonce,
	})
	if code != http.StatusForbidden || !strings.Contains(string(body), "NONCE_INVALID") {
		t.Fatalf("expired nonce: got %d want 403 NONCE_INVALID: %s", code, body)
	}

	// Every attempt is in the immutable audit trail.
	var logs int
	if err := pool.QueryRow(context.Background(), `
		select count(*) from delivery.face_verification_logs
		 where rider_id=$1 and outcome='NONCE_INVALID'`, rider.riderID).Scan(&logs); err != nil {
		t.Fatalf("read logs: %v", err)
	}
	if logs < 2 {
		t.Fatalf("NONCE_INVALID audit rows = %d, want >= 2", logs)
	}
}

// ---------------------------------------------------------------- C. rate limit

func TestE2EFaceRateLimit(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider, anchor := seedFaceRider(t, pool, srv, "rate")

	// The enrollment already spent one attempt; five verify calls inside the 10-minute window
	// leave the sixth (sixth overall) as a 429.
	var lastCode int
	var lastBody []byte
	for i := 0; i < FaceRateLimitAttempts; i++ {
		code, body := e2eDo(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
			"embedding": anchor, "livenessScore": 0.95, "nonce": "nope-" + fmt.Sprintf("%d", i),
		})
		lastCode, lastBody = code, body
		if code == http.StatusTooManyRequests {
			break
		}
	}
	code, body := e2eDo(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": anchor, "livenessScore": 0.95, "nonce": "nope-final",
	})
	if code != http.StatusTooManyRequests || !strings.Contains(string(body), "RATE_LIMITED") {
		t.Fatalf("rate limit: got %d want 429 RATE_LIMITED (previous %d %s): %s", code, lastCode, lastBody, body)
	}
}

// ---------------------------------------------------------------- D. threshold oracle

func TestE2EVerifyFailureLeaksNoSimilarity(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider, anchor := seedFaceRider(t, pool, srv, "oracle")

	borderline := mixEmbedding(anchor, testEmbedding(77), 0.65)
	code, body := verifyWith(t, srv, rider.phone, borderline, 0.95)
	if code != http.StatusForbidden {
		t.Fatalf("borderline verify: got %d want 403: %s", code, body)
	}
	var raw map[string]any
	if err := json.Unmarshal(body, &raw); err != nil {
		t.Fatalf("decode failure body: %v (%s)", err, body)
	}
	if _, leaked := raw["similarity"]; leaked {
		t.Fatalf("failed verify leaked a similarity field: %s", body)
	}
	if _, ok := raw["code"]; !ok {
		t.Fatalf("failed verify has no code: %s", body)
	}
	if _, ok := raw["retriesRemaining"]; !ok {
		t.Fatalf("failed verify has no retriesRemaining: %s", body)
	}
}

// ---------------------------------------------------------------- E. foreign fileKey

func TestE2EForeignDocumentKeyRejected(t *testing.T) {
	srv, pool := newE2EServer(t)
	other := "delivery-+919111100001"

	// A payload whose documents belong to ANOTHER rider is a 403, never a silent accept.
	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	phone := "+9192000" + sfx[len(sfx)-5:]
	payload := registrationPayload(t, pool, phone, "TN0120240001", "TN0120240002", "123456789012", other)
	code, body := e2eDo(t, srv, "POST", "/delivery/register", phone, "", payload)
	if code != http.StatusForbidden || !strings.Contains(string(body), "foreign_document") {
		t.Fatalf("foreign key: got %d want 403 foreign_document: %s", code, body)
	}

	// The same payload with the rider's own uploads is accepted.
	own := "delivery-" + phone
	payload2 := registrationPayload(t, pool, phone, "TN0120240001", "TN0120240002", "123456789012", own)
	code, body = e2eDo(t, srv, "POST", "/delivery/register", phone, "", payload2)
	if code != http.StatusAccepted {
		t.Fatalf("own key: got %d want 202: %s", code, body)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_boys where phone=$1`, phone)
	})
}

// ---------------------------------------------------------------- F. duplicates

func TestE2EDuplicateCredentialAndFace(t *testing.T) {
	srv, pool := newE2EServer(t)

	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	phoneA := "+9193000" + sfx[len(sfx)-5:]
	phoneB := "+9194000" + sfx[len(sfx)-5:]
	payloadA := registrationPayload(t, pool, phoneA, "TN0120241001", "TN0120241002", "111122223333", "delivery-"+phoneA)
	if code, body := e2eDo(t, srv, "POST", "/delivery/register", phoneA, "", payloadA); code != http.StatusAccepted {
		t.Fatalf("rider A: got %d want 202: %s", code, body)
	}
	// Rider B reuses rider A's driving licence number: 409 DUPLICATE_CREDENTIAL.
	payloadB := registrationPayload(t, pool, phoneB, "TN0120241001", "TN0120241009", "444455556666", "delivery-"+phoneB)
	code, body := e2eDo(t, srv, "POST", "/delivery/register", phoneB, "", payloadB)
	if code != http.StatusConflict || !strings.Contains(string(body), "DUPLICATE_CREDENTIAL") {
		t.Fatalf("duplicate DL: got %d want 409 DUPLICATE_CREDENTIAL: %s", code, body)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_boys where phone in ($1,$2)`, phoneA, phoneB)
	})

	// Two riders enrolling the SAME face: the second is flagged for Super Admin review, and the
	// applicant is never told who they matched.
	// A run-unique anchor so a rider left over from an earlier run on a reused database cannot
	// tie (similarity 1.0) the duplicate-face search and become the recorded match.
	riderA, anchor := seedFaceRiderWithAnchor(t, pool, srv, seedRider(t, pool, "dupface-a"),
		testEmbedding(float64(len("dupface-a"))+11+math.Mod(float64(time.Now().UnixNano()), 1e6)))
	fresh := seedRider(t, pool, "dupface-b")
	ch := faceChallengePurpose(t, srv, fresh.phone, FacePurposeRegister)
	code, body = e2eDo(t, srv, "POST", "/delivery/face/register", fresh.phone, "", map[string]any{
		"front": anchor, "left": anchor, "right": anchor, "livenessScore": 0.95, "nonce": ch.Nonce,
	})
	if code != http.StatusOK {
		t.Fatalf("duplicate face register: got %d want 200: %s", code, body)
	}
	res := decode[FaceRegisterResult](t, body)
	if !res.DuplicateFaceFlag {
		t.Fatalf("duplicate face was not flagged: %s", body)
	}
	if strings.Contains(string(body), riderA.riderID) {
		t.Fatalf("register leaked the matched rider identity: %s", body)
	}
	var flag, match string
	if err := pool.QueryRow(context.Background(), `
		select duplicate_face_flag::text, coalesce(duplicate_face_match_rider_id,'')
		  from delivery.delivery_boys where rider_id=$1`, fresh.riderID).Scan(&flag, &match); err != nil {
		t.Fatalf("read duplicate flag: %v", err)
	}
	if flag != "true" || match != riderA.riderID {
		t.Fatalf("duplicate flag/match = (%s, %s), want (true, %s)", flag, match, riderA.riderID)
	}
}

// ---------------------------------------------------------------- G. template poisoning

func TestE2ETemplatePoisoningAnchorIsImmutable(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider, anchor := seedFaceRider(t, pool, srv, "poison")

	// The anchor as the server stores it, before any verification.
	var anchorText string
	if err := pool.QueryRow(context.Background(), `
		select face_embedding_anchor::text from delivery.delivery_boys where rider_id=$1`,
		rider.riderID).Scan(&anchorText); err != nil {
		t.Fatalf("read anchor: %v", err)
	}
	// Repeated borderline passes (0.75: above the 0.72 gate, below the 0.85 refresh floor) must
	// never touch the anchor or the secondary templates. Each pass is a distinct capture (a fresh
	// embedding hash), as a real camera produces — identical vectors are rejected as replays.
	for i := 0; i < 3; i++ {
		borderline := mixEmbedding(anchor, testEmbedding(float64(55+i)), 0.75)
		code, body := verifyWith(t, srv, rider.phone, borderline, 0.95)
		if code != http.StatusOK {
			t.Fatalf("borderline pass %d: got %d want 200: %s", i, code, body)
		}
	}
	var anchorAfterBorderline string
	if err := pool.QueryRow(context.Background(), `
		select face_embedding_anchor::text from delivery.delivery_boys where rider_id=$1`,
		rider.riderID).Scan(&anchorAfterBorderline); err != nil {
		t.Fatalf("read anchor: %v", err)
	}
	if anchorAfterBorderline != anchorText {
		t.Fatalf("anchor changed after borderline passes: %s", anchorAfterBorderline)
	}
	var refreshed int
	if err := pool.QueryRow(context.Background(), `
		select count(*) from delivery.rider_face_embeddings
		 where rider_id=$1 and source='HIGH_CONFIDENCE_REFRESH'`, rider.riderID).Scan(&refreshed); err != nil {
		t.Fatalf("count refreshes: %v", err)
	}
	if refreshed != 0 {
		t.Fatalf("borderline passes refreshed %d templates, want 0", refreshed)
	}

	// A high-confidence pass (>= 0.85 to the anchor) refreshes its own pose template and still
	// never moves the anchor.
	high := mixEmbedding(anchor, testEmbedding(56), 0.92)
	if code, body := verifyWith(t, srv, rider.phone, high, 0.95); code != http.StatusOK {
		t.Fatalf("high-confidence verify: got %d want 200: %s", code, body)
	}
	if err := pool.QueryRow(context.Background(), `
		select count(*) from delivery.rider_face_embeddings
		 where rider_id=$1 and source='HIGH_CONFIDENCE_REFRESH'`, rider.riderID).Scan(&refreshed); err != nil {
		t.Fatalf("count refreshes: %v", err)
	}
	if refreshed != 1 {
		t.Fatalf("high-confidence pass refreshed %d templates, want 1", refreshed)
	}
	var anchorAfter string
	if err := pool.QueryRow(context.Background(), `
		select face_embedding_anchor::text from delivery.delivery_boys where rider_id=$1`,
		rider.riderID).Scan(&anchorAfter); err != nil {
		t.Fatalf("read anchor: %v", err)
	}
	if anchorAfter != anchorText {
		t.Fatal("a high-confidence verify moved the permanent anchor (template poisoning)")
	}
	// A frame that is merely close to a refreshed SECONDARY pose (0.95 to it, 0.80 to the anchor)
	// must still not refresh anything: the refresh rule is measured against the anchor only.
	near := mixEmbedding(anchor, testEmbedding(56), 0.80)
	if code, body := verifyWith(t, srv, rider.phone, near, 0.95); code != http.StatusOK {
		t.Fatalf("secondary-only match verify: got %d want 200: %s", code, body)
	}
	var refreshedAfter int
	if err := pool.QueryRow(context.Background(), `
		select count(*) from delivery.rider_face_embeddings
		 where rider_id=$1 and source='HIGH_CONFIDENCE_REFRESH'`, rider.riderID).Scan(&refreshedAfter); err != nil {
		t.Fatalf("count refreshes: %v", err)
	}
	if refreshedAfter != 1 {
		t.Fatalf("a secondary-pose match refreshed %d extra templates, want 0", refreshedAfter-1)
	}
}

func float32Slice(v []float64) []float32 {
	out := make([]float32, len(v))
	for i := range v {
		out[i] = float32(v[i])
	}
	return out
}

// TestE2EVerifyComparesSecondaryPoses pins the drift-proof multi-pose symmetry: a capture that
// matches a stored LEFT pose (not the front anchor) still passes the gate.
func TestE2EVerifyComparesSecondaryPoses(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider, anchor := seedFaceRider(t, pool, srv, "poses")

	left := normalizeFloat(testEmbedding(101))
	// 0.90 with the stored LEFT template, far from the front anchor.
	leftish := mixEmbedding(left, testEmbedding(303), 0.90)
	if dotFloat(leftish, anchor) >= FaceMatchThreshold {
		t.Fatalf("test vector is too close to the anchor (%.3f); the pose path is not exercised",
			dotFloat(leftish, anchor))
	}
	code, body := e2eDo(t, srv, "POST", "/delivery/face/verify", rider.phone, "", map[string]any{
		"embedding": leftish, "livenessScore": 0.95, "pose": "LEFT",
		"nonce": faceChallenge(t, srv, rider.phone).Nonce,
	})
	if code != http.StatusOK {
		t.Fatalf("pose verify: got %d want 200: %s", code, body)
	}
}

// ---------------------------------------------------------------- H. fair penalty ladder

func TestE2EFairPenaltyLadder(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider, anchor := seedFaceRider(t, pool, srv, "ladder")

	// Two consecutive borderline misses (0.60) are free retries: no block, no blackmark.
	borderline := mixEmbedding(anchor, testEmbedding(88), 0.60)
	for i := 0; i < FaceRetrySoftMax; i++ {
		code, body := verifyWith(t, srv, rider.phone, borderline, 0.95)
		if code != http.StatusForbidden || !strings.Contains(string(body), "RETRY_SOFT_FAIL") {
			t.Fatalf("soft fail %d: got %d want 403 RETRY_SOFT_FAIL: %s", i+1, code, body)
		}
	}
	var health int
	var blockedUntil *time.Time
	if err := pool.QueryRow(context.Background(), `
		select health_score, order_blocked_until from delivery.delivery_boys where rider_id=$1`,
		rider.riderID).Scan(&health, &blockedUntil); err != nil {
		t.Fatalf("read rider: %v", err)
	}
	if health != 100 || blockedUntil != nil {
		t.Fatalf("after two soft fails health=%d blocked=%v, want 100/nil", health, blockedUntil)
	}
	var marks int
	if err := pool.QueryRow(context.Background(), `
		select count(*) from delivery.rider_blackmarks where rider_id=$1`, rider.riderID).Scan(&marks); err != nil {
		t.Fatalf("count blackmarks: %v", err)
	}
	if marks != 0 {
		t.Fatalf("two soft fails recorded %d blackmarks, want 0", marks)
	}

	// The third consecutive miss lands the penalty: -40 health and a ~24h block.
	code, body := verifyWith(t, srv, rider.phone, borderline, 0.95)
	if code != http.StatusForbidden || !strings.Contains(string(body), "HARD_FAIL_PENALTY") {
		t.Fatalf("third miss: got %d want 403 HARD_FAIL_PENALTY: %s", code, body)
	}
	if err := pool.QueryRow(context.Background(), `
		select health_score, order_blocked_until from delivery.delivery_boys where rider_id=$1`,
		rider.riderID).Scan(&health, &blockedUntil); err != nil {
		t.Fatalf("read rider: %v", err)
	}
	if health != 60 {
		t.Fatalf("health after HARD_FAIL_PENALTY = %d, want 60 (100-40)", health)
	}
	if blockedUntil == nil || time.Until(*blockedUntil) < 23*time.Hour {
		t.Fatalf("order block after HARD_FAIL_PENALTY = %v, want ~24h", blockedUntil)
	}

	// A spoof (liveness below the anti-spoofing floor) lands an immediate penalty too.
	spoofRider, spoofAnchor := seedFaceRider(t, pool, srv, "spoof")
	code, body = verifyWith(t, srv, spoofRider.phone, spoofAnchor, 0.40)
	if code != http.StatusForbidden || !strings.Contains(string(body), "SPOOF_DETECTED") {
		t.Fatalf("spoof: got %d want 403 SPOOF_DETECTED: %s", code, body)
	}
	if err := pool.QueryRow(context.Background(), `
		select health_score from delivery.delivery_boys where rider_id=$1`,
		spoofRider.riderID).Scan(&health); err != nil {
		t.Fatalf("read spoof rider: %v", err)
	}
	if health != 60 {
		t.Fatalf("health after SPOOF_DETECTED = %d, want 60", health)
	}
}

// ---------------------------------------------------------------- I. random mid-shift gate

func TestE2ERandomMidShiftEnforcement(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider, anchor := seedFaceRider(t, pool, srv, "midshift")

	// Enrolment leaves face_verified_at null: the first real verify must set it.
	var verified *time.Time
	if err := pool.QueryRow(context.Background(), `
		select face_verified_at from delivery.delivery_boys where rider_id=$1`,
		rider.riderID).Scan(&verified); err != nil {
		t.Fatalf("read verified_at: %v", err)
	}
	if verified != nil {
		t.Fatal("RegisterFace stamped face_verified_at; only a passing /verify may")
	}
	if code, body := verifyWith(t, srv, rider.phone, anchor, 0.95); code != http.StatusOK {
		t.Fatalf("verify after enrol: got %d want 200: %s", code, body)
	}

	// Seed an ASSIGNED offer and force the between-order counter to the edge of its interval,
	// then run the server's counting step inside a transaction.
	sfx := fmt.Sprintf("%d", time.Now().UnixNano())
	orderID := "dlv-ms-" + sfx
	if _, err := pool.Exec(context.Background(), `
		insert into delivery.delivery_orders
		  (order_id, customer_order_id, store_id, rider_id, status, route_sequence,
		   payment_method, payment_required, payment_received)
		values ($1,$2,'store-ms',$3,'ASSIGNED'::delivery_order_status,'[]'::jsonb,'COD',false,false)`,
		orderID, "co-ms-"+sfx, rider.riderID); err != nil {
		t.Fatalf("seed order: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_orders where order_id=$1`, orderID)
	})
	var next int
	if err := pool.QueryRow(context.Background(), `
		select next_face_check_after_orders from delivery.delivery_boys where rider_id=$1`,
		rider.riderID).Scan(&next); err != nil {
		t.Fatalf("read interval: %v", err)
	}
	if next < FaceRandomCheckMinOrders || next > FaceRandomCheckMaxOrders {
		t.Fatalf("next_face_check_after_orders = %d, want 3..5", next)
	}
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_boys set orders_since_face_check=$2, face_check_required=false,
		       face_check_reason='' where rider_id=$1`, rider.riderID, next-1); err != nil {
		t.Fatalf("prime counter: %v", err)
	}
	tx, err := pool.Begin(context.Background())
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	if err := scheduleMidShiftFaceCheckTx(context.Background(), tx, rider.riderID); err != nil {
		t.Fatalf("schedule check: %v", err)
	}
	if err := tx.Commit(context.Background()); err != nil {
		t.Fatalf("commit: %v", err)
	}
	var required bool
	var reason string
	if err := pool.QueryRow(context.Background(), `
		select face_check_required, face_check_reason from delivery.delivery_boys where rider_id=$1`,
		rider.riderID).Scan(&required, &reason); err != nil {
		t.Fatalf("read gate: %v", err)
	}
	if !required || reason != "RANDOM_MID_SHIFT" {
		t.Fatalf("gate after interval = (%v, %q), want (true, RANDOM_MID_SHIFT)", required, reason)
	}

	// The next accept is blocked with 403 FACE_CHECK_REQUIRED.
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_boys set is_available=true where rider_id=$1`, rider.riderID); err != nil {
		t.Fatalf("set online: %v", err)
	}
	code, body := e2eDo(t, srv, "POST", "/delivery/"+orderID+"/accept", rider.phone, "", nil)
	if code != http.StatusForbidden || !strings.Contains(string(body), "FACE_CHECK_REQUIRED") {
		t.Fatalf("accept while gated: got %d want 403 FACE_CHECK_REQUIRED: %s", code, body)
	}
	if !strings.Contains(string(body), "RANDOM_MID_SHIFT") {
		t.Fatalf("accept gate does not carry the reason: %s", body)
	}

	// An already-accepted active delivery keeps running: the gate never strands food in hand.
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_orders set status='ACCEPTED' where order_id=$1`, orderID); err != nil {
		t.Fatalf("accept in flight: %v", err)
	}
	if _, err := pool.Exec(context.Background(), `
		insert into delivery.delivery_stops
		  (stop_id, delivery_order_id, sequence, stop_type, status, label, address)
		values ($1,$2,1,'PICKUP','AT_PICKUP','Store','1 Store St')`,
		"stop-ms-p-"+sfx, orderID); err != nil {
		t.Fatalf("seed stop: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from delivery.delivery_stops where delivery_order_id=$1`, orderID)
	})
	code, body = e2eDo(t, srv, "PUT", "/delivery/stop/stop-ms-p-"+sfx+"/status", rider.phone, "",
		map[string]any{"status": "AT_PICKUP"})
	if code != http.StatusOK {
		t.Fatalf("in-flight stop update while gated: got %d want 200: %s", code, body)
	}

	// Passing the verification clears the gate and the accept then succeeds. Use a fresh capture
	// vector: re-submitting the exact earlier embedding would be rejected as a replay.
	if code, body := verifyWith(t, srv, rider.phone, mixEmbedding(anchor, testEmbedding(71), 0.99), 0.95); code != http.StatusOK {
		t.Fatalf("gate verify: got %d want 200: %s", code, body)
	}
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_orders set status='ASSIGNED', expires_at=now()+interval '45 seconds'
		 where order_id=$1`, orderID); err != nil {
		t.Fatalf("re-offer order: %v", err)
	}
	code, body = e2eDo(t, srv, "POST", "/delivery/"+orderID+"/accept", rider.phone, "", nil)
	if code != http.StatusOK {
		t.Fatalf("accept after gate cleared: got %d want 200: %s", code, body)
	}
}

// ---------------------------------------------------------------- J. approval + lifecycle

func TestE2EApprovalAndReversibleLifecycle(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider, anchor := seedFaceRider(t, pool, srv, "approve")

	// Mark every document VERIFIED through the real review endpoint, leaving the bank PENDING
	// and the face enrolled: approval must still be refused.
	for _, dt := range []string{"AADHAAR", "AADHAAR_BACK", "PAN", "PAN_BACK", "SELFIE",
		"DL_FRONT", "DL_BACK", "RC_FRONT", "RC_BACK", "INSURANCE_FRONT", "INSURANCE_BACK"} {
		if _, err := pool.Exec(context.Background(), `
			insert into delivery.delivery_documents (doc_id, rider_id, doc_type, file_key, status)
			values ($1,$2,$3::delivery_doc_type,$4,'PENDING')
			on conflict (doc_id) do nothing`,
			"doc-"+dt+"-"+rider.riderID, rider.riderID, dt, "private/kyc/"+dt+".jpg"); err != nil {
			t.Fatalf("seed doc %s: %v", dt, err)
		}
	}
	if _, err := pool.Exec(context.Background(), `
		insert into delivery.delivery_bank_accounts
		  (bank_account_id, rider_id, account_name, account_number_masked, ifsc, status)
		values ($1,$2,'E2E','••••1234','HDFC0001234','PENDING')`,
		"bank-"+rider.riderID, rider.riderID); err != nil {
		t.Fatalf("seed bank: %v", err)
	}
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_boys set status='PENDING_REVIEW' where rider_id=$1`, rider.riderID); err != nil {
		t.Fatalf("set pending review: %v", err)
	}
	for _, dt := range []string{"AADHAAR", "AADHAAR_BACK", "PAN", "PAN_BACK", "SELFIE",
		"DL_FRONT", "DL_BACK", "RC_FRONT", "RC_BACK", "INSURANCE_FRONT", "INSURANCE_BACK"} {
		code, body := e2eDo(t, srv, "PUT", "/delivery/register/"+rider.riderID+"/verify", "", "SUPER_ADMIN",
			map[string]any{"docType": dt})
		if code != http.StatusOK {
			t.Fatalf("verify doc %s: got %d want 200: %s", dt, code, body)
		}
	}

	// Bank PENDING -> approval refused.
	code, body := e2eDo(t, srv, "PUT", "/delivery/register/"+rider.riderID+"/verify", "", "SUPER_ADMIN",
		map[string]any{"approveProfile": true})
	if code != http.StatusConflict || !strings.Contains(string(body), "payout account must be verified") {
		t.Fatalf("approve with PENDING bank: got %d want 409: %s", code, body)
	}
	// Verify the bank through the same review call, then approval succeeds.
	code, body = e2eDo(t, srv, "PUT", "/delivery/register/"+rider.riderID+"/verify", "", "SUPER_ADMIN",
		map[string]any{"docType": "BANK"})
	if code != http.StatusOK {
		t.Fatalf("verify bank: got %d want 200: %s", code, body)
	}
	code, body = e2eDo(t, srv, "PUT", "/delivery/register/"+rider.riderID+"/verify", "", "SUPER_ADMIN",
		map[string]any{"approveProfile": true})
	if code != http.StatusOK {
		t.Fatalf("approve with verified bank + face: got %d want 200: %s", code, body)
	}

	// 0274: enrollment is post-approval, so approval no longer requires a face anchor. A rider
	// with no face can be approved and enrols before the go-online gate.
	noFace := seedRider(t, pool, "noface")
	if _, err := pool.Exec(context.Background(), `
		insert into delivery.delivery_bank_accounts
		  (bank_account_id, rider_id, account_name, account_number_masked, ifsc, status)
		values ($1,$2,'E2E','••••1234','HDFC0001234','VERIFIED')`,
		"bank-"+noFace.riderID, noFace.riderID); err != nil {
		t.Fatalf("seed bank: %v", err)
	}
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_boys set status='PENDING_REVIEW' where rider_id=$1`, noFace.riderID); err != nil {
		t.Fatalf("set pending review: %v", err)
	}
	code, body = e2eDo(t, srv, "PUT", "/delivery/register/"+noFace.riderID+"/verify", "", "SUPER_ADMIN",
		map[string]any{"approveProfile": true})
	if code != http.StatusOK {
		t.Fatalf("approve without a face: got %d want 200: %s", code, body)
	}

	// Post-approval only: a still-pending applicant cannot mint a face challenge (409).
	pending := seedRider(t, pool, "pending-face")
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_boys set status='PENDING_REVIEW' where rider_id=$1`, pending.riderID); err != nil {
		t.Fatalf("set pending: %v", err)
	}
	code, body = e2eDo(t, srv, "POST", "/delivery/face/challenge", pending.phone, "", nil)
	if code != http.StatusConflict {
		t.Fatalf("challenge for pre-approval rider: got %d want 409: %s", code, body)
	}

	// reset-face: Super Admin only, reason required, and it clears the anchor + templates.
	code, body = e2eDo(t, srv, "POST", "/admin/delivery/boys/"+rider.riderID+"/reset-face", "", "SUPER_ADMIN",
		map[string]any{"reason": ""})
	if code != http.StatusBadRequest {
		t.Fatalf("reset-face without reason: got %d want 400: %s", code, body)
	}
	code, body = e2eDo(t, srv, "POST", "/admin/delivery/boys/"+rider.riderID+"/reset-face", "", "SUPER_ADMIN",
		map[string]any{"reason": "face photo was blurry"})
	if code != http.StatusOK {
		t.Fatalf("reset-face: got %d want 200: %s", code, body)
	}
	var anchorNull bool
	var reason string
	var rest int
	if err := pool.QueryRow(context.Background(), `
		select face_embedding_anchor is null, face_check_reason,
		       (select count(*) from delivery.rider_face_embeddings where rider_id=$1)
		  from delivery.delivery_boys where rider_id=$1`, rider.riderID).Scan(&anchorNull, &reason, &rest); err != nil {
		t.Fatalf("read reset state: %v", err)
	}
	if !anchorNull || reason != "ADMIN_RESET" || rest != 0 {
		t.Fatalf("after reset anchorNull=%v reason=%q templates=%d", anchorNull, reason, rest)
	}

	// suspend -> unsuspend, blacklist -> unblacklist.
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_boys set status='SUSPENDED' where rider_id=$1`, rider.riderID); err != nil {
		t.Fatalf("suspend: %v", err)
	}
	code, body = e2eDo(t, srv, "PUT", "/admin/delivery/boys/"+rider.riderID+"/unsuspend", "", "SUPER_ADMIN",
		map[string]any{"reason": "appeal upheld"})
	if code != http.StatusOK {
		t.Fatalf("unsuspend: got %d want 200: %s", code, body)
	}
	var status string
	if err := pool.QueryRow(context.Background(), `
		select status::text from delivery.delivery_boys where rider_id=$1`, rider.riderID).Scan(&status); err != nil {
		t.Fatalf("read status: %v", err)
	}
	if status != "ACTIVE" {
		t.Fatalf("status after unsuspend = %s, want ACTIVE", status)
	}
	if _, err := pool.Exec(context.Background(), `
		update delivery.delivery_boys set status='BLACKLISTED' where rider_id=$1`, rider.riderID); err != nil {
		t.Fatalf("blacklist: %v", err)
	}
	code, body = e2eDo(t, srv, "PUT", "/admin/delivery/boys/"+rider.riderID+"/unblacklist", "", "SUPER_ADMIN",
		map[string]any{"reason": "documents re-verified"})
	if code != http.StatusOK {
		t.Fatalf("unblacklist: got %d want 200: %s", code, body)
	}
	if err := pool.QueryRow(context.Background(), `
		select status::text from delivery.delivery_boys where rider_id=$1`, rider.riderID).Scan(&status); err != nil {
		t.Fatalf("read status: %v", err)
	}
	if status != "VERIFIED" {
		t.Fatalf("status after unblacklist = %s, want VERIFIED", status)
	}

	// A district admin cannot un-blacklist (Super Admin only).
	code, _ = e2eDo(t, srv, "PUT", "/admin/delivery/boys/"+rider.riderID+"/unblacklist", "", "DISTRICT_ADMIN",
		map[string]any{"reason": "district tried"})
	if code != http.StatusForbidden {
		t.Fatalf("district-admin unblacklist: got %d want 403", code)
	}

	// The audit trail carries every lifecycle action.
	var audits int
	if err := pool.QueryRow(context.Background(), `
		select count(*) from ops.audit_log
		 where entity_id=$1 and action in ('DELIVERY_FACE_RESET','DELIVERY_BOY_UNSUSPEND','DELIVERY_BOY_UNBLACKLIST')`,
		rider.riderID).Scan(&audits); err != nil {
		t.Logf("audit table read skipped: %v", err)
	} else if audits < 3 {
		t.Fatalf("lifecycle audit rows = %d, want >= 3", audits)
	}
	_ = anchor
}

// ---------------------------------------------------------------- K. vehicle upgrade staging

func TestE2EVehicleUpgradeStagedForReview(t *testing.T) {
	srv, pool := newE2EServer(t)
	rider, _ := seedFaceRider(t, pool, srv, "upgrade")

	// An ACTIVE TWO_WHEELER rider asking for FOUR_WHEELER is staged, not self-approved: the old
	// tier and capacity stay in force until an admin approves. The four-wheeler cap is 4.
	code, body := e2eDo(t, srv, "PUT", "/delivery/me", rider.phone, "", map[string]any{
		"email": "e2e.upgrade@example.com", "vehicleType": "FOUR_WHEELER", "maxCapacity": 4,
		"hubZone": "HUB",
	})
	if code != http.StatusOK {
		t.Fatalf("upgrade request: got %d want 200: %s", code, body)
	}
	res := decode[Rider](t, body)
	if res.VehicleType != "TWO_WHEELER" || res.MaxCapacity != 2 {
		t.Fatalf("staged upgrade changed the active tier: %s / %d", res.VehicleType, res.MaxCapacity)
	}
	if !res.PendingVehicleReview || res.PendingVehicleType != "FOUR_WHEELER" {
		t.Fatalf("pending upgrade not staged: %+v", res)
	}

	code, body = e2eDo(t, srv, "PUT", "/admin/delivery/boys/"+rider.riderID+"/approve-vehicle", "", "SUPER_ADMIN", nil)
	if code != http.StatusOK {
		t.Fatalf("approve vehicle: got %d want 200: %s", code, body)
	}
	var vehicle string
	var capacity int
	var pendingReview bool
	if err := pool.QueryRow(context.Background(), `
		select vehicle_type::text, max_capacity, pending_vehicle_review
		  from delivery.delivery_boys where rider_id=$1`, rider.riderID).Scan(&vehicle, &capacity, &pendingReview); err != nil {
		t.Fatalf("read vehicle: %v", err)
	}
	if vehicle != "FOUR_WHEELER" || capacity != 4 || pendingReview {
		t.Fatalf("after approval = (%s, %d, %v), want (FOUR_WHEELER, 4, false)", vehicle, capacity, pendingReview)
	}
}
