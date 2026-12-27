# Faazio Story Video Guide

## Master v2 — True Click-by-Click Re-record (current, 2026-12-27)

Strict UI-only re-record: zero API shortcuts on camera, one stage per turn, chunks in
`e2e/artifacts/master-v2/stage-<N>.*`, stitched only after Stage 7 into
`e2e/videos/00 - Complete Faazio End-to-End Story.mp4` (overwrite in place).

| Stage | Chunk | Status |
|---|---|---|
| 1 · 3× `/sell-with-us` applications (bad IFSC inline error → fix, map pin on Playwright stub, uploads) + Super Admin approves all 3 | `e2e/artifacts/master-v2/stage-1.webm` (33,181,656 B) | **DONE 2026-12-27** — runId `36753804`, sellers `sel-f29aef6d8a` MART / `sel-b1fe438230` FOOD / `sel-e4b32c9ead` PHARMA, all `ACTIVE` in DB, credentials in `e2e/artifacts/master-v2/state.json` |
| 2 · Each seller portal adds its own item on camera (login → agreements + complete setup → `+ Add` / `Add dish` → name, category/sub-category, photo + 1:1 crop, price/MRP, qty/unit, Submit for review) | `e2e/artifacts/master-v2/stage-2.webm` (20,070,457 B) | **DONE 2026-12-27** — MART `ma-9a3f0ed81d` Story Carrot 1 kg (₹45 / MRP ₹60), PHARMA `ph-e095277a66` Story Paracetamol 500mg Tablet (₹28 / MRP ₹35, HSN 3004), FOOD `story-mysore-masala-dosa-b04ebd` Story Mysore Masala Dosa (₹120, Veg, Dosa); all three `PENDING_REVIEW` in DB (admin approval next in Stage 3) |
| 3 · Super Admin approves the 3 pending items live, then SDUI Studio: scope picker (Tiruchirappalli → **All districts (global)**, captioned), `Main/Mart/Food/Pharma Home` tabs, `Product Rail`/`Dish Rail` widget → canvas → editor (rail title, Auto-Fill source, taxonomy leaves Vegetables / Pain Relief NSAIDs / Dosa), ₹ preview + image check, `Publish Live` with epoch hold | `e2e/artifacts/master-v2/stage-3.webm` (41,344,089 B) | **DONE 2026-12-27** — all 3 items `ACTIVE` in DB; rails published: Main Home "Lalgudi Fresh Picks" v1→2 (15 sections), Mart "Farm-Fresh Vegetables" v7→8, Food "Hot Dosa Counter" (Dish Rail) v8→9, Pharma "Pain Relief Essentials" v7→8; details in `state.json` `sdui` |
| 4 · Real Android Customer APK (DEFNW19112015428) via scrcpy: boot → Home feed scroll to published "Lalgudi Fresh Picks" → Mart pill → "Farm-Fresh Vegetables" → Food pill → "Hot Dosa Counter" → Pharma pill → Popular Medicines / Health Essentials (published Story items visible) → Home | `e2e/artifacts/master-v2/stage-4.mp4` (27,628,210 B, 4:59.46, H.264 496×1080) | **DONE 2026-12-27** — zero API shortcuts, real taps/swipes on device; pharma sub-app ignores published productRail (its own rails shown instead) — see SCRATCHPAD |
| 5 · Real Android Customer APK: Home "Daily Essentials" carrot Add → Cart → Checkout (Delivery → COD) → Order Confirmed; Food pill dosa Add → Cart → Checkout COD → Confirmed; Pharma pill paracetamol Add → Cart → Checkout (UPI ONLINLY zone: fulfillment on camera, order + local gateway payment hook captioned) | `e2e/artifacts/master-v2/stage-5.mp4` (7,482,428 B, 8:59.85, H.264 496×1080 via scrcpy) | **DONE 2026-12-27** — 100% real on-camera UI taps; orders `ORD-d11d74b304ae` (Mart COD ₹45), `ORD-e75db4a5166d` (Food COD ₹120), `ORD-c267f445505a` (Pharma UPI ₹28) |
| 6 | — | pending |
| 7 | — | pending |

