# Scoped cart pills

**App / route:** customer · Home (`MainTabs` → Home), `SubAppScreen` (Mart / Pharma),
`FoodStack` food home + search, restaurant profile/menu, `MedicalShopDetails`
**Status:** Shipped
**Trigger:** Any line exists in the one shared cart — the pill slides in above the bottom bar.

## What it is

One durable cart (`inventory.carts`) is shared by Mart, Food and Pharma, and every line is tagged
with the vertical (`app`) and the vendor (`storeId`) that sells it. A right-aligned capsule the
height of the bottom navbar (`FLOATING_NAV.BAR_H`, same capsule radius and shadow) sits just above
the bottom bar and shows how many units belong to the surface you are looking at. Tapping it opens `Cart` with that surface's scope, so checkout shows only those
lines. The sub-app header cart button, the Mart vendor page's basket button and the product-detail
cart button open the same scoped cart, not the all-lines one.

| Surface | Pill tone | Counts | Tap opens `Cart` with |
|---|---|---|---|
| Main-app Home | Teal (common — the only teal anchor outside Pharma) | Every unit in the cart | no scope — all lines |
| Mart sub-app home | Mart yellow | Mart lines | `app: 'MART'` |
| Mart vendor details | Mart yellow | That vendor's lines | `app: 'MART'`, `storeId` |
| Food home / food search | Food tone | Restaurant lines (any restaurant) | `app: 'FOOD'` |
| Restaurant profile / menu | Food tone | That restaurant's lines | `app: 'FOOD'`, `storeId: restaurant.id` (same scope) |
| Pharma sub-app home | Pharma teal | Pharma lines | `app: 'PHARMA'` |
| Medical shop details | Pharma teal | That medical's lines | `app: 'PHARMA'`, `storeId` |

The count is the exact unit total, capped at **99+**, followed by the **Order Now** label; the pill
hides again when its scope is empty, and animates in/out (`SectorCartPill`, Reduce Motion swaps it
instantly).

## Steps

1. Shopper taps **Add** on a card, a dish, or a PDP CTA. `useCartStore.addToCart(...)` records the
   surface's scope as the 9th argument: `{ app, storeId }`. The generic product cards pass the
   product's own `app`; the Mart vendor page passes `storeId` of the open vendor; the food
   restaurant screens pass `app: 'FOOD'` + `restaurantId`; Pharma passes `app: 'PHARMA'`.
2. On a signed-in write the store adopts the scope the gateway resolved from `catalog.products`
   (`adoptServerScope`), so a line's vertical/vendor cannot drift from the catalog.
3. A pill on the current surface sums its scope (`scopeCount`) and renders when it is non-zero.
   Every add tags the selling vendor now — Mart deals/essentials, pharma cards, food dish cards and
   the food PDP all pass `storeId` — and the restaurant pages count through
   `restaurantCartCount(cart, restaurantId)` (= `scopeCount` with `app: 'FOOD'`, `storeId`), not the
   legacy `restaurantId` tag. That matters because a signed-in cart hydrate rebuilds server lines
   with `category` + `storeId` only: counting by the raw tag read 0 for previously-added items while
   their card stepper still showed the quantity, so the pill stayed hidden until the next add.
4. Tapping the pill pushes `Cart` on the root stack with that scope. The vendor-page pill is
   reintroduced unchanged on the same page (it stays Mart yellow / Pharma teal).
5. `CartScreen` filters the shared cart through `inScope` / `scopeItems`, so the BAG, fulfilment,
   pricing and `POST /orders` all see only the scoped lines.
6. Quantity changes, selections and **Clear cart** write back through a scope-aware setter: only the
   scoped slice is replaced or removed, so lines from other vendors or other verticals survive.
   **Clear cart** on a scoped page calls `clearScope(scope)`, not `clearCart()`.

## State

- `useCartStore` (`src/state/cartStore.ts`) — `cart` lines carry `app` + `storeId` (and the legacy
  `restaurantId` for food); `addToCart` takes the optional scope; `clearScope(scope)` removes a
  slice; `replaceCart` is the underlying writer the scoped setter uses.
- `src/utils/cartScope.ts` — `CartScope`, `inScope`, `scopeItems`, `scopeCount`, `countLabel`.
- `src/components/shared/SectorCartPill.tsx` + `src/theme/cartPill.ts` — the pill and its tones
  (ramp `base` tinted 8% with the boundary and label in `onBase`).

## Data path

- Cart reads: `gateway.getCart()` → `GET /cart` → `inventory.carts`; the gateway fills `app` /
  `storeId` per line from `catalog.products` (`cartstock.attachScope`) and strips them before
  saving, so nothing new is persisted.
- Cart writes: `POST/PUT/DELETE /cart/items` → `inventory.carts`.
- Cart page: `POST /orders` receives the scoped item list; no new endpoint.

## Success / error / empty

- **Success:** the pill count matches the scope immediately (optimistic), and the cart page shows
  exactly those lines.
- **Error:** a failed write rolls back and sets `syncError`, as before; the pill reflects the
  rolled-back store state.
- **Empty:** scope empty → the pill is hidden; the cart page still renders its honest empty state.

## Known gaps

- None specific to the pill. Pharma ordering still runs through the prescription
  request → quote → pay pipeline, not a direct order request.
- See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).

## Linked docs

- [`../../architecture/mobile-app.md`](../../architecture/mobile-app.md) (cart section)
- `docs/FAAZIO_USER_FLOW_GUIDE.md` §2.8
