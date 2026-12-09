# Customer home — domain index

**Status:** Shipped (server SDUI; rails are server-only while online)
**Route:** `MainTabs` → `Home` (`src/features/home/HomeTabScreen.tsx` → `HomeView.tsx`)
**Trigger:** App launch for a signed-in user or a guest (the signed-out default), or tapping the Home tab.

## Flows

| Flow | Doc |
|---|---|
| SDUI home feed + section rails | [home-feed.md](./home-feed.md) |
| Sub-app switched off for the district | [sub-app-vertical-unavailable.md](./sub-app-vertical-unavailable.md) |
| Sponsored rail / hero ads | [sponsored-rail.md](./sponsored-rail.md) |

## What the screen composes

- Collapsing header: one solid **Faazio-blue** band (no white fade into the feed) carrying the
  location chip (white filled pin + address, pushes the **PinLocation** page — **Pin your delivery
  point** map with its own back header), the
  search entry (`Search` route), then the **Mart / Food / Pharma** tiles below the search. The
  header category rail that used to sit under the tiles is **not rendered on Home as of now** (no
  header slot, no `HEADER_RAIL_H` in the header height); the component and
  `GET /categories/rail` remain for a later reinstatement.
- Top hero: when a promo is published, the SDUI banner sits on the header's Faazio blue and fades to
  white at its bottom, so the header + hero read as one blue band above **Hot Brand Deals**. The
  blue top is tucked under the header, so while scrolling the banner emerges/slides exactly at the
  header bottom with no white or blue gap and scrolls under the header. With no promo the band is
  absent (no coloured strip, no empty box).
- Sub-app launcher tiles: Mart (`SubApp`), Food (`FoodApp`), Pharma (`SubApp`).
- Cold start: the last published promo is painted from the device before the network answers (per
  screen + district, dropped after 24 h), the hero row renders while the feed is still loading, and
  the gateway answers the poll from the Cloudflare edge (30 s) unless a publish/rollback purged it —
  so a new poster lands on the next focused poll, not on the next app start.
- Ordered SDUI sections from `GET /sdui/home` (`useHomeFeed`).
- Filter-feed chips and paginated pools.
- An explicit offline shell (`homeSections` registry + authored fixtures) only when the gateway is
  disabled. While online, a section with no server rows is omitted; loading/error states are honest.

## Location chip + nudge banner

- **Chip:** the header shows `useLocationStore.address` (fallback "Set your location") as a tappable
  row that pushes the dedicated **PinLocation** route (`src/features/home/PinLocationScreen.tsx`), a
  separate page rendering the **Pin your delivery point** map (`PinLocationBody`) with its own back
  header, so a user can drop a precise pin and change the delivery origin without logging out.
  Confirming writes `setActiveLocation(..., source: 'pinned')` and returns to Home; the coverage
  check re-runs on the new coordinate. It is no longer an overlay painted over the feed.
- **Guest:** the feed is public (`GET /sdui/home`) and location-independent, so a signed-out user
  sees the catalogue immediately. The header shows "Set your location"; the guest picker can be
  closed with **Browse without a location**. Guests are not district-coverage-gated.
- **Nudge banner:** shown while the origin is not GPS-backed and location is not deliberately manual
  — i.e. `status` is `denied`/`blocked`, or permission is missing without a manual origin. It reads
  "Location following is off", offers **Open Settings** (`Linking.openSettings()`) and **Enter
  address** (`Location`), and is dismissible for the session. It is a nudge, never a blocker: the
  feed still renders. A `manual` origin is a deliberate choice and never gets the banner. An
  "Approximate" grant is not a denial: the coarse fix still backs the feed, and upgrading happens
  through the precise-location sheet on the location screens, not through this banner.

## Notification permission

- On mount, Home schedules `askForNotificationPermission('sign-in')` after 600 ms. The store raises
  the native OS prompt when notifications are still undetermined (covers guests who skipped the
  language step); a granted user is skipped with a silent token sync, and a permanently blocked one
  only gets the **Notifications are off / Open settings** sheet, subject to the 3-day (14-day when
  blocked) cooldown.
- The custom sheet is never shown before the OS dialog. See
  [../profile/notifications.md](../profile/notifications.md#os-notification-permission-system-alerts).

## State

- `useLocationStore` — nearby origin.
- Shared cart writes from every non-ad Home item card (3-up grids and rails); tapping a left-mart,
  pharma or other non-food card still opens ProductDetail. A **FOOD** card skips the PDP: it opens
  that store's `RestaurantProfile` in the Food stack and scrolls the menu to the tapped dish
  (`focusDish`, matched by dish id then by name). Without a store id or a readable store row it
  falls back to ProductDetail rather than inventing a restaurant.
- Local section state for carousels and pagination.

## Data path

- Primary: `gateway.getHomeFeed()` → `GET /sdui/home` → Postgres `admins.sdui_layout_versions` +
  `catalog.products` / `directory.stores` joins, cached at the edge.
- Supporting reads: `fetchCategoryRail`, `getLiveAds`, `getSduiLayout`, `getProductsByIds`,
  `getActiveDiscounts`.
- `@data/home/*` is the offline/error shell and type source only. While the gateway answers, rails
  render server rows or an honest empty/error state — never fixture rows.

## Success / error / empty

- **Success:** server-ordered sections render with joined rows.
- **Loading:** an honest "Loading your feed…" state until `GET /sdui/home` answers.
- **Error/offline:** online error → retry state; gateway disabled → static registry + fixtures.
- **Header category rail:** not rendered on the Home hub as of now (removed from the UI; the
  component and `GET /categories/rail` remain). Where it is mounted, it collapses silently — no
  **Retry** chip — when the gateway refuses it (401 without a session) or when the super admin has
  turned every rail element off (empty list); Retry was reserved for real network/5xx failures.
- **Empty:** a section with no server rows is omitted (or shows its own honest empty note); the
  feed itself shows an honest empty state when the server returns no sections.

## Known gaps

- None for the online fixture substitution (removed). See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md)
  for unrelated home gaps.

## Linked docs

- `docs/architecture/data-layer-sdui.md`
- `docs/architecture/mobile-app.md`
- `docs/architecture/monolith-breakdown.md` (SDUI ownership)