Spec: `e2e/tests/story/master-v2.spec.ts` (`-g "Stage 1"`; state in `e2e/artifacts/master-v2/state.json`).

## Single Master Demo Video (v1 keepsake — 26-clip queue below is PAUSED)

**`00 - Complete Faazio End-to-End Story.mp4`** — one continuous end-to-end story of the full
Faazio loop, stitched from 11 real recording parts + 2-second chapter title cards
(H.264, 1280×720, yuv420p, silent AAC track, dark canvas; mobile-viewport parts centered, not stretched).

| Field | Value |
|---|---|
| File | `e2e/videos/00 - Complete Faazio End-to-End Story.mp4` |
| Size / Duration | 10,386,199 bytes (~10.4 MB) · 6 min 38 s (397.92 s) |
| Format | H.264 1280×720 yuv420p, 25 fps, AAC silent audio, `+faststart` |
| Spec | `e2e/tests/story/master-story.spec.ts` (Stages 1–7; run one stage with `-g "Stage N"`) |
| Parts | `e2e/artifacts/master-video/01..11 - *.webm` (raw WebM keepsakes) |
| Chapter cards | `e2e/artifacts/master-video/cards/00..06.png` (rendered with PIL; static ffmpeg has no drawtext) |
| State / DB IDs | `e2e/artifacts/master-video/state.json` |

Timeline (mm:ss): 0:00 title card · 0:02 **Stage 1** — 3 shops apply on `/sell-with-us`
(Mart/Food/Pharma, bad-IFSC → fixed, real pin on Playwright test-map stub, KYC upload, `source=web`)
+ Super Admin approves all 3 (parts 01–04) · 2:29 **Stage 2** — each seller portal adds a real item
(part 05) · 3:10 **Stage 3** — SDUI Studio creates & publishes rails, epoch 6→7 (part 06) ·
3:54 **Stage 4** — live Customer Gateway SDUI verification (part 07) · 4:08 **Stage 5** — customer
places 3 orders (part 08) · 4:22 **Stages 6–7** — each seller Accept → Pack → Valkey 4-digit OTP →
rider pickup verify → `OUT_FOR_DELIVERY` on the live seller board (parts 09–11) · 6:36 end card.

Real DB IDs created (runId `11721244`, all verified in Postgres):
- Stores: `store-76835db91e` (MART), `store-4b21b62b9e` (FOOD, Lalgudi Kitchen), `store-756caf8507` (PHARMA) — all `ACTIVE`, live
- Items: Mart `ma-b7bacb0d25`, Pharma `ph-…` (see `state.json`), Food dish `story-ghee-roast-dosa-f68b75` (`ACTIVE`)
- SDUI epoch 6 → 7 (per-vertical epochs 7/8/7 in `state.json`)
- Orders: `ORD-b8e13df8486a` (Mart, COD, ₹204), `ORD-90a91d316ce2` (Food, COD, ₹184),
  `ORD-9ef836b3e367` (Pharma, UPI `pay-aefbc3d1fbb7` `PAID`, ₹90) — all finished `OUT_FOR_DELIVERY`

Honest notes:
- **Stage 4 Android device blocked**: installed Customer APK on `DEFNW19112015428` shows an RN
  JS-bundle error screen, so the customer moment is shown from the **live Customer Gateway SDUI
  response** rendered in a browser card — no fake mobile UI.
- **Google Maps is stubbed only at the Playwright boundary** (`page.route` test-map grid with real
  click→pin→Geocoder flow). Zero app files edited; `.env.local` untouched; all gateway/Postgres/
  Valkey/KYC/upload calls are real.
