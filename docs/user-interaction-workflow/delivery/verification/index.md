# Face gate (on-device enrol + check-in)

**Status:** Partial — the gate, enrolment, verification and both entry points are wired end to end
against `GET/POST /delivery/face/*`; preview builds verify with a simulated embedding (see below).
**Platforms:** Android (delivery + deliveryPreview flavors). iOS ships the customer app only.
**Added by:** migration `0203`, gateway `internal/delivery/face.go`.

## Trigger

| Entry | Where | Gate mode |
|---|---|---|
| Sign-in | `DeliveryPartnerNavigator` auth guard after `OTP`/session restore (`LOGIN`) | `VERIFY`, or `REGISTER` when `registered: false` |
| Accept an offer | `IncomingOfferHost` → accept action (`ORDER_ACCEPT`) | `VERIFY`, or `REGISTER` when unenrolled |

Both routes are raised through `src/delivery/face/faceGate.ts` (`openFaceGate` / `enterCockpitAfterAuth`).

## Steps

1. `FaceGateScreen` (`src/delivery/face/FaceGateScreen.tsx`) mounts and reads
   `gateway.getDeliveryFaceStatus()` → `{ registered, lastVerifiedAt }`.
2. `REGISTER`: the camera opens, a blink liveness check runs, the 112×112 face crop is normalised into
   a 1×112×112×3 float tensor and run through MobileFaceNet
   (`src/delivery/face/embedding.ts`, model `src/delivery/face/assets/mobilefacenet.tflite`), then
   `gateway.registerDeliveryFace(embedding)` (`POST /delivery/face/register`). A 409
   `FACE_ALREADY_REGISTERED` falls through to verification instead of dead-ending.
3. `VERIFY`: the same embedding path calls `gateway.verifyDeliveryFace(embedding)`
   (`POST /delivery/face/verify`). The server compares cosine similarity against the stored
   reference; below `FaceMatchThreshold` (0.72, `internal/delivery/face.go`) it answers **403**
   `FACE_MISMATCH`.
4. Success stores the check-in and continues the origin action: `LOGIN` resets the stack into `Main`
   (`Feed`), `ORDER_ACCEPT` opens the accepted `OrderDetails`.

## Failure handling

| Case | Behaviour |
|---|---|
| Camera permission denied | Copy + a **Open settings** link; the gate stays up |
| Model or crop failure | Inline error, retry stays on the same screen |
| 403 `FACE_MISMATCH` | "This does not match the face enrolled on your account." — retry allowed |
| Network / gateway error | The gate **fails open** (`faceGate.ts` only; a rider in a lift must not be locked out). The attempt is not counted as verified |
| SOS / support while stuck | Use the support tile in `More`; the header SOS button was removed |

## Preview build

`index.delivery.preview.js` installs `previewGateway`, which implements the same three methods in
memory: the enrolled vector really is stored and compared with the same cosine threshold, so
register → match behaves like the server. `src/delivery/face/simulation.ts` sentinels let the
scenario rail or the on-screen test bar ask for a match or a mismatch without a camera; a sentinel
is never used in the production entry.

## API / DB

- `GET /delivery/face/status`, `POST /delivery/face/register`, `POST /delivery/face/verify`
  (`GatewayClient.getDeliveryFaceStatus` / `registerDeliveryFace` / `verifyDeliveryFace`).
- `delivery.delivery_boys` columns `face_embedding` (`real[]`, 192-dim check), `face_registered_at`,
  `face_verified_at` (migration `0203`). There is no separate face table and no image storage.
- Embeddings are vectors only; no image bytes leave the device.
