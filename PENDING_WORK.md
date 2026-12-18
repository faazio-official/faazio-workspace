# Pending Work — Repo Backlog

Cross-cutting, repo-level backlog (server · DB · web · data). Client-app-only work lives in
`client/mobile/PENDING_WORK.md`; this file tracks the pieces that span surfaces or need ops.

Status legend: 🟢 shipped · 🔵 in progress · 🟡 open (needs a decision) · 🔴 blocked (needs ops/secrets).

Authority docs: `docs/architecture/mvp-backend.md` (production), `monolith-breakdown.md` (scaling ownership),
`docs/RUNBOOKS/DATA_FIXTURES.md` (seed), `docs/RUNBOOKS/RELEASE.md` (deploy).

---

## STORAGE — Cloudflare R2 media registry (bytes in R2, identity in SQL)

Plan: bytes in **Cloudflare R2**, identity in the **`media.assets`** SQL registry (migration `0025`),
gateway is the **sole minter/signer**. Buckets `faazio-public` / `faazio-private` behind
`https://img.faazio.com`. Authority: `docs/architecture/db-schema.md §12.16`,
`caching-cloudflare-valkey.md §5/§8`, `monolith-breakdown.md §1`.

| Phase | Scope | Status |
|-------|-------|--------|
| 1 | `0025_media_assets.sql` — `media.assets` + owner link columns + purge trigger + RLS | 🟢 `a911507` |
| 2 | `internal/platform/r2` SigV4 presigner + `internal/media` context + endpoints + wiring | 🟢 `a911507` |
| 3 | Pharma Rx storage repointed R2-first (Supabase fallback) | 🟢 `a911507` |
| 4 | Product/store/menu image **link** + read join (`MediaReader`, `PUT /seller/stores/{id}/cover`) | 🟢 `410bee7` |
| 5 | Portal upload/resolve cutover to gateway media (`r2:<key>`, `saveProductImage`) | 🟢 `410bee7` |
| 6 | Mobile `GatewayClient` media methods | ⬜ **skipped** — dead code for current flows (gateway returns CDN URLs; Rx stays on the signed-URL endpoint) |
| 7 | R2 **backfill** of unsplash seed + `generate.mjs` emits `media.assets`/`image_key` | 🔵 code built (`seed/lib/*`, `seed/backfill_r2.mjs`, `generate.mjs`); 🔴 run needs R2 credentials |
| 8 | GC sweeper (orphaned DRAFT) + Cloudflare CDN purge worker + delete purge signal (`0026`) | 🟢 shipped |

### Phase 0 — Cloudflare ops (manual, 🔴 blocked — needs account access)
Prereqs for any live upload/backfill to succeed (see `docs/RUNBOOKS/DATA_FIXTURES.md`):
- [ ] Create R2 buckets `faazio-public` (public) and `faazio-private` (private).
- [x] Attach active custom domain `img.faazio.com` to `faazio-public`.
- [ ] Add/verify a Cache Rule `max-age=31536000, immutable` (keys are content-addressed).
- [ ] R2 CORS: allow `PUT` from the gateway + portal origins, `Content-Type` header.
- [ ] Provision an R2 API token (S3 creds) → set `R2_ACCOUNT_ID`/`R2_ACCESS_KEY_ID`/
      `R2_SECRET_ACCESS_KEY`/`R2_PUBLIC_BUCKET`/`R2_PRIVATE_BUCKET`/`R2_CDN_BASE` on the gateway and
      `NEXT_PUBLIC_MEDIA_CDN_BASE` on the portal.

### Phase 7 — run the backfill (🔴 blocked — needs Phase 0 creds)
```bash
R2_ACCOUNT_ID=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… \
  node server/supabase/seed/backfill_r2.mjs          # writes media_manifest.json + backfill_media.sql
# apply backfill_media.sql to the DB, then regenerate the committed seed:
node server/supabase/seed/generate.mjs               # 0001_seed.sql now emits media.assets + image_key
```
`media_manifest.json` is committed; `backfill_media.sql` is a generated ops artifact (git-ignored).

### Phase 8 — GC + purge (🟢 shipped, `0026`)
- **GC sweeper** (`internal/media/sweeper.go`) — deletes orphaned `DRAFT` assets past a 24 h TTL (R2
  object + row), every 6 h; admin `POST /media/gc` runs one pass. Unit-tested with fakes.
