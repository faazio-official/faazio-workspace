# Forensic audit — rider registration, admin approval, face gate (read-only)

Scope: `client/mobile`, `client/web/platform`, `server/gateway`, `server/supabase/migrations`.
All line numbers are from the working tree as read during this audit. No files were modified.

---

## 1. Rider registration & admin approval

### 1.1 Fields collected vs validated

**Client screen:** `client/mobile/src/features/delivery-partner/screens/RegistrationFormScreen.tsx`

| Field | Client state | Server validation (`handler.go:238-320`) | Verdict |
|---|---|---|---|
| fullName | L55 | `len < 3` (L247) | format only, no ID cross-check |
| email | L56 | regex (L250) | ok |
| stateCode | L57 | `len == 2` (L253) | **any 2 letters accepted ("ZZ" passes); never checked against a state/district master** |
| hubZone | L58 | non-empty (L256) | **free text; never checked against any zone master or geo data** |
| address/city | L59-60 | length/non-empty | ok |
| pincode | L61 | 6 digits (L265) | format only |
| emergencyContact | L62 | `NormalizePhone` (L268) | **any valid 10-digit Indian mobile; never verified** |
| vehicleType / maxCapacity | L63-64 | `CapacityForVehicle` + cap (models.go:25-29) | ok |
| bank name/account/IFSC | L65-67 | digits 9-18 (L286-289), IFSC regex (L290-293) | format only; **only the masked tail is stored** (repo.go:113-118) |
| documents (fileKey, assetId) | L68, L146-149 | doc type whitelisted (L303-305), no dupes, `FileKey != ""` (L310-312) | **FileKey/AssetID are trusted blindly: the server never verifies the key exists in `media.assets` or belongs to this rider — any authenticated rider can attach any other user's private object key** |

What is **not collected at all**: no Aadhaar number, no PAN number, no DL number, no RC number. Documents are photos only (`BASE_DOCS`/`MOTOR_DOCS`, RegistrationFormScreen.tsx:32-45), so there is no checksum/format validation possible and no OCR field to dedupe on. Doc authenticity is 100% human review of a photo.

Phone is never taken from the body: `handler.go:212-221` uses `auth.Phone(ctx)` from the verified Firebase token (comment at models.go:408-409).

**Upload path rides the seller pipeline:** `gateway.uploadSellerDocument` (`GatewayClient.ts:2886`) with ownerId `` `delivery-${phone}` `` (RegistrationFormScreen.tsx:94). `DocumentCapture.tsx:57-65` is a camera-only capture (no image picker import), so "gallery blocked" is true at the UI layer, but the underlying media endpoint is generic and rate-limit-only (`media/handler.go:543`).

**Submission:** `POST /delivery/register` via `registerDeliveryPartner` (`GatewayClient.ts:3291-3297`), 409 handling at RegistrationFormScreen.tsx:162-164.

### 1.2 Duplicate checks

- **Phone: yes.** Unique index `delivery_boys_phone_idx` (`0042_delivery.sql:98-99`) + upsert-by-phone in `CreateApplication` (`repo.go:61-96`).
- **DL/RC/PAN: no.** No numbers are stored anywhere; `delivery_documents` holds only `doc_type, file_key, asset_id` (`0042_delivery.sql:102-108`). The same DL photo can be attached by unlimited riders and nothing detects it.
- **Bank account: no.** `account_number_masked` only (`0042_delivery.sql:124`), no unique index, no cross-rider comparison (`repo.go:113-118`).
- **Face embedding vs other riders: no.** `VerifyFace` compares the submitted vector only against the *same rider's* stored vector (`face.go:139-150`). One person can register N rider accounts on N phones with the same face.

### 1.3 Status lifecycle

Enum (`models.go:32-40`): `APPLIED, PENDING_REVIEW, VERIFIED, ACTIVE, SUSPENDED, BLACKLISTED, REJECTED`. Insert is always `PENDING_REVIEW` (`repo.go:70`).

