# SCRATCHPAD.md — Faazio Story Video Engine

## On "continue" (MANDATORY)
1. Read `SCRATCHPAD.md` + `TODOS.md` before inspecting or editing anything else.
2. The **Single Master Demo Video is DONE** (2026-12-27). The 26-clip chapter queue is PAUSED (see `e2e/videos/Video Guide.md`).
3. **Master v2 strict click-by-click re-record ACTIVE** (one stage per `continue`; chunks `e2e/artifacts/master-v2/stage-<N>.*`, spec `e2e/tests/story/master-v2.spec.ts`, state `e2e/artifacts/master-v2/state.json`). Stage 1 DONE 2026-12-27: `stage-1.webm` 33,181,656 B; runId `36753804` sellers `sel-f29aef6d8a` MART / `sel-b1fe438230` FOOD / `sel-e4b32c9ead` PHARMA all ACTIVE; portal logins captured. Stage 2 DONE 2026-12-27: `stage-2.webm` 20,070,457 B; items `ma-9a3f0ed81d` MART Story Carrot 1 kg / `ph-e095277a66` PHARMA Story Paracetamol 500mg Tablet / `story-mysore-masala-dosa-b04ebd` FOOD Story Mysore Masala Dosa. Stage 3 DONE 2026-12-27: `stage-3.webm` 41,344,089 B — Super Admin approved all 3 items on camera (all `ACTIVE` in DB), then SDUI Studio: scope Tiruchirappalli → **All districts (global)**, Product/Dish Rails added & published per screen (Main v1→2, Mart v7→8, Food v8→9, Pharma v7→8), ₹ previews + images verified on canvas. Phone verify + first-run password rotation were done pre-record via Firebase test-number REST + admin API (headless reCAPTCHA blocks the widget); seeded 127.0.0.1:3299 placeholder images are served by a spec-local fixture server. Stage 4 DONE 2026-12-27: `stage-4.mp4` 27,628,210 B, 4:59.46 (H.264 496×1080) — real Android Customer APK on DEFNW19112015428 recorded over scrcpy (device's Android 9 has no `screenrecord`; scrcpy needs its own time-limit stop to finalize the mp4 — SIGINT breaks the moov atom — and wipes `adb reverse` on connect, so reverses are re-applied before launch). On camera: fresh boot → Home feed scroll to published "Lalgudi Fresh Picks" rail (Story Carrot ₹45 + Story Paracetamol 500mg) → Mart pill → "Farm-Fresh Vegetables" (Story Basmati Rice) → Food pill → "Hot Dosa Counter" (Story Mysore Masala Dosa ₹129) → Pharma pill → Popular Medicines / Health Essentials (Story Paracetamol ₹28) → Home. REAL BUG FOUND: Pharma sub-app (`client/mobile/src/features/pharma/services/pharmaService.ts`) ignores published `productRail` SDUI sections — it renders its own Popular Medicines / Health Essentials rails, so Stage 3's "Pain Relief Essentials" rail never shows there (paracetamol still visible via Health Essentials). Home/Mart/Food consume the published rails correctly. Stage 5 DONE 2026-12-27: `stage-5.mp4` 7,482,428 B, 8:59.85 (H.264 496×1080 via scrcpy, `--time-limit=540` so the recorder covers all 3 legs) — 100% real on-camera UI: Home Daily Essentials carrot Add → Cart → Delivery → COD → Confirmed; Food pill dosa Add → Cart → COD → Confirmed; Pharma pill paracetamol Add → Cart (UPI zone ONLINE_ONLY, local gateway payment hook with JWT `sub` = customer `auth_uid` `mAYOhc7TThclhoYsv12Z6JKWEm62`). Orders: Mart `ORD-d11d74b304ae` COD ₹45, Food `ORD-e75db4a5166d` COD ₹120, Pharma `ORD-c267f445505a` UPI ₹28 (all `u-6ec9eac8793a308d`). REAL GATEWAY BUG FIXED: `server/gateway/internal/cartstock/repo.go:424` ordered `directory.menus` by non-existent `updated_at/created_at` → FOOD cart-add HTTP 500; now `order by m.approved_at desc nulls last`. Driver lessons: Pay bar renders only after the method CARD is tapped (not the section header); Add on Food opens the venue page (no cart FAB there — back out); USB re-enumeration wipes `adb reverse` constantly (adbDump re-applies on every call and retries wait-for-device); run detached (nohup) because the 600 s tool cap kills the ~9 min test. **NEXT: Stage 6** — seller mobile view per vertical: New → Accept → Pack → Pickup OTP button bound to that order card only.
4. Older fallback: **Chapter 2 - Clip 01** (`e2e/videos/2 - New Shops Joining Faazio/01 - Shop Applies From the Website.webm`) — still BLOCKED on a real `VITE_GOOGLE_MAPS_API_KEY` in `client/web/landingpage/.env.local` (AIza…, Maps JS + Geocoding + Places New), then restart landing dev on 3210 and run `cd e2e && source artifacts/test-env.sh && npx playwright test tests/story/ch2-01-shop-applies-from-website.spec.ts --reporter=line`.
4. Update `SCRATCHPAD.md` (<=80 lines), `TODOS.md`, `e2e/videos/Video Guide.md`, `docs/MASTER_AUDIT.md`, then reply ONLY in the compact Status Format (<=15 lines).

## Delivery Cross-Layer Binding Harness (2026-12-27)
- Pointer: `docs/ledgers/delivery-binding-ledger.json` (strict JSON, 18 items all `FAILING`: B1=8, B2=5, B3=5), `docs/ledgers/bindings-inventory.json` (regenerate via `node scripts/scan-bindings.mjs --strict`), `docs/ledgers/README.md`.
- Skills: `.opencode/skills/bind-delivery-slice/SKILL.md` (Generator, one ledger ID → DB/migration additive → seed 2× idempotent → Go route/RBAC/`admins.audit_logs` → client → test → `scan-bindings.mjs --strict` → status `NEEDS_EVAL`, evidence `null`).
- Evaluator handoff rule: only a **fresh OpenCode session** running `.opencode/skills/verify-delivery-slice/SKILL.md` (read-only on app code) executes the item's `binary_gate` + `scan-bindings.mjs --strict`, checks `git diff` for weakened assertions, then flips `NEEDS_EVAL` → `VERIFIED` (evidence `{gate,exit_code,count}`) or back to `FAILING` with exact failing line. Generator NEVER sets `VERIFIED`.
- CI/Gradle rule: no local Gradle; Delivery APK checks are CI-only (`android-debug.yml`).

## Verified env export (one-liner)
```bash
set -a; source ./pg.env; set +a; export LOCAL_E2E_MODE=true GATEWAY_URL=http://127.0.0.1:28080 PORTAL_URL=http://127.0.0.1:3100 LANDING_URL=http://127.0.0.1:3210 TEST_DATABASE_URL="$DATABASE_URL" TEST_VALKEY_URL="${VALKEY_URL:-redis://127.0.0.1:6379}" ADB_DEVICE=DEFNW19112015428
```
Secrets live in `./pg.env` (DATABASE_URL, VALKEY_URL, REDIS_URL) and `e2e/artifacts/pg.env`. Never print values.
Landing 3210: `cd client/web/landingpage && VITE_GATEWAY_URL=http://127.0.0.1:28080 GATEWAY_URL=http://127.0.0.1:28080 npx vite dev --host 127.0.0.1 --port 3210 --strictPort`.
Android: device `DEFNW19112015428` via adb; no Gradle/native builds locally.

## Master Story Video — DONE 2026-12-27
- Spec: `e2e/tests/story/master-story.spec.ts` (Stages 1–7, one test per stage; run `-g "Stage N"` with `artifacts/test-env.sh` + `live.env` + `e2e-roles.env`, `--workers=1`). Rerun any single stage; state carries in `e2e/artifacts/master-video/state.json`.
- Output: `e2e/videos/00 - Complete Faazio End-to-End Story.mp4` (10,386,199 B, 397.92 s, H.264 1280×720 yuv420p, silent AAC, faststart). Stitch: `/tmp/stitch-master.sh` (ffmpeg-static + ffprobe-static installed under `/tmp/ffm` — no system ffmpeg, no drawtext → chapter cards `e2e/artifacts/master-video/cards/00..06.png` rendered with PIL; cards and parts normalized to timebase 1/90000 before concat, else duration balloons).
- Parts 01–11 under `e2e/artifacts/master-video/` (raw WebM keepsakes).
- DB IDs (runId `11721244`): stores `store-76835db91e` MART / `store-4b21b62b9e` FOOD / `store-756caf8507` PHARMA (ACTIVE, live); items Mart `ma-b7bacb0d25`, Food dish `story-ghee-roast-dosa-f68b75`, Pharma in `state.json`; SDUI epoch 6→7; orders `ORD-b8e13df8486a` (Mart COD ₹204), `ORD-90a91d316ce2` (Food COD ₹184), `ORD-9ef836b3e367` (Pharma UPI `pay-aefbc3d1fbb7` PAID ₹90) — all OUT_FOR_DELIVERY.
- Maps unblock: Playwright `page.route` test-map stub only (labeled grid, real click→pin→Geocoder JSON); zero app files touched, `.env.local` untouched.
- Rider plumbing (all real APIs): refresh seeded fixtures (`delivery_boys` face timestamps + `rider_slot_bookings` current-hour BOOKED gig, same rows as `e2e/seed/seed_e2e_rich.sh`), `POST /delivery/go-online`, heartbeat loop in `waitForDeliveryOrder`. Primary rider `e2e-rider-local` (Firebase test phone `+919876543210`); fallback `e2e-rider-stale` (`+919876543211`, not on Firebase allowlist → local HS256 token via `E2E_SUPABASE_JWT_SECRET`, same convention as `e2e/tests/delivery-foundation.spec.ts`). Pickup = `PUT /delivery/stop/{id}/status AT_PICKUP` then `POST /delivery/pickup/verify` with the seller-revealed Valkey OTP (arrive-before-scan is enforced, 409 otherwise). JIT dispatch holds until `dispatch_after_at = accepted_at + prep − RiderApproachBufferSeconds (8 min)`; click the `10m` prep chip before Accept.
- App fix shipped for the story: `client/web/platform/app/seller/orders/page.client.tsx` `TAB_STATUSES.SHIPPED` now includes `OUT_FOR_DELIVERY` (real bug: order vanished from the seller board right after rider pickup).
- Stage 4 honest fallback: Android Customer APK shows RN JS-bundle error screen (`loadJSBundleFromAssets`) → recorded live Customer Gateway SDUI payload in a browser card (`CUSTOMER_RECORDING: DEVICE BLOCKED` in `state.json`).

## Known open red items / blockers (honest, no fallbacks)
- Ch2-01 Maps key blocker (above).
- Uncommitted diff `client/web/platform/src/lib/auth/capabilities.generated.ts` adds `payouts.read` to `DISTRICT_ADMIN`; flagged, do NOT commit.
- `server/gateway/internal/sellers/enterprise_identity_test.go:348` `phoneKey = "9876500303"` — test phone collision risk; verify before Go sellers tests.
- `/seller/analytics` + several admin analytics routes = `503 analytics_unavailable` (BUG-E2E-23).
- Legacy stored MART SDUI hero has `aspect_ratio: "16:9"`; current gateway validator demands `7:2` → any republish of that layout 422s (`sdui_invalid_payload`) unless normalized (spec normalizes; underlying legacy doc still stale).
- Gateway pinned `dishRail` resolves only `catalog.products` ids → pinned dish rails render empty; use `fillMode:"auto"` + `taxonomyCategoryIds`.

## Demo Director (guided recording)
`e2e/helpers/demoDirector.ts` — recording-only overlay via `addInitScript` (zero app code changes):
visible cursor, spotlight, click ripple, human typing, smooth scroll, bottom caption pill, result hold.
Geometry audit runs in a separate overlay-free context. Copy the pattern from
`e2e/tests/story/ch1-01-city-setup-and-services.spec.ts`.

## Done clips
- 2026-12-27 **SINGLE MASTER VIDEO DONE** (details above; chapters/parts list in `e2e/videos/Video Guide.md`).
- 2026-12-26 Ch1-03, Ch1-02, Ch1-01 re-recorded (guided Demo Director) — details in `e2e/videos/Video Guide.md` table.

## Delivery rider audit (2026-12-27)
`docs/DELIVERY_RIDER_ENTERPRISE_AUDIT.md` — read-only audit; verdict 21 working / 6 partial / 3 broken / 4 missing / 2 excluded. P0s: missing `GOOGLE_ROUTES_API_KEY`, all 308 zones PAUSED (hex hidden), straight stop polyline shown as road route, DRIVE-only routing, no `/delivery/sos`. Next: B1 config/data turn.

## Exact NEXT_ACTION
Un-pause the 26-clip queue at Chapter 2 - Clip 01 (blocked on Maps key) or record Ch1-02/03 in the guided style — ask which.