- **CDN purge worker** (`internal/media/purger.go`) — `LISTEN media_updated` and purges the affected
  CDN URL via `internal/platform/cloudflare` (`CF_ZONE_ID`/`CF_API_TOKEN`, ≤30 files/req, best-effort).
- **Migration `0026_media_gc.sql`** — a DELETE trigger carries the old `r2_key` so a removed/reclaimed
  asset is purged. `r2.DeleteObject` (presigned DELETE) is the one server-initiated object delete.

---

## OTHER — repo-level open items

- **Auth.** App auth is real **Firebase phone OTP** (`services/firebaseAuth.ts`, W60); the gateway
  verifies the RS256 Firebase ID token. The Supabase phone-OTP/GoTrue cutover is not scheduled
  (product decision: keep Firebase, not migrate to Supabase). The two app writes behind
  `auth.Require` — `POST /ads/events` (paid-ad KPIs) and `PUT /vendors/{id}/rating`
  (server-durable rating) — are reachable for a signed-in shopper; the client stays honest/
  observable (confirmed-only ad boolean, rating `synced`/`offline`/`signed-out`/`not-verified`) and
  local dev can still use `AUTH_DISABLED=true` + `DEV_USER`.
- **Mobile media plumbing.** Intentionally none — the gateway resolves `image_key → CDN URL` on every
  catalog/directory/SDUI read, so no `GatewayClient` media methods are needed. Revisit only if the app
  gains an upload surface (e.g. seller-on-mobile, Rx capture).
- **Razorpay native checkout.** Mock adapter seam (`client/mobile/src/services/payments/checkout.ts`);
  needs the SDK adapter + a real publishable key. No screen change. (See mobile backlog W22.)
  **Server-side coin redemption is validated** (`contracts.RewardsReader` → `400 insufficient_coins`
  when the requested coins exceed the ledger balance) on both `POST /orders` and
  `POST /orders/{id}/payments`; **payment capture/signature verification remains the open item** —
  the gateway still records the client-asserted method, so no real charge is proven until the SDK +
  webhook verification land.
- **Editorial `@data` rails.** Hero banners / brand campaigns / Pharma rails are now server-owned
  through the SDUI doc (W42 heroes; W50 campaigns on `hotBrandDeals.campaigns[]` → anon
  `GET /home/campaigns(/{id})`, and Pharma `pharmaHero`/`pharmaPopular`/`pharmaEssentials` →
  `GET /sdui/pharma`); the `@data`/feature fixtures remain offline fallbacks. (See mobile
  backlog W50.)
- **Checkout festival-discount settlement — fixed.** `internal/checkout` now re-prices through
  `contracts.DiscountReader` (`internal/promo.Repo.ActiveDiscounts`), so the charged amount matches
  the festival price the app overlays (`promo.active-discounts`). Coupons settle through
  `contracts.CouponValidator` as before.
- **Seed ↔ SDUI drift — retired with the Mongo plane.** `generate.mjs` no longer emits a Mongo SDUI
  document: the live layout is the `(vertical, screen, district)` row in `admins.sdui_layout_versions`,
  written only by a Studio publish, so there is no seed copy that can drift.

---

## ADS — split into two pipelines, two owners (banners → SDUI · rails → seller)

**Decision (2026-11-29):** every **banner-style** slot is authored by the super admin through SDUI;
every **product-rail** slot is the only ad a seller can buy from the portal. A surface is never both.

**Done in `0153` (authoring consolidated in `0231`):** the split is enforced, not just documented.
Banners have exactly one pipeline
(the SDUI control plane, `HERO_PROMO_BANNER` widget, `GET /sdui/layout`) and one author
(in the Super Admin **App layout** page `/admin/super/sdui` → **Hero banner**). `GET /ads/hero`,
every `/ads/campaigns*` route, the `faazio:v1:ads:hero:*`
cache namespace and the whole seller hero wizard are deleted; `ads.campaigns` rows are retained as
`REJECTED` audit rows with its columns marked dead (`db-schema.md` §12.14a). Migration `0231` removed
the old `heroCarousel` section plane and migrated stored posters to the canonical hero widgets.