| Transition | Endpoint | Who | Gate |
|---|---|---|---|
| → VERIFIED | `PUT /delivery/register/{id}/verify` `approveProfile` (`handler.go:148,386-427`) | District (state-scoped) or Super admin | `ApproveProfile` (`repo.go:452-495`): all docs VERIFIED **and bank not REJECTED — a bank row still PENDING passes** (`repo.go:486-488` only blocks REJECTED) |
| → REJECTED | `PUT /delivery/register/{id}/reject` (`handler.go:433-461`) | District or Super | allowed from APPLIED/PENDING_REVIEW/VERIFIED/REJECTED |
| → ACTIVE | `PUT /delivery/register/{id}/activate` (`handler.go:185,516-537`) | **Super admin only** | requires VERIFIED |
| → SUSPENDED | `PUT /delivery/boys/{id}/suspend` (`handler.go:539-571`) | District or Super | only from ACTIVE/SUSPENDED |
| → BLACKLISTED | `PUT /delivery/boys/{id}/blacklist` (`handler.go:186,573-605`) | **Super admin only** | any status |
| SUSPENDED/BLACKLISTED → back | **none** | — | **No un-suspend or un-blacklist endpoint exists.** `activateApplication` requires VERIFIED (`handler.go:527`), so a suspended ACTIVE rider can never be reactivated through the API. |

District scoping is state-code only (`canActForState`, `handler.go:1975-1984`) — the comment at L1972-1974 admits `delivery_boys` has no district column.

**Admin UI:** `client/web/platform/src/components/delivery/DeliveryReviewBoard.tsx`, mounted by `app/admin/district/delivery-boys/page.client.tsx` and `app/admin/super/delivery-boys/page.client.tsx`. Documents are viewed via signed URLs (`openDocument` L203-214), per-doc verify/replace L412-452, approve/activate/suspend/blacklist L481-547.

**Face enrollment is invisible to the review:** `FaceRegistered` is returned by `riderByID` (`repo.go:245`) and `/delivery/me`, but the board never renders it. The KYC `SELFIE` photo and the face embedding are **never compared anywhere** — enrollment happens post-activation, unsupervised (see §2.5).

### 1.4 Re-registration and post-approval edits

- **Re-apply after REJECTED: allowed.** `CreateApplication` refuses only ACTIVE/VERIFIED/SUSPENDED/BLACKLISTED (`repo.go:79-81`); the retry overwrites the full profile, deletes and recreates documents and the bank row (`repo.go:83-118`).
- **Post-approval self-service edits:** `PUT /delivery/me` (`handler.go:672-708`, validation `validateProfile` L649-673) lets an ACTIVE rider change email, vehicleType, maxCapacity, hubZone with **no re-review**. Real KYC hole: a rider approved as TWO_WHEELER (DL+RC+insurance photos verified) can switch `vehicleType` to `FOUR_WHEELER` and raise capacity to 5 — validation only checks the cap, never demands new vehicle documents.
- Phone and bank are not rider-editable (bank rows are only recreated on re-apply, which is blocked for ACTIVE riders). Phone *is* the identity, so it is implicitly frozen.

---

## 2. Face recognition deep audit

Files: `client/mobile/src/delivery/face/{embedding.ts,FaceGateScreen.tsx,faceGate.ts,simulation.ts}`, `server/gateway/internal/delivery/face.go`, migration `0203_delivery_face_gate.sql`.

### 2.1 Liveness / anti-spoofing

There is exactly **one** liveness signal: an eye-blink heuristic from ML Kit eye-open probabilities.

- `FaceGateScreen.tsx:28-36` — detector config, `classificationMode: 'all'`, `landmarkMode: 'none'`.
- `FaceGateScreen.tsx:39-40` — `EYE_SHUT = 0.25`, `EYE_OPEN = 0.7`.
- `FaceGateScreen.tsx:165-188` — `onFaceSignal`: one face → eyes shut once → eyes open again → set `capture`.
- `FaceGateScreen.tsx:211-213` — the captured frame is a **later** frame than the one that confirmed the blink (`capture.value` fires on the next frame with 1 face and open eyes).

Missing entirely: head pose / Euler angles, random challenge ("turn left", blink twice), motion/parallax analysis, passive texture/depth liveness model. The "Do not hold up a photo or phone screen" guidance (`FaceGateScreen.tsx:386`) is advisory copy with no enforcement.

**Spoof verdict:** a second phone playing a recorded video of the rider blinking defeats the gate trivially; the blink check itself is a single binary classifier threshold with no challenge binding. A printed photo fails only because it cannot blink — nothing else stops it, and the capture frame and the blink frame need not be the same content.

### 2.2 Alignment & quality