- Pharma item is OTC but the Lalgudi zone policy is `ONLINE_ONLY`, so the order honestly follows
  the real Rx-policy path and pays UPI through the gateway payment hook.
- Rider personas are the seeded `e2e-rider-*` fixtures (gig slot + face fixtures refreshed per run,
  `go-online` + heartbeats through the real gateway; dispatch, accept, OTP verify are real APIs).

**The 26-clip chapter queue below is PAUSED — switched to this Single Master Demo Video.**
Existing recorded clips (Ch1-01/02/03) stay untouched; resume the queue by un-pausing the table.

---

# Chapter Queue (PAUSED)

Plain-English walkthrough clips of the shipping Faazio surfaces (Admin portal, Public Landing,
Seller website/phone app, Customer phone app). Every clip is recorded against the real local stack
(Postgres `127.0.0.1:25432`, Valkey `6379`, Gateway `127.0.0.1:28080`, Portal `3100`, Landing `3210`,
Android device `DEFNW19112015428`) with real data. Nothing is mocked or skipped.

File names are deterministic — re-recording overwrites the exact file in place.

**Locked rules:** `Updates` tab removed; `QR_SCAN_REQUIRED` removed; Seller↔Rider pickup is
Valkey OTP-only (no pickup QR UI); orders stop at `PACKED` + 4-digit OTP for Chapters 1–7; in-app
voice / `1800` calling disabled (`tel:` only); Delivery Rider app is deferred to Chapter 8.

**Verification rule per clip:** action/CRUD assertions, 0 `console.error`, 0 `pageerror`, 0 unexpected
`4xx`/`5xx`, 0 broken images (`naturalWidth > 0`), 0 `mock://` leaks, reload persistence, and
`e2e/helpers/geometryAudit.ts` on `360×800`, `390×844`, `768×1024`, `1280×800`, `1440×900`.
Failures are saved to `Broken Clips Only/` and logged in `docs/MASTER_AUDIT.md`, never masked.

Status legend: `[ ]` pending · `[~]` in progress · `[x]` recorded + verified · `[FAIL: BUG-ID]` real
app bug · `[NEEDS_PHONE_RUN]` requires real Android device action · `[DEFERRED]` parked.

| Chapter | Clip | Plain-English Summary | Depends On | Duration/Size | Status | Geometry | Bug ID |
|---|---|---|---|---|---|---|---|
| 1 | `1 - Setting Up the Business (Admin)/01 - City Setup and Turning Services On or Off.webm` | Super Admin creates a city/zone and toggles Food/Mart/Grocery/Medicine services (guided Demo Director recording: cursor, spotlight, captions, slow typing, result holds). | Stack preflight | 19.8 MB · 1.81 min (108.6s) | [x] | 360 ok · 390 ok · 768 ok · 1280 ok · 1440 ok | BUG-E2E-33 fixed; BUG-E2E-37..40 logged |
| 1 | `1 - Setting Up the Business (Admin)/02 - Fees, Taxes, Rain Charge and Festival Pricing.webm` | GST/tax config (DRAFT/PUBLISHED, Sec 9(5), TCS, Notif 17/2025-CT(R), TDS), contract tiers, rain/weather extra charge, festival pricing and live bill preview. | Ch1-01 | 9.0 MB · ~1.2 min flow | [x] | 360 ok · 390 ok · 768 ok · 1280 ok · 1440 ok | BUG-E2E-34, BUG-E2E-35 fixed |
| 1 | `1 - Setting Up the Business (Admin)/03 - Visiting the Public Website.webm` | Walk through all 16 public landing routes and confirm every page loads clean. | Ch1-01 | 19.6 MB · ~2.2 min flow | [x] | 360 ok · 390 ok · 768 ok · 1280 ok · 1440 ok | BUG-E2E-36 fixed |
| 2 | `2 - New Shops Joining Faazio/01 - Shop Applies From the Website.webm` | 2-step `/sell-with-us` application (no Firebase OTP, KYC upload, bad IFSC/pin errors, `source=web`). Guided Demo Director spec written (`ch2-01-shop-applies-from-website.spec.ts`). | Ch1 | — | [~] PAUSED (queue) + BLOCKED: `VITE_GOOGLE_MAPS_API_KEY` missing → no real pin, form cannot submit | — | Maps/Fonts hosts allowed; needs real `AIza…` key + landing restart |
| 2 | `2 - New Shops Joining Faazio/02 - Shop Applies From the Customer App.webm` | Seller registration from the Customer phone app (`SellerRegistrationScreen`, `source=app`). | Ch1, Ch2-01 | — | [ ] | — | — |
| 2 | `2 - New Shops Joining Faazio/03 - Admin Reviews and Approves New Shops.webm` | Admin reviews both applications, rejects one with reason, approves real Mart/Food/Medicine shops. | Ch2-01, Ch2-02 | — | [ ] | — | — |
| 3 | `3 - Shop Owner Sets Up Their Store (Website and Phone App)/01 - First Login, Empty Shop and Going Open.webm` | New empty shop prompts (incl. bank-account 404 clean state), bank details, hours, Money page language switch, Open/Closed toggle. | Ch2-03 | — | [ ] | — | — |
| 3 | `3 - Shop Owner Sets Up Their Store (Website and Phone App)/02 - Adding Food, Mart and Medicine Items.webm` | Add items with real photos, MRP vs selling price, medicine batch/expiry/Rx flag, editable auto-transliteration, Trash restore. | Ch3-01 | — | [ ] | — | — |
| 3 | `3 - Shop Owner Sets Up Their Store (Website and Phone App)/03 - Shop Discounts, Coupons and Paid Ads.webm` | Shop offers/coupons and paid ads + wallet balance. | Ch3-02 | — | [ ] | — | — |
| 3 | `3 - Shop Owner Sets Up Their Store (Website and Phone App)/04 - Shop Owner Phone App Tour and Features.mp4` | Seller Android phone app tour: photo upload, login persistence, offline retry. | Ch3-01 | — | [ ] | — | — |
| 4 | `4 - Designing the App Home Screen (Admin)/01 - Building a Draft Home Screen Layout.webm` | SDUI Studio private draft (no live leak), reorder/edit sections, 0-item rail check. | Ch3-02 | — | [ ] | — | — |
| 4 | `4 - Designing the App Home Screen (Admin)/02 - Checking Real Prices, Photos and Publishing Live.webm` | Real HTTP images (`naturalWidth > 0`), no decimal/double-division price bug, publish bumps `/sdui/epoch`. | Ch4-01 | — | [ ] | — | — |
| 5 | `5 - Customer Opens a Full Live App (Phone App)/01 - Fast App Open, Login and Picking Location.mp4` | Cold start (no white flash, <=1s skeleton), OTP login, guest→login bounce-back, address CRUD + city switch. | Ch1, Ch3, Ch4 | — | [ ] | — | — |
| 5 | `5 - Customer Opens a Full Live App (Phone App)/02 - Browsing Home, Food, Mart, Grocery and Medicine.mp4` | Browse live Home/Food/Mart/Grocery/Medicine, closed shop state, PDP, variants, zero-PII share link. | Ch5-01 | — | [ ] | — | — |
| 5 | `5 - Customer Opens a Full Live App (Phone App)/03 - Smart Search, Spelling Help and Saved Favourites.mp4` | Spelling-forgiving phonetic search + favourites (in-stock/OOS/removed). | Ch5-02 | — | [ ] | — | — |
| 5 | `5 - Customer Opens a Full Live App (Phone App)/04 - Account Page, Coins, Streaks, Invites and Help.mp4` | Account page: coins, streaks, invites, coupons, notifications, raise a help ticket. | Ch5-01 | — | [ ] | — | — |
| 6 | `6 - Ordering and Live Shop Alerts (Main Highlight)/01a - Customer Orders From Two Shops at Once.mp4` | Split checkout across 2 shops (+/− stepper without unit-label collapse, stock cap, coupon, exact bill math). | Ch5-02 | — | [ ] | — | — |
| 6 | `6 - Ordering and Live Shop Alerts (Main Highlight)/01b - Shop Phone Rings Loudly for 30 Seconds (Even Locked).mp4` | Seller 30–45s loud blocking alarm (`USAGE_ALARM`), locked/killed state check. | Ch6-01a | — | [ ] | — | — |
| 6 | `6 - Ordering and Live Shop Alerts (Main Highlight)/01c - Late Order Warning and Auto-Cancel Safety.webm` | Accept → Pack → 4-digit Valkey OTP; 5-min late-order warning + auto-cancel. | Ch6-01a | — | [ ] | — | — |
| 6 | `6 - Ordering and Live Shop Alerts (Main Highlight)/02a - Customer Uploads a Doctor Prescription.mp4` | Doctor prescription upload from Customer app (real image via gateway media). | Ch5-01 | — | [ ] | — | — |
| 6 | `6 - Ordering and Live Shop Alerts (Main Highlight)/02b - Shop Sends Medicine Price Quote and Customer Approves.webm` | Shop sends itemized medicine quote; customer approves+pays or rejects. | Ch6-02a | — | [ ] | — | — |
| 6 | `6 - Ordering and Live Shop Alerts (Main Highlight)/03 - Cancelling Orders and Private Phone Call Rules.webm` | Cancel/refund sync and private `tel:` button (active only, blank-phone clean UI). | Ch6-01a | — | [ ] | — | — |
| 7 | `7 - Checking Money, Help Tickets and Safety Locks (Admin)/01 - Live Orders, Real Sales Money and Unpaid Order Guard.webm` | Live orders, real sales GMV (unpaid/failed UPI excluded), rewards ledger (0 dup React keys). | Ch6 | — | [ ] | — | — |
| 7 | `7 - Checking Money, Help Tickets and Safety Locks (Admin)/02 - Replying to Customer Help Tickets.webm` | Admin replies to Ch5 ticket; customer sees the reply. | Ch5-04 | — | [ ] | — | — |
| 7 | `7 - Checking Money, Help Tickets and Safety Locks (Admin)/03 - Undo Home Layout and Turn Off Medicine in One City.webm` | Undo/rollback Home layout; disable Medicine in 1 city (Customer sees clean "not available here"). | Ch4, Ch5 | — | [ ] | — | — |
| 7 | `7 - Checking Money, Help Tickets and Safety Locks (Admin)/04 - Blocking Staff From Pages They Should Not Open.webm` | Unauthorized staff get `403` across District, District Sub-Admin (0-grant & partial), Jilla, Zonal, rival Shop. | Ch1 | — | [ ] | — | — |
| 8 | `8 - Delivery Rider App (Saved for Later)/` | Parking lot — no recording, no testing until user asks. | — | — | [DEFERRED] | — | — |

**Clip count:** 26 active clips across Chapters 1–7 + Chapter 8 deferred. Exact totals live in
`TODOS.md` (Active Story Queue).

**Geometry columns** are filled per clip after `geometryAudit.ts` runs:
`360×800 ok · 390×844 ok · 768×1024 ok · 1280×800 ok · 1440×900 ok`.

## Legacy history (cleaned 2026-12-26)

Old technical folders (`2026-12-23-e2e-suites`, `seller-web`, `customer-app`, `delivery-app`,
`admin-portals`, `public-landing`, `seller-webshell-android`, `cross-platform-journeys`,
`2026-12-24-customer-app-mart`) and `INDEX.md` were removed in the Phase 0 cleanup; those raw
recordings are superseded by the plain-English story tree above.