| Placement | Form | Owner | Renderer |
|---|---|---|---|
| `HOME_HERO` surface | banner (16:9) | super admin SDUI (`hero_home`) | `components/sdui/SduiHeroBand` |
| `MART_HERO` surface | banner | super admin SDUI (`hero_mart`) | `SduiHeroBand` |
| `FOOD_HERO` surface | banner | super admin SDUI (`hero_food`) | `SduiHeroBand` |
| `PHARMA_HERO` surface | banner | super admin SDUI (`hero_pharma`) | `SduiHeroBand` |
| `CATEGORY_TOP` | banner | 🟢 **REMOVED** `0152` | deleted |
| `STORE_TOP` | banner | 🟢 **REMOVED** `0152` | deleted |
| `HOME_TOP` | product rail | **seller** | `SponsoredRail` |
| `SPONSORED_SHOWCASE` | product rail | **seller** | `SponsoredRail` |
| `SECTOR_RAIL` | product rail | **seller** | `SponsoredRail` |

### Findings that drove the split (all resolved)

1. **Two SDUI systems coexisted.** Closed: the control plane (`admins.sdui_layout_versions`, schema
   1.2, `GET /sdui/layout`) is the only SDUI source for all four screens — sections, heroes and header
   ship in one document published from the Studio. The Mongo `sdui_layouts` plane is deleted; see
   `docs/architecture/db-schema.md` §8.1 for the retired design.
2. **Rails cannot be bought.** `ads.placements` still seeds only hero rows (`0073`), so
   `eligiblePlacementsFor` filters `HOME_TOP`/`SPONSORED_SHOWCASE`/`SECTOR_RAIL` out and
   `requestAdSlot()` has no caller. The seller Ads page is now a read-only rail board. **Open.**
3. ~~The super-admin console creates no creatives.~~ Closed: the App layout **Hero banner** editor
   authors the poster and `/admin/super/ads` is the rail approval board.
4. ~~`CampaignHero` is shared.~~ Closed: `0153` deleted it with the ad-server pipeline, after all four
   surfaces moved to `SduiHeroBand`.

### Work plan

| # | Slice | Status |
|---|---|---|
| 0 | Record this split + mark the partial surfaces | 🟢 this entry |
| 1 | **Simplified super-admin hero authoring** — one dialog on the App layout page: pick surface → upload any poster (auto-cropped to 7:2) → optional route/schedule → publish; writes the SDUI hero widget. Image-only, no CTA/coupon, no JSON, no slot map, no version/epoch controls | 🟢 `/admin/super/sdui` **Hero banner** (`src/lib/sdui/hero.ts` + unit tests) |
| 2 | Show the **live SDUI banner** (current widget + schedule) on that same page so the admin sees what ships | 🟢 "Live now" card reads the `isLive` version |
| 2a | Retire the seller **Shop-page ads** playlist (`StorefrontPlaylist` + `saveShopAd`/`updateShopAd`/`deleteShopAd`/`reorderShopAds`) | 🟢 deleted; `shop-page-ads.md` marked Removed |
| 2b | **Delete `CATEGORY_TOP` + `STORE_TOP`** end-to-end: customer app (5 hosts), seller wizard, gateway allow-list, `POST /ads/campaigns/reorder` + its repo methods, `ads.placements` rows deactivated. DB columns kept as dead columns | 🟢 `0152`; `db-schema.md` §12.14a |
| 3 | Render the SDUI banner on Home / Mart / Pharma (Food already did), replacing the `CampaignHero` fill | 🟢 `0153` — `SduiHeroBand` on all four screens; `CampaignHero` deleted |
| 3a | Unify the two SDUI authors (control plane vs Mongo `sdui_layouts`) into one storage | ✅ single store — `admins.sdui_layout_versions` carries sections + hero + theme; Mongo plane and `PUT /admin/sdui/home` deleted (§8.1) |
| 4 | Seed `ads.placements` rows for the three rail placements + build the seller rail-create UI (`requestAdSlot`) | ⬜ |
| 5 | Retire the seller `CampaignWizard` hero path | 🟢 `0153` — wizard, `heroCampaigns` slice and all `/ads/campaigns*` routes deleted |
| 6 | Update `caching-cloudflare-valkey.md` §5b ✅, `mobile-app.md` ✅, `web-portal.md` ✅, `db-schema.md` ✅, `mvp-backend.md` ✅, `monolith-breakdown.md` ✅, the workflow pages ✅ and `FAAZIO_USER_FLOW_GUIDE.md` (v1.29) ✅ | 🟢 done |
| 6 | Update `caching-cloudflare-valkey.md` §5b ✅, `mobile-app.md` ✅, `web-portal.md` ✅, `db-schema.md` ✅, `mvp-backend.md` ✅, `monolith-breakdown.md` ✅, the workflow pages ✅ and `FAAZIO_USER_FLOW_GUIDE.md` (v1.29) ✅ | 🟢 done |