- `embedding.ts:36-62` `frameToTensor`: **center square crop of the whole camera frame** + nearest-neighbour resize to 112×112. No face-detection crop, no eye/mouth landmark alignment, no similarity transform — the comment at L28-35 says so explicitly.
- Quality gates: **none.** No blur, no brightness/low-light, no face-size, no multi-face check at the tensor level (multi-face only gates the UI flow at L201-203). `landmarkMode: 'none'` (FaceGateScreen.tsx:30) means no landmarks are even computed.
- `embedding.ts:65-72` `l2Normalize`: `const norm = Math.sqrt(sum) || 1` — an all-zero input survives as a zero vector (norm coerced to 1). The server rejects zero vectors (`face.go:59-62`), but the client emits them.
- `embedding.ts:79` — model output checked only for length; NaN/Inf components pass to the payload (server catches them, `face.go:53-55`).
- Misalignment consequence: because the crop is frame-centered, a face off-center produces a garbage embedding and a legitimate rider gets 403s — a fail-closed usability bug, not a security hole.

### 2.3 Fail-open & bypass paths (complete list)

1. **`faceGate.ts:21-28` `resolveFaceGateMode` returns `null` on any error** (documented fail-open, L17-19). `enterCockpitAfterAuth` (`faceGate.ts:47-56`) then drops the rider straight into the cockpit with no face gate when `/delivery/face/status` is unreachable.
2. **`FaceGateScreen.tsx:88-90`** — status re-check failure falls back to whatever mode the caller passed.
3. **The gate is navigation, not enforcement.** `POST /delivery/{orderId}/accept` (`handler.go:83`, `acceptOrder` L1345-1372) commits the acceptance server-side **before** the face gate opens: `IncomingOfferHost.tsx:130-151` calls `gateway.acceptDeliveryOrder` (L134) and only then resets navigation to `FaceGate` (L142-150). Every other rider endpoint likewise has no face precondition.
4. **Degenerate-vector bypass (critical).** `normalizeEmbedding` (`face.go:46-67`) accepts any finite, non-zero, L2-normalizable 192-float vector. A patched/tampered client can `POST /delivery/face/register` the unit vector `[1,0,…,0]` as its "face", then `POST /delivery/face/verify` the same vector forever: cosine similarity = 1.0 ≥ 0.72 → always passes. There is no plausibility check that the vector resembles MobileFaceNet output. The `simulation.ts:15-19` sentinel `simulationEmbedding('match')` **is exactly this vector**; the comment "the sentinel grants no bypass" (simulation.ts:4-8) is only true against the in-memory preview gateway (`previewGateway.ts:382-408`), and only for the build that sets `globalThis.__FAZIO_DELIVERY_PREVIEW__` (`FaceGateScreen.tsx:42-44`, installed by `index.delivery.preview.js`). Nothing stops a modified production build from using the same sentinel against the real API.
5. Inside the gate itself there is no silent pass: submit errors keep the rider on the gate (FaceGateScreen.tsx:133-145); a 409 switches to VERIFY (L139-141).

### 2.4 Threshold & math

- `FaceEmbeddingDim = 192` (`face.go:16`), `FaceMatchThreshold = 0.72` (`face.go:22`, rationale comment L18-21).
- `normalizeEmbedding` (`face.go:46-67`): dimension check (L47-49), NaN/Inf check (L53-55), zero-vector check `norm < 1e-6` (L59-62), **server-side re-normalization** (L63-65) — so L2 normalization is re-enforced server-side, good.
- `cosineSimilarity` (`face.go:71-86`): dot / (‖a‖·‖b‖) recomputed defensively; `cosine < FaceMatchThreshold` → reject (`face.go:150-152`).
- The similarity is rounded and returned to the caller even on failure (`face.go:244-270`), giving a probing oracle for the exact threshold.
- One mismatch ⇒ `ApplyBlackmark(BlackmarkFaceMismatch)` (`face.go:246-251`): −40 health (`models.go:153-158`), 24h order block (`FaceMismatchBlockHours`, models.go:164; `assessBlackmark` via `overhaul.go:355-416`). Any token holder can lock a rider out for 24h with a garbage embedding; two mismatches also trip the severe rule (health ≤ 40).

### 2.5 Registration, replay, rate-limit

