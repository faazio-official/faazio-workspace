# Scratchpad — commit + delivery preview APK CI

## Verified
- Branch `main`, tracking `origin/main`; HEAD `acd92a53` (workflow only) — code is uncommitted/unpushed.
- Workflow: `.github/workflows/delivery-preview-apk.yml` — `workflow_dispatch`, builds `assembleDeliveryPreviewRelease`, uploads `faazio-delivery-preview-release-apk`.
- 23 modified + 16 untracked entries; untracked fixtures under `client/mobile/data/delivery/`, preview flavor source under `src/features/delivery-partner/preview/`, `android/app/src/deliveryPreview/AndroidManifest.xml`, `index.delivery.preview.js`, `src/lib/previewBridge.ts`, `src/features/home/sections/adSlideKey.ts`, `docs/user-interaction-workflow/delivery/preview-build.md`.
- `.gitignore` now ignores `android/app/src/deliveryPreview/google-services.json` (generated at build).
- `make verify-all` passed: migrations, go build/vet/test/importlint, web tsc, mobile ts:check + boundaries.
- Doc index gap fixed: added `delivery/preview-build.md` to `docs/user-interaction-workflow/README.md` Delivery index.

## Known review notes (not changed)
- Preview gateway does not override `getDeliveryPayout` or `initiateDeliveryCall` (explore) — Earnings detail / start-call can hit real gateway.
- Android native `DeliveryTrackingService` still declared in preview manifest.

## SDUI publish round-trip — verified trace
- `client/web/platform/app/admin/super/sdui/page.client.tsx:557-614`: publish does PUT then POST; busy state is React state only and late React updates can permit same-tick duplicate invocations. PUT response becomes optimistic local state before widget-plane POST succeeds.
- `client/web/platform/src/lib/api/http.ts:79-121`: remote throws ApiError on non-2xx; successful writes trigger portal revalidation; GET cache option supported.
- `client/web/platform/src/lib/api/sduiLayouts.ts:46-72,254-293`: admin pointer/version/district and home reads currently omit no-store; home GET/PUT scope query omits empty values; publish POST uses body district_id.
- `server/gateway/internal/sdui/handler.go:230-246,290-337`: GET/PUT admin home use `adminDistrict` (trim+uppercase, empty remains global); PUT echoes request, rather than re-reading persisted doc.
- `server/gateway/internal/reco/repo.go:37-60,132-207`: Mongo `sectionDoc` and both conversions omit `activeWindows`, `maxDistanceKm`, `allowSponsored`, `maxAds`, `seeAllCategoryId`; `contracts.SduiSection` includes them at contracts.go:454-478.
- `server/gateway/internal/sdui/service.go:119-145`: section PUT saves Mongo via LayoutWriter and purges `cache.SduiPrefix`, campaign prefix, and `sdui:screen:`; `ControlHandler.flush` at control_handler.go:463-470 purges the same classes after Postgres Publish commit.
- `server/gateway/internal/sdui/control_handler.go:365-416`: publish uppercases district; empty becomes SQL NULL in `control_repo.go:91-97,214-268`; `layoutCacheKey` at control_handler.go:113-119 maps empty to PAN_INDIA. Scope alias `global` is not normalized yet.
- `client/web/platform/src/lib/api/sync.ts:319-329,564-573`: portal write revalidation hydrates `/admin/sdui/home` without a district, replacing store layout; Studio itself fetches home on load.
- Existing tests: `server/gateway/internal/reco/handler_test.go:51-118` BSON round-trip; `server/gateway/internal/sdui/handler_test.go:1068-1268` handler PUT->GET round-trip currently uses in-memory fake and cannot expose Mongo mapping loss.