---

## ADMIN HIERARCHY — forensic audit (input to the console unification)

Read-only inspection of the admin hierarchy / sub-admin / role-scope system across
`client/web/platform`, `server/gateway` and `server/supabase/migrations`:
[docs/architecture/admin-hierarchy-forensics.md](docs/architecture/admin-hierarchy-forensics.md).
Headline findings, all 🟡 open (need a design decision first):

- Four overlapping surfaces manage people (`/hierarchy`, `/district-admins`, `/credentials`,
  `/districts`) across three gateway APIs — no single source of truth page.
- `JILLA_ADMIN` / `ZONAL_ADMIN` (+ sub variants) exist in auth constants, capability baselines and
  DB constraints (0222) but have **no create path** in any UI or endpoint.
- The district-sub-admin flow dead-ends: `delegation_flags.canManageSubAdmins` is owner-settable
  only via `PATCH /admin/hierarchy/admins/{id}` — no UI control exists.
- Two password policies (8 vs 12 chars), no State/Jilla/Zone scope pickers, no vertical scope for
  delegated roles, and `/admin/hierarchy/*` writes are missing from the cache-invalidation table.
---

## REVENUE — forensic audit (input to the Net Platform Revenue build)

Read-only inspection of **Total Sales (GMV) and the Platform Revenue Breakdown** (commission /
platform fee, ads fee, delivery charge cut-out) across `client/web/platform`, `server/gateway` and
`server/supabase/migrations`, every money surface, endpoint, SQL query and DB column mapped with
file:line citations:
[docs/architecture/revenue-forensics.md](docs/architecture/revenue-forensics.md).
Headline findings — the ones **fixed** by the revenue breakdown build are struck out and marked
✅; the rest stay 🟡 open:

- ✅ `Financials` (`GET /admin/analytics/financials`) took no window and returned no
  previous-period comparison. It now takes `?days=` (1–90, IST day floor; omitted = the all-time
  slice `/admin/super` Home still reads) and returns `windowDays` + a `previous` snapshot of the
  equal-length window before it (`analytics/finance.go`, `handler.go` `parseWindowDays`).
- 🟡 Multi-seller orders are still counted in full **per seller** in `/analytics/ranks`
  (`repo.go`) — seller-rank Σ ≠ global Σ.
- ✅ GMV counted **unpaid online orders**: every GMV/revenue read now uses `PaidOrderFilter`
  (`status not in (…, 'Cancelled','REJECTED','RETURNED')` and `payment_mode = 'COD_CASH' or
  payment_status = 'PAID'`).
- ✅ Ads revenue had **no platform-level/date-windowed endpoint**: `Financials.adsRevenuePaisa` sums
  `ads.sales_deductions.amount_paisa` for the same window (`0208` is the only realized-revenue
  ledger; the retired `ads.wallets`/`wallet_ledger` are never read). The `/admin/super/ads`
  "Sales deducted" KPI is still a client-side Σ over `/ads/orders`.
- ✅ The delivery cut-out (`orders.delivery_fee_paisa + delivery_surge_paisa −
  delivery.delivery_payouts.total_paisa`) is now computed as `deliveryCutPaisa`, with
  `customerDeliveryFeePaisa` and `riderPayoutPaisa` returned apart (negative when the platform
  subsidises a trip). 🟡 `delivery.rider_incentives`/`rider_penalties` (`0239:91`, `0242:11`) still
  sit outside `delivery_payouts`, so the margin still overstates.
- 🟡 Refunds cannot be netted per order (no refund-amount column; `checkout.returns` `0015:273-284`
  has no money) — a refunded DELIVERED order still counts as sales.