- `RegisterFace` writes only while `face_embedding is null` (`face.go:111-116`); second attempt → 409 `FACE_ALREADY_REGISTERED` (`face.go:199-203`). Anti-takeover is real.
- **`registerFace` also stamps `face_verified_at = now()` at enrollment (`face.go:113`)** — a rider is "verified" from the moment of self-enrollment with zero matched verifications in history.
- **No rate limiting, no nonce, no challenge binding** on `/delivery/face/register` or `/delivery/face/verify` (`handler.go:99-101` mount with plain `auth.Require`). The gateway's other limiters are per-domain only (ads `token.go:92-107`, portal `handler.go:293`, search `handler.go:288`, media `handler.go:469,543`) — none covers delivery face. Any captured (or hand-crafted) vector can be replayed indefinitely; every success re-stamps `face_verified_at`.
- **The promised Super Admin reset does not exist.** The 409 copy "ask a Super Admin to reset it" (`face.go:201`) and the migration comment (`0203:28-30`) reference a reset; searching the gateway finds no writer of `face_embedding = null`. A bad enrollment is permanent without hand-written SQL.

---

## 3. Random between-order checks & embedding/symmetry updates

**They do not exist.**

- Searched `client/mobile/src/delivery` for `Math.random`/interval timers: only offer polling every 8s (`IncomingOfferHost.tsx:70`) and clock ticks (`Shell.tsx:49`). No random face-check trigger, no cooldown, no scheduler.
- `GET /delivery/face/status` returns `lastVerifiedAt` (`face.go:32-36,174-177`), but **no consumer applies any expiry window**. The only other `face_verified_at` reference in the gateway is a schema check in `cmd/dbcheck/main.go:66`.
- **Server enforcement: absent on all three surfaces.**
  - `POST /delivery/{orderId}/accept` (`acceptOrder`, `handler.go:1345-1372`): checks only `rider.IsAvailable` (L1351) and `OrderBlocked` (L1355).
  - `PUT /delivery/stop/{stopId}/status` (`updateStop`, `handler.go:1583-1646`): valid transitions + geofence (L1609-1614) + OTP (L1615-1625) + payment — no face check for AT_PICKUP/PICKED_UP.
  - `PUT /delivery/availability` (`setAvailability`, `handler.go:761-783`): only ACTIVE status (`repo.go:519-541`).
  - A rider controlling the HTTP client (or anyone with the token) can go online, accept offers, pick up and deliver with **zero** face verifications.
- **Schema (`0203_delivery_face_gate.sql:15-18`):** `delivery.delivery_boys` has exactly one vector column `face_embedding real[]` plus `face_registered_at`, `face_verified_at`. The only constraint is the 192-dim length check (L23-26); the L2-normality promised in the comment is *not* enforced in SQL. **No table or columns for multiple reference embeddings, pose angles (front/left/right), or historical verification scores.** The nearest thing to history is `delivery.rider_blackmarks` (`0239_delivery_enterprise_overhaul.sql:48-54`), which records FACE_MISMATCH rows but not the similarity value (the note is the fixed string `"automatic face verification mismatch"`, `face.go:249`; the score reaches only the HTTP response and the audit event).

---

## 4. Verdict

| Area | Maturity |
|---|---|
| Rider registration | Solid shape (server-side validation, verified-phone identity, masked bank, private bucket) but blind spots: no ID numbers → no duplicate-DL/bank detection; unvalidated `hub_zone`/`state_code`; unvalidated document fileKeys |
| Admin approval | Real state machine with role separation, but bank can stay PENDING through approval; suspended riders cannot be reactivated; face enrollment is never shown to or compared by admins |
| Face gate | One blink classifier + raw center-crop embeddings + a client-side navigation screen. Server math is correct (re-normalized, NaN/Inf/zero-checked, threshold 0.72), but the server accepts arbitrary hand-crafted vectors, has no liveness beyond blink, no rate limit, no replay binding, no cross-rider or multi-pose embeddings, and enforces nothing on the order path |
| Between-order checks | Not implemented at all — client navigation only |

**Top 5 fixes by severity:**
1. Reject degenerate/sentinel embeddings server-side (entropy or model-plausibility check) — closes the always-pass bypass.
2. Enforce `face_verified_at` freshness in `acceptOrder` (and optionally `setAvailability`) — makes the gate server-owned.
3. Add rate limiting + a per-call server challenge (nonce the client must echo) to `/delivery/face/register|verify`.
4. Compare the KYC `SELFIE` document against the enrolled face at admin-review time, and render face status in `DeliveryReviewBoard`.
5. Add the Super Admin face-reset endpoint the error copy already promises, plus un-suspend/un-blacklist transitions.
