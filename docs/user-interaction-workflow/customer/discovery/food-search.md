# Food search

**App / route:** customer · FoodStack `Search` (`features/food/screens/FoodSearchScreen.tsx`)
**Status:** Shipped
**Trigger:** Food search tab / bottom nav (`FoodHomeScreen.tsx`) or a Food search deep link. The
Food home header is a separate **inline** filter that narrows the dish rail and the restaurant grid on
the same screen (`dishMatchesQuery` + `RestaurantGrid`), not this screen; it matches dishes and
restaurants in English and Tamil.

## Steps

1. `FoodHomeScreen` navigates `FoodStack` → `Search` (`navigation/FoodStack.tsx:24`).
2. `FoodSearchScreen` composes the shared `SearchScreen` shell with the Food config
   (`createFoodSearchConfig`): dishes-only, toggle-less, with restaurant filter chips.
3. Typed results come from `config.fetch` → `searchProducts` (`GET /search`). The microphone lives in
   the shared `SearchHeader`, so the Home-hub / Mart / Pharma configs enable it too by supplying
   `fetchVoice`; tap the microphone
   inside the search field to start native speech recognition in the selected app locale (English
   `en-IN` or Tamil `ta-IN`; unsupported platform locales may fall back to the native recognizer's
   default). Final recognition sends up to three alternatives via `voiceSearch` (`GET /search/voice`);
   the gateway removes spoken fillers, normalizes known food terms, checks the Valkey result cache,
   then ranks ACTIVE Food catalog rows using the pg_trgm voice index and embedded Aksharantar aliases.
   Results are filtered by the Food veg/non-veg `useFoodFilterStore.dietFilter`.
4. Tapping a dish maps it with `dishToProduct` and navigates the root stack to
   `ProductDetail` (`{ product }`).
5. Back returns to `FoodHome`; the fixed bottom nav can move to Home/Cart/You.

## State

- `useFoodFilterStore` — `dietFilter` (veg / non-veg / all).
- `useSearchStore` — recent searches (shared shell).
- `useCartStore` — cart bar count / add-to-cart from a result.

## Data path

- `searchProducts` → `GET /search` → `catalog.products` / `directory.stores` (ACTIVE rows only).
  When the shopper's district has resolved, the app sends it (`?district=` / `X-District`) and the
  gateway filters to that district (0188); an unknown code is ignored, never an error.
- `voiceSearch` → `GET /search/voice` → `catalog.products` voice trigram index (`phonetic_aliases`,
  `name_ml`/`name_te`/`name_hi`, embedded `food_phonetics.json`); cached in Valkey for 1 h. No empty
  result is fabricated — a miss returns `[]` and logs the phrase to the Valkey miss hash.
- Offline: `SearchScreen` renders an explicitly labelled "Showing offline results" shell; it never
  presents fixture rows as live.

## Success / error / empty

- **Success:** live dish rows render with server prices.
- **Voice success:** recognized text fills the field and the live dish rows update.
- **Voice unavailable / error:** an inline banner ("Voice search is unavailable…"/"Didn’t catch
  that") and the keyboard search still works.
- **Error/offline:** labelled offline results or the shell's retry state.
- **Empty:** honest "no results" state for the query.

## Known gaps

- The root `Search` (`SearchRouteScreen`) does not yet branch `subApp: 'FOOD'`; Food uses this
  dedicated stack search instead. See [`../../KNOWN_GAPS.md`](../../KNOWN_GAPS.md).
- iOS speech recognition returns alternatives through partial results (the module's final event
  carries only the best transcription); the client merges both, but a platform with no multi-
  alternative support sends fewer than three candidates. This is not a partial workflow — the
  endpoint accepts 1–3.
- `directory.menus` rows are enriched with the same aliases on seller save, but the customer Food
  search surface reads `catalog.products`; a dedicated menu voice endpoint is not built yet.

## Linked docs

- [`store-drillin.md`](./store-drillin.md) (Food home / venue drill-in)
- `docs/architecture/mobile-app.md`
- `data/DATA_CONTROL.md`