- 🟡 The commission snapshot exists per order **and** per seller split
  (`orders.platform_fee_paisa/platform_gst_paisa` `0051:90-91`, `order_splits.*` `0221:24-28`), but
  the payout board and seller ledger still re-derive from the **live**
  `directory.stores.platform_fee_pct` (`payouts/repo.go:108-137`, `insights.go:160`) — a later fee
  change rewrites history there. Flagged, not changed, in `payouts/repo.go`.
- ✅ **Net Platform Revenue** is assembled (`commissionPaisa + adsRevenuePaisa + deliveryCutPaisa`
  in `Financials.netPlatformRevenuePaisa`, rendered on `/admin/super/analytics` with its take rate);
  `productGstPaisa` (pass-through), `platformGstPaisa` (own GST liability), TCS/TDS and `tipPaisa`
  are returned apart so a caller never counts them as revenue.

---

## DELIVERY APP — forensic audit (A1–E22, input to the rider backlog)

Read-only inspection of the delivery-partner surfaces (face/anti-fraud, shift slots, order
lifecycle, calls, payments/pocket, feedback, Super Admin consoles) across `client/mobile`,
`client/web/platform`, `server/gateway` and `server/supabase/migrations`, every requirement marked
LIVE / PARTIAL / MISSING / SLOP with file:line citations:
[docs/architecture/delivery-forensics.md](docs/architecture/delivery-forensics.md).
Headline findings (full citations in the audit):

- Face gate is LIVE (on-device MobileFaceNet, 0203 columns, `/delivery/face/*`) and re-runs on
  offer accept, but there is **no penalty path** (no incentive cut, no 1-day block) — 🟡 MISSING.
- Online/Offline is a manual toggle only; slots never flip availability, no slot-based auto
  on/off, no ₹100 override cut — 🟡 MISSING.
- Slot booking is LIVE (`/delivery/slots`, 06–23 IST, 3-day grid) but has **no 12 hr/day cap and
  no 2–6 PM lunch break**; the More screen's "Gigs / Shifts" + "Offers & Incentives" cards render
  from the preview-only `previewBridge()` and are dead in production — 🟡 SLOP.
- Health score / blackmarks / reject-limit blocking are entirely MISSING; dispatch filters only
  `ACTIVE + is_available + current_load < max_capacity`.
- Vehicle caps are `BICYCLE 1 · TWO_WHEELER 2 · FOUR_WHEELER 5` (`models.go:24-29`) — the 2/3/4
  target is not met.
- Late-night: no bookable late-night slot, no extra customer fee, no 75/25 split; only the flat
  ₹20 rider night surge (23:00–03:00 IST).
- Calling is LIVE and masked (100ms VOIP + Exotel PSTN, `delivery.calls`) but only while the job
  is ACCEPTED; the cockpit trip screen still dials raw `tel:` on `stop.phone` (`OrderDetailsScreen.tsx:170-176`) — 🟡 inconsistent.
- COD: the platform single UPI QR (`/app-config/delivery-upi-qr`) is what riders show; no rider
  QR photo upload exists; `codCollectedPaisa` merges CASH + COD_UPI into one in-hand figure.
- No Zone-Head deposit flow, no wallet anomaly audit, no rider referral (the More "Refer & Earn"
  modal is a bare Share sheet), no incentive slabs (6/7→₹80, 12→₹130) — all 🟡 MISSING.
- Rider→customer feedback and any rider ratings *list* screen are MISSING (average number only).
- `/admin/super/orders` has no Daily/Weekly/Monthly filter and the detail page lacks rider photo
  / onboard date; Super Admin has **no finance/tax/settlements/invoices pages** (only
  `gst-rates`). The taxmath ₹1,000 food-order math yields seller net ₹789 (₹790 pre-TDS), not
  the ₹764 target — reconcile before any console build.
- AI-slop register: MoreScreen (preview-mock sections, 3 stacked modals, duplicate tiles),
  FeedScreen (Performance block repeats the KPI grid; client-constant bonus slabs), dead legacy
  `RouteScreen`/`AcceptRejectScreen` flow (803+342 lines), two competing design systems
  (COCKPIT tokens vs DP primitives), ~2 400 lines of preview mock tooling in `src/`.