# Faazio — Complete User Interaction Workflow (Visual Guide)

> A plain-English, diagram-first reference for every major screen, button and path a user can take in the **Faazio customer mobile app** and the **Faazio Partner Web Portal** (seller, district admin, super admin).
> Built for sharing with clients, designers, QA and new team members.

---

## Document control

| Field | Value |
|---|---|
| Document | Faazio User Interaction Workflow — Visual Guide |
| Version | 1.200 |
| Date | 16 December 2026 |
| Audience | Client stakeholders, product, design, QA, engineering, support |
| Scope | Customer mobile app (`client/mobile`), Partner Web Portal (`client/web/platform`) + seller landing-page application (`client/web/landingpage`) |
| Verified against | Source code — navigation graphs, screen components, sidebar nav and landing-page forms — not only older docs |
| Primary sources | `client/mobile/src/navigation/AppNavigator.tsx`, `MainTabs.tsx`, `types.ts`, feature screens; `client/web/platform/src/components/layout/nav.ts` + App Router pages; `client/web/landingpage/src/routes/sell-with-us.tsx` + seller form components |
| Out of scope | Delivery-partner app, unrelated landing-page sections, backend internals (shown only where they explain a user-visible step) |

### How to read the diagrams

| Symbol / style | Meaning |
|---|---|
| Rounded box `( ... )` | A start or end point (entry / exit of a flow) |
| Rectangle `[ ... ]` | A screen or page |
| Diamond `{ ... }` | A decision or check |
| Solid arrow `-->` | The normal forward path |
| Arrow label `-->|"Tap X"|` | The **exact button or control** the user must click/tap |
| Dotted arrow `-.->` | A skip, secondary or error/recovery path |
| "Tap" | A touch on the mobile app |
| "Click" | A mouse action on the web portal |

> Every diagram is followed by a **screen + button table** so a reader can either follow the picture or read the exact controls.

---

## Contents

1. System map — who uses what
2. Customer mobile app — complete flows
   - 2.1 App launch & routing
   - 2.2 Onboarding
   - 2.3 Sign in (phone + OTP)
   - 2.4 Language & location
   - 2.5 Home hub anatomy
   - 2.6 The three sub-apps (Mart / Food / Pharma)
   - 2.7 Discovery — categories, stores, products, search
   - 2.8 Cart & checkout
   - 2.9 Orders, tracking, rating & feedback
   - 2.10 Favourites
   - 2.11 FaazioCoins & rewards
   - 2.12 Notifications
   - 2.13 Profile & settings
   - 2.14 Pharmacy prescription flow
   - 2.15 Blood donor flow
   - 2.16 Sell with us (mobile seller registration)
   - 2.17 Calling the delivery partner
   - 2.18 Customer end-to-end journey
   - 2.19 Landing page seller application
3. Partner Web Portal — complete flows
   - 3.1 Role sign-in & routing
   - 3.2 Seller console navigation
   - 3.3 Seller order lifecycle
   - 3.4 Seller catalog workflows
   - 3.5 District admin console
   - 3.6 Super admin console
   - 3.7 Invite acceptance
   - 3.8 Portal end-to-end journey
4. Cross-surface order lifecycle
5. Quick-reference button inventory
6. Empty / error / offline states
7. Appendix — source file map
8. Landing page — seller application

---

# 1. System map — who uses what

Faazio is one platform with four visible user surfaces. The customer shops in a mobile app; sellers and administrators manage everything from the browser-based Partner Portal; delivery partners use a separate mobile app.

```mermaid
flowchart LR
  CUST["Customer<br/>Mobile App"]
  SELLER["Seller<br/>Web Portal"]
  DIST["District Admin<br/>Web Portal"]
  SUPER["Super Admin<br/>Web Portal"]
  RIDER["Delivery Partner<br/>Mobile App"]
  GATE["Faazio Gateway<br/>(one API)"]
  DB["Supabase Postgres<br/>+ MongoDB + Valkey"]

  CUST -->|"Browse, order, pay, track"| GATE
  SELLER -->|"Catalog, orders, payouts"| GATE
  DIST -->|"District operations"| GATE
  SUPER -->|"Platform governance"| GATE
  RIDER -->|"Pickup, deliver, earnings"| GATE
  GATE --> DB
```

| Surface | Who | Platform | Main job |
|---|---|---|---|
| Customer app | Shoppers | Android + iOS | Discover, order and pay across Mart, Food and Pharma |
| Seller portal | Shop owners/managers | Browser (`/seller/*`) | Manage catalog, orders, inventory, promotions, payments |
| District admin portal | District operators | Browser (`/admin/district/*`) | Run one district: sellers, delivery, orders, coupons |
| Super admin portal | Platform owners | Browser (`/admin/super/*`) | Govern everything: districts, credentials, global catalog |
| Delivery partner app | Riders | Android | Accept jobs, pick up, deliver, track earnings |

---

# 2. Customer mobile app — complete flows

## 2.1 App launch & routing

On a cold start the app decides the first screen from the facts **is the user signed in?**, **has the onboarding been seen?** and **where did the mandatory sign-in funnel stop last time?** Dropping out of the funnel is allowed at the two sign-in steps only; the app is fully usable without an account once a location is set.

```mermaid
flowchart TD
  START(["App opened"]) --> AUTH{"Signed in?"}
  AUTH -->|"No"| SEEN{"Seen onboarding?"}
  SEEN -->|"No"| ONB["Onboarding"]
  SEEN -->|"Yes"| STAGE{"Funnel stage<br/>(persisted)"}
  STAGE -->|"auth"| LOGIN
  STAGE -->|"location"| LOCATION
  STAGE -->|"home"| TABS["Main Tabs — Home<br/>guest browsing"]
  AUTH -->|"Yes"| LOCCHK{"Saved location?"}
  LOCCHK -->|"No / unknown"| LOCATION["Location picker"]
  LOCCHK -->|"Yes"| TABS2["Main Tabs — Home"]
  ONB -->|"Skip"| LOGIN["Login — phone step"]
  ONB -->|"Get Started"| LOGIN
  LOGIN -->|"Skip (phone / OTP step)"| LOCATION
  LOGIN -->|"OTP verified (first run)"| LANG["Language selection"]
  LANG -->|"Continue"| LOCATION
  LOCATION -.->|"No skip — location required"| LOCATION
  LOCATION -->|"Location confirmed"| TABS2
  LOGIN -->|"OTP verified (guest gate)"| RESUME["Back to the origin screen<br/>pending action resumed"]
  TABS -.->|"Session revoked / signed out"| TABS
```

**Notes verified in code**

- While the saved location is still loading, the branded Faazio splash stays up (with a 3-second safety timeout) — the app never shows a plain white logo/spinner screen before the first route.
- On that splash, a **signed-in returning user** sees **"Welcome, <first name>"** with **"Let's order something"** in the upper part of the screen, well above the wordmark, fading in as the "Fa → Faazio" reveal runs. The name comes from the saved Keychain session, so it needs no network; a **first launch or a signed-out device shows no greeting lines at all** (the wordmark and the bottom credit are unchanged). The credit line is slightly larger than before.
- Under that splash the app also starts the Home reads (feed, header category chips, banner layout and poster) together with the location and coverage checks, so Home paints real rows on its first frame. A read with nothing yet shows a skeleton, never a "Loading…" line or spinner.
- If a signed-in session is revoked or dies, the app clears local per-user caches and resets to **Main Tabs** as a guest — never a forced login wall.
- If a signed-in chosen address is outside a serviced district, an app-level coverage gate replaces the normal screens. Checkout is still validated server-side.
- The sign-in funnel persists its stage (`useAuthFunnelStore`, key `faazio:funnel:stage`): closing the app at the phone/OTP step reopens the phone-auth screen, and closing it on the location step reopens the picker. A typed-but-unsubmitted name leaves no session, so the next launch starts at the phone step; a guest who confirmed a location lands on **Main Tabs**.
- Location has no escape in either funnel: there is no "Browse without a location" / guest close button.

---

## 2.2 Onboarding

A five-slide welcome carousel shown only on first install (or after onboarding is reset).

```mermaid
flowchart TD
  S1["Slide 1<br/>Welcome to Faazio<br/>Your Daily SuperApp"]
  S2["Slide 2<br/>Smart Shopping<br/>Essentials Made Easy"]
  S3["Slide 3<br/>Satisfy Your Hunger<br/>Hot Food Ordering"]
  S4["Slide 4<br/>Instant E-Services<br/>And Hassle-Free Booking"]
  S5["Slide 5<br/>Be Someone's Second Chance<br/>Give The Gift Of Life"]
  LOGIN["Login"]

  S1 -->|"Next"| S2
  S2 -->|"Next"| S3
  S3 -->|"Next"| S4
  S4 -->|"Next"| S5
  S5 -->|"Get Started"| LOGIN
  S1 -.->|"Skip"| LOGIN
  S3 -.->|"Skip"| LOGIN
```

| Screen | Button / control | Action |
|---|---|---|
| Onboarding slides | **Next** | Advance one slide |
| Onboarding slides | **Skip** | Mark onboarding seen → Login (phone step) — the carousel is the only screen the skip short-cuts |
| Final slide | **Get Started** | Mark onboarding seen → Login (sign-in is optional at the phone/OTP step) |
| Onboarding slides | **Back** (where shown) | Return to the previous slide |

---

## 2.3 Sign in (phone + OTP)

Passwordless sign-in in three small steps: mobile number, SMS code, then a name **only when the
account does not already have one**.

```mermaid
flowchart TD
  PHONE["Enter mobile number<br/>+91 · 10 digits max<br/>live n/10 counter"] -->|"Send code"| OTP["Enter 6-digit SMS code"]
  PHONE -.->|"Tap a recent number"| PHONE
  PHONE -.->|"Skip"| LOCATION["Location picker"]
  OTP -.->|"Skip"| LOCATION
  OTP -->|"Verify"| OK{"Correct code?"}
  OK -->|"No"| ERR["Verification Failed banner"]
  ERR -->|"Resend / Resend in Ns"| OTP
  OTP -.->|"Change number"| PHONE
  OK -->|"Yes — name already on account"| ROUTE{"First run or guest gate?"}
  OK -->|"Yes — new account"| NAME["Enter your name"]
  NAME -->|"Continue"| ROUTE
  ROUTE -->|"First run"| LANG["Language selection"]
  ROUTE -->|"Opened from a guest gate"| RESUME["Back to origin screen<br/>action resumed"]
```

| Screen | Button / control | Action |
|---|---|---|
| Phone step | Country code **+91**, number field (digits only, hard-capped at 10, live **n/10** counter) + **Send code** | Send SMS OTP |
| Phone step | Recent-number chip | Pre-fill a previously used number |
| OTP step | 6-digit input + **Verify** | Verify code; existing name → sign in, new account → name step |
| Name step (new accounts only) | Name field + **Continue** | Save the name and finish sign-in |
| OTP step | **Resend / Resend in Ns** | Re-send the code after the cooldown |
| Login — phone | **Skip** (top-right) | Clear any pending gated action → Location picker (no guest home; location is required) |
| Login — OTP | **Skip** (top-right) | Abandon verification → Location picker |
| Login — name step | *(no skip)* | A name must be entered to finish sign-in |
| Login — pushed over a screen | **X** (top-left) | Close sign-in and return to the origin screen |
| Login | Back arrow | OTP → phone step; the post-verification name step is not skippable |

> A send or verify that stalls (e.g. a blocked iOS reCAPTCHA sheet) times out after 20 s, shows
> "Verification timed out…" and returns the button to its tappable state — it never spins forever.
> The flow above is unchanged; only this recovery state was added.
>
> On Android, SMS auto-read is a bonus that runs only when Google Play Services is available
> (checked under the splash in parallel with startup). On an HMS-only Huawei phone or a
> de-bloated/custom ROM the app silently skips auto-read and the user types the 6 digits in the
> same field — no prompt, spinner or crash. Manual entry is always the path.

---

## 2.4 Language & location

After first-run sign-in the user picks a language, then sets a delivery location. For a signed-in user location is required because stores, fees and delivery time depend on it. A guest who skipped phone auth lands on the picker too, and **must** choose an origin — there is no "Browse without a location" escape; after confirming one they continue to the catalogue as a guest.

### Language selection

| Screen | Button / control | Action |
|---|---|---|
| Language | **English** / **Tamil** option | Select device language |
| Language | **Continue** | Save language → Location picker; then the native OS notification prompt (no custom sheet before it) |

### Location picker & serviceability gate

```mermaid
flowchart TD
  REQ["Location primer<br/>Find stores delivering near you"]
  GPS{"Permission granted?"}
  LOAD["Confirming location<br/>Delivering to ..."]
  ERR["Inline message<br/>+ Open settings"]
  MAN["Search area or apartment"]
  TABS["Main Tabs — Home"]
  GATE["Coverage page<br/>not serviceable"]

  REQ -->|"Allow location access"| GPS
  GPS -->|"Precise"| LOAD
  GPS -->|"Approximate (Android 12+ / iOS reduced)"| APX["Precise location sheet<br/>Your area, not your doorstep"]
  APX -->|"Use precise location"| GPS
  APX -->|"Keep approximate — set pin manually"| MAN
  GPS -->|"Blocked / denied"| ERR
  ERR -->|"Open settings"| GPS
  REQ -->|"Enter location manually"| MAN
  MAN -->|"Tap a place suggestion"| LOAD
  MAN -->|"Use my current location"| GPS
  LOAD -->|"Address serviceable"| TABS
  LOAD -->|"Address not serviceable"| GATE
  LOAD -->|"Could not verify"| MAN
```

| Screen | Button / control | Action |
|---|---|---|
| Primer | **Allow location access** | Spend the one OS permission prompt (the OS-owned Precise / Approximate choice stays in the dialog) |
| Precise location sheet | **Use precise location** | Upgrade an "Approximate" grant — iOS temporary full-accuracy sheet, Android re-prompt for precise location, then app Settings |
| Precise location sheet | **Keep approximate — I'll set my pin manually** | Continue with the coarse fix; the manual picker/pin is the precision fallback |
| Primer | **Enter location manually** | Skip GPS, open the search picker |
| Primer | **Open settings** (on error) | Open device settings to re-enable location |
| Manual picker | Search field | Type an area, street or apartment name |
| Manual picker | **Use my current location** | Request GPS again |
| Manual picker | **Try again** (on error) | Retry the place search |
| Manual picker | Place suggestion row | Resolve address, verify coverage, continue |
| Confirming | **Delivering to …** card | Shows the chosen address while checking coverage, over a live tilted street map with the red balloon pin at the confirmed point |

### Pin your delivery point (map)

Tapping the Home header **location row** pushes this map as its **own page** (`PinLocation`, with a
native back gesture and a **← Back** control). A large **red balloon pin** is fixed at the exact map
centre (its tip is the confirmed point); the map moves under it.

```mermaid
flowchart TD
  PIN["Pin your delivery point<br/>red balloon at centre"]
  LOC{"Use my location"}
  DRAG["Drag / pan the map"]
  CONF["Confirm point"]
  ERR["Inline permission message"]
  SET["Origin set (source: pinned)"]
  APX["Precise location sheet<br/>Your area, not your doorstep"]

  PIN -->|"Use my location"| LOC
  LOC -->|"Precise grant"| DRAG
  LOC -->|"Approximate grant"| APX
  APX -->|"Use precise location"| DRAG
  APX -->|"Keep approximate"| DRAG
  LOC -->|"Blocked / denied"| ERR
  PIN -->|"Tap or drag map"| DRAG
  DRAG -->|"Confirm point"| CONF
  CONF --> SET
```

| Screen | Button / control | Action |
|---|---|---|
| Pin map | **Use my location** | Request GPS; the map animates so the balloon tip lands on the fix, then re-resolves the address. An "Approximate" grant still centres the map and opens the precise-location sheet (upgrade or keep approximate + manual pin) |
| Pin map | Drag / pan the map | Move the centre point; the address re-resolves when the map settles |
| Pin map | **Confirm point** | Set the delivery origin → coverage re-check → back to Home |
| Pin map | **← Back** (or OS back gesture) | Leave without changing the origin |

---

## 2.5 Home hub anatomy

The Home tab is the single entry point to everything. It is a collapsing header plus a server-driven feed.

The header is one solid **Faazio-blue** band with no white fade into the feed. When a promo is
published, the SDUI hero sits on the same blue and fades to white at its bottom; its blue top is
tucked under the opaque header, so as the header collapses while scrolling the banner's visible top
always meets the header bottom (no white or blue gap) and then slides under the header. With no
promo the band collapses and the feed starts directly. The **Mart / Food / Pharma** sector images
are shown only while the feed rests near the very top — visibility follows the actual scroll
position, so returning part-way up the feed never re-shows them. Hide/show is a latched, hysteretic
toggle (collapses after a small scroll, returns only at the top, each edge animated once via
`withTiming`), so a slight or held scroll never makes them flicker while their labels stay pinned.

> **No header category rail on Home.** The horizontal category chip rail that used to sit under the
> search bar (`HeaderCategoryRail`) is not rendered on the Home hub as of now — the pinned header is
> the location row, the search bar, the Faazio Coins token and the Mart / Food / Pharma tiles only.
> The rail endpoint (`GET /categories/rail`) and the component are kept intact so it can be reinstated;
> its slot in the header height (`HEADER_RAIL_H`) is no longer added, so the feed starts directly
> under the sector row.

The header band, search bar tint, status-bar ink, rotating search hints and the Mart / Food / Pharma
tiles are **server-owned** by the published widget plane (Super Admin → **App layout** → **Header &
tiles**), scoped to your district. A tile draws its authored `image_url` art when one is published
and its own sector art otherwise; a theme that ships no enabled tile falls back to the app's three
core sectors — **Mart**, **Food**, **Pharma** — with their bundled sector art, so the strip is
always there. Every section's title,
subtitle, row limit and **See all** CTA come from the published document — no screen invents a
default title or a "View all". Banners are **image-only posters**: the poster opens its authored
`faazio://` route and nothing is drawn over the artwork. Feed sections and hero slides outside their
authored IST window or district scope are omitted.

```mermaid
flowchart TD
  HOME["Home Tab"]

  HOME --> HLOC["Location row<br/>white filled pin + address, change delivery address"]
  HOME --> HBELL["Notification bell<br/>top-right of the location row, unread dot"]
  HOME --> HSEARCH["Search bar"]
  HOME --> HCOIN["Faazio Coins token<br/>navy tile, gold coin, right of search"]
  HOME --> HSECT["Mart / Food / Pharma<br/>image tiles (below search)"]
  HOME --> HFEED["Scrolling feed"]

  HLOC -->|"Tap"| LOCATION["Pin your delivery point<br/>(map with red balloon)"]
  HBELL -->|"Tap"| NOTIFBOX["Notifications inbox"]
  HSECT -->|"Tap Mart"| MART["Mart sub-app"]
  HSECT -->|"Tap Food"| FOOD["Food sub-app"]
  HSECT -->|"Tap Pharma"| PHARMA["Pharma sub-app"]
  HSEARCH -->|"Tap"| SEARCH["Search"]
  HCOIN -->|"Tap"| COINS["FaazioCoins screen<br/>(balance, earn rates, history)"]
  HFEED -->|"Product card"| PD["Product detail"]
  HFEED -->|"Food dish"| RPROF["Restaurant profile<br/>menu scrolled to the dish"]
  HFEED -->|"Store card"| VENDOR["Vendor / Medical shop"]
  HFEED -->|"Deal banner"| DEALS["Deals landing"]
```

### Home feed sections (server-driven order)

| Section | What the shopper sees | Typical tap target |
|---|---|---|
| Ad banner | Rotating promotional banners (Home/Mart/Food/Pharma) | Banner → sub-app |
| Hot brand deals | Two stacked sponsored ad carousels, no titles — mart + pharma first, food second; mixed across sellers, shuffled per open, scoped to the current district | Ad card → product |
| Deals of the day | Discounted product rail (unit + **Add**, price, name) | **Add** → line shows 1, then opens the item's vendor/restaurant/medical page; card → detail — a **food dish** opens its restaurant profile with the menu scrolled to that dish |
| Sponsored rail | Paid placements (ad cards — exempt from the item-card body) | **Add** → line shows 1, then opens the item's store page; product → detail (food dish → restaurant profile) |
| Most rated dining | Top restaurants | Restaurant → Food profile |
| Recently viewed — Mart / Food / Pharma | Continue-where-you-left-off rails (unit + **Add**, price, name) | **Add** → line shows 1, then opens the item's store page; card → detail — a **food dish** opens its restaurant profile scrolled to the dish |
| Nearby offers | Local offers rail (unit + **Add**, price, name) | **Add** → line shows 1, then opens the item's store page; card → detail — a **food dish** opens its restaurant profile scrolled to the dish |
| Men / Women / Children / Hair & skin | 3-column product grids (unit + **Add** under the image, price, name) | **Add** → line shows 1, then opens the item's store page; card → Product detail |
| Filter feed | Chip-filtered 3-column product feed (unit + **Add** under the image, price, name) | **Add** → line shows 1, then opens the item's store page; card → detail (food dish → restaurant profile) |

### Home header controls

| Control | Action | Destination |
|---|---|---|
| **Faazio** wordmark | Brand / home anchor | — |
| **Location row** (`address ▾`) | Open the pin-your-delivery-point map picker | Pin your delivery point (map) |
| **Notification bell** (top-right; red unread dot) | Open the notification inbox; the dot refreshes on Home focus | Notifications |
| Location nudge **Open Settings** | Fix device location permission | Device settings |
| Location nudge **Enter address** | Set address manually | Location |
| Location nudge **×** | Dismiss the nudge | Stay on Home |
| **Mart / Food / Pharma** | Launch a sub-app | Sub-app / Food stack |
| **Search for food, groceries or more…** | Open global search | Search |
| **Faazio Coins** token (navy tile, gold ₹ coin) at the right end of the search row | Open the coins page | FaazioCoins |
| Bottom tab **Home** | Return to Home | Home |
| Bottom tab **Favourites** | Open favourites | Favourites |
| Bottom tab **Cart** (red dot = something in the cart) | Open the cart | Cart |
| Bottom tab **You** | Open account | My Account |
| Raised **Home shortcut** (on other tabs) | Jump back to Home | Home |

---

## 2.6 The three sub-apps (Mart / Food / Pharma)

Each sub-app has its own look and catalog but shares the cart, checkout and account. Cart lines are
tagged with their vertical and vendor, so each surface shows its own counted pill and opens the cart
scoped to it (see §2.8). Mart and Pharma both render the published SDUI banner as the first row of
the scrolling feed directly below the pinned search header; while a banner is live the header squares
off and a brand-coloured backdrop (Mart yellow / Pharma teal) fuses header and banner into one
rounded-bottom band.

**A vertical can be switched off for a district.** Ticking a district admin's **Vertical access**
(Mart / Food / Pharma) in `/admin/super/district-admins` is what keeps that sub-app live there: a
vertical is live while at least one active district admin in the district keeps it ticked, and on by
default while the district has no admin. When the vertical is off, opening that sub-app's home page
(Mart `SubApp`, Pharma `SubApp`, or `FoodApp` → `FoodHome`) shows **"<Mart|Food|Pharma> from Faazio is
not active in your area"** with a district line and two buttons — **Back to home** and **Check again**
(re-runs the coverage read; the feed returns without an app restart once the vertical is switched back
on). No feed request is made while it is off. Each such visit is counted for that district, and the
roster's **Access** column strikes the switched-off app name and shows the district's customer count
next to it; the counts reset the moment the vertical is live again.

```mermaid
flowchart LR
  TICK["District admin<br/>Vertical access unticked (all admins)"]
  GEO["GET /geo/districts<br/>verticals: mart/food/pharma"]
  OPEN["Customer opens<br/>Mart / Food / Pharma home"]
  NOTICE["'<Sub-app> from Faazio is<br/>not active in your area'<br/>Back to home · Check again"]
  COUNT["POST /geo/district-verticals/view<br/>count per district"]
  BOARD["Portal district-admins<br/>struck app name + count"]
  TICK --> GEO --> OPEN --> NOTICE --> COUNT --> BOARD
```

Mart's categories are a **stacked image rail directly under that banner**, headed **"What's on your
mind?"** — not the old horizontal chip strip in the pinned header, where scrolled-away chips became
unreachable. The grid is three rows
by default (4, 5 or 3 tiles per row for the medium, small or large size the superadmin picks, up to 24
tiles), and each tile carries square art (`railImageUrl`) cropped 1:1 in the portal with the banner's
own cropper.
A category with no art yet draws its category icon and, failing that, a neutral glyph, exactly like
the Food category rail; a tile opens the Mart category drill-in. The rail renders nothing when the
curated read fails — never a fixture grid.

```mermaid
flowchart TD
  HOME["Home Tab"]
  MART["Mart home"]
  FOOD["Food stack"]
  PHARMA["Pharma home"]
  NOTIFBOX["Notifications inbox<br/>(medical order confirmations)"]

  HOME -->|"Mart button"| MART
  HOME -->|"Food button"| FOOD
  HOME -->|"Pharma button"| PHARMA

  MART --> MRAIL["Category image rail<br/>stacked rows under the banner<br/>tile art, else category icon"]
  MRAIL -->|"Tap a tile"| MDRILL["Mart category drill-in"]
  MART -->|"Scroll to the bottom"| NEARBY["Nearby Shops<br/>live Mart shops, nearest first"]
  NEARBY -->|"Shop"| VD
  MART --> MART_SEARCH["Search / categories / vendors / deals"]
  MART_SEARCH -->|"Vendor"| VD["Vendor details"]
  MART_SEARCH -->|"Product"| PD["Product detail"]
  MART_SEARCH -->|"View all deals"| DEALS["Deals landing"]

  FOOD --> FHOME["Food home"]
  FHOME -->|"Category chip<br/>(icon or food glyph)"| FCAT["Food category drill-in<br/>leaf chips + dishes"]
  FHOME -->|"Restaurant"| RPROF["Restaurant profile"]
  RPROF -->|"Menu"| RMENU["Restaurant menu"]
  RPROF -->|"Menu disc<br/>(section sheet)"| RPROF
  RPROF -->|"Offers"| ROFF["Restaurant offers"]
  FCAT -->|"Dish"| PD
  RMENU -->|"Dish"| PD
  ROFF -->|"Dish"| PD

  PHARMA --> PRAIL["Category image rail<br/>stacked rows under the hero<br/>tile art, else category icon"]
  PRAIL -->|"Tap a tile"| PDRILL["Pharma category drill-in"]
  PHARMA --> PHCAT["Categories / shops / past pharma orders"]
  PHARMA -->|"Medical shop"| MSHOP["Medical shop details"]
  PHARMA -->|"Prescription"| RX["Prescription flow"]
  PHARMA -->|"Blood donor"| BLOOD["Blood donor flow"]
  PHARMA -->|"Alerts (bell tab)"| NOTIFBOX
  PHCAT -->|"Product"| PD
```

### Sub-app entry points

| Surface | Primary controls | Leads to |
|---|---|---|
| **Mart** | Search, category image rail (stacked rows under the banner — cropped tile art, else the category icon), vendor rail, deals rail, product cards, add-to-bag, **Nearby Shops** rail at the very bottom (real Mart shops within 25 km of the live fix, nearest first, distance badge follows the shopper; title translated in all five languages) | Mart category drill-in, Vendor details, Deals landing, Product detail, Cart |
| **Food** | Search, cuisine/category rail, restaurant cards, menu, offers | Restaurant profile/menu/offers, Product detail, restaurant-scoped Cart |
| **Pharma** | Category image rail (stacked rows under the hero — cropped tile art, else the category icon), shop list, Popular Medicines, previous pharma orders, **Prescription**, **Blood donor**, bottom-navbar **Alerts** (bell) | Pharma category drill-in, Medical shop, Prescription flow, Blood donor, Product detail, Notifications inbox |

> **Add on every home feed (Home hub, Mart, Food, Pharma):** tapping **Add** first asks for the item's real options when it has any — a dish with add-ons opens the add-on sheet, a product with sibling SKUs opens the size/option sheet — then adds the chosen line and, in the same flow, opens that item's own **vendor / restaurant / medical-shop details** page (restaurant menu scrolled to the dish; vendor and medical-shop pages open with the item's category preselected in their search). In Mart, that is the same in-wrapper vendor profile a **Local Vendors Near You** card opens; a store outside that rail opens the standalone vendor details page instead, prefetched so it arrives populated. The **Upload Prescription** floating pill on Pharma home is stacked above the floating bottom navbar (and above the cart pill when one is showing) so it is never hidden.

---

## 2.7 Discovery — categories, stores, products, search

```mermaid
flowchart TD
  CAT["Category drill-in<br/>sub-categories"]
  VEND["Vendor details<br/>store products + live search"]
  PD["Product detail"]
  SEARCH["Search"]
  VOICE["Voice search<br/>(mic in search field)"]
  FILTER["Filter sheet"]
  DEALS["Deals landing"]
  CART["Cart"]

  CAT -->|"Tap a sub-category"| VEND
  VEND -->|"Tap product"| PD
  VEND -->|"View all discounts"| DEALS
  VEND -->|"Rate store"| RATEV["Rate vendor"]
  SEARCH -->|"Tap mic, speak a dish"| VOICE
  VOICE -->|"Recognized text"| SEARCH
  SEARCH -->|"Tap Filters"| FILTER
  FILTER -->|"Apply"| SEARCH
  SEARCH -->|"Tap result"| PD
  PD -->|"Add to cart"| CART
  PD -->|"Write review"| RATEP["Rate product"]
  PD -->|"View vendor"| VEND
```

### Category drill-in

| Control | Action | Destination |
|---|---|---|
| Sub-category pill (horizontal rail under the header) | Scroll the body to that sub-category's section | Same screen (section) |
| Sub-category row | Open that sub-category's stores — the section reads `GET /search?subcategory_id=<leaf id>`, so it lists exactly that leaf's products | Vendor details (pre-filtered) |

### Food home — server-published hero & themed header

| Control | Action | Destination |
|---|---|---|
| Header search bar (themed or plain) | Type a dish or restaurant name — the **Today's Special Near You** rail (retitled **Dishes** while searching) and the **Restaurants** grid below filter live by name/cuisine/address in English and Tamil; **✕** clears | Same screen (filtered dish rail + grid) |
| **Faazio Coins** token at the right end of the header row | Open the coins page | FaazioCoins |
| **Today's Special** dish card **Add** | Show the dish's variant/modifier options (or add-ons) first when it has any, then add the line (1) and open that dish's restaurant with the menu scrolled to it | Restaurant profile |
| Search field **mic** (server-backed search: Home hub, Mart, Food, Pharma) | Speak a dish or product name; the mic becomes a stop square while listening. Up to three recognizer alternatives are sent to `GET /search/voice` (English/Tamil, native aliases), then the field fills with the best match and the results update. Errors show an inline banner and keep keyboard search working | Same screen (voice results) |
| SDUI hero **Order Now** (`faazio://food/offers/<CODE>`) | Apply the campaign coupon | Cart with the code prefilled |
| SDUI hero when the window ends | `SWAP_TO_FALLBACK` cross-fades to the payload's fallback hero; `LOCK_OVERLAY` dims it, shows "Offer ended" and disables the tap | Same screen |
| SDUI hero with no resolvable deep link | Renders as a static banner with **no** CTA | — |

### Food category rail & drill-in

| Control | Action | Destination |
|---|---|---|
| Food home category chip (icon or rounded food glyph) | Show that category's leaf sub-categories + matching dishes | Food category drill-in |
| Leaf sub-category pill | Re-filter the dish results on the page | Same screen |
| Dish row **Add** (category drill-in / food search) | Show the dish's variant/modifier options (or add-ons) first when it has any, then add and open the restaurant that serves it with the menu scrolled to the dish | Restaurant profile |
| Dish card **Add** → **− qty +** | Add or change quantity | Cart updated |
| Dish card | Open the dish | Product detail |
### Vendor / store details

| Control | Action | Destination |
|---|---|---|
| Header search icon / **Search in {vendor name}** box | Open the dedicated store-search page with the field autofocused (mirrors the restaurant menu search) | Vendor details (search) |
| **Menu** disc (restaurant profile, bottom right, above the cart pill) | Open the menu sheet: search the menu, pick a section | Sheet closes, page scrolls to that section |
| Menu sheet row | Jump to that cuisine section | Same page, scrolled |
| Search field (store-search page, placeholder `Search in {vendor name}`) | Filter this store's products live | Same screen |
| Product card | Open product | Product detail |
| **View All** (discounts) | Open all discounted items | Deals landing |
| **Rate** store | Open rating form | Rate vendor |

The restaurant profile ends with a **Disclaimer** block (menu/pricing decided by the restaurant,
nutrition approximate, some assets AI-generated), then the seller's **FSSAI Licence No** and its
registered pickup address under the restaurant name — each seller's own values; a seller with none
on file shows no licence/address line.

The **medical shop details** page ends with the same kind of footer, in Pharma's own words: the store
(not Faazio) decides availability and pricing, prescription medicines need a valid prescription, and
the copy is not medical advice. When the pharmacy's store record carries one, its **Drug License No**
appears there with the store name and registered address; a pharmacy with no licence on file shows
the block without that line. Like the restaurant's FSSAI number, the drug-licence number is public
business data returned by the public store read (never customer PII).

### Product detail

| Control | Action | Destination |
|---|---|---|
| Image gallery | Switch photos | Same screen |
| Variant option | Choose size/pack | Same screen |
| **Add** button → **− qty +** | Add or change quantity (cross-fades in place) | Cart updated |
| Heart icon | Add / remove favourite | Favourites |
| **Write review** (eligible buyers) | Review form | Rate product |
| **View vendor** | Open the store | Vendor details |
| **Upload prescription** (pharma) | Start prescription flow | Prescription flow |
| Cart icon | Open cart | Cart |

Opening a product page (customer app only) also records one visit for the seller's ledger —
`POST /product/{id}/view`, counted once per signed-in customer per product per IST day. Nothing
changes on screen; a failed report is silent and never blocks the page.

### Search & filters

| Control | Action |
|---|---|
| Search field | Type query, show live results |
| **Mic** in the search field | Speak a dish; final recognition runs the voice trigram search (`/search/voice`, up to 3 candidates, 1 h Valkey cache) |
| **Filters** | Open sort + facet sheet |
| Sort options | Relevance, Price low→high, Price high→low, Rating |
| Facet chips | Narrow by category/price/rating |
| **Clear all** | Reset staged filters |
| **Apply (N)** | Commit N selected filters |
| Result row | Open product/restaurant |

---

## 2.8 Cart & checkout

The cart is a single wizard used from any sub-app and from the Cart tab. The real step order in code is **BAG → FULFILMENT → PAYMENT → (payment status / failed) → RECEIPT**.

### Scoped cart pills

Every line in the one shared cart carries its vertical and vendor. A right-aligned capsule the height of the bottom navbar shows the units for the surface you are on and opens the cart scoped to it:

| Where | Pill colour | Counts | Opens Cart with |
|---|---|---|---|
| Home (main app) | Teal | Every unit in the cart | All lines |
| Mart home | Mart yellow | Mart lines | Mart only |
| Mart vendor details | Mart yellow | That vendor only | That vendor only |
| Food home / Food search | Food colour | All restaurant lines | Food only |
| Restaurant profile / menu | Food colour | That restaurant only | That restaurant only |
| Pharma home | Pharma teal | Pharma lines | Pharma only |
| Medical shop details | Pharma teal | That medical only | That medical only |

Counts are exact, capped at **99+**. Products added on a vendor page roll up into that sector's home pill, and the cart page shows the scope it was opened with — changing quantities or **Clear cart** there leaves other vendors' and other verticals' lines untouched.

```mermaid
flowchart TD
  BAG["BAG<br/>select items, coupons, streak card"]
  FUL["FULFILMENT<br/>delivery or pickup, order total on each row"]
  PAY["PAYMENT<br/>address, method, priced for the chosen mode"]
  STATUS["PAYMENT STATUS<br/>waiting for UPI confirmation"]
  FAILED["PAYMENT FAILED<br/>retry or change method"]
  RECEIPT["RECEIPT<br/>order confirmed + live status"]
  CALLBACK["Payment return link<br/>verifying payment"]
  HOME["Home"]
  ORDERS["My Orders"]

  BAG -->|"Continue"| GATE{"Signed in?"}
  GATE -->|"Yes"| FUL
  GATE -->|"No"| LOGIN["Login<br/>phone + OTP"]
  LOGIN -->|"Verified"| FUL
  FUL -->|"Continue to payment"| PAY
  PAY -->|"Back arrow"| FUL
  PAY -->|"Pay with UPI"| STATUS
  STATUS -->|"Payment confirmed"| RECEIPT
  STATUS -->|"Payment failed"| FAILED
  FAILED -->|"Retry / choose another app"| STATUS
  PAY -->|"Cash on Delivery"| RECEIPT
  CALLBACK -->|"View order"| RECEIPT
  CALLBACK -->|"Go to My Orders"| ORDERS
  CALLBACK -->|"Continue shopping"| HOME
  RECEIPT -->|"Track order"| ORDERS
  RECEIPT -->|"Continue shopping"| HOME
```

### Step 1 — BAG

| Control | Action |
|---|---|
| Item checkboxes | Include / exclude items from this payment |
| Quantity **+ / −** | Change quantity |
| Delete item | Remove a line |
| Category tabs | Filter cart lines by Mart / Food / Pharma |
| **Coupons** / coupon row | Open coupon sheet, apply a code |
| Streak card | Apply the streak discount |
| **Clear cart** | Empty the cart — only the scope this page was opened with (all lines from the common pill, one vertical's from a sector pill, one vendor's from a vendor pill) |
| **Continue** | Guest: open Login, then resume at Fulfilment. Signed in: go to Fulfilment (disabled until items are selected) |

### Step 2 — FULFILMENT (Delivery or pickup)

A calm, single-question step: "How would you like it?" with the two rows and nothing else — no prices or bill here. The floating tab bar is hidden on the bag and this step.

| Control | Action |
|---|---|
| **Delivery** row | Choose delivery; shows the saved address |
| **Self pickup** row | Choose pickup; shows the pickup point (disabled when no pickup point serves these items) |
| **Continue to payment** | Open Payment with the chosen mode (same green as the bag's Continue; disabled until a row is picked) |
| Back arrow | Return to BAG |

### Step 3 — PAYMENT (Payment Options)

Priced for the mode chosen in the previous step — the mode is no longer switchable here. The
floating bottom navigation is hidden on this step.

| Control | Action |
|---|---|
| Summary card | White card showing only **Total**, **GST** (included) and **Discount** (`-` when none applied) |
| Address card | Review / change the delivery address (no ETA line) |
| Detected **UPI app** row | Pay with that UPI app |
| **Cash / UPI on Delivery** row | Choose pay-on-delivery |
| Coins control | Redeem FaazioCoins |
| **Pay ₹X** | Place the order with the chosen method |
| Back arrow | Return to the fulfilment step |
| Distance warning **Continue** | Confirm delivery to a different area |

### Step 4 — payment status and receipt

| Screen | Control | Action |
|---|---|---|
| Payment status | Status animation | Waits for the UPI app result |
| Payment failed | **Retry** / choose another app | Re-attempt payment |
| Receipt | Live status steps | Shows packing → pickup → delivery |
| Receipt | **Track order** | Open My Orders |
| Receipt | **Continue shopping** | Back to Home |
| Payment return link | **View order** / **Verify again** / **Go to My Orders** / **Continue shopping** | Reconciles the real payment status with the server |

> **Payment methods supported:** UPI apps detected on the device and Cash / UPI on Delivery. Cards, net-banking and wallets are intentionally not offered.

---

## 2.9 Orders, tracking, rating & feedback

```mermaid
flowchart TD
  ME["My Account"]
  MO["My Orders"]
  OD["Order details"]
  RATEV["Rate vendor"]
  RATEP["Rate product"]
  FB["Order feedback"]
  CALL["Active call<br/>masked rider line"]
  INV["Invoice"]
  NOTIF["Notifications"]

  ME -->|"My Orders"| MO
  ME -->|"Bell"| NOTIF
  NOTIF -->|"Tap order notification"| MO
  MO -->|"View Details"| OD
  MO -->|"Invoice (delivered)"| INV
  MO -->|"Rate vendor"| RATEV
  MO -->|"Tap product"| RATEP
  OD -->|"Call delivery partner"| CALL
  OD -->|"Rate vendor"| RATEV
  OD -->|"Rate order"| FB
  OD -->|"Pay remaining"| PAY["Prescription payment sheet"]
  OD -->|"Invoice"| INV
```

### My Orders

| Control | Action |
|---|---|
| Status filter sheet | All Orders / Processing / Shipped / Delivered / Cancelled |
| App rail | All / Mart / Food / Pharma (with counts) |
| Sort / Filters | Re-order the list |
| **View Details >** | Open order details |
| **Invoice** (delivered) | Download the invoice |
| **Rate vendor** | Open the vendor rating form |
| Bell icon | Open Notifications |
| Removed line | When a seller was deleted, a line whose product was purged reads **This item was removed** (muted) instead of its product name; the amount stays in the total and the line opens nothing |

### Order details

| Control | Action |
|---|---|
| **Call delivery partner** | Start a masked call (number never shared) |
| **Rate vendor** | Vendor rating form |
| **Rate your order** | Order feedback form |
| **Invoice** | Fetch/download the invoice |
| **Pay remaining / Pay** | Open the prescription payment sheet |
| Contact support / Request cancellation | Opens a pre-filled email |

### Rating & feedback forms

| Screen | Controls |
|---|---|
| Rate vendor | Star rating + comment + **Submit** |
| Rate product | Star rating + comment + **Submit** |
| Order feedback | Star rating + comment + **Submit feedback** / **Update feedback** |

---

## 2.10 Favourites

> Guests: the Favourites tab (and every heart button) opens **Login**; the page is available after sign-in.

| Control | Action |
|---|---|
| Scrollable pill rail **All / Mart / Food / Pharma** | Filters favourites by surface; the rail scrolls sideways to reach every pill |
| Sort menu | Relevance, Price low→high, Price high→low, Rating |
| Heart on a card | Remove from favourites |
| Product card | Open Product detail |
| Back arrow | Return to Home / Account |

> Empty state: "Tap the heart icon on any product across Mart, Food, or Pharma…".

---

## 2.11 FaazioCoins & rewards

> Guests do not see the rewards entry point; the guest account page shows a sign-in card instead.

| Control | Action |
|---|---|
| **Coins** header | Back chevron and the "Coins" title; no other header actions |
| Your Coins hero (blue) | Gold coin-stack art, the live balance with a coin badge, and the rule line "1 coin = ₹0.01 · Redeem in whole rupees"; no explainer sheet |
| How You Earn | Gift badge, one row per vertical with its served rate (**Mart ₹100 = 1 coin**, **Food ₹50**, **Pharma ₹50**), then the note that coins are earned on every order and spent on Food orders only |
| Coins Received / Coins Used tiles | Sum of positive and negative ledger entries (green ↓ / red ↑) |
| **View All** | Appears once the ledger has more than 3 entries; toggles between the latest 3 and the full capped ledger |
| Ledger row | Shows earned / redeemed coins; a spend reads **Offer applied · food order** |
| Empty history | Receipt-and-coin illustration, **No transactions yet** / "Start shopping to earn and use coins!" |
| **My coins** pill (You page) | Sits left of **Order now** on the streak card and opens FaazioRewards (coins + applied-offers history) |
| Coins promo cards (Home, Mart, Pharma) | Two deep-navy cards with gold coins above "Daily Essentials" (Home, Mart) and "Health essentials" (Pharma); **Earn Faazio Coins / Get food offers** and **Win Streak / Get offers** both open the You tab's streak page |
| **Faazio Coins** token (Home hub, Food, Mart, Pharma headers) | Navy rounded tile with the gold ₹ coin at the right end of the search row on all four shopping homes; opens FaazioRewards for the balance, earn rates and applied-offers history. Labelled **Faazio Coins** for screen readers, with a 44dp-target hit area |

Rules shown to the user: earn coins per spend, redeem in whole rupees at checkout, streak-based discount card.

---

## 2.12 Notifications

| Control | Action |
|---|---|
| Notification row | Open the related order in My Orders / Order details |
| Seller document request row | Open **Sell with us** so the applicant can upload the requested document |
| Back arrow | Return |

The inbox is the durable notification outbox — the same events that power order and promo updates.
A `SELLER_DOC_REQUEST` push tap also deep-links straight to **Sell with us** (not the inbox).

### Notification permission sheet (system alerts)

The app raises the **native OS permission dialog first**. A custom sheet is shown **only** after the
OS reports notifications are permanently blocked (Android `never_ask_again` / iOS `DENIED`), or when
the customer taps a control to enable notifications while they are blocked.

| Control | Action |
|---|---|
| OS notification dialog | Shown by the phone on the first ask (after **Continue** on Language, or on the first Home visit for guests) |
| Open settings | OS notification settings for Faazio — the only way back after a permanent block |
| Not now | Dismiss; re-offered at most every 3 days (14 days once blocked) |

Asked after the language choice (**Continue**), on the first Home visit when the permission is still
undetermined, plus on order confirmed (receipt step) and on prescription submitted. Nothing appears
when notifications are already granted — the push token just re-registers. Foreground return after
granting in Settings registers the token and closes the sheet. There is no pre-permission rationale
sheet.

---

## 2.13 Profile & settings

"**My Account**" is built from a server-driven menu. The tree below reflects the signed-in catalog. A guest sees a **Sign in to Faazio** card plus **Orders**, **Favourites** and **FaazioCoins** rows; tapping any of them opens Login and resumes at that screen after sign-in. Preferences (Language) stays available.

The page opens on a burgundy-and-gold hero band (artwork backdrop): a back button and the bell on the top row, then the identity block (avatar initial, name capped at 22 characters with a trailing ellipsis, phone/email, and the white **Edit** pill pinned to the right edge of the row — it opens My Profile) and the **discount-streak card** — gold ticket art sitting directly on the artwork (no brown wash), five larger flames followed by the 6th slot as a `5%` and the 7th as a `10%` milestone (smaller labels, no percentage captions under the flames), the `n/7` counter, the reward headline (the unlocked milestone, or the next one while climbing), the FaazioCoins balance chip (opens FaazioRewards) and, on its left, the **My coins** pill (gold outline, opens FaazioRewards for the coins balance and the applied-offers history), followed by the **Order now** pill (returns to the Home tab). The counter and the lit flames read the same live server streak (the page reconciles `/rewards` on focus), so a missed day shows `0/7` with no flame. Everything below the band is the usual light settings canvas. The band carries no "My Account" title; the name is the band's heading. Guests see no identity block, so no Edit pill.

```mermaid
flowchart TD
  ACC["My Account<br/>hero band + settings groups"]

  ACC --> EDIT["Edit pill (white, far right)<br/>UserDetails"]
  ACC --> BELL["Bell<br/>Notifications"]
  ACC --> COINS["FaazioCoins chip on streak card<br/>Open FaazioRewards"]
  ACC --> MYCOINS["My coins pill, left of Order now<br/>Open FaazioRewards (applied offers)"]
  ACC --> ORDER["Order now on streak card<br/>Home tab"]
  ACC --> G1["Profile settings"]
  ACC --> G2["Privacy and security"]
  ACC --> G3["Earn with us"]
  ACC --> G4["Terms and policies"]
  ACC --> PREF["Preferences"]
  ACC --> ADMIN["Role-gated admin cards"]
  ACC --> LOGOUT["Log out"]

  G1 --> ORD["My Orders"]
  G1 --> DET["My Profile"]
  G1 --> ADDR["Addresses"]
  G1 --> FAV["Favourites"]

  G2 --> DEL["Delete account"]
  G2 --> REQ["Request data deletion"]

  G3 --> SELL["Sell with us"]

  G4 --> LEGAL["Terms & Conditions<br/>Privacy Policy<br/>Refund & Cancellation<br/>Cookie Policy<br/>Disclaimer"]

  PREF --> LANG["Language"]

  ADMIN --> SR["Seller applications"]
  ADMIN --> FCR["Fee change requests"]
  ADMIN --> PFR["Request a fee change"]
```

| Group | Row | Tap result |
|---|---|---|
| Profile settings | **My Orders** | My Orders |
| Profile settings | **My Profile** | User details |
| Profile settings | **Addresses** | Saved addresses |
| Profile settings | **Favourites** | Favourites |
| Privacy and security | **Delete account** | Delete account flow |
| Privacy and security | **Request data deletion** | Data-deletion selection flow |
| Earn with us | **Sell with us** | Seller onboarding wizard |
| Terms and policies | Any legal row | Opens the published page on faazio.com |
| Preferences | **Language** | Language screen |
| Admin (district/super) | **Seller applications** | Seller request queue |
| Admin (district/super) | **Fee change requests** | Fee-request review queue |
| Seller role | **Request a fee change** | Platform-fee request form |
| — | **Log out** | Confirm dialog → guest browsing (Main Tabs) |

### Sub-screens

| Screen | Key controls |
|---|---|
| **My Profile** | Profile rows (name, email, phone, security) with edit / retry |
| **Addresses** | Address cards: **Deliver here**, **Edit**, **Delete**; tag **Home / Work / Other**; map pin; default toggle; **Add/Save** |
| **Language** | English / Tamil + Save |
| **Delete account** | Multi-step confirmation → delete |
| **Request data deletion** | Select data categories → submit request |
| **FaazioRewards** | Coins, streak, discount card, ledger, per-app earn rates (How you earn) |

---

## 2.14 Pharmacy prescription flow

Full-screen prescription capture that returns a validated order to a chosen pharmacy.

```mermaid
flowchart TD
  CAP["CAPTURE<br/>photograph or add prescription pages"]
  NOTE["NOTE<br/>add instructions for the pharmacist"]
  VEND["CHOOSE PHARMACY<br/>pick a pharmacy"]
  CONF["CONFIRMED<br/>order placed + fulfilment chosen"]

  CAP -->|"Confirm (N pages)"| NOTE
  CAP -.->|"Add a page to continue"| CAP
  NOTE -->|"Continue to choose a pharmacy"| VEND
  VEND -->|"Choose Delivery / Pickup"| CONF
  CONF -->|"Track / back to Pharma"| PHARMA["Pharma home"]
```

| Step | Controls |
|---|---|
| Capture | Camera capture, **Choose photos from gallery**, **Confirm (N)** |
| Note | Note field, **Continue to choose a pharmacy** |
| Pharmacy | Pharmacy selection, **Delivery** or **Pickup** in the fulfilment sheet |
| Confirmed | Confirmation view; pay/fulfilment follows the normal order path |

---

## 2.15 Blood donor flow

A five-step registration wizard followed by a donor dashboard and a district-wide **Ask for Blood**
request form (no donor to pick — everyone in the district is notified).

```mermaid
flowchart TD
  B1["1. Blood Details"]
  B2["2. Health Info"]
  B3["3. Availability"]
  B4["4. Alerts"]
  B5["5. Review"]
  DASH["Donor dashboard<br/>district pill · group pill · edit group · bell"]
  ASK["Ask for Blood sheet<br/>group · district · patient · +91 contact · expires in 1/2/5/7 d"]
  NOTIF["District notification"]
  BOARD["Request board<br/>district + group filtered"]
  REQ["Blood request details<br/>Call +91 · Share · Map"]
  INBOX["Notifications<br/>blood requests included"]

  B1 -->|"Next"| B2
  B2 -->|"Next"| B3
  B3 -->|"Next"| B4
  B4 -->|"Next"| B5
  B5 -->|"Submit / Register"| DASH
  DASH -->|"Ask Blood"| ASK
  DASH -->|"Bell"| INBOX
  DASH -->|"District / blood group pill"| BOARD
  ASK -->|"Post request"| NOTIF
  NOTIF -->|"Tap notification"| REQ
  DASH -->|"Open a request row"| BOARD
  BOARD -->|"Tap a request card"| REQ
```

| Step | What is collected |
|---|---|
| Blood Details | Blood group + basic details |
| Health Info | Age range, weight, eligibility questions |
| Availability | Donation type and preferred location |
| Alerts | Who may notify the donor |
| Review | Consent + submit |
| Ask for Blood | Blood group, district (searchable dropdown), patient name, contact number with a `+91` prefix, a **Same as my login number** checkbox, and **Request expires in** (1, 2, 5 or 7 days; default 2) |

| Control | Action |
|---|---|
| **Ask Blood** floating pill | Open the request form (no donor search); sits clear of the bottom nav like the Upload Prescription pill |
| **Post request** | Posts to the board and notifies every customer in the chosen district |
| District dropdown (sheet) | Searchable list of districts from the district master |
| Request expires in | Picks how long the request stays live — the row is hidden and then deleted from the database once it passes |
| **Same as my login number** | Fills and locks the contact field with the account's phone |
| District pill (under search) | Open the district sheet; a pick filters the board immediately (**All districts** clears it) |
| Blood-group pill (under search) | Open the group sheet; a pick filters the board to that group (**Any group** clears it) |
| Edit-group pill (header) | Opens the same group sheet and saves the donor's own blood group |
| Bell (header) | Opens **Notifications**, where blood requests appear and open the request |
| Request card | Open blood request details |
| **Call** | Native dialer with `tel:+91…` on the requester's number |

---

## 2.16 Sell with us (mobile seller registration)

The customer app also contains the seller application wizard. On approval the applicant is directed to the seller partner app / web portal.

```mermaid
flowchart TD
  START["Sell with us"] --> STATUS{"Already applied?"}
  STATUS -->|"No"| STEP1["Step 1 Business account<br/>owner, shop, category,<br/>photo, shop pin"]
  STATUS -->|"Under review"| REVIEW["Seller workspace<br/>Active shops + Under review<br/>Register another shop"]
  STATUS -->|"Rejected"| REJECT["Rejected card<br/>reason + What to fix"]
  STATUS -->|"Active seller"| ACTIVE["Seller workspace<br/>Active shops + Under review<br/>Open seller app / portal"]
  STEP1 -->|"Next"| STEP2["Step 2 Owner PAN, licence,<br/>payout bank, passbook"]
  STEP2 --> BACK["Back to business account"]
  BACK --> STEP1
  STEP2 -->|"Submit"| REVIEW
  REVIEW -->|"Register another shop"| STEP1
  REVIEW -->|"Request change (per live shop)"| FEE["Fee change request<br/>for that one shop"]
  FEE --> REVIEW
  REVIEW -->|"Admin requested a document"| DOCREQ["Requested document card<br/>Capture & upload"]
  DOCREQ --> REVIEW
  REJECT -->|"Fix in the seller portal"| PORTAL["Portal /seller/stores<br/>or /seller/settings<br/>(sign-in)"]
  REJECT -->|"Correct the fields below<br/>and submit again"| STEP1
```

| Area | Controls |
|---|---|
| Business identity | Owner name, PAN, GSTIN (optional), phone |
| KYC | Passbook/document upload |
| Photo capture | Full-screen camera with **auto → on → off** flash (defaults to auto), a **Retake / Use photo** review that shows the whole frame, and a "dark or blurry? retake" prompt so a near-black capture is not submitted |
| Payout | Bank account details |
| Shops | One card per shop: category, address, FSSAI / drug licence, photos (up to 5). Since `0192` an account can hold **several** shops — one per Mart root category. The under-review / approved card is a **Seller workspace** with two labeled sections: **Active shops** (name, `category › sub-category`, **Live**, and a per-shop **Request change** that opens the fee change request for that one shop) and **Under review** (name, category, **Under review**; change requests open after approval). **Register another shop** starts a new shop on the same login (owner details, KYC and bank stay on file; a new shop waits at `PENDING_REVIEW`) |
| Shop app | Mart / Food / Pharma chips (the app brand); picking one loads that brand's server category tree |
| Shop category | Required searchable dropdown below the chips, listing that brand's active root categories; **Next** shows *"Choose where to sell — Mart, Food or Pharma."* / *"Pick the shop’s category."* until the brand and a category are picked (a restored draft keeps its saved choices) |
| Sub-category | Required searchable dropdown below the category, listing only that category's active direct children; disabled with an honest loading/unavailable placeholder while the tree is loading or cannot be read; **Next** names it when empty and a category change clears it |
| Shop number | `+91` as plain inline text at the start of the field (no separate box) + 10 national digits (digits only, capped at 10); label left-aligned like every other field; with a **Same as owner number** tick below it: ticked copies the owner number and keeps them in step, with the field read-only |
| Shop location | **Pin your shop** full-screen map: tap the map / drag the pin onto the shop door, search the address, or **Use my current location**; sets state, district and the customer-visible map position |
| Submit | **Back to business account** returns to step 1; the large **Submit** button is always enabled — if fields are missing it shows a red inline message naming what to fill in (no OTP signature step and no agreement tick-boxes) |
| Post-submit | Under-review card listing the submitted shop (Shop, Category, Licence number + document state, Address, Phone, Submitted date) with Application ID, Contract and Compliance; on approval open the seller app / portal |
| Rejected | Rejection reason + compliance note, a **What to fix** list for each blank submitted field (licence number, licence document, shop address, shop photo, owner PAN), and **Fix in the seller portal** → the portal page that edits the first failing field (`/seller/stores` for shop/licence, `/seller/settings` for PAN) after sign-in |
| Requested document | If an admin taps **Request** on a KYC row, this screen shows "Faazio has requested you to upload your <document>" with **Capture & upload** — the applicant uploads and the request clears |

---

## 2.17 Calling the delivery partner

| Control | Action |
|---|---|
| **Call delivery partner** (Order details) | Open the full-screen **Active call** surface |
| Active call | Masked voice call — the phone number is never shown to either side |

---

## 2.18 Customer end-to-end journey

```mermaid
flowchart LR
  ONB["Onboarding"] --> LOGIN["Login<br/>phone + OTP"]
  ONB -->|"Get Started / Skip"| LOGIN
  LOGIN -->|"Skip on phone / OTP"| LOC["Location"]
  LOGIN --> LANG["Language"]
  LANG --> LOC
  LOC -->|"No skip — required"| HOME["Home"]
  HOME -.->|"Checkout / Favourites /<br/>Orders / Rewards / Rx"| LOGIN
  LOGIN -.->|"Resume"| HOME
  HOME --> DISC["Discover<br/>Mart / Food / Pharma"]
  DISC --> PROD["Product detail"]
  PROD --> CART["Cart<br/>BAG"]
  CART --> PAY["Payment"]
  PAY --> REC["Receipt"]
  REC --> TRACK["My Orders / Track"]
  TRACK --> RATE["Rate / feedback"]
  RATE --> REWARD["FaazioCoins"]
  REWARD --> HOME
```

---

## 2.19 Landing page — seller application

The public `/sell-with-us` page offers a concise title and the complete two-step seller application.
It does not verify the mobile number with OTP; all KYC is provided directly in the form.

```mermaid
flowchart TD
  START([Open /sell-with-us]) --> BUSINESS["Step 1 · Business & shop details<br/>Owner, phone, email, shop card, pin → state · district"]
  BUSINESS -->|Continue to KYC and bank| KYC["Step 2 · Owner PAN, licence & bank<br/>PAN, licence, bank, passbook"]
  KYC --> TIER["Auto-select lowest-commission tier<br/>Wait for every document upload"]
  TIER -->|Submit application| PUBLIC{"Public gateway accepts application?"}
  PUBLIC -->|Yes| RECEIVED["Application received<br/>Seller reference"]
  PUBLIC -->|"409 application_already_exists"| ALREADY["Application already submitted<br/>shop name + status +<br/>the field that collided<br/>+ masked phone to sign in with"]
  PUBLIC -.->|Validation / upload / gateway error| KYC
```

| Step / control | Fields and action |
|---|---|
| Step 1 · Business & shop details | Owner name, 10-digit owner mobile, contact email; shop vertical (FA MART / Food / Pharma), shop name, 10-digit shop phone with a **Same as owner number** tick, a read-only shop address filled by the map pin, live root category + direct-child sub-category, and at least one shop photo (up to five). The pin is matched to a live state + district by name (folded/loose) and shown as **Serviceable area**; when the district name matches no master row the app shows inline state + district pickers under the map (state pre-seeded from the pin) instead of submitting a guessed code |
| Continue to KYC and bank | Validates the business, shop, category, location/area and shop-photo fields before moving to step 2 |
| Step 2 · Owner PAN, licence & bank | PAN, the vertical licence number + private document (FSSAI for Food, drug licence for Pharma, optional certificate for Mart), bank beneficiary/name/account (6–20 digits) and IFSC (11-character bank format, e.g. `HDFC0001234`), and the mandatory passbook image. State and district are not re-asked — they come from the pinned shop |
| Rate card | The lowest-commission live contract tier is auto-selected and shown read-only (name, commission %, settlement days), with a retry when the catalogue cannot be read; **Submit** stays disabled until a tier loads |
| Document uploads | Licence and passbook images upload to `POST /public/media/kyc`; **Submit** stays disabled while an upload is in flight, and after a failed upload until it is retried |
| Submit application | Sends the application to `POST /public/sellers` with `source: "web"` and `otpVerified: false`; no Firebase, OTP or bearer token. Submitting accepts the Terms of Service, Seller / Partner Agreement and content licence (the form carries no agreement tick-boxes). The owner phone is stored canonical `+91XXXXXXXXXX` (`0197`) |
| Application already submitted | A second submit for a number or email that already has a `PENDING_REVIEW` / `ACTIVE` / `SUSPENDED` application returns `409 application_already_exists` with the shop name, status, masked phone and `matchedField` (`phone` / `email` / `both`); the page replaces the form with a card naming the shop, the status and **which field is already taken** (the email case also shows the existing application's masked number), plus **Sign in to Seller Console to manage or add a shop →** (`https://app.faazio.com/seller/stores`, the only surface that can add a shop to an existing account) and **Use a different email** / **Use a different phone number** — which returns to Step 1 with that input cleared and focused — so the owner either adds their shop in the console, changes that field, or signs in to the app with the masked number to see status or upload requested documents. Nothing new is written; a `REJECTED` application is promoted back to `PENDING_REVIEW` instead, matched by the owner account, then the owner phone's trailing 10 digits (a row recorded before `0197` in another format still matches), then the contact email |
| Application received | Shows the seller reference after a successful server response; errors remain inline and are not presented as success |

Private passbook/licence documents are posted as raw bytes to `POST /public/media/kyc`, which stores a `PRIVATE` KYC asset under a generated applicant owner id and returns only the key + asset id. Shop photos are stripped of EXIF/GPS in the browser and uploaded through `/media/avif`. Every category, geo, tier, upload and submission uses the live gateway; no fixture or fake response is used.

---

# 3. Partner Web Portal — complete flows

The portal is one Next.js app with three role-based consoles. The first screen is always `/login`; after sign-in the user is routed to the console that matches their role.

## 3.1 Role sign-in & routing

```mermaid
flowchart TD
  LOGIN["/login<br/>email + password"]
  ROLE{"Role after sign-in"}
  SEC["/security<br/>change temporary password"]
  HUB["/seller/orders<br/>seller console"]
  DIST["/admin/district"]
  SUPER["/admin/super"]
  INV["/accept-invite<br/>seller team"]
  INVA["/accept-invite/admin<br/>district admin"]

  LOGIN -->|"Sign in"| ROLE
  ROLE -->|"SELLER"| HUB
  ROLE -->|"DISTRICT_ADMIN"| DIST
  ROLE -->|"SUPER_ADMIN"| SUPER
  LOGIN -.->|"Temporary password"| SEC
  SEC -->|"Password changed"| ROLE
  INV -->|"Set password"| HUB
  INVA -->|"Set password"| DIST
```

| Screen | Control | Action |
|---|---|---|
| `/login` | Email, Password, **Show/Hide** | Enter credentials |
| `/login` | **Sign in** | Authenticate and route by role |
| `/login` | Remember me | Persist the session |
| `/security` | New password + confirm | Replace a temporary password |
| `/accept-invite` | Set password | Activate a seller-team account |
| `/accept-invite/admin` | Set password | Activate a district-admin account |

> A seller attempting to use the native seller app with a non-seller role sees the same generic error as a wrong password (no role disclosure).

## 3.2 Seller console navigation

The seller sidebar changes slightly by shop sector: **Food** shops get a **Menu** editor; **Mart / Pharma** shops get **Offers** instead.

Business Hub, Analytics, Inventory, Promotions, Stores and Platform fee are **not in the navigation**
(left sidebar or the hamburger/`/seller/explore` grid); their routes still render, but no menu entry
links to them. `Pricing` is labelled **Price history**.

```mermaid
flowchart TD
  CAT["Catalog"]
  OPS["Operations"]
  GROW["Growth"]
  ACC["Account"]

  CAT --> PROD["Products<br/>/seller/products"]
  CAT --> PRICE["Price history<br/>/seller/pricing"]
  CAT --> MENU["Menu (Food)<br/>/seller/menus"]
  CAT --> OFFERS["Offers (Mart/Pharma)<br/>/seller/offers"]

  OPS --> ORD["Orders<br/>/seller/orders"]
  OPS --> RX["Prescriptions (Pharma)"]
  OPS --> PAYM["Payments<br/>/seller/payments"]

  GROW --> ADS["Ads — prepaid CPC wizard<br/>/seller/ads"]

  ACC --> REV["Reviews"]
  ACC --> SET["Settings"]
  ACC --> SUP["Support"]
```

| Group | Page | Purpose |
|---|---|---|
| Catalog | **Products** | Product list — one card per product group (options collapse, search keeps the whole group, **Show N options** expands the packs), add/edit, delete group, trash |
| Catalog | **Price history** | Prices / price updates / price-change history |
| Catalog | **Menu** (Food) | Dish sections, sub-categories, publish |
| Catalog | **Offers** (Mart/Pharma) | Product-first offers surface |
| Operations | **Orders** | Live order board + order detail |
| Operations | **Prescriptions** (Pharma) | Prescription queue |
| Operations | **Payments** | Payouts / settlements |
| Growth | **Ads** | 3-step prepaid CPC wizard (placements → products → budget) + campaign board; views free, pay per click (banners are not sold to sellers) |
| Account | **Reviews** | Customer reviews / replies |
| Account | **Settings** | Profile (incl. signed-in devices), bank & shop (incl. weekly/monthly **payout cycle**), notifications (low stock, SLA breach, campaigns), sub-users, security |
| Account | **Support** | Help centre |

### Additional seller routes (reached from the pages above)

| Route | Reached from |
|---|---|
| `/seller/orders/[id]` | Orders board → order row |
| `/seller/order-history` | Orders / dashboard |
| `/seller/products/new` | Products → **Add product** (one page: Sub-category → Basics → Pack & price; the Category sheet has a search box; a Store picker appears only when the seller has more than one live store, and none links to Stores); `/seller/products/new?variantOf=<productId>` from a card's **Add another size** |
| `/seller/products/[id]/edit` | Products → edit |
| `/seller/products/trash` | Products → trash |
| `/seller/fee-history` | Platform fee page → history (page no longer in the menu) |
| `/seller/notifications` | Header bell |
| `/seller/outlet-info` | Stores page → outlet (page no longer in the menu) |
| `/seller/restaurant-status` | Orders / dashboard (rush control) |
| `/seller/rush-hour` | Dashboard / restaurant status |
| `/seller/onboarding` | Stores → **Create your shop** (only when the account has none) |
| `/seller/explore` | Hamburger menu (all seller shortcuts) |

## 3.3 Seller order lifecycle

```mermaid
flowchart LR
  NEW["NEW"]
  ACCEPTED["ACCEPTED (preparing)"]
  PACKED["PACKED"]
  OUT["OUT_FOR_DELIVERY"]
  DELIVERED["DELIVERED"]
  REJECTED["REJECTED"]

  NEW -->|"Accept"| ACCEPTED
  ACCEPTED -->|"Mark Packed (triggers dispatch)"| PACKED
  PACKED -->|"Rider scans Pickup QR"| OUT
  OUT -->|"OTP / handover"| DELIVERED
  NEW -->|"Reject (refund)"| REJECTED
```

| Screen | Control | Action |
|---|---|---|
| Orders board | Tabs by status | Filter the board |
| Orders board | Auto-refresh | 6 s live poll — new orders appear without a reload |
| Orders board | **Accept** | NEW → ACCEPTED (preparing), stamps `accepted_at` |
| Orders board | **Mark Packed** | ACCEPTED → PACKED, triggers dispatch (blocked while a rider is assigned) |
| Orders board | **Reject** | Choose a reason → NEW → REJECTED, refunds |
| Orders board | **Pickup QR** | Mint a short-lived QR for the rider |
| Orders board | **Print** | Print the order/packing slip |
| Order detail | Status actions | Advance PACKED → OUT_FOR_DELIVERY → DELIVERED |

> Accepting an unpaid order is blocked (`payment_pending`). The pickup QR only works once a rider is allocated.
> In the native seller app a newly arrived order rings the phone (native alarm bridge) until the NEW queue empties.
> The rider app's **Arrived at store**, pickup-QR scan and OTP handover are geofenced server-side: beyond
> `DELIVERY_GEOFENCE_MAX_METERS` (default 250 m) from the stop the gateway answers `422 geofence_too_far`
> with the distance, and a refused handover does not consume the OTP attempt. The rider app beats its
> position immediately before each gated action, and its heartbeat/tracking lifecycle is mounted once at
> the app root, so presence survives page changes. Setting the variable to `0` disables the gate.
> A new offer alerts with a vibration and the offer chime; both are toggles on the rider **Settings** page.

## 3.4 Seller catalog workflows

```mermaid
flowchart TD
  PROD["Products list"] --> NEW["New product"]
  NEW --> LIVE{"Live store available?"}
  LIVE -->|"Yes"| FORM["Category → Basics → Pack & price"]
  LIVE -->|"No · Open Stores"| STORE["Stores · turn on a store"]
  STORE -.-> LIVE
  FORM --> SUBMIT["Submit for review"]
  PROD --> EDIT["Edit product"]
  PROD --> TRASH["Trash / restore"]
  MENU["Menu (Food) + bottom-right Menu button"] --> JUMP["Jump to Menu Category<br/>All items · section · sub-category"]
  MENU --> SEC["Create section"]
  SEC --> LEAF["Leaf sub-category"]
  LEAF --> DISH["Add dish: Add photo tile + Dish name<br/>Veg / Non-Veg / Egg + Price + Category picker"]
  DISH --> EXTRAS["+ Add Half / Full or Extras<br/>sizes · paid extras slide-over"]
  EXTRAS --> MORE["More options ▾ (closed)<br/>Description · MRP · Hours · Storefront · Jain/Vegan · Cuisine · Filter tags · Edit translations"]
  MORE --> PUB["Save Draft / Publish Dish"]
  OFFERS["Offers (Mart/Pharma)"] --> OFF["Create offer"]
  OFF --> LINK["Link products"]
  PRICE["Price history"] --> UPD["Update price"]
  ADS["Ads — 3-step wizard"] --> PLACE["1 · Pick placements<br/>Home · Mart · Deals"]
  PLACE --> PROD2["2 · Pick own products<br/>category / subcategory / search"]
  PROD2 --> BUD["3 · Budget + wallet top-up<br/>₹0 views · CPC per click"]
  BUD --> LIVE2["Launch → /ads/live serves"]
  LIVE2 --> BILL["Free deduped view · billable click<br/>wallet debit · EXHAUSTED at budget"]
  ADS --> RAILS["Product rails (seller)"]
  BANNERS["Banners (super admin)"] --> SURFACES["Home · Mart · Food · Pharma"]
  SURFACES --> SDUI["SduiHeroBand — one SDUI pipeline (0153)"]
```

| Workflow | Steps / controls |
|---|---|
| Add product | Products → **New** → pick a live store, then one page: Category (searchable sheet), Basics, Pack & price → Submit for review. Offline stores are not selectable; if none are live, **Open Stores** links to the store controls. A stale saved selection falls back to the active live store or the first live store. One cover photo only (it is the customer app's product image); return/refund policy is not a product field and is not asked for. Each pack row carries an **In stock** checkbox instead of a quantity. Two pack rows with the same size (`1 L` = `1 l`) are marked **Duplicate pack size** and block submit; a gateway `409 duplicate_variant_label` on save shows that message under the pack cards instead of a generic error. Basics: English **Product name**, then the **Product name (Tamil)** box directly under it — it fills itself from the English name (250 ms debounce → `GET /transliterate`) with up to four alternative-spelling chips; typing in it stops the auto-fill. The **Description (Tamil)** box fills the same way from the English description (typing in it stops the fill) |
| Edit product | Products → row → **Edit** → save (**Name (Tamil)** sits under **Name**, same live fill; a saved Tamil description is kept, not overwritten) |
| Trash | Products → **Trash** → restore or delete forever |
| Menu creation (Food) | Menu → **Menu** (bottom-right pill, above the tab bar) → **Jump to Menu Category** sheet (All items / section / sub-category with dish counts) → a board section header's **+ Add** (section pre-selected) or **Add dish** → one screen: **Add photo** tile + **Dish name** (category-matched placeholder) → **Veg / Non-Veg / Egg** colored-dot pills + **Price (₹)** → single **Category** picker (+ leaf quick-pick chips) → **+ Add Half / Full or Extras** slide-over (`2 sizes · 1 extra` chips) → **More options ▾** (Description, MRP / Strike-off price, **Follows shop hours** pill, Storefront section, **Jain / Vegan** chips, Cuisine prefilled from the shop's most-used cuisine, Filter tags, Edit translations) → **Save Draft** / **Publish Dish**. Each board card shows its category badge, up to 3 spec badges and `+N paid add-ons` |
| Dish specifications (facets) | In the dish drawer, **More options ▾ → Filter tags**: each remaining facet group renders its **filter tabs** (`All` + each `parentFilterTab`) → tick **option cards** (the name in the console's language + the English label beneath it, icon, tick/radio) → the selected-spec strip names each pick and removes it in one tap. The search matches all five names and the keywords. The dish name auto-tags matching options with an *Auto-detected* badge. The taxonomy's **Dietary Preference** group is governed by the Row 2 pills (Jain/Vegan are separate *Extra dietary tags* chips). Optional, never prices the dish |
| Add-ons | Menu/dish → **+ Add Half / Full or Extras** slide-over → tick existing or **+ Quick Create Add-On** → create / link / review |
| Offers (Mart/Pharma) | Offers → create → link products → publish |
| Price history | Price history → product → update price (change log beside it) |
| Ads (seller) | Ads → 3-step wizard: pick the 3 rails (each with a mobile-context preview) → pick own products (category/subcategory/search) → set a budget and top up the prepaid wallet → **Launch**; the board shows Views (free), Clicks, CTR, chat budget, revenue (banners are not sold to sellers) |
| Banners (super admin) | Growth → **Banners** → surface (Home · Mart · Food · Pharma) → upload any poster, then **drag + zoom** it in the fixed 7:2 crop frame (1600×457 WebP) → optional window (blank = until replaced) → **Publish** — image-only, no CTA/coupon, the only banner pipeline (`GET /sdui/layout`). Publishing replaces the surface's hero: any other hero in that layout is evicted, so the poster you publish is the one that renders. Every slide is canonicalised on publish (legacy `api.faazio.com/assets/…` or `img.faazio.in` → `img.faazio.com`) and `images.unsplash.com` seed art is stripped, so the app's Home hero shows a real authored slide when one exists and otherwise the published layout hero |
| Layout history | Growth → **Layout history** → surface (+ optional district) → inspect the live pointer → **Restore** an older version |

## 3.5 District admin console

A district admin runs one district. The sidebar groups reflect the operational focus.

```mermaid
flowchart TD
  D["District Dashboard"]
  D --> OV["Overview"]
  D --> SUP["Supply"]
  D --> GR["Growth"]
  D --> OP["Operations"]

  SUP --> SELL["Sellers"]
  SUP --> CUST["Customers"]
  SUP --> RIDER["Delivery partners"]
  SUP --> PRODS["Products"]
  SUP --> LQ["Listing queue"]
  SUP --> AQ["Add-on queue"]
  SUP --> FEE["Fee change requests"]
  SUP --> PA["Pricing audit"]

  GR --> FEST["Festival"]
  GR --> CONTENT["Content"]
  GR --> COUP["Coupons"]

  OP --> ORD["Orders monitor"]
  OP --> ALLOC["Manual allocation"]
  OP --> DPAY["Delivery payouts"]
  OP --> BLOOD["Blood bank"]
  OP --> SUPP["Support"]
  OP --> ANA["Analytics"]
  OP --> AUDIT["Audit log"]
  OP --> SET["Settings"]
```

| Group | Page | Purpose |
|---|---|---|
| Overview | **Dashboard** | District GMV, sector mix, alerts, campaigns |
| Supply | **Sellers** | Seller roster / review (`/sellers/[id]`) |
| Supply | **Customers** | Customer lookup |
| Supply | **Delivery partners** | Rider roster |
| Supply | **Products** | District product catalog |
| Supply | **Listing queue** | Approve new listings |
| Supply | **Add-on queue** | Approve add-ons |
| Supply | **Fee change requests** | Approve platform-fee changes |
| Supply | **Pricing audit** | Flag pricing issues |
| Growth | **Festival** | Festival campaigns |
| Growth | **Content** | District content |
| Growth | **Coupons** | District coupons |
| Operations | **Orders monitor** | Live district orders |
| Operations | **Manual allocation** | Assign riders manually |
| Operations | **Delivery payouts** | Rider payouts |
| Operations | **Blood bank** | Blood donor operations |
| Operations | **Support** | Support queue |
| Operations | **Analytics** | District analytics |
| Operations | **Audit log** | Change history |
| Operations | **Settings** | District settings |

### 3.5.1 Seller application review (`/admin/district/sellers/[id]`)

```mermaid
flowchart TD
  R["District admin → Sellers → open application"] --> D{"Review"}
  D -->|"Verify on each KYC row"| VD["Document verified"]
  D -->|"Edit (Registered details)"| ED["Correct GSTIN/PAN/address and payout bank name / IFSC / holder"]
  ED --> RV["Compliance re-runs on save"]
  D -->|"Verify KYC & activate"| CK{"Compliance FAILED?"}
  CK -->|"Yes"| BLK["Activation blocked + reason shown on Decision card"]
  BLK --> ED
  CK -->|"No"| ACT["Seller ACTIVE + one-time login credential"]
  D -->|"Reject"| REJ["REJECTED with reason"]
  D -->|"Suspend"| SUS["SUSPENDED"]
```

| Control | Effect |
|---|---|
| **View** (per KYC row) | Opens the document in an in-page preview dialog (image contained at full size, PDF embedded) instead of a new tab |
| **Verify** (per KYC row) | Verifies that document (`POST /sellers/{id}/verify-doc/{docType}`) |
| **Request** (per KYC row) | Asks the applicant to re-upload that document |
| **View certificate** (shop card) | Same in-page preview dialog for the shop licence |
| Shop photo thumbnail | Opens the preview dialog on that photo, with prev/next across the shop's gallery |
| **Request re-upload** (shop card) | Asks the applicant to re-upload the shop licence — `FSSAI` for Food, `SHOP_LICENSE` for Mart, `DRUG_LICENSE` for Pharma — with `storeId: <that shop>` so the fulfilled file lands on the shop row the card renders |
| **Request new photos** (shop card) | Asks for fresh shop photos (`SHOP_PHOTO`, targeted at that shop); the upload is appended to the shop's gallery |
| **Edit** (Registered details) | Corrects GSTIN/PAN/address and the payout bank name, IFSC and account holder; the account number stays masked |
| **Save details** | Always clickable (the field-level error shows on click). Validates the GSTIN (15 chars + checksum; blank allowed) and IFSC (11 chars, e.g. `HDFC0001234`) format, then saves the profile and, if changed, the payout account; compliance is recomputed immediately |
| **Verify KYC & activate** | Re-runs compliance, then activates and returns the one-time seller login; refused with the reason if a check is still `FAILED` |
| **Reject** / **Suspend** | Rejects (seller can resubmit) or suspends (listings go offline) with a reason |

## 3.6 Super admin console

A super admin governs the whole platform.

```mermaid
flowchart TD
  S["Command Center"]
  S --> OV["Overview"]
  S --> GOV["Governance"]
  S --> SUP["Supply"]
  S --> GR["Growth"]
  S --> OP["Operations"]

  GOV --> DA["District admins"]
  GOV --> CRED["Credentials"]
  GOV --> CFG["App config"]
  GOV --> USERS["Users"]
  GOV --> COV["District coverage"]

  SUP --> SELL["Sellers"]
  SUP --> FEE["Fee change requests"]
  SUP --> RIDERS["Delivery partners"]
  SUP --> PRODS["Products"]
  SUP --> GST["GST rates"]
  SUP --> CATS["Categories"]
  SUP --> FMASTER["Food master"]

  GR --> FEST["Festival"]
  GR --> COUP["Coupons"]
  GR --> ADS["Ads"]
  GR --> SDUI["App layout"]

  OP --> ANA["Analytics"]
  OP --> VISITS["Product visits"]
  OP --> ORD["All orders"]
  OP --> ALLOC["Manual allocation"]
  OP --> MPAY["Manual payouts"]
  OP --> DPAY["Delivery payouts"]
  OP --> REW["Rewards"]
  OP --> AUDIT["Audit log"]
  OP --> COVERAGE["Coverage"]
  OP --> SET["Settings"]
```

| Group | Page | Purpose |
|---|---|---|
| Overview | **Command center** | Global GMV, sector mix, district matrix, alerts |
| Governance | **District admins** | Roster + invite hand-over. **Assign admin** opens a drawer with one **searchable district dropdown** (filter by name or code; the old state/district filter is gone); the invite is **emailed** to the admin and the link is still offered for copying, and **Resend** mails a fresh link. The **Access** column strikes a vertical that is switched off for the district and shows that district's count of customers who saw the unavailable notice |
| Governance | **Hierarchy** | Delegated super/zonal sub-admins. **New sub-admin** drawer: name, email, temporary password, role, optional district limitation, optional end date, optional limits (`maxSubAdmins`, payout ₹), and a capability matrix (role defaults locked, owner-only disabled). Row actions: edit, pause/resume, remove (inline confirm), permission history |
| Governance | **Approvals** | Maker–checker queue: actions over a delegated admin's limit wait here; **Approve** replays the request on the gateway, **Reject** discards it, each with an optional note. Tabs: waiting / approved / rejected / all |
| Governance | **Team** (district) | District admin creates `DISTRICT_SUB_ADMIN` rows inside their own district with the same drawer, matrix and limits |
| Governance | **Credentials** | One table for every portal login **and** every seller that still has none (**No login yet** / **Awaiting approval**), under the **Sellers** / **Admins** / **Trash** tabs with one search (shop, owner, phone, email) and one **Filter** popover (state, district). **Create credential** opens one sheet: a seller is minted through the approval provisioner, a district admin with a generated temporary password, and both end in the **Credential ready** dialog. A row offers **View** (masked password, **Show/Hide**, **Copy**), **Reset** (which opens the same ready dialog with the new password), and a `•••` menu with **Activate/Deactivate** and **Delete** (7-day Trash) |
| Governance | **App config** | Global app configuration |
| Governance | **Users** | Find any customer |
| Governance | **District coverage** | Create/edit districts (`/districts/[code]`) |
| Supply | **Sellers** | Global seller directory, read live from `GET /sellers` on open, on tab focus and from the toolbar **Refresh** (a failed read keeps the rows and shows a retry banner); the search box matches business name, **contact phone** (any formatting — `+91`, spaces or dashes are ignored) and **email** as well as district/state; each row shows the contact line under the name, its **Category**/**Sub-category** column (the account's first shop, whatever its app) and its **View** opens the seller ledger (`/admin/super/sellers/[id]`); an `ACTIVE` seller whose portal login was skipped carries a **No portal login** warning badge with the exact `loginBlockReason` under it, plus **Retry Login** (the retry sheet, normally an alternate email) and **Assign / Reassign Login** (one confirmation, then `POST /sellers/{id}/provision-login` with `forceOverride: true`, which moves the login that already holds the contact email to this seller and opens the credential card); a seller awaiting purge shows a **Scheduled for deletion** badge with its remaining live orders |
| Supply | **Fee change requests** | Global fee approvals |
| Supply | **Delivery partners** | Global rider directory |
| Supply | **Products** | Global catalog with counted **Pending review / Changes requested / Active / Rejected / Delisted / Trash / All** tabs, group search + sector/store filters, 25/50 pagination, expandable pack rows and inline **Approve / Request changes / Reject / Delist / Delete**; the review dialog edits live listings and lists each pack's selling price against its MRP |
| Supply | **GST rates** | Tax slab master |
| Supply | **Categories** | Taxonomy + header labels |
| Supply | **Food master** | Atomic cuisine taxonomy, carousel map, store rules, sample dishes |
| Growth | **Festival / Coupons** | Global campaigns |
| Growth | **Ads** | Self-serve CPC rate card (per placement + sector), seller wallets and every prepaid campaign |
| Growth | **Banners** | One poster per surface (Home / Mart / Food / Pharma) |
| Growth | **App layout** | Section rails: English/Tamil titles, see-all CTA, sort, IST windows, district scope, searchable ACTIVE-product picker, fill mode, rail limit, distance/sponsored settings and campaigns; a live phone canvas compiles the unsaved draft against the live catalog (`POST /admin/sdui/preview`); **Publish Live** single-flights the Mongo section save + Postgres widget publish, uses the confirmed response, and shows explicit failure banner/toast; **Header & tiles** edits surface/search colour, status bar, rotating hints and sector tiles |
| Operations | **Analytics** | Platform analytics |
| Operations | **Product visits** | Daily customer-app visits per day + per-store views vs orders |
| Operations | **All orders** | Every order (`/orders/[id]`) |
| Operations | **Manual allocation** | Cross-district rider assignment |
| Operations | **Manual payouts / Delivery payouts** | Payout operations |
| Operations | **Rewards** | FaazioCoins configuration — per-app earn rates (Mart/Food/Pharma), the redeemable app, streak milestones, discount card, achievers |
| Operations | **Audit log / Coverage / Settings** | Governance + config |

### 3.6.1 Seller ledger (`/admin/super/sellers/[id]`)

Reached from **Sellers → View**. Everything on it is a live gateway read; nothing is seeded.

```mermaid
flowchart TD
  LIST["Super admin · Sellers list"] -->|"View"| LEDGER["Seller ledger"]
  LEDGER --> DEVICES["Signed-in devices<br/>device · signed in as · signed in · last active · expires<br/>badge = total signed in"]
  LEDGER --> WIN["Window: Today · 7 days · 30 days"]
  WIN --> KPIS["Orders, gross sales, platform fee,<br/>seller net, avg orders/day, views → orders"]
  LEDGER --> CHART["Gross sales + orders per IST day"]
  LEDGER --> VIS["Customer visibility<br/>show name & address · or Faazio store"]
  LEDGER --> FEES["Store platform fee → Edit fee"]
  LEDGER --> SHOPS["Shop submitted in step 1<br/>name · phone · hours · address · pin · diet<br/>category binding · licence · Edit · Approve/Reopen"]
  SHOPS -->|"PUT /seller/stores/id"| LEDGER
  SHOPS -->|"PATCH /sellers/id/stores/storeId"| LEDGER
  LEDGER --> PRODUCTS["Products: category · price · sort<br/>views vs orders per product"]
  LEDGER --> PAYOUT["Seller balance + Mark as paid<br/>(manual payout ledger)"]
  DEVICES -->|"GET /admin/sellers/id/devices"| LEDGER
  VIS -->|"PUT /admin/seller-stores/id/customer-visibility"| LEDGER
  FEES -->|"PATCH /sellers/id/platform-fee"| LEDGER
  PAYOUT -->|"record payout"| LEDGER
```

| Control | What it does | Endpoint |
|---|---|---|
| View (on Sellers row) | Opens this ledger for that seller | — |
| Shop submitted in step 1 | One card per shop on the account — the app, the bound root and sub-category, the licence number, the verdict and its own **Approve** (publishes this shop alone; disabled with the reason for a Food shop whose FSSAI number is not 14 digits), **Reopen** (a rejected shop back to review) and **Edit**, a dialog that corrects any field of that shop: shop name, phone, opening/closing time, address, map pin, the Food diet (Pure Veg / Non-Veg / Veg & Non-Veg), root + sub-category over the live taxonomy, and the licence number + certificate. The licence row carries each shop's licence as an editable field for **every** brand — the number (14 digits for FOOD, the state's own shape for a Mart registration certificate and a drug licence) + **Upload certificate** + **Save licence**, with **Upload certificate** on the row replacing the file at once with the stored number — alongside **Preview** and **Request re-upload** | `PUT /seller/stores/{id}`, `PATCH /sellers/{id}/stores/{storeId}` |
| Signed-in devices | One row per live sign-in of the seller's portal logins (web portal or seller app): coarse device label, the email it signed in as, signed in / last active / expiry; the header badge is the live count and a signed-out session drops off the next poll | `GET /admin/sellers/{id}/devices` |
| Today / 7 days / 30 days | Rolling IST-day window for every figure | `GET /admin/sellers/{id}/ledger?days=` |
| Customer visibility | One switch per store: on shows the seller name + registered address in the customer app; off shows **"Faazio store"** with no address | `PUT /admin/seller-stores/{id}/customer-visibility` |
| Edit fee | Dialog → saves the store's platform fee % | `PATCH /sellers/{id}/platform-fee` |
| Category / Price / Sort | Filters the product table client-side | — |
| Payout board | Live: re-polls itself while the tab is visible (304s while unchanged), so it needs no refresh button | `GET /admin/seller/payouts` |
| Mark as paid | Records a manual payout against the seller's balance; the board revalidates at once | payouts ledger |
| Payout cycle line | Read-only; the seller sets it in their portal | `GET /seller/payout-cycle` |
| Delete seller | Confirmation sheet fed by the deletion preview (catalogue counts, live orders in flight, unsettled payout / ad wallet). No live order → the seller is erased at once; live orders → the account is parked as **Scheduled for deletion** (stores hidden, catalogue blocked) and purged when the last order ends. Receipts and tax/payout rows are detached, never erased | `GET /sellers/{id}/deletion-preview`, `DELETE /sellers/{id}` |
| Cancel deletion | Returns a parked seller to its previous live state and publishes its stores again | `POST /sellers/{id}/cancel-deletion` |

**Product visits** (`/admin/super/product-views`) shows the marketplace daily visit count with the
same Today / 7 days / 30 days chips, plus each store's views, orders and views → orders. The customer
app reports one visit per signed-in customer per product per IST day when a product page opens; the
seller's ledger shows those same views next to the orders they produced.

## 3.7 Invite acceptance

```mermaid
flowchart TD
  MAIL["Invite link"] --> SELLINV["/accept-invite"]
  MAIL --> ADMININV["/accept-invite/admin"]
  SELLINV --> SETPW["Set password"]
  ADMININV --> SETPWA["Set password"]
  SETPW --> HUB["Seller console"]
  SETPWA --> DIST["District admin console"]
```

| Link | Who | After setting password |
|---|---|---|
| `/accept-invite` | Seller team member | Seller console (`/seller/orders`) |
| `/accept-invite/admin` | District admin | District console (`/admin/district`) |

## 3.8 Portal end-to-end journey

```mermaid
flowchart LR
  L["Login"] --> R{"Role"}
  R -->|"Seller"| ORD["Orders board"]
  ORD --> ACC["Accept / Pack / Pickup QR"]
  ACC --> SHIP["Dispatch + track"]
  ORD --> CAT["Catalog / price history"]
  ORD --> PAY["Payments"]
  R -->|"District admin"| DIST["District dashboard"]
  DIST --> DSELL["Review sellers / queues"]
  DIST --> DORD["Orders monitor / allocation"]
  R -->|"Super admin"| SUPER["Command center"]
  SUPER --> GOV["Districts / credentials / coverage"]
  SUPER --> GLOBAL["Global catalog / GST / content"]
```

---

# 4. Cross-surface order lifecycle

One order touches all surfaces. This is the single most useful diagram to share with a client because it shows how the customer's tap becomes a seller task and a delivery job.

```mermaid
flowchart LR
  C1["Customer<br/>adds to cart"] --> C2["Customer<br/>pays / COD"]
  C2 --> G["Gateway creates order"]
  G --> S1["Seller sees NEW order"]
  S1 -->|"Accept"| S2["ACCEPTED<br/>preparing"]
  S2 -->|"Mark Packed"| P2["PACKED<br/>ready for pickup"]
  P2 -->|"Pickup QR scanned"| D1["Rider picks up"]
  D1 --> S3["OUT_FOR_DELIVERY"]
  S3 --> D2["Rider delivers"]
  D2 --> C3["Customer sees DELIVERED<br/>receipt + invoice"]
  C3 --> C4["Customer rates / feedback"]
  S1 -->|"Reject"| X["REJECTED + refund"]
  P2 --> A["Admin monitors order / payouts"]
  D1 --> A
```

| Stage | Customer sees | Seller sees | Admin sees |
|---|---|---|---|
| Order placed | Payment confirmation / receipt | New order rings + appears on the live board | Order monitor |
| Accepted | Live status updates | ACCEPTED (preparing) | Live order state |
| Packed | "Preparing" | PACKED + Pickup QR | Delivery job / allocation |
| Picked up | "Out for delivery" | OUT_FOR_DELIVERY | Delivery job + route |
| Delivered | Receipt + invoice | DELIVERED | Completed order |
| After delivery | Rating / feedback / coins | Review in Reviews page | Audit + analytics |
| Exception | Refund / support | Reject / return | Refund / audit + stale-order alert |

---

# 5. Quick-reference button inventory

## 5.1 Customer app — every major screen

| # | Screen | Buttons / controls you can tap |
|---|---|---|
| 1 | Onboarding | Next, Skip (→ Login phone step), Get Started (→ Login) |
| 2 | Login — phone | +91, number field (digits only, 10 max, live n/10 counter), Send code, recent-number chip, **Skip** (→ Location), X (when pushed) |
| 3 | Login — OTP | 6-digit input, Verify, Resend, **Skip** (→ Location) |
| 4 | Login — name (new accounts only) | Name field, Continue |
| 5 | Language | English, Tamil, Continue |
| 6 | Location primer | Allow location access, Enter location manually, Open settings |
| 7 | Location search | Search field, Use my current location, suggestion rows |
| 8 | Home | Location row, Mart, Food, Pharma, Search bar, product/store/deal cards, bottom tabs |
| 9 | Category drill-in | Sub-category rows |
| 10 | Vendor details | Header search icon, **Search in {vendor name}** box, product cards, View All, Rate |
| 11 | Product detail | Gallery, variants, Add to cart / + / −, Heart, Write review, View vendor, Upload prescription |
| 12 | Search | Search field, Filters, sort options, facet chips, Clear all, Apply |
| 13 | Cart — BAG | Item checkboxes, + / −, delete, category tabs, coupons, streak card, Clear cart, Continue |
| 14 | Payment options | Delivery/Pickup, address card, UPI app, Cash on Delivery, coins, Pay ₹X, Back |
| 15 | Payment status | (waiting state) |
| 16 | Payment failed | Retry, choose another app |
| 17 | Receipt | Track order, Continue shopping |
| 18 | Payment return | View order, Verify again, Go to My Orders, Continue shopping |
| 19 | My Orders | Status sheet, app rail, sort/filter, View Details, Invoice, Rate vendor, bell |
| 20 | Order details | Call delivery partner, Rate vendor, Rate order, Invoice, Pay remaining, Support |
| 21 | Rate vendor | Stars, comment, Submit |
| 22 | Rate product | Stars, comment, Submit |
| 23 | Order feedback | Stars, comment, Submit / Update feedback |
| 24 | Favourites | All/Mart/Food/Pharma, sort, heart, product |
| 25 | FaazioRewards | Coins balance (no 'i' sheet), ledger, discount card |
| 26 | Notifications | Notification rows |
| 27 | My Account | Burgundy hero band (no title — name is the heading, white Edit pill at the far right of the identity row, bell, identity, discount-streak card with **My coins** + Order now), all menu rows, Log out (guest: Sign in card + gated Orders/Favourites/Coins rows) |
| 28 | My Profile | Profile rows / edit |
| 29 | Addresses | Deliver here, Edit, Delete, tag, pin, default, Save |
| 30 | Language (profile) | English, Tamil, Save |
| 31 | Delete account | Confirm steps |
| 32 | Request data deletion | Data categories, Submit |
| 33 | Prescription | Camera, Choose photos, Confirm (N), note, Continue, Delivery/Pickup |
| 34 | Blood donor | Next through 5 steps, Submit, Ask Blood |
| 35 | Sell with us | Step 1 fields + **Next**, step 2 fields + **Back to business account**, **Submit** |
| 36 | Active call | End call |

## 5.2 Seller portal — every sidebar page

| Page | Primary actions |
|---|---|
| Products | Add (choose a live store; **Open Stores** if none are live), edit, trash, restore; edit header shows a review status chip (Under review / Changes requested / Live / Rejected) with the reviewer's note as a warning callout |
| Notifications (header bell) | Open the inbox; product review rows open that listing's edit form, **Mark all read** |
| Price history | Update price, review price-change history |
| Menu (Food) | Section, leaf sub-category, one-screen dish drawer (Add photo + Dish name, Veg/Non-Veg/Egg + Price, Category picker, **+ Add Half / Full or Extras** slide-over, **More options ▾**), **Save Draft / Publish Dish**; **Menu** (floating bottom-right) opens **Jump to Menu Category**, each board section header has **+ Add**, and a **Sections** tab manages the shop's storefront sections |
| Offers (Mart/Pharma) | Create offer, link products |
| Orders | Accept (NEW → ACCEPTED), Mark Packed (→ PACKED), Reject, Pickup QR, Print, advance status; board auto-refreshes every 6 s and rings on a new order in the native app |
| Prescriptions | Review prescription, quote |
| Payments | View payouts |
| Ads | 3-step CPC wizard (placements → products → budget/top-up) + **Launch**; campaign board Views (free) / Clicks / CTR / Revenue; Pause / Resume / End |
| Reviews | Reply to review |
| Settings | Profile (incl. signed-in devices), bank & shop (incl. payout cycle), notifications (low stock, SLA breach, campaigns), sub-users, security |
| Support | Help centre |

> Analytics, Inventory, Promotions and Stores have no sidebar or hamburger entry;
> `/seller/analytics`, `/seller/inventory`, `/seller/promotions` and `/seller/stores` still render
> when opened by URL (the **Stock** tab in the mobile tab bar
> and in-page shortcuts still reach some of them). The separate Business Hub page (`/seller/hub`) is
> removed; the mobile tab bar has no Home/Analytics tab — hub mode anchors on **Products**
> (`/seller/products`), and `/seller/hub` permanently redirects to `/seller/analytics`.

## 5.3 District admin — every sidebar page

Dashboard, Sellers, Customers, Delivery partners, Products, Listing queue, Add-on queue, Fee change requests, Pricing audit, Festival, Content, Coupons, Orders monitor, Manual allocation, Delivery payouts, Blood bank, Support, Analytics, Audit log, Settings.

## 5.4 Super admin — every sidebar page

Command center, Hierarchy, Approvals, District admins, Credentials, App config, Users, District coverage, Sellers, Sell with us drafts, Fee change requests, Delivery partners, Products, GST rates, Categories (facet tags: filter tabs, reorder, `.xlsx`/CSV import that spells a missing language, `Used by N dishes` + delete confirmation, and a five-language name row — Tamil, Kannada, Hindi, Malayalam), Food master, Festival, Coupons, Ads, Banners, App layout, Layout history, Analytics, All orders, Manual allocation, Manual payouts, Delivery payouts, Rewards, Audit log, Coverage, Settings.

**Seller enquiries has left the sidebar**: the legacy landing-page enquiry queue and its
`/admin/{district,super}/seller-inquiries` pages are removed. Every application — app or landing
page — is a seller row in **Sellers**, and each row carries one source badge: **Landing Page** for a
`/sell-with-us` application or **Customer App** for the mobile one.

**Sell with us drafts** (`/admin/super/sell-with-us-drafts`) lists the customer app's half-filled
applications (`GET /seller-drafts`, bare array): owner name, masked phone, shop name, **Stopped at**
(`1 · Business account (owner, shop & address)` / `2 · Licence, bank & passbook` — the app has two
steps), and last-typed time with a **Stale** badge past 14 days. Each row opens the applicant's form
in the app's own layout (`01 Business account` → `02 Owner PAN & licence` → `03 Payout account` →
`04 Rate card`) with every question they typed, *Not answered* where they stopped, and each
attachment stamped **Captured** / **Missing** — shown inline (chevron) and in the **View form** dialog
from the same component, so the popup matches the page exactly. An `answered / total` meter sits
under the shop name. **Dismiss draft** (`DELETE /seller-drafts/{userId}`, superadmin-only) removes the
autosave of a lead that will not return — never the account or the application. Rows clear when the
applicant submits; accounts with an application that is not `REJECTED` never appear.

---

# 6. Empty / error / offline states

A complete workflow includes what happens when things go wrong. These are the user-visible states verified in code.

| Situation | What the user sees | Recovery control |
|---|---|---|
| No connection (Home feed) | "Could not load your feed" | **Try again** |
| Empty Home feed | "Nothing here yet / Check back soon" | Pull to refresh |
| Account menu fails | "Couldn't load account settings" | **Try again** |
| Location denied/blocked | Inline reason text | **Open settings** / **Enter manually** |
| Location not serviceable | Coverage gate page | Change address |
| OTP wrong | "Verification Failed" banner | **Resend** |
| OTP send/verify times out (stuck iOS reCAPTCHA) | "Verification timed out…" under Send code / in the OTP banner | **Send code** / **Resend** |
| Coupon invalid/expired | Inline coupon error | Change/remove coupon |
| Payment pending | Payment status screen | Wait / check My Orders |
| Payment failed | Payment failed screen | **Retry** |
| Distance mismatch | "You're in a different area… Continue?" | **Continue** / Cancel |
| Prescription submit fails | Inline error, stays on step | Retry |
| Seller order unpaid | Accept blocked (`payment_pending`) | Wait for payment |
| Portal session expired | 401 redirect to `/login` | Sign in again |
| Portal not configured | Diagnostic message | Retry / contact support |
| Favourites empty | "Tap the heart icon on any product…" | Browse |

> **Design rule:** while online, the app never substitutes fixture/demo data for a failed server read. Empty and error states are honest.

---

# 7. Appendix — source file map

Use this map if a flow changes and the diagram needs to be updated.

| Area | Files |
|---|---|
| Customer navigation | `client/mobile/src/navigation/AppNavigator.tsx`, `MainTabs.tsx`, `types.ts`, `FoodStack.tsx` |
| Onboarding / auth | `features/onboarding/*`, `features/auth/LoginScreen.tsx`, `features/auth/LocationScreen.tsx` |
| Home | `features/home/HomeTabScreen.tsx`, `HomeView.tsx`, `sections/*` |
| Mart / Food / Pharma | `features/ecommerce/*`, `features/food/*`, `features/pharma/*`, `features/sub-app/*` |
| Discovery | `features/catalog/*`, `features/product/*`, `features/search/*` |
| Cart / checkout | `features/cart/CartView.tsx`, `features/cart/payment/*` |
| Orders | `features/profile/MyOrdersScreen.tsx`, `OrderDetailsScreen.tsx`, `OrderFeedbackScreen.tsx`, `RateVendorScreen.tsx`, `features/product/RateProductScreen.tsx` |
| Profile | `features/profile/AccountView.tsx`, `UserDetailsScreen.tsx`, `SavedAddressesScreen.tsx`, `LanguageScreen.tsx`, `DeleteAccountScreen.tsx`, `RequestDataDeletionScreen.tsx` |
| Rewards / favourites / notifications | `features/rewards/*`, `features/favourites/*`, `features/notifications/*` |
| Notification permission | `services/notificationPermission.ts`, `state/notificationPermissionStore.ts`, `components/shared/NotificationPermissionSheet.tsx` |
| Pharmacy | `features/pharma/prescription/*`, `features/pharma/blood-donor/*` |
| Seller onboarding (mobile) | `features/seller-onboarding/SellerRegistrationScreen.tsx` |
| Account menu catalog | `data/account/accountNav.ts` (seed source; live from `GET /account-nav`) |
| Web portal nav | `client/web/platform/src/components/layout/nav.ts` |
| Portal routes | `client/web/platform/app/**/page.tsx` (seller, admin/district, admin/super, accept-invite, login) |
| Seller order lifecycle | `client/web/platform/app/seller/orders/*` + `docs/user-interaction-workflow/seller/orders/order-lifecycle.md` |
| Portal auth | `client/web/platform/app/api/auth/portal/*`, `src/lib/portal/*` |

---

## Change log

| Version | Date | Change |
|---|---|---|
| 1.200 | 21 Dec 2026 | **Super Admin Accountings gains a FILING/INTERNAL accounting basis.** The Executive summary moves to `/admin/super/accountings` (`/admin/super` redirects there) and reads on the session's active basis — **FILING** (default: only published-scope orders at adjusted totals) or **INTERNAL** (every paid order at raw totals). Owner-only `SUPER_ADMIN` switches the basis by long-pressing (500 ms) the sidebar **Accountings** item or pressing **Ctrl+Shift+B** (toast `Basis updated.`; 6px dot: green INTERNAL, grey FILING). INTERNAL adds the Adjustments / Bulk correction window / Consistency / Adjustment log panels; footer gains **Export CSV** and **Export GSTR** links on the active basis. Migration `0259`; flow documented in [seller/web-portal/accountings.md](user-interaction-workflow/seller/web-portal/accountings.md). |
| 1.199 | 17 Dec 2026 | **Delivery partners get DB-driven incentives, referrals, health/block rules and their own payment QR, with admin rider controls in the portal.** The rider **More** tab shows the active incentive rules from `GET /delivery/incentives` (progress and earned total, hidden with "Incentives paused" while restricted) instead of any hardcoded slab, and the **Feed** progress uses the same `DAILY_ORDERS` rules; the referral modal shows and shares the rider's own code and accepts a referral code (`POST /delivery/referrals/apply`). **Payment QR** prefers the rider's uploaded `upiQrUrl` over the hub QR and uploads a replacement via `/media/avif` → confirm (`QR`) → resolve → `PUT /delivery/me/upi-qr`. Rejecting 5 offers in one IST day pauses offers until the next IST midnight; `DELAY`/`ADMIN`/`OVERRIDE_ABUSE`/`FACE_MISMATCH` blackmarks lower the 0–100 health score, and `FACE_MISMATCH` or a severe penalty blocks orders 24h and restricts incentives 7d. Portal admins get **Rider controls** (`/admin/district/delivery/controls`, `/admin/super/delivery/controls`) for health, block/restrict toggles, blackmarks and incentive rules. Migration `0239`; flows documented in `docs/user-interaction-workflow/delivery/earnings/incentives-referrals.md`. |
| 1.198 | 18 Dec 2026 | **The Food dish form is one clean screen, no scrolling, and the payload is unchanged.** `/seller/menus` **Add dish / Edit dish** now opens a five-row drawer: compact **Add photo** tile + **Dish name** with a category-matched placeholder; colored-dot **Veg / Non-Veg / Egg** pills (the one dietary source of truth, mirroring the taxonomy `dietary-preference` facet into `attributeOptionIds`) beside a large **Price (₹)**; one **Category** picker (no GST or atomic-taxonomy text; each board section header gains **+ Add** to open the drawer with that section pre-selected); one **+ Add Half / Full or Extras** row that opens a nested slide-over hosting `DishOptionsEditor` and the paid add-on checklist + quick create, with `2 sizes · 1 extra` count chips; and a collapsed **More options ▾** holding Description, MRP / Strike-off price, the **Follows shop hours** pill (`AvailabilitySlotsEditor`), Storefront section, **Jain / Vegan** chips, Cuisine prefilled from the shop's most-used cuisine, the remaining **Filter tags** pickers, and **Edit translations** (four-language `AutoTransliterateFields` + Tamil description, mounted while hidden so auto-fill keeps running). The standalone Tamil translation collapsible, the 1. Dish Specifications block, the 2. Paid Customer Add-Ons block and the photo helper copy are removed; the sticky footer is **Save Draft** / **Publish Dish** and `save()` still sends every `MenuDto` field. No server, route or DB change. |
| 1.197 | 18 Dec 2026 | **A removed or merged seller leaves its detail page at once, and a purged seller stops the 404 retry storm.** On `/admin/super/sellers/[id]` a completed removal (`SellerDeletionCard.onDeleted`) or a successful merge (`POST /sellers/{id}/merge-into/{targetSellerId}` via `SellerLoginCollisionDialog.onMerged`) navigates back to `/admin/super/sellers` with the existing confirmation toast instead of calling `refreshAll()` on the retired seller id; a detail fetch that answers `404` is terminal, so the ledger and device live polls never start. The shared `useLiveJson` poller (`src/lib/api/live.ts`) treats `404` as terminal alongside `401`/`403` — disabling the 8 s interval poll and exponential retries — and resets that stop flag when the key changes. No route was added or removed. |
| 1.196 | 16 Dec 2026 | **A superadmin edits every field of one shop from its own card, and the "Shops and Mart category" table is gone.** On the Super Admin seller page (`/admin/super/sellers/[id]`) the separate **Shops and Mart category** card — a second list of the same shops — is removed; its behaviour now lives in each card under **1 · Business account & shop details → Shop submitted in step 1**. Each shop card gains **Edit** (when the account is writable and not an enquiry), a dialog seeded from the shop row with **Shop name**, **Shop phone**, **Opens at** / **Closes at** (HH:MM, IST), **Shop address**, **Latitude** / **Longitude**, the Food diet (Pure Veg / Non-Veg / Veg & Non-Veg, FOOD shops only), the **Root category** → **Sub-category** pickers over the full active taxonomy (`GET /categories?app=`, root's children only) and the brand's licence number + **Upload certificate** — only the changed fields are sent, with at most two writes: `PUT /seller/stores/{id}` for the profile (name, phone, address, pin, hours, diet + `isVeg`), and `PATCH /sellers/{id}/stores/{storeId}` for the category binding and licence pair (`fssai*` for FOOD FSSAI or a Mart certificate, `drugLicense*` for PHARMA). The card's own verdict buttons are moved here too: **Approve** publishes a `PENDING_REVIEW` shop alone and stays disabled with its reason for a Food shop whose FSSAI number is not 14 digits, and **Reopen** returns a rejected shop to review. `ShopCategoryReview.tsx` is deleted. No server, DB or route change. |
| 1.195 | 15 Dec 2026 | **Seller settings drops Cash on delivery and New order alerts, the Money card hides commission, and signed-in devices get real names.** On `/seller/settings` the **Cash on delivery** card (and its **Accept cash on delivery** switch) is gone from the Bank & shop tab, and the **New order alerts** toggle is gone from Notifications (low stock, SLA breach and campaign toggles stay; the server preference and producer are unchanged, and already filed `COD_SETTINGS` requests still render and can still be approved by a Super Admin). On `/seller/money` the all-time card's big number is now **Total item sales after commission** (`gross − commission`: a ₹200 item shows ₹190 at 5%), with **TCS 1%** and **TDS 0.1%** tiles below it — the **Platform commission** tile and **Net payout after commission & taxes** caption are removed — and the cycle detail sheet swaps **Order value** / **Platform commission** for a single **Item sales after commission** row (per-cycle **Net payout** cards and the payout schedule keep their real payout figures). The portal's `DeviceLabel` now names iOS in-app browsers (Chrome `CriOS`, Firefox `FxiOS`, Edge `EdgiOS`) and Android WebView, falls back to at least the OS name for any recognised browser, and a blank label reads **Device not recorded**; because the raw User-Agent is never stored, older sessions pick up their proper name on their next token refresh (a page visit). No route was added or removed. |
| 1.194 | 15 Dec 2026 | **The Mart nearby rail is titled "Nearby Shops" in every app language, with no radius number in the headline.** `FaMartScreen` drops the `(25 km)` suffix from the rail title (the 25 km filter itself is unchanged) and the key is translated in all five languages: Tamil அருகிலுள்ள கடைகள், Kannada ಹತ್ತಿರದ ಅಂಗಡಿಗಳು, Hindi आसपास की दुकानें, Malayalam സമീപത്തുള്ള കടകൾ — the three Indic dictionaries (`lib/i18n.indic.ts`) now carry the key instead of falling back to English. No route, control or data change. |
| 1.193 | 15 Dec 2026 | **Mart home ends with a permanent Nearby Shops (25 km) rail.** `FaMartScreen` renders a `LocalVendorRail` titled **Nearby Shops (25 km)** as its feed `FlatList` footer, so it sits below every published SDUI section (and under the empty-document and failed-feed states) and the Studio cannot remove it. A new `useNearbyMartStores` hook reads `GET /stores/nearby?app=MART&radius=25&limit=10` for the shopper's live origin, and `nearbyMartRows` recomputes each shop's straight-line distance device-side, drops rows past 25 km and sorts nearest-first, so the distance badge moves as the shopper walks without refetching; `formatDistanceKm` gains an optional `maxKm` so 20–25 km labels survive (the default 20 km cap on every other surface is unchanged). The rail hides itself with no location fix, a failed read, or no Mart shop in range — no fixture rows — and every row is a real store id whose tap opens the real vendor profile. Tamil copy added (`அருகிலுள்ள கடைகள் (25 கிமீ)`). No server, DB, gateway or SDUI-document change. |
| 1.192 | 15 Dec 2026 | **Every shop's licence is editable and uploadable, and Adjust category shows the sub-categories again.** Two fixes on the Super Admin seller page (`/admin/super/sellers/[id]`). (1) **Licence:** the shop licence row was editable for a FOOD FSSAI alone, so a Mart shop's registration certificate and a Pharma drug licence could only be previewed or requested from the seller. `PATCH /sellers/{id}/stores/{storeId}` now also takes `drugLicenseNumber`/`drugLicenseFileKey`/`drugLicenseAssetId` beside the `fssai*` trio (`StoreApplicationUpdate` writes `drug_license_*`), the 14-digit rule applies to a FOOD shop only — a Mart certificate keeps its number in the `fssai_*` pair (`0068`) and carries the state's own shape — and a write that supplies no number keeps the stored one, so a certificate-only correction replaces an unreadable file without retyping a number nothing is wrong with. The row gains **Edit licence** (number + **Upload certificate** + **Save licence**) for every brand and a direct **Upload certificate** that applies at once beside the existing **Preview**, **Verify** and **Request re-upload**. (2) **Adjust category:** the dialog fed its sub-category picker from `GET /categories?app=&top_level=true`, which returns root rows alone, so `subs` was filtered out of a roots-only list and the dialog claimed the category had no sub-categories; it now reads the full active tree (`GET /categories?app=`) and lists that root's children. No route was added or removed. |
| 1.191 | 18 Dec 2026 | **A "Sell with us" shop photo always reaches the application.** Three fixes behind the `409 shop_photo_unavailable` loop the merchant could not get out of. (1) **The upload answers a claimable photo:** `media.Repo.Create` reuses a stored row only for the same non-anonymous uploader's own unclaimed `DRAFT` (`reusableUpload`) — every other hash collision (a `REJECTED` row, an `ACTIVE` row, another uploader's row, any anonymous upload) mints its own `DRAFT` over an asset-scoped key — so `/media/avif` can no longer hand out an id `Claim` refuses, which is what made the loop permanent: the identity is the content hash, so re-uploading the same photo resolved to that same dead row on every retry. `POST /media/avif` now also returns `status`, and the landing page refuses a photo whose status is not `DRAFT` in Step 1 (`uploadShopPhoto`, shown by `ShopPhotosField`) instead of carrying it to the submit. (2) **The form drops dead ids:** `409 shop_photo_unavailable` clears the shop's photos and writes the draft immediately (the autosave is debounced 400 ms), and `readWebDraft` discards stored photos older than 12 h (`WEB_DRAFT_PHOTO_TTL_MS`, half the sweeper's 24 h `DRAFT` TTL) or any photo without an asset id, so a restored draft asks for a fresh photo instead of resending a reference that is gone. (3) **Pinned by tests:** `TestRepoCreateReusesRowForDuplicateHash` (same uploader reuses, another uploader gets its own), `TestRepoCreateMintsClaimableDraftAfterRejectedRow` and `TestRepoCreateMintsOwnDraftForAnonymousUpload` cover the reuse, `REJECTED`, foreign and anonymous cases against Postgres. No route was added or removed. |
| 1.190 | 14 Dec 2026 | **Referrals, doorstep COD split, item overrides and device control reach the apps.** Customer app: a new **Refer & Earn** screen (opened from the Coins screen row) shows the caller's code, the 50-coin rule, signed-up / coins-earned / waiting tiles, one row per referred friend with a `Signed up` or `50 Coins Earned` pill, and an apply-a-friend's-code field (`GET /rewards/referrals/me`, `POST /rewards/referrals/apply`). Checkout gains **Tip your delivery partner** (₹10/₹20/₹30 or none, hidden for pickup) saved as `checkout.orders.tip_paisa` and passed 100% to the rider. Rider app: finishing a COD drop asks **Cash collected** or **GPay / UPI QR** and records it as `COD_CASH` / `COD_UPI`, and the Route screen counts pickups beside stops and orders, with every stop still carrying its own pickup OTP. Seller console: a listing the Super Admin disabled shows a **Disabled by Super Admin** badge instead of the stock switch, the product edit sheet gains **Timing-only availability** (`timingOnlyMode`), and Settings gains a **Signed-in devices** card with per-device remote sign-out (`GET`/`DELETE /sellers/{id}/devices[/{sessionId}]`). Routes added: `GET /rewards/referrals/me`, `POST /rewards/referrals/apply`. |
| 1.189 | 18 Dec 2026 | **A "Sell with us" submission explains itself instead of failing.** Two root causes behind the reported 409/500 pair. (1) **A resubmitted application keeps the shop photos it already claimed:** `media.Claim` now also accepts an `ACTIVE` `PUBLIC` `image/avif` asset the same owner already holds (or one with no owner), so reject → fix → resubmit no longer rolls the transaction back with a 500; `/media/avif` still reuses a stored `DRAFT` row for identical bytes, but an uploader whose bytes were already claimed gets its own `DRAFT` row over a key minted for that asset (the caller's key is content-addressed, so reusing it collided on `media_assets_r2_key_uniq` and failed the retry), so one merchant is never handed another's photo. A photo that can no longer be claimed answers `409 shop_photo_unavailable`, and both forms empty the photo field and ask for a re-upload. (2) **Every duplicate renders the duplicate card:** the two unique indexes' `23505` is classified by constraint name (`ErrPhoneTaken` / `ErrEmailTaken`), looked up across every status and answered with the same `409 application_already_exists` body (`{status, businessName, maskedPhone, matchedField}`) — so a concurrent submit or a `PENDING_DELETION` row shows "Application already submitted" with the field that actually collided instead of a bare `email_taken`. The landing page's error reader understands both gateway envelopes (a string `error` and the nested `{code, message}`), a duplicate clears the local draft, and one attempt sends one request (an in-flight ref plus a cross-tab lock on the stored draft). `POST /sellers` keeps its `email_taken` / `phone_taken` codes for the app's own copy. No route was added or removed. |
| 1.188 | 18 Dec 2026 | **The seller console's language follows the seller onto any device.** The **App language** card on `/seller/money` (still the only place it is chosen — never the top header, never `StoreSwitcher`) now saves the pick on the seller's own portal account: `PUT /api/auth/portal/preferences` (same-origin) → gateway `PUT /auth/portal/preferences` → `admins.portal_users.preferred_language` (`en` / `ta` / `kn` / `hi` / `ml`, `0214`), and on mount it reads `GET /api/auth/portal/preferences` and applies the account's saved language over the device copy. Both directions are best-effort: a failed read leaves the device's language alone, a failed write still leaves the seller with the language they chose on that device, and an unsupported language is refused by the gateway (`400 unsupported_language`) instead of stored. The localStorage copy (`faazio:sellerLanguage`) still paints the first frame. No route was removed. Routes added: `GET /auth/portal/preferences`, `PUT /auth/portal/preferences` (+ the `/api/auth/portal/preferences` proxy). |
| 1.187 | 18 Dec 2026 | **Every translated name box fills itself from the English name by default, and the operator can always take it back.** A new shared control (`src/components/sellers/AutoTransliterateFields.tsx`, backed by `src/lib/transliterateAll.ts`) renders the four-language row in the Super Admin **Categories** sheet — the top-level category form and every inline sub-category card — and in the facet sheet's **Group name** and **Label** rows. Typing an English name debounces 250 ms into `GET /transliterate?lang=all`, which returns all four spellings in one round-trip (the local rule tables `transliterateTa` / `transliterateIndic` fill them when the gateway is unreachable), so a category or a filter tag is authored in five languages without typing four of them. Per box: typing in it marks it dirty and keeps that spelling, a box that loaded a saved translation is never overwritten, and a **Reset to auto** button beside a dirty field hands it back to the live spelling. The shared grid (`src/components/admin/TranslatedFields.tsx`) gains the optional `action` slot that button renders into; the seller product, dish, store and add-on forms keep their live Tamil fill unchanged. No route was added or removed. |
| 1.186 | 17 Dec 2026 | **A category is named in all five languages, so a Kannada, Hindi or Malayalam shopper sees the tile in their own script.** The Super Admin Categories sheet (`/admin/super/categories`) now shows **Name (Tamil)** (still required) beside **Name (Kannada)**, **Name (Hindi)** and **Name (Malayalam)** — for the top-level form and for every inline sub-category card — through one shared grid (`src/components/admin/TranslatedFields.tsx`) that checks each field in its own script (`src/lib/translationFields.ts`). `POST /categories` / `PUT /categories/{id}` accept `nameKn`/`nameHi`/`nameMl` beside `nameTa`, refuse a spelling in the wrong script (`400`), spell a blank one from the English name (`translit.TransliterateLang`) and keep a spelling the row already carries when the payload omits it, so a category is never English-only and a hand-corrected spelling is never erased. `GET /admin/categories` rows now carry the three extra names back, so the sheet prefills them. No route was added or removed. |
| 1.185 | 17 Dec 2026 | **A filter tag is authored in all five languages, so a Kannada, Hindi or Malayalam shopper reads the chip in their own script.** In the Super Admin facet sheet (`AttributeManagerSheet`) every group and option now carries a four-field language row — **Group name** / **Label** in **Tamil · Kannada · Hindi · Malayalam** — instead of the single Tamil box, each checked in its own script (`src/lib/translationFields.ts`) with its own placeholder, and the sheet's option search matches every language's name as well as the keywords. A blank language is not an error: `PUT /admin/categories/{id}/attribute-groups` takes `nameTa`/`nameKn`/`nameHi`/`nameMl`, refuses a spelling in the wrong script (`400`) and spells a blank one from the English name with `translit.TransliterateLang`, so a facet authored in English alone still ships five languages (`name_kn`/`name_hi`/`name_ml` + the `translations` keys `0214`). The **.xlsx / CSV** import accepts the optional `name_ta`/`name_kn`/`name_hi`/`name_ml` columns and spells any language a row leaves out, and a matched option keeps the language it already holds. The seller's own dish form now reads each facet in the console's language (`useSellerLocale`) with the English label beneath it, and its facet search matches all five names. No route was added or removed. |
| 1.184 | 17 Dec 2026 | **A colliding login email can no longer be approved into a dead account — it is merged, re-addressed or transferred in one place.** `PATCH /sellers/{id}/status` now checks the contact email against `admins.portal_users` **before** the approval commits (`CheckSellerLoginConflict`, the same `collisionVerdict` the provisioner uses) and answers `409 login_email_conflict` with `existingSellerId`, `existingUserId`, `existingEmail`, `existingBusinessName` and `existingStoreCount`; the seller stays in `PENDING_REVIEW` instead of going `ACTIVE` with `login_state='SKIPPED'`. `/admin/super/sellers` opens a **Login email already in use** dialog from **Activate** on that refusal (and from the new **Resolve Login** action on an `ACTIVE` row whose login was skipped), naming the account that already signs in with the address and offering three fixes: **Merge store into existing account** (`POST /sellers/{id}/merge-into/{targetSellerId}`, SUPER_ADMIN — every shop of the application is repointed at the target and published, the second account becomes `REJECTED` with `login_state='SKIPPED'` + `login_block_reason='Merged store(s) into …'`, and the merchant keeps the ONE login they already have), **Use a different login email** (the same `PATCH` with `loginEmail`, or `POST /sellers/{id}/provision-login` when the row is already `ACTIVE`) and **Transfer login to this seller** (one confirmation, then `forceOverride`). A `forceOverride` on the status patch is now accepted, so the transfer no longer needs a second round. The duplicate guard, the resubmission matchers and `FindActiveByPhoneOrEmail` all compare the same normalised trailing ten digits, so a phone stored before `0197` can never become a second seller row. `/sell-with-us` keeps its primary **Sign in to Seller Console to manage or add a shop →** link and now says one login runs several Mart, Food or Pharma outlets. Route added: `POST /sellers/{id}/merge-into/{targetSellerId}`. |
| 1.183 | 16 Dec 2026 | **A resubmission is the same merchant whatever shape the number was typed in, a skipped login is one click from the Sellers board, and an existing merchant is handed to the console.** Three fixes behind the "registered your newer shop, signed in, saw no shop" report. (1) **Phone identity in the promote matchers:** `CreateExtended`'s `matchOpenInquiry` / `matchRejectedApplication` compared the stored `phone` verbatim, while the 409 guard and `sellers_phone_active_uniq` compare `right(regexp_replace(phone,'\D','','g'),10)`. A `REJECTED` / `INQUIRY` row written before `0197` (bare 10 digits) therefore neither 409'd nor matched: the resubmission inserted a **second** `sellers.sellers` row (or collided with the phone index and surfaced as `email_taken`). Both matchers now compare the same trailing ten digits, so the merchant's own row is promoted back to `PENDING_REVIEW` in place. (2) **Sellers board:** an `ACTIVE` seller whose `loginState` is `SKIPPED` / `FAILED` carries a **No portal login** warning badge with the exact `loginBlockReason` and, beside **Retry Login**, an **Assign / Reassign Login** action that confirms once in a dialog and calls `POST /sellers/{id}/provision-login` with `forceOverride: true`, then opens the same credential card — the collision where the login still points at the older `seller_id` is fixed from the row itself. (3) **`/sell-with-us` 409 card:** it gains a primary **Sign in to Seller Console to manage or add a shop →** link to `https://app.faazio.com/seller/stores` beside the existing field-change buttons, so a merchant who already has an account is told where a second shop is added instead of being left at a dead end. No route was added or removed. |
| 1.182 | 15 Dec 2026 | **Rush mode is every seller's, a shop's status page can switch shops, and a closing shop can no longer take an order at commit.** (1) **Checkout commit gate:** `AssertStoresOpenTx` now re-reads `open_time` / `close_time` / `rush_until` for every store inside the order transaction and refuses with `409 store_closed` (`ErrStoreClosed`) through the same `storehours.IsOpen` rule the cart and directory cards use, so a shop whose window closed between the quote and the commit can never accept the order (the pause/live/approval checks stay). (2) **Account switcher cards name the shop:** `recordSellerProfile` writes the seller's own `shopName` (when it is non-empty and differs from the owner name) and its first `vendorApps` sector onto the slot's card, so the switcher shows the shop instead of falling back to the owner's personal `session.name` — every card of a multi-account seller read the same before. (3) **`/seller/restaurant-status` and `/seller/rush-hour`:** both carry a `StoreSwitcher` in their mobile header; while the shop list is still loading they show a skeleton (*"Loading your shop details…"*), on a failed `GET /seller/stores` an inline error with **Retry**, and with no shop *"No shop linked to this account yet"* + a link to `/seller/stores` — never the old *"Your shop / Loading shop… / Not live yet"* row. Rush mode (**Open early / take orders now**, 30 / 60 / 90 / 120 min) is no longer Food-only: Mart and Pharma shops open early or stay open late with it on the status page and on the Orders strip. The **Accepting orders** switch is locked with *Pending Super Admin verification — your shop will go live once approved* while `NOT_LIVE`, shows *Closed (Scheduled hours: HH:MM – HH:MM)* outside the window, and turning it on there opens the rush prompt (instead of dead-end text) on both surfaces. The status page names the hours as an inline **Edit store hours** link to `/seller/stores`, and its shell banner no longer repeats the not-live/review warning. No route was added or removed. |
| 1.181 | 14 Dec 2026 | **A duplicate application says which field is taken, the Sellers board reads live, and no card can be stamped by another account's read.** Three fixes. (1) **Landing-page 409:** `POST /public/sellers` now answers `409 application_already_exists` with `matchedField` (`phone` / `email` / `both`) beside `status`, `businessName` and `maskedPhone`, and `error.message` names the same field (*"A seller application with this email address already exists."* etc.). `/sell-with-us` reads it, logs `[sell-with-us]` with the status and code, and the "Application already submitted" card names the field that collided — the email case also shows the existing application's masked number — with a **Use a different email** / **Use a different phone number** button that returns to Step 1 with that input cleared and focused. The gateway's duplicate query sets the two match booleans (`right(phone,10)` / `lower(contact_email)`) in the same read, so the answer can only name a field that really matched. (2) **`/admin/super/sellers` reads live:** the roster is fetched by `useSellersBoard` on mount, on tab focus/visibility and from a toolbar **Refresh** button (spinner while it runs); a failed `GET /sellers` keeps the rows but shows a retry banner instead of presenting them as current, and the provisioning sheet's re-read uses the same path (the silent `catch` is gone). The category column is labelled **Category**, not "Mart category", because the gateway joins each account's *first shop* of any app. `signIn` also clears the `sellers` / `stores` / `products` / `orders` slices so a newly signed-in account never paints a previous account's persisted rows. (3) **Account cards are slot-locked:** `recordSellerProfile` / `recordActiveStore` now take the slot the request was issued for and drop the write when it is no longer the active one (the `?? 0` fallback is gone), `upsertAccount` drops another seller's shop/owner/contact fields instead of merging them, `hydrateFromGateway` captures the slot and the active shop before its reads leave (so the card names the shop the console is scoped to, not `stores[0]`), the seller shell and the switcher overwrite the active card from the live shop list (and drop a card whose `sellerId` disagrees with the session), and a failed `GET /seller/stores` is reported in the shell with a **Retry** instead of a confident stale header. No route was added or removed. |
| 1.182 | 15 Dec 2026 | **The SDUI Studio reads and saves every surface on its own, and can no longer overwrite another admin's publish.** Growth → App layout re-reads the document on every load and on every screen or district switch through `GET /admin/sdui/layout` (new super-admin read of the whole screen document), so Mart and Food load their own published rails instead of Main Home's; the answer carries `sections_published:false` when the scope has nothing published and `sections_inherited:true` when a district read is answering the nationwide document, which the page states instead of passing a global document off as that district's. The section plane is no longer served by the public `GET /sdui/layout` (`include=sections` answers `403`), because it names hidden rails, district targeting and dayparting windows the feed withholds. `POST /admin/sdui/layouts/publish` takes the loaded version as `base_version_num` and answers `409 sdui_version_conflict` with the live version when another admin published in between — nothing is overwritten and the page never reloads behind the operator's back, so an unsaved edit is never discarded; a replayed click answers the version the first click wrote instead of a bare `{duplicate:true}`. `POST /admin/sdui/preview` accepts a draft with every rail deleted and reports the publish path's own per-field `422 sdui_invalid_payload` errors instead of `400 bad_request`. `GET /sdui/epoch` (the documented kill-switch probe) now exists as `{epoch, published}`, `no-store`, epoch 0 when nothing is published. A publish purges only the edited surface's compiled keys and edge URLs, and each scope keeps its newest 200 versions. No page, tab or button was added or removed. |
| 1.180 | 14 Dec 2026 | **Adding a second seller account lands on *that* account's shop, the sign-in error is readable, and a portal seller can finally read their own application.** Three fixes. (1) **Add account / immediate switch:** `signIn` now records the slot the login route returned as the *active* card before any profile or store read — `recordSellerProfile` (`GET /sellers/me`) and `recordActiveStore` (`GET /seller/stores`) write to `activeAccountSlot()`, so a slot left over from the previous account stamped the new seller's shop name, owner, phone and sector onto the previous account's card — and it clears the account-scoped store state (`activeStoreId`, `sellerStores`, `sellerStoresLoaded`, plus a bumped `sellerStoresSeq` so a read still in the air is dropped). `/login` then enters the console with `window.location.assign("/seller")` instead of a route push, so the page boots as the new account and no slice or poll of the previous one paints its shop, orders or sector; `switchAccount` already did this and is unchanged. Until the new account's `GET /seller/stores` answers, no page is scoped to a shop (the old one is gone, the new one is loading) instead of showing the previous seller's shop. (2) **Sign-in errors:** the form no longer appends `(ref: <uuid>)` — a rejected credential reads `Invalid email or password.` (the gateway's raw `invalid email or password` is normalised, `invalid_credentials` mapped), a `5xx`/unreachable gateway reads `Unable to sign in right now. Please try again.`, and `rate_limited` asks the user to wait a minute. The full verdict (`code`, `status`, `message`, `requestId`) goes to `console.error("[portal-login]", …)`, where the ref matches the gateway's `X-Request-Id` log line. (3) **`GET /sellers/me` answers a portal seller:** the seller app and the web console sign in with a portal `SELLER` credential whose token id is `pu-…` while `sellers.sellers.user_id` holds the customer-app identity (or NULL for a landing-page application), so the `user_id` read answered `404` for every seller — the console's status banner read "no application" and the account switcher never learned the shop/owner/phone. A seller-role caller is now resolved by its token's `seller_id` (`Repo.GetBySellerID`, `where s.seller_id = $1`), whatever route approved the seller (landing page, mobile app or Super Admin); a customer-app applicant and the phone claim (`ClaimByPhone`) keep the `user_id` path. |
| 1.179 | 13 Dec 2026 | **A super admin can take back a login email that another seller already owns.** On **Portal credentials** a refused `POST /sellers/{id}/provision-login` (`409 login_skipped`) whose address belongs to another seller's login now shows, inside its warning box, a **Override & Reset Login for This Seller** button beside the still editable **Login email** input: it re-issues the request with `forceOverride: true`, the gateway repoints that `admins.portal_users` row at this seller with a fresh temporary password (`must_change`), and the **Credential ready** dialog opens immediately with copy and WhatsApp hand-over. The seller who lost the login records `SKIPPED` ("Login reassigned by super admin"), is audited as `SELLER_LOGIN_REASSIGNED` and reappears on the board as a seller that needs one. The hint under the input now reads "Must be unique across portal logins. Edit email or override an existing seller login."; the retry sheet (**Provision login** / **Retry Login**) offers the same button. An email that belongs to an admin login or a seller staff login is still refused and never offers the override. No route was added or removed. |
| 1.178 | 12 Dec 2026 | **No seller popup is hidden behind the bottom nav or the keyboard any more.** The seller console's sheet is now rendered through a portal into `document.body` and anchored to the *visible viewport* (`useVisibleViewport`), so a sheet opened from a sticky header (`OrdersTopBar`, `HubHeader`, `PageHeader`) paints above the floating tab bar instead of inside the header's `z-30` stacking context, and the on-screen keyboard never covers its body or footer. That is what hid the account switcher's **Add account** and **Log out all accounts** rows: the switcher now uses the shared sheet, keeps both actions in its footer, and every row is a 44 px target. The **Category** and **Add dish** pickers open on the list (no auto-focused keyboard), search on demand and apply on one tap through the new shared `CategoryPicker`, which replaces the native select on `products/[id]/edit` and the two native selects (section + sub-category) on the dish form. The ads **Create campaign** form is a bottom sheet with its Launch button pinned in the footer on phones (desktop keeps the side drawer), the products status filter applies and closes on one tap (no separate **Done**), and sheets carry `role="dialog"` / `aria-modal`, lock the page behind, return focus to the opener and let only the topmost sheet take Escape. No route was added or removed. |
| 1.177 | 11 Dec 2026 | **The admin can correct a shop's FSSAI licence, not only look at it.** On the Super Admin seller page (and the district review page) each Food shop's licence is now an editable field — a 14-digit **FSSAI number** input, **Upload certificate** and **Save licence** — beside the existing **Preview** and **Request re-upload**, so a wrong or placeholder number is fixed without sending the seller back to the form. The write is `PATCH /sellers/{id}/stores/{storeId}` (same per-shop call as **Adjust category**): the gateway pairs the number with its certificate (`400` for a number that is not 14 digits, or a number without a document) and the `0207` check still refuses a write that would leave a live Food shop on an invalid number. **Approve** is refused while the number is invalid. No route was added. |
| 1.176 | 11 Dec 2026 | **A Food shop cannot be live without an FSSAI licence, and the admin can finally see the number.** The seller portal's **Add a vendor** form now treats the 14-digit FSSAI number *and* its certificate as required for a Food shop (inline 14-digit error, submit refused) and always sends the trio; `/seller/stores` gains an **FSSAI licence** block that attaches or fixes the pair on an existing shop, saying plainly that the shop cannot be published without it. The Super Admin review table (**Shops and Mart category**) gains an **FSSAI** column and disables **Approve** for a Food shop with no valid number, and the shop card reads **Missing — required**. Server: `409 fssai_required` from the seller live toggle, the portal store edit and the approval write. Database: migration `0207` (CHECK `stores_live_food_requires_fssai`) unpublishes every live Food shop whose number was empty, a placeholder or malformed, so a Food shop may be filed and reviewed without a licence but never published without a valid one. Two admin pages were fixed on the way: a Super Admin seller row now opens the Super Admin seller page (it linked to the district one), and the district seller page renders the live application only — its seed fallback (`vendors: []`) is gone, which is why the shop row and its FSSAI number never showed — with an explicit error + **Retry** instead of a silent "Loading…". No route was added or removed. |
| 1.176 | 9 Dec 2026 | **Portal credentials is one table, and the state-admin role is gone.** The separate *Sellers with no login yet* board is deleted: every issued login and every seller that still has none render as rows of the same table (`Sellers` / `Admins` / `Trash` tabs, one search, one **Filter** popover with state + district, **Web** / **App** source badge, one Status pill per row). **Create credential** is one sheet — a seller through `POST /sellers/{id}/provision-login` (a seller still in review is approved first), a district admin through `POST /admin/portal-users` — and every create, approval and **Reset** now ends in a **Credential ready** dialog with copy + WhatsApp. Rows with no login offer **Create login** / **Approve & create login**; issued rows offer **View**, **Reset** and a `•••` menu with **Activate/Deactivate** and **Delete**. Migration `0210` removes the `STATE_ADMIN` role, the state-wide admin login and the `is_state_admin_for` predicates, `auth.CanActForDistrict`/`CanActForSellerDistrict` lose their state fallback, and the portal UI, `capabilities.json` and the docs no longer carry the role. |
| 1.176 | 16 Dec 2026 | **Food menus gain seller-owned store sections, dish variants and modifier groups.** Migration `0234` adds `directory.store_menu_sections`, `directory.menus.store_section_id`, and dish variant/modifier group tables. The portal `/seller/menus` adds a **Sections** tab, a **Storefront section** select and a **Portions & add-ons** editor (Half/Full variants, priced modifier groups, 1-click taxonomy presets). The gateway exposes `/seller/menu-sections`, `/seller/menu-presets` and public `GET /stores/{id}/menu/{dishId}/options`. In the app, restaurant sections prefer the seller's store section, and **Add** on a dish with variant/modifier groups opens the dish options sheet (required-choice validation, live total) on the restaurant profile, full menu and quick-add. No route was added or removed. |
| 1.175 | 9 Dec 2026 | **The rider must be who their face says, and shifts are booked by the hour.** Both rider entries now pass an on-device face gate — `FaceGate` enrolls on first use (blink liveness, MobileFaceNet embedding computed on the phone, only the 192-d vector is posted) and re-checks on sign-in and on **Accept**; a mismatch says so and lets the rider retry, a network error fails open so a rider with one bar is never locked out. **Book Hourly Slots** (Feed's plan-your-hours card and the *My Gigs / Shifts* pill in **More**) opens `ShiftSlots`: three IST day tabs, hourly cards with PEAK/STANDARD demand and a payout range, multi-select, and a confirm footer; a `409` re-reads the grid so a taken hour is one tap to replace. The header **SOS** button and its 112 sheet were removed (support lives in **More**). The preview flavor implements both flows in memory against the same screens. Routes added: `FaceGate`, `ShiftSlots`. |
| 1.174 | 9 Dec 2026 | **The trip cockpit hardens and the rider order loses its line items for good.** `OrderDetails` carries a privacy-pinned contract: the Go rider projection no longer builds or sends `items` (server-side regression test `TestRiderOrderNeverCarriesLineItems`), and at the store a **Sealed package collected** checkbox gates the **Swipe to confirm pickup** slider. At the door, **Swipe to deliver** opens the OTP/COD verification sheet (4-digit code + mandatory cash-collected checkbox for COD), and a new **Customer unreachable?** action calls `POST /delivery/{orderId}/rto/initiate` — job → `RTO`, open drop → `FAILED`, `checkout.orders` → `Cancelled` in one transaction, no uncollected COD credited — with the parcel handed back later via `rto/returned`. The preview offer window matches production at 30 s and `previewGateway` mirrors the new RTO endpoint, so both flavors behave identically. |
| 1.173 | 8 Dec 2026 | **The Delivery Partner app ships its map-first rider cockpit shell.** The five-tab bar (`Dashboard` · `Payouts` · `OrderHistory` · `Notifications` · `RiderProfile`) becomes three cockpit destinations — **Feed** (map zone + state-driven sheet), **Pocket** (payout summary, COD cash in hand, day strip, ledger rows into `EarningsDetail`), **More** (identity header, profile, floating cash, issues, inbox, gigs/shifts, incentives, **Payment QR**, **Earnings ledger**, refer & earn, support, legal, logout). One two-tier header (`UtilityPanel`) carries the avatar, the **Online/Offline** capsule with a live `HH:MM` duty timer, **SOS** (one tap to 112), the alerts bell and help. The raised active-order HUD opens the new full-screen **OrderDetails** trip cockpit (map, stepper, arrive → pickup code → deliver code → COD → RTO). New routes: `OrderDetails`, `ZoneMap`, `PaymentQr`, `Payouts`, and `Notifications` promoted from a tab. Offers land in `IncomingOfferHost` above the tabs. The sideload preview renders the identical shell from `previewGateway`; production calls the live gateway only (`initiateDeliveryRTO`, a call with no server route, was removed). |
| 1.172 | 8 Dec 2026 | **The rider app never shows what the customer bought — only who to see and where to go.** Every Delivery Partner surface (Dashboard active-task card, offer sheet, route stop cards) now renders the seller/store name + pickup address and the customer name + drop address, masked **Call customer**, the OTP/COD gate and the payout — never the order's line items, which the fixtures also keep empty (`items: []`). Nothing else changed: the same `DeliveryPartnerApp` components run in the production flavor and the sideload preview, with only the preview data layer behind them. |
| 1.171 | 8 Dec 2026 | **The Delivery Partner app becomes a map-first rider cockpit, and a failed job no longer strands the customer order.** The Dashboard's top ~52 % is now a live map (rider + demand zones when idle, the active route's polyline and stop pins when assigned) outside the scroll area, with a compact header carrying the ONLINE/OFFLINE duty toggle, hub zone, a GPS warning if location is revoked mid-shift and the alert bell; the lower sheet is state-driven — offline shows today's shift + **Go Online**, idle shows the "searching for nearby orders" radar, and an active job shows a dark-navy task card with a PICKUP/DROP/RTO pill, stacked store/customer rows, distance, **Call customer** and **Open route** (the offers-waiting card is hidden). **Route** pins its map above the list and gains a **Return parcel to store (RTO)** action (`POST /delivery/{orderId}/rto/returned`), with `RTO` jobs listed everywhere active jobs are; the offer sheet gains a route-preview map, payout + distance header, 45 s countdown, and a single guard so Accept can no longer race the expiry. Customer handover codes no longer die 10 minutes after dispatch: the 30-minute expiry is re-armed when the rider marks the drop **At customer**, a new **Send code again** action calls `POST /delivery/{orderId}/otp/resend` (new endpoint), and re-submitting the code that already worked succeeds without spending an attempt. A failed pickup now cancels the customer order and notifies customer + seller; a failed drop marks it delivery-failed and pushes `ORDER_DELIVERY_FAILED`. **Earnings** shows COD cash in hand (`codCollectedPaisa`) beside pending/paid, the 4-digit pickup code sheet submits from the keypad, uploaded KYC documents read **Uploaded · awaiting review** (not "verified"), and order history sorts newest-first even when a payout has no paid date. |
| 1.170 | 8 Dec 2026 | **A shop cannot be live in the app until Super Admin approves it.** The seller **Stores** page (`/seller/stores`) now shows **Vendor live in the app** locked (dimmed, `aria-disabled`, click refused) with "Locked until Super Admin verifies your store details." while the shop is not `ACTIVE`; turning a live shop off stays allowed. The same rule is enforced server-side — a seller write that would set `is_live = true` on an unapproved shop answers `403 store_not_approved` — and in the database by the CHECK `stores_live_requires_active_approval` (migration `0201`), which also switched off the one store that was live while `PENDING_REVIEW`. New shops are created `is_live = false`, and every customer-facing read (stores, products, add-ons, ads) now requires `approval_status = 'ACTIVE'`. No route was added or removed. |
| 1.170 | 8 Dec 2026 | **No seller is invisible on Portal credentials, and a skipped login is one click away from existing.** Migration `0209` adds `sellers.sellers.login_state` (`PENDING_APPROVAL` default, then `PROVISIONED` / `SKIPPED` / `FAILED`) + `login_block_reason`, backfilled from the live logins (`PROVISIONED`) and from every already-`ACTIVE` account with none (`SKIPPED`, "No login provisioned on activation"). Every approval path (`PATCH /sellers/{id}/status`, `POST /sellers/{id}/verify-kyc`) now records the provisioner's verdict and audits `SELLER_LOGIN_SKIPPED`, so an approval whose login could not be minted (no usable contact email, or an address that already has a portal login) is recorded instead of silently dropped. `/admin/super/credentials` reads `GET /admin/seller-credentials` — issued logins **and** the sellers with none in one read — keeps a **Web** / **App** source badge on every row, and gains a **Sellers with no login yet** board (the exact `loginBlockReason` shown verbatim, e.g. "contact email already has a portal login") with **Approve & Create Login** (a `PENDING_REVIEW` row: approves and opens the hand-over sheet) and **Provision Login** (an `ACTIVE` row: a compact sheet retrying `POST /sellers/{id}/provision-login`, optionally on an alternate login email). `/admin/super/sellers` marks an `ACTIVE` seller whose login was skipped with **No portal login — <reason>** and a **Retry Login** action that opens the same sheet. Route added: `GET /admin/seller-credentials`, `POST /sellers/{id}/provision-login`. |
| 1.169 | 8 Dec 2026 | **SDUI Studio publishes persist as one confirmed round-trip.** Publish is single-flight and reports real gateway errors; section saves read back from Mongo with every inspector field intact, and global/district aliases share a canonical scope. Admin reads are no-store; Valkey and Cloudflare feed/layout copies are purged after commit, and the canvas adopts the server-confirmed section response. No route, screen or button changed. |
| 1.168 | 8 Dec 2026 | **The Delivery Partner app gains a sideload-only preview build; the shipping app is untouched.** A new `deliveryPreview` flavor (`com.faazio.deliverypartner.preview`, label "Faazio Delivery Preview", entry `index.delivery.preview.js`) runs every delivery screen on the in-memory fixtures in `client/mobile/data/delivery/` — no gateway, no GPS, no camera. A floating **Preview** pill opens a sheet with 16 scenarios (single/stacked offer, pickup OTP, COD drop, POD, RTO failure, all seven KYC statuses, earnings day, notifications, offline shift) and 18 screen jumps; sellers' riders can be walked through accept → pickup code 4829 → drop code 6241 → payout credit on one device. The production `delivery` flavor, `index.delivery.js` and every delivery screen are unchanged: `.dependency-cruiser.cjs` now fails any import of the fixtures or the preview folder from outside `src/features/delivery-partner/preview/`, and the production bundle contains no reference to either. Details: `docs/user-interaction-workflow/delivery/preview-build.md`. No production route, screen or button was added or removed. |
| 1.167 | 8 Dec 2026 | **The seller console's mobile tab bar and sidebar drop the removed Home/Analytics entry.** Hub mode now anchors on **Products** (`/seller/products`) with tabs Products / Ads / Menu|Offers / Payments, and the round mode switch reads **Shop** / **Orders** (it opens `/seller/products`, not `/seller/analytics`); the switching overlay says "Opening Shop". The desktop sidebar already had no Home/Analytics row and is unchanged. `/seller/analytics` still renders when opened by URL or from the Reviews page shortcut. No route was added or removed. |
| 1.166 | 8 Dec 2026 | **The Home header keeps its Mart / Food / Pharma strip when no tiles are authored.** `ExploreSectorsSection` no longer reads the `@data/home/rails` fixture at runtime: the theme's enabled `header_theme.sector_tiles` still win, and when it publishes none the section draws the app's own `DEFAULT_SECTOR_TILES` (Mart, Food, Pharma) with their bundled `SECTOR_ART` PNGs, so the 3-column strip is always present in the blue header. A published tile with no drawable `image_url` also lands on its own sector art instead of a blank box; the tile's `offline` prop (whose only job was gating that fixture) is gone. No route was added or removed. |
| 1.165 | 8 Dec 2026 | **The SDUI Studio shows which widget is selected and authors the preset knobs the app reads.** The left palette highlights the card of the widget kind selected on the canvas (primary border + ring + `Selected` badge) and its wireframes now carry structural cues — banner image glyph and dots, price pills on rail/grid cards, filter chips above a grid, a rating badge on a store cover, an `Ad` badge on a sponsored shelf. A 2-column `audienceGrid` previews 2-up (the canvas reads `preset.columns`) and slices to the authored `limit` instead of 6. The inspector replaces the read-only geometry line with a **Columns** toggle (2/3) and a **Radius (km)** input (1–100, default 25, `preset.liveGeo` kept true), exposes **Pinned + Auto-Fill** (`pinned_auto`) alongside Auto-Fill / Curated Pins / Auto Discounted / Auto Newest, gives a `storeRail` a searchable **Store Picker** with ↑↓ ordering, hides copy/accent/see-all on image-only `heroCarousel`/`promoPair`, and collapses district targeting and the section JSON behind disclosures. Server: a section authored with `sort: "discount"` and no id-keyed recipe now fills from the discounted pool (`mrp` above `price`) instead of ranking newest rows. No route was added or removed. |
| 1.164 | 8 Dec 2026 | **Seller console: one clearance owner, no placeholder actions, one offers surface.** A page that renders `SellerPageFrame` no longer also inherits the shell `<main>` bottom padding (`has-[[data-seller-frame]]:pb-0`), so converted pages get the frame's clearance exactly once and legacy pages keep the shell padding. The order detail's print button — which only fired a "KOT sent to printer" toast with no rail behind it — is removed. `/seller/promotions` now server-redirects to `/seller/offers` instead of rendering a second festival opt-in page (same component, one owner). `/seller/inventory?tab=addons` opens the add-on tab, and **Settings → Bank** carries an optional **UPI ID** written with the rest of the payout account. Docs: `seller-console.md` gains the page-frame section. No route was added or removed. |
 Every converted `/seller/**` page renders `SellerPageFrame`, which owns the sticky header (with back), the body gutter and the bottom clearance math (`nav gap + nav height + 1.5rem + safe-area + action bar`), so no page guesses a `pb-*` offset; `StickyActionBar` keeps primary buttons above the floating navbar. `/seller/restaurant-status` replaces the localStorage `sellerUi` store: the "Accepting orders" toggle writes `PUT /seller/stores/{id}/availability` (`manualClosed` + reason from a reason sheet) and `/seller/rush-hour` writes `rushMinutes` (0 ends, omitted leaves untouched), both read back from `GET /seller/stores` — the same `manual_closed` / `rush_until` columns the customer app and the checkout gate read, so closing a shop stops orders on both surfaces. `/seller/reviews` is server-backed (`GET /seller/reviews`, `PUT /seller/reviews/{id}/reply`) with a complaints tab, rating chips, name search and a reply sheet that refetches after posting; the local "flag" action is gone (moderation is super-admin). `src/lib/sellerUi.ts` was deleted. Routes `/seller/restaurant-status` and `/seller/rush-hour` are unchanged; no route was added or removed. |
| 1.162 | 8 Dec 2026 | **Main Home is 1:1 with what App layout publishes, and banners are image-only.** Every Home section now draws exactly the copy the document carries: no component substitutes a default title ("Hot Brand Deals", "Daily Essentials", "Most Rated Restaurants", "Nearby Offers", "Men" …) and no section grows a "View all" the admin never authored — the see-all label and its `faazio://` route come from the section, the row cap (`limit`) is applied to pinned rows too (gateway + app), and `preset.columns` drives a grid's column count. The header widget plane is read for the shopper's district and its sector tiles may carry `image_url` art (with the app's sector art as the fallback); the bundled sectors are the offline shell only. A banner is now a poster and nothing else — no "Offers" title above the carousel, no headline/subtitle scrim, no "Ends in" countdown, no "Offer ended" overlay — in the customer app and in the Studio canvas alike, and a tap follows the slide's authored route. Emptying every hero slide now publishes an empty carousel instead of resurrecting the live one, and a publish flushes both SDUI cache planes. No route was added or removed. |
| 1.161 | 8 Dec 2026 | **The category taxonomy is now strictly two levels: a top-level category is a container, a sub-category is the only leaf.** `/admin/super/categories` drops **GST rate**, **Allowed units**, **Pack size specs** and **Vendor search query** from a top-level form entirely (they exist only on the sub-category form and on each inline child row inside the builder), so a container never carries a leaf field again; a top-level create requires at least one sub-category, and *+ Sub* opens the sub form **locked** — the App and Parent are preselected and disabled and the level switch becomes a "Sub-category under <parent>" badge. The **Parent category** picker offers active top-level roots only (no flag for an inactive or nested current parent). The gateway now refuses leaf fields on a top-level payload and a sub-category that nests `subCategories` (`400`), demands a Tamil name plus a GST slab on a sub-category create, and the repo strips the leaf fields from any root write (`containerOnly`), so no write path can give a root a slab or pack vocabulary; sibling names stay unique case- and space-insensitively on create **and** update (`409`). `internal/catalog` resolves a product's category with `parent_id is not null`, so a root is never a listing target even while it has no active children, and the seller product form, the seller edit page and the admin **ProductReviewDialog** offer sub-categories only. No route was added or removed. |
| 1.160 | 8 Dec 2026 | **Super Admin Categories now opens as two explicit levels.** *New category* asks for **Top-Level Category** or **Sub-Category** first (a parent row's **+ Sub** opens the sub form with that parent preselected). The top-level form keeps App / Identity / Tax & specs / Visibility plus the inline sub-category builder, and shows the leaf fields — **GST rate**, **Allowed units**, **Pack size specs**, **Vendor search query** — only while the builder is empty, so a container never carries a leaf vocabulary. The sub-category form shows App + **Parent category** (active top-level roots of that app only), name, mandatory Tamil name, GST, pack vocabulary, sort order and **Active**; it hides the icon, rail image, rail switch and builder, and never posts `subCategories`, so creating or editing a child leaves the parent and its other children untouched. The gateway now refuses a third tree level, an inactive or trashed parent and a sub-category id that belongs elsewhere (`400`), a duplicate sibling name (`409 duplicate_name`) and a GST slab from another sector (`400`), persists `allowedUnits`/`packSizeSpecs` on create, and the home-rail read honours `show_on_home_rail` instead of serving every MART root. The seller product form and the review dialog read the leaf's own pack vocabulary. No route was added or removed. |
| 1.159 | 7 Dec 2026 | **Super Admin product moderation is a seven-tab operator queue with per-pack pricing.** `/admin/super/products` folds rows into canonical variant groups and renders counted tabs (Pending review / Changes requested / Active / Rejected / Delisted / Trash / All), search across product/store/seller/ID, sector + store filters, 25/50 group pagination, expandable per-option sub-tables, and inline **Approve / Request changes / Reject / Delist / Delete**; bulk actions await `Promise.allSettled` and report partial failures, inline delete calls `DELETE /seller/products/group/{variantGroupId}` and the Trash groups siblings for **Restore** / **Delete forever**. `ProductReviewDialog` no longer locks ACTIVE listings, adds **Delist**, and lists every pack's selling price against its MRP. `GET /seller/pricing` now emits exact `pricePaisa`/`mrpPaisa`, `storeName`, `sellerName` and `availabilitySlots`; `PUT /seller/products/{id}/status` keeps a `DELISTED` note in `review_reason`, audits it and enqueues `PRODUCT_DELISTED`. No route was added or removed. |
| 1.158 | 7 Dec 2026 | **The seller Products list shows one card per product, not one row per pack.** `/seller/products` folds rows that share a `variant_group_id` with the same helper the **Stock** console uses (`src/lib/variants/group.ts`): each card carries the product image, name, sector tag, category, an **N options** badge, the combined pack labels (`250 g · 500 g`), the primary selling price with struck MRP, an aggregated status pill (**REJECTED > CHANGES_REQUESTED > PENDING_REVIEW > DRAFT > all-ACTIVE else DELISTED**) and **Edit** / **Add another size** actions. **Show N options** expands every pack with its own price, status and reviewer note plus an edit link. Search now matches the variant label, pack type and size (`250g` / `250 g`) and keeps the whole group in the result; **Load more** counts product groups. The status filter gained **REJECTED** and **CHANGES_REQUESTED**. A card's **Delete** (with confirmation + optional reason) removes every live option of the group through the new `DELETE /seller/products/group/{variantGroupId}` — a singleton still uses `DELETE /seller/products/{id}` — and both stay restorable from Trash for 7 days. Resubmitting an edited listing now cascades `PENDING_REVIEW` + cleared `review_reason` + fresh `submitted_at` across the whole group. Route added: `DELETE /seller/products/group/{variantGroupId}`. |
| 1.157 | 7 Dec 2026 | **A duplicate pack size is caught before the database rejects it, and answers `409 duplicate_variant_label`.** `POST /seller/products` and `PUT /seller/products/{id}` now normalize every option's label (`lower(trim(...))`) and refuse a payload where two packs of one group collide (`ErrDuplicateVariantLabel`, "each option must have a unique pack size or label"), also checking the group's existing live siblings when `variantGroupID`/`variantOf` is given; on update the dropped packs are soft-deleted before that check, so a label a removed pack frees can be reused in the same save. The handler maps both the typed error and a raw Postgres `23505` on `products_variant_group_label_uidx` to `409 duplicate_variant_label`, surfaced as a message under the pack cards instead of a 500. On `/seller/products/new` each row's label is now the formatted size the card shows (`1 L`, `500 ml`, `6 pc`), two rows with the same size are marked **Duplicate pack size** and block submit, and the source product's own label is never offered again as a new option. The index itself is unchanged. No route was added or removed. |
| 1.156 | 7 Dec 2026 | **The SDUI Studio canvas shows the real feed before you publish.** Every edit re-runs a debounced, read-only `POST /admin/sdui/preview` (new super-admin endpoint with the `sdui.read` capability) that compiles the unsaved draft through the same catalog/store join the app feed uses — no layout write, no cache write — so a `fillMode: "auto"` rail draws the products/stores it will really ship and a section with none stays honestly empty instead of showing sample rows. The section palette now draws each widget as a neutral wireframe thumbnail (`WidgetThumbnail`) of its exact app geometry, and the inspector refuses a see-all CTA whose `faazio://` route the app cannot resolve. No other route or button changed. |
| 1.155 | 7 Dec 2026 | **MRP reads the same everywhere and price blocks stack.** Super Admin product review now reads the record's `mrp` in whole rupees (the field `GET /seller/products/{id}` already returns for the seller's own edit page) and shows a struck MRP above the price, with each pack row seeded from it; the portal `SellerProductRow` DTO dropped the unused `mrpPaisa`. In the customer app every Mart/Food card and the product detail page render the struck MRP **above** the selling price only when MRP > price, with no `% off` pill, and the `Ad`/`Sponsored` visual label plus the `AdLabelBadge` primitive were removed from all cards — sponsored billing/analytics (`useSponsoredAds`, `reportClick`, `onItemView`) is unchanged. No route, tab or button changed. |
| 1.154 | 7 Dec 2026 | **A website seller application is joined to the app account by the owner phone.** Migration `0197` stores every `sellers.sellers.phone` as canonical `+91XXXXXXXXXX` (existing rows rewritten, live collisions resolved in favour of the row furthest through review, phone cleared on the losers), adds the partial unique index `sellers_phone_active_uniq` on `right(phone, 10)` for non-`REJECTED`/non-`PENDING_DELETION` rows, and makes the phone the merchant identity: `POST /public/sellers` answers `409 application_already_exists` (`{ status, businessName, maskedPhone }`) for a number or email that already has a `PENDING_REVIEW`/`ACTIVE`/`SUSPENDED` application instead of inserting a duplicate, and `/sell-with-us` replaces its form with an "Application already submitted" card naming the shop and the number to sign in with. `GET /sellers/me` (and the document-request reads) now claim an unclaimed `source = 'web'` row whose phone matches the verified token phone — `user_id` + `otp_verified = true`, audited `SELLER_CLAIM` — so an applicant who filed on the website sees **Registration under review**, the Super Admin document requests queued while they were unclaimed, and can upload the replacements in the app. A document request on a still-unclaimed row is persisted and audited `SELLER_DOC_REQUEST_UNCLAIMED` and the portal now says it appears after sign-in (`documentRequestDelivery: "queued_unclaimed"`). The app also has explicit **Enquiry saved** and **Application being closed** states instead of falling through to a blank form. No route was added or removed. |
| 1.153 | 7 Dec 2026 | **A product's options are one group everywhere — create, approve, stock and order.** Migration `0196` backfills `variant_group_id = id` for every live row without one (so a single-pack listing is already a group and a second pack joins it instead of being a special case) and adds the partial unique index `catalog.products_variant_group_label_uidx` on `(variant_group_id, lower(btrim(variant_label)))` for live labelled rows, so one group cannot carry two `500 g` chips; the migration aborts with a named `duplicate option label …` error instead of renaming a customer-visible label. The seller **Stock** console collapses rows that share a group into one card with a master **In stock / Out of stock** toggle and an option count, written through the new `PUT /seller/inventory/group/{groupID}` (every live option flips in one transaction, returning the affected count, so a pack group can never be half in stock); `catalog.products.in_stock` and `inventory.stock.available` now move together. Super admin product review already shows one card per group — its **Approve**/**Reject** now cascades to every live sibling and reports the count (`PUT /seller/products/{id}/status`). Checkout writes each ordered option as its own `checkout.order_items` line carrying `variant` (the pack label), and the rider stop carries those lines so **Items to pack** lists the packs the customer actually bought. No route was added or removed beyond `PUT /seller/inventory/group/{groupID}`. |
| 1.153 | 15 Dec 2026 | **A layout saved in the Studio no longer disappears from the phone outside shop hours.** The auto-fill behind every Home/Mart/Food rail was dayparted by the selling shop's IST window (`public.is_item_available_ist*` in `catalog.newestActive` and `directory.NewestDishes`), so outside 09:00–21:00 every auto rail resolved to zero rows and a rail authored `hideWhenEmpty` then dropped out of the saved feed — the Studio canvas drew the rows while the phone showed a gap. The fill now serves the rows it would show once the shops open; a shut shop's card greys, its chip names the window (`Closed · 09:00 – 21:00`) and its **Add** stays a black, disabled pill on every rail and grid card (it used to be hidden there), so the rail reads closed rather than broken. Checkout still refuses a shut shop with `409 store_closed`. No route was added or removed. |
| 1.152 | 7 Dec 2026 | **The landing-page seller application only submits area codes it can prove and waits for every document.** `/sell-with-us` step 1 keeps the pin-derived **Serviceable area** but drops the 100 km nearest-centroid guess: a district name that matches no master row reveals the inline state + district pickers (state pre-seeded from the pin) so a code the gateway would reject is never submitted. Step 2 is now **Owner PAN, licence & bank** — the three agreement tick-boxes are gone (submitting the application is the acceptance) and IFSC is validated in bank format (`^[A-Z]{4}0[A-Z0-9]{6}$`) before the round trip. **Submit** stays disabled while any licence/passbook upload is in flight, and after a failed upload until it is retried, so an application can never race its own document bytes. No route was added or removed. |
| 1.151 | 6 Dec 2026 | **The landing-page seller application now derives the serviceable area from the pin and stops asking for details it can derive.** `/sell-with-us` step 1 drops the separate **Business address** field (the shop address is read-only, filled by the map pin) and adds a **Same as owner number** tick on **Shop number** that mirrors the owner number. A new `resolveShopArea` (`src/lib/seller-geo.ts`) matches the pinned shop to a live state + district by name (folded/loose) with a bounded nearest-centroid fallback (100 km), shown as **Serviceable area**; an unmatched pin reveals inline state + district selects under the map. Step 2 no longer asks for GSTIN, state/district or a contract-tier choice — the lowest-commission live tier is auto-selected and shown read-only (retry when the catalogue is unreadable, **Submit** disabled until it loads). A missing Maps API key now shows an explicit alert instead of silently hiding the map. No route was added or removed. |
| 1.149 | 6 Dec 2026 | **The landing page now submits the full seller application in two steps.** `/sell-with-us` collects account, PAN, payout and passbook details in step 1, then multiple Mart/Food/Pharma shops in step 2 (live category/subcategory, shop pin, licence and at least one photo per shop), a contract tier and three agreements. Shop photos use `/media/avif`; private KYC files use the session-scoped applicant ID and the public KYC upload-url → signed PUT → confirm flow. The application posts directly to the intended public seller endpoint with `source: "web"` and `otpVerified: false`; there is no Firebase or OTP gate. The partner-page CTA now says **Start your application**. |
| 1.148 | 6 Dec 2026 | **The rider app keeps presence alive and alerts on both senses.** `useDeliveryShiftLifecycle()` is now mounted once in `DeliveryPartnerApp`, so the heartbeat and the Android foreground tracking service keep running from any page while the rider is online (before, nothing mounted it and dispatch never saw a live fix). The geofenced actions — **Arrived at store**, **Mark delivered**, the pickup-QR scan and the OTP handover — beat the current fix first, so a coordinate from the 2-minute cadence cannot answer `422 geofence_too_far` to a rider at the door. **Settings** gains **Sound on new offer** beside **Vibrate on new offer** (both persisted in `faazio.delivery.settings`), and a new offer plays the bundled chime. `DELIVERY_GEOFENCE_MAX_METERS=0` (or negative) now really disables the geofence, as documented; the 250 m default applies to empty/unparseable values. No route was added or removed. |
| 1.147 | 6 Dec 2026 | **Delivery arrivals and handovers are geofenced.** `/delivery/stop/{id}/status` (`AT_PICKUP`, `DELIVERED`), `/delivery/pickup/verify` and `/delivery/otp/verify` now compare the rider's live heartbeat with the stop coordinates and refuse with `422 geofence_too_far` (message names the distance) beyond `DELIVERY_GEOFENCE_MAX_METERS` (default 250 m; applied only when both a heartbeat and the stop coordinates exist). The OTP attempt is not consumed by a refused handover, and the rider QA orchestrator positions heartbeats at each stop and asserts both refusals. No route was added or removed. |
| 1.146 | 6 Dec 2026 | **App layout curates copy, scheduling and the Home header.** The SDUI Studio inspector gains English/Tamil titles, a **See all** CTA label + `faazio://` route, a per-rail **Sort** (Newest / Highest discount / Top rated / Price low–high), an IST **Active from / to** window and a **District scope**, and every hero slide gets its own headline, poster, tap route, coupon code and window. A new **Header & tiles** editor publishes the Home surface/search-bar colour, light/dark status bar, up to 6 rotating search hints and up to 6 Mart/Food/Pharma sector tiles onto the widget plane. The compile pass normalizes legacy sections, drops out-of-window/out-of-district sections and slides, ranks rows before the limit, and prefers the Tamil title on a `ta` locale; `default_layout.json` ships the Tamil headlines, see-all copy and per-rail sort. No route was added or removed. |
| 1.145 | 6 Dec 2026 | **Product photos upload from the Android Seller Partner app, camera included.** The seller shell (`com.faazio.sellerpartner`, a `react-native-webview` page) now sets `allowFileAccess` and a new `allowContentAccess` WebView property, so Chromium can read the `content://` URIs the photo picker and camera return. The portal's media gate asks for `camera` (plus `READ_EXTERNAL_STORAGE` on Android ≤ 12) before the first pick, which is what makes react-native-webview add **Camera** to its chooser, and the tap opens the `<input type="file">` synchronously so the picker is never refused for lost user activation. The library is patched (`patches/react-native-webview+14.0.1.patch`) to grant the camera app write access to the `FileProvider` `EXTRA_OUTPUT` URI (no more 0-byte captures) and to resolve the pending file chooser with "no file" when no camera/gallery activity can be launched, so a failed tap no longer freezes the control. Picks accept HEIC/HEIF and an empty MIME from SAF, the 8 MB `MAX_UPLOAD_BYTES` cap now applies to the compressed 1024×1024 WebP instead of the raw file (25 MB raw pick cap), and photos over 2 MB decode through `createImageBitmap` at a 1600 px bound to avoid renderer out-of-memory on 48–108 MP captures. Desktop and mobile browser uploads are unchanged. No route was added or removed. |
| 1.144 | 5 Dec 2026 | **Selling hours now asks for AM or PM instead of a 24-hour clock.** The **Selling hours** cards on `/seller/products/new`, `/seller/products/[id]/edit` and the `/seller/menus` dish drawer split into a labelled **Window 1** card with a **From** row and a **To** row; each row is an hour picker (`1`–`12`), a minute picker (5-minute steps) and an explicit **AM / PM** pair, the selected one filled in brand blue. A summary line under each card reads the window back in 12-hour form (`7:00 AM – 10:30 AM IST`) and adds *(ends the next day)* for overnight windows. The stored value is unchanged — the same 24-hour IST `HH:MM` pair in `availability_slots`, so `public.is_item_available_ist`, the PDP's **Available …** state and checkout's availability guard behave exactly as before; an off-grid stored minute (e.g. `16:07`) stays selectable. No route, endpoint or DB change. |
| 1.143 | 5 Dec 2026 | **The new-listing form requires MRP and drops the Vegetarian toggle.** On `/seller/products/new` every pack now shows an always-open **MRP ₹** input, placed first and **Selling price ₹** second (MRP \| price \| pack size from `md:` up), with no `+ Add MRP` collapse or `✕` reset; submit blocks with *"Enter an MRP above ₹0"*, *"Enter a selling price above ₹0"* and *"MRP must be at least the selling price"*, and new packs start with the MRP field open. The **Vegetarian** toggle is gone from this page — listings it creates are saved veg (never veg for PHARMA), and the edit page's toggle still changes it. The edit page keeps its optional, collapsible MRP. No route was added or removed. |
| 1.142 | 5 Dec 2026 | **Sellers can set selling hours per product and per dish, and the app only sells inside them.** Migration `0195` adds `availability_slots` (JSONB, default `[]`) to `catalog.products` and `directory.menus` plus `public.is_item_available_ist(...)`. The portal shows a **Selling hours** block on `/seller/products/new`, `/seller/products/[id]/edit` and the `/seller/menus` dish drawer: up to 8 `HH:MM` IST windows, empty = inherit the shop's `open_time`–`close_time`, inline validation, **Add window**. Saves through `PUT /seller/products/{id}` and `POST`/`PUT /seller/menus` are instant — no `PENDING_REVIEW` reset, no admin approval. `GET /seller/stores` hours now render on `/seller/outlet-info` as `HH:MM – HH:MM IST`. The customer PDP disables Add and reads **Available Today, 4:00 PM** when the item is outside its windows, and checkout refuses it with `409 item_unavailable`. No route was added or removed. |
| 1.141 | 5 Dec 2026 | **The Add product page no longer repeats what the seller already registered.** On `/seller/products/new` the Category section drops the **Sector**, **Registered Category** and (when the seller has exactly one live store) **Store** cards, so the one thing that is still a real choice — the **Sub-category** card — leads the page and always opens the searchable sheet, including for a registered shop pinned to one root category (that root still filters the leaf list, and its `GST` rate stays on the card). The store is picked automatically from the seller's live stores; the Store card reappears only when there are two or more live shops, or when none is live so the missing requirement stays visible with its link to **Stores**. No route was added or removed. |
| 1.150 | 6 Dec 2026 | **The landing page now submits the real application with no Firebase or OTP step.** `/sell-with-us` renders a concise title and the exact customer-app two-step form: **Business & shop details** (owner, business address, phone, email, shop vertical/category/sub-category/location/photos) then **KYC, bank & agreement** (PAN/GSTIN, state/district, licence + private upload, bank/passbook, contract tier and three clickwrap boxes). It calls `POST /public/sellers` with `source: "web"`; the gateway runs the same validations but writes `user_id = NULL`. Private KYC bytes use the new anonymous `POST /public/media/kyc`; public geo/tier/category aliases serve the form. The legacy `/admin/*/seller-inquiries` pages, their board and API calls are removed; the Sellers list/detail keep one source badge — **Landing Page** or **Customer App**. |
| 1.142 | 6 Dec 2026 | **The landing page began filing the real application, and every seller showed where it came from.** This first web cut used a Firebase phone-code gate and `POST /sellers` with `source: "web"`; it is superseded by 1.150, which removes Firebase/OTP and uses the public endpoint. The anonymous enquiry intake (`POST /seller-inquiries`) and its admin queue were retired, so **Seller enquiries** left the sidebar. The portal's Sellers list and seller ledger render one badge: **Landing Page** or **Customer App**. |
| 1.140 | 5 Dec 2026 | **The Sell with us outcome screen is a seller workspace, not a mixed shop list.** The under-review and approved cards now open with the **Seller workspace** eyebrow and split every shop into two labeled sections: **Active shops** (name, `category › sub-category`, **Live**, and **Request change**, which opens the fee change request for that one store) and **Under review** (name, category, **Under review**, no change action until it goes live). **Register another shop** replaces **Register another category / shop** and is now the filled primary action; it also fixes a real dead end — tapping it from an under-review or approved card used to leave the status card on screen instead of the form, because the status branch won the render. No route was added or removed. |
| 1.139 | 5 Dec 2026 | **Sell with us shows the category and sub-category pickers again.** Step 1's Mart / Food / Pharma chips now load the chosen brand's tree and render the required searchable **Shop category** dropdown (active root categories) plus the required searchable **Sub-category** dropdown (that root's active direct children), each with loading and honest unavailable states. **Next** now names *"Choose where to sell — Mart, Food or Pharma."*, *"Pick the shop’s category."* or *"Pick the shop’s sub-category."* instead of blocking on an invisible control, and a brand or root change clears the lower pick. No route was added or removed. |
| 1.138 | 5 Dec 2026 | **Deleting a seller is now a two-phase "Drain & Purge", and its old orders no longer lose their content.** Migration `0193` adds `PENDING_DELETION` to `seller_status`, `sellers.sellers.deletion_requested_at`/`deletion_requested_by`, the queues `sellers.purge_queue` + `media.purge_queue` (R2 keys), the trigger `orders_queue_seller_purge` (queues the purge when a parked seller's last live order turns terminal) and, on `checkout.order_items`, `image_url` + `item_removed` with `store_id`/`product_id` detaching instead of blocking the delete; `payments.payouts`, `payments.settlement_ledger` and `ads.wallet_ledger` keep their rows with `seller_id = NULL`. Super admin `/admin/super/sellers` and the seller ledger gain **Delete seller** (preview sheet with catalogue counts, orders in flight and unsettled money, then immediate purge or a **Scheduled for deletion** badge with the orders left) and **Cancel deletion**; the gateway's `sellers.Drainer` purges drained accounts in one transaction and cart/checkout writes are refused while draining. In the customer app a receipt line whose product was purged reads **This item was removed** and opens nothing, while the amount stays in the totals. Adds `GET /sellers/{id}/deletion-preview`, `DELETE /sellers/{id}` and `POST /sellers/{id}/cancel-deletion`. |
| 1.137 | 5 Dec 2026 | **Each shop is bound to exactly one Mart category, and a second category means a second shop.** Migration `0192` adds `directory.stores.approval_status` (default `PENDING_REVIEW`, `ACTIVE` backfilled from the account's status), a trigger requiring an active MART root (`parent_id IS NULL`) plus one of its leaves, the indexes `stores_seller_category_idx`/`stores_approval_status_idx`, and drops `0149`'s one-vendor-per-account unique index. `POST /sellers` now requires root + sub-category for a MART shop and, for an `ACTIVE`/`PENDING_REVIEW` account, adds a new `PENDING_REVIEW` shop instead of a second account; `PATCH /sellers/{id}/stores/{storeId}` corrects a shop's binding and/or verdict, and an `ACTIVE` verdict publishes that shop alone. Seller product writes refuse a leaf outside the shop's root. The customer app's under-review and approved cards list every shop with its `category › sub-category` and state, plus **Register another category / shop**. On the portal, `/admin/super/sellers` gains a **Mart category** column and the seller ledger a **Shops and Mart category** table with **Adjust category**, **Approve** and **Reopen**; the Categories sheet saves each sub-category's allowed units and quick-pick pack sizes into `taxonomy.category_pack_specs`. No route was added or removed. |
| 1.136 | 4 Dec 2026 | Product creation only allows live seller stores, matching the gateway's create scope. Stale offline store selections fall back to a live store, the picker explains when no live store is available and links to Stores, and the submit gate requires a live store. The server-side proxy now accepts only a bare gateway origin; the env guard blocks path-prefixed URLs that would make API requests 404. No API route changed. |
| 1.135 | 4 Dec 2026 | The seller portal normalizes persisted `img.faazio.in` media URLs to the active `img.faazio.com` host when reading gateway responses, resolving product images and loading/editing SDUI banners. It also normalizes that host in legacy CDN build configuration; Vercel still needs `NEXT_PUBLIC_MEDIA_CDN_BASE=https://img.faazio.com` and a redeploy for the permanent configuration. No route or control changed. |

| 1.133 | 4 Dec 2026 | **Product review is now a real editable form, the request queue is grouped per pack, and moderation is two-way.** Migration `0190` adds `catalog.products.submitted_at` (backfilled from `created_at`; re-stamped on every create or resubmission into `PENDING_REVIEW`). `POST /seller/products` now forwards `options[]`, so a multi-pack submission writes all sibling rows under one `variant_group_id`; a new `GET /seller/products/{id}` returns that product plus its siblings in `variant_order` (owner seller, district admin or super admin). `/admin/super/products` shows `PENDING_REVIEW` **and** `CHANGES_REQUESTED` as one card per pack group (pack chips with each price, submission date), and **Review** opens `ProductReviewDialog` — the seller's own form layout (English/Tamil names and descriptions, category leaf with GST, 1:1 photo, veg/Rx, `PackRows`) — with **Save & approve**, **Request changes** and **Reject**, each note stored in `review_reason` and appended to `admins.audit_logs`. Decisions enqueue `PRODUCT_CHANGES_REQUESTED` / `PRODUCT_REJECTED` / `PRODUCT_APPROVED` to the seller; a resubmission enqueues `PRODUCT_RESUBMITTED` (create: `PRODUCT_SUBMITTED`) to every super admin. New page `/admin/super/notifications` is the review inbox + outbox, with an unread bell in the admin shell, and a `PRODUCT_*` row deep-links to `/admin/super/products?productId=<id>`, which opens that request's review form. The seller edit page loads the group from the detail endpoint, shows the admin's note, and resubmits in one save. |
| 1.132 | 4 Dec 2026 | **Every seller photo is now cropped to a locked 1:1 square and saved as WebP.** Picking or dropping a cover photo in `/seller/products/new`, `/seller/products/[id]/edit` (Mart/Pharma) or the inline **Dish photo** field in `/seller/menus` (Food) opens a new **Crop to a square** modal: one fixed 1:1 frame with no aspect handles, drag to pan and a `1.00×`–`3.00×` zoom slider clamped so the photo always covers the frame, captioned "Drag to position & zoom — shoppers see this exact 1:1 square frame on cards and detail pages." **Crop & Save** renders that frame at ≤1024×1024 (source size when smaller, never upscaled) and encodes WebP at 0.82 (JPEG-on-white only where the browser cannot encode WebP), so the card, search row and detail hero show the seller's own framing with no silent crop. Uploads go through `POST /media/upload` with the crop's declared `width`/`height`; the gateway stores them and refuses a non-square pair for `PRODUCT`/`MENU` owners (`400 not_square`, 2px tolerance), and `/media/confirm` re-checks stored dimensions before publishing. The Mart **search row** now draws its thumbnail as a 90×90 `cover` square instead of the old 3:4 `contain` box, so no square photo letterboxes in search. No route was added or removed. |
| 1.131 | 4 Dec 2026 | **Pack & price is now a mobile-first stack of pack cards.** In `/seller/products/new` and `/seller/products/[id]/edit`, each pack is its own card (`Pack 1 · 1 L`) with an **In stock** pill and, on extra packs, a `×` remove in the header bar, and a body of full-width rows on phones — `Selling price ₹` + `MRP ₹` side by side, then `Pack size` (`[ Qty ]` + `[ Unit ]`) across the card — that becomes three columns from `md:` up. Stock and remove no longer wrap into a half-width second row, and the `Unit` select no longer truncates at 360 px. The dashed `+ Add MRP` button opens the MRP field at input height (with an `✕` reset to price), and the section subtitles now read "Add one or more pack sizes…" (new) and "Set the selling price, optional MRP, and pack size…" (edit). Behaviour is unchanged: rows still travel as `options[]` into one variant group. No route was added or removed. |
| 1.130 | 4 Dec 2026 | **Checkout and discovery are now district-scoped, and product review gained a soft rejection.** Migration `0188` adds `district_code` to `directory.stores`, `directory.dining_venues` and `checkout.addresses` (backfilled from the owning seller / the shopper's profile, indexed). Discovery reads (`GET /search`, `/search/voice`, `/stores`, `/stores/nearby`, `/products/nearby`, `/venues`) carry the shopper's district (`?district=` or `X-District`) and filter on it; every affected Valkey key gained a district segment. `POST /orders` now rejects a cart whose store sits outside the delivery address's district with `409 unserviceable_district`, and the app shows that exact message (as it now does for `out_of_stock`, `store_closed`, `duplicate`). The three discovery lists keep a 10-item floor on `limit`. The seller board also gained its two-step ladder in the portal — **Accept** NEW → ACCEPTED and a separate **Mark Packed** — with the Packed tab covering both. Admin moderation gained **Request changes** (`CHANGES_REQUESTED`: the listing goes back to the seller to edit and resubmit on save) alongside Reject. No route was added or removed. |
| 1.129 | 4 Dec 2026 | **Stock is one boolean across all three verticals and Section 4 is gone.** Migration `0187` adds `catalog.products.in_stock` (per SKU row; variants are their own product rows) and `directory.menus.in_stock`, scripts `in_stock = coalesce(stock_qty > 0, true)`, then drops the numeric count columns (`catalog.products.stock_qty`/`opening_stock`/`available_qty`, `inventory.stock.stock_qty`, `stock_reservations`) and every `NOT NULL` on the ten Section 4 columns. The seller portal's product form is now three sections (Category, Basics, Pack & price): **Compliance & stock** and its legal-metrology fields are removed and each pack row carries an **In stock** checkbox instead of a quantity. The inventory console shows an **In stock / Out of stock** pill with an out-of-stock filter (no low-stock threshold, no restock quantity), and Food dishes get an **In stock** toggle beside their listing toggle. Checkout verifies availability (`409 out_of_stock`) instead of decrementing; the customer PDP drops the "Only N left" banner and the per-line quantity ceiling. New route `PATCH /seller/products/{productId}/stock` (`{"inStock": false}`); `PUT /seller/inventory/{id}` and `PATCH /seller/menus/{venueId}/{dishId}/status` now take `inStock`. |
| 1.128 | 3 Dec 2026 | **Pack & price is now a compact side-by-side row layout.** In `/seller/products/new` and `/seller/products/[id]/edit`, each pack is one horizontal row — `Selling price ₹ | Pack size | Stock` — instead of tall stacked blocks. A small `+ MRP` toggle sits under the price; pack size is a `[ Qty ] + [ Unit ]` pair with the leaf's `pack_size_specs` as quick-pick chips above it and the shopper label derived from the formatted size (`1 L`, `500 ml`, `1 kg`, `500 g`, `6 pc` — never lowercase `1 l`). The redundant `Net unit: Fixed by the pack type`, `Shoppers see:` and `Variant label` fields are gone from the main row. A **`+ Add pack`** button appends another side-by-side row (own stock, `×` to remove), so `Milk` is entered once with `₹70 | 1 L` and `₹35 | 500 ml`. Submission is unchanged: two or more valid rows still travel as `options[]` and the gateway writes one `variant_group_id` atomic group, keeping the app's "Choose an option" sheet working. No route was added or removed. |
| 1.127 | 3 Dec 2026 | **Mart category drill-in reads products by taxonomy id and offers a sub-category pill rail.** Each stacked sub-category section now queries `GET /search?subcategory_id=<leaf id>&app=…` instead of keyword-matching its own name (the gateway's `BrowseByCategory` matches the leaf exactly and orders variant-group siblings by `variant_order`), and a horizontal pill rail under the header jumps to any section. The seller product form (web portal) gains the leaf's **pack vocabulary** from `taxonomy.category_pack_specs` (migration `0186`, seeded from `mart_image_taxonomy_v3.xlsx`): `pack_size_specs` render as quick-pick size chips and `allowed_units` are named under the unit row. A **More pack options** card creates several packs in one submit — the rows travel as `options[]` and the gateway writes them as one variant group, so the app's "Choose an option" sheet is populated straight away. No route was added or removed. || 1.126 | 3 Dec 2026 | **Seller product create/edit drops return & refund policy and asks for one cover photo.** The **Return policy** field (and its refund-window siblings) is gone from the Mart / Pharma / Food product form and the edit page; the gateway also strips `returnPolicy`, `refundPolicy`, `returnWindowDays`, `refundWindowDays` from a product's `attributes` on seller writes, and migration `0185` purges the same keys from existing `catalog.products.attributes` (top level and `legalMetrology`). The form now takes a **single product photo** — that one image is the cover in the customer app — instead of a gallery, so `galleryKeys` is no longer sent. Order-level refunds (reject / cancel → customer refunded) are unchanged. No route was added or removed. |
| 1.125 | 3 Dec 2026 | **Superadmin View now reveals holder-changed passwords too.** The existing **View** dialog still fetches `GET /admin/portal-users/{id}/password` and offers masked display, **Show/Hide** and **Copy**; now every password change and invite acceptance also replaces the AES-256-GCM sealed `password_view` copy, so the superadmin sees the current password (legacy passwords from before migration `0181` remain unrecoverable until reset). Argon2id `password_hash` remains the sign-in authority and reveals stay audit-logged as `PORTAL_USER_PASSWORD_VIEW`. No route was added or removed. |
| 1.124 | 3 Dec 2026 | **Seller product and dish forms fill the Tamil name live as you type.** The **Product name (Tamil)** box (product create + edit) now sits directly under the English product name, and the menu drawer's **Tamil name** sits under the dish name; typing the English name debounces 250 ms into `GET /transliterate?lang=ta&q=` and lands in the editable Tamil box, with up to four alternative readings as chips (whole name, or one word labelled with its English source). Editing the box or tapping a chip stops the auto-fill (`nameTaEdited`); an unreachable gateway falls back to the local rule table, and numbers/units (`500mg`, `1kg`, `250ml`, `650`) are kept verbatim. On save, an empty `name_ta` is worded server-side by the same helper and merged into `phonetic_aliases`, so Tamil voice search matches listings even when the seller skips the field. No route was added or removed. |
| 1.123 | 3 Dec 2026 | **The Sell with us drafts board now shows the applicant's whole form, in their layout, live.** Every answer the customer app collects is mirrored (`PUT /seller-drafts/me` → `sellers.drafts.details` jsonb, migration `0184`): owner name/number/email, PAN, GSTIN, shop name/number/address, category + sub-category path, pinned shop location, licence name/number, payout beneficiary/bank/account/IFSC, contract tier and platform fee — plus a `captured`/`missing` status per attachment (shop photo, licence document, passbook). The board renders it as the app's own form — `01 Business account`, `02 Owner PAN & licence`, `03 Payout account`, `04 Rate card` — with an `answered / total` meter, *Not answered* on every question the applicant skipped, and an attachment stamp per slot, inline (row chevron) and in the **View form** dialog from one shared component, so the popup is the same form and not a summary. Draft image/PDF bytes still never leave the phone. No route was added or removed. |
| 1.122 | 3 Dec 2026 | **A superadmin can see which devices a seller is signed in on, and how many.** The seller ledger (`Sellers → View`) gains a **Signed-in devices** card under the KPI strip: one row per live sign-in of that seller's logins — web portal or seller app — with the device (`Chrome · Windows`, `Faazio app · Android`), the email it signed in as, signed-in time, last activity and the session's expiry, plus a live "N signed in" badge. It reads `GET /admin/sellers/{id}/devices` from `admins.portal_sessions`; the coarse device label is parsed from the sign-in User-Agent and stored on the session (migration `0183`, raw UA never kept). Signing out or an expired session removes the row on the next poll. No route changed. |
| 1.120 | 3 Dec 2026 | **Sell with us now asks for a sub-category, and the admin review page is the app's two stacked forms.** Form 1 gains a required searchable **Sub-category** dropdown under the searchable **Category** dropdown, listing only the picked category's active children (one `/categories` read per app; disabled with an honest placeholder when the tree cannot be read), and **Next** names whichever is missing — a category change clears the sub-pick. The picked leaf travels as `subCategoryId`, is validated as an active child (`400` otherwise) and is stored in `sellers.sellers.seller_subcategory_id` (migration `0182`). The shop's pinned location is kept as the **full reverse-geocoded address**, and `/admin/district/sellers/[id]` shows it as the shop address with no map lookup — that page now stacks exactly two forms, **1 · Business account** and **2 · Owner PAN, licence & payout** (the payout account and the KYC files sit inside form 2 instead of a third block). No route changed. |
| 1.120 | 5 Dec 2026 | **A seller now actually receives the admin's "request changes" on a listing.** The superadmin review dialog used to fire the status write and show **Changes requested** straight away; a failed write left the listing `PENDING_REVIEW` with no note and the seller got nothing. The decision is now awaited (`setProductStatusNow`), so success only shows once `PUT /seller/products/{id}/status` persisted and the `PRODUCT_CHANGES_REQUESTED` notification was enqueued (an enqueue failure is logged with product and store ids). The seller header bell's inbox is rebuilt in the console's card style — kind icon, relative time, unread tint, **Mark all read** — and product review rows open `/seller/products/{id}/edit` (via `data.deepLink`, else `data.productId`) so the request lands on the form to fix. That edit page now shows the reviewer's note as a warning callout whenever a reason exists plus a status chip (Under review / Changes requested / Live / Rejected) in its header. |
| 1.119 | 3 Dec 2026 | **A superadmin can now view a credential's password from the Credentials page.** Each row gains **View** beside **Reset**: a dialog fetches `GET /admin/portal-users/{id}/password`, shows the password masked, and offers **Show/Hide** and **Copy**. The gateway keeps a sealed copy (AES-256-GCM, key derived from `PORTAL_PEPPER`, migration `0181` `admins.portal_users.password_view`) of any password a superadmin issues — approval mint, credential create, reset, district-admin create/grant — while Argon2id `password_hash` stays the sign-in authority; a password the holder sets themselves clears the copy, so **View** answers `password_unavailable` and offers **Reset to issue a viewable password**. Every reveal is audit-logged as `PORTAL_USER_PASSWORD_VIEW`. No route was added or removed. |
| 1.118 | 3 Dec 2026 | **A district admin's Vertical access now switches that sub-app off for the whole district.** When no active district admin in a district keeps Mart / Food / Pharma ticked, the customer app shows **"<Mart\|Food\|Pharma> from Faazio is not active in your area"** on that sub-app's home page (Mart and Pharma `SubApp`, Food `FoodHome`) with **Back to home** and **Check again**, and no feed request is made. Every such visit is counted per district and the district-admins board's **Access** column strikes the switched-off app name with the district's customer count beside it (tooltip: viewers, page loads, reset rule); turning the vertical back on clears the count so a later switch-off starts fresh. A vertical one admin unticked stays live while another active admin in the district keeps it. No route was added or removed. |
| 1.117 | 3 Dec 2026 | **Assigning a district admin is quicker and the invite now arrives by email.** The **Assign admin** drawer drops its state/district filter pair for a single **searchable district dropdown** — type a district name or code, pick it, done; a drill-down still opens it locked to its district. **Invite** mode now sends the `/accept-invite/admin?token=…` link with **nodemailer from the portal deployment** (the gateway cannot open outbound SMTP, so it hands the invite facts to the portal's server-only route), and **Resend** re-mails a freshly rotated link instead of only copying it. If SMTP is not configured the flow degrades to the copy-only link and says email is unavailable. No route changed. |
| 1.116 | 3 Dec 2026 | **The super-admin Sell with us drafts board now matches the app's real wizard.** "Stopped at" was labelling a six-step rail that does not exist; the app's form has two steps, so it now reads **1 · Business account (owner, shop & address)** and **2 · Licence, bank & passbook** — someone stalled on bank details is no longer reported as stuck at "Shop & address". Rows untouched for over 14 days carry a **Stale** badge, phone numbers are masked (first three and last two digits) in both the row and the **View** dialog, and the dialog gains **Dismiss draft** (`DELETE /seller-drafts/{userId}`, superadmin-only) to clear a lead that will not return — the autosave only, never the account or the application. The read now excludes any account with an application that is not `REJECTED`, so a submit whose post-submit clear failed cannot sit on the board forever; a rejected applicant stays because their form reopens. Signed-out visitors still never mirror a row. |
| 1.115 | 2 Dec 2026 | **The seller order ladder gains two rungs: ACCEPTED and OUT_FOR_DELIVERY.** Seller **Accept** now moves a NEW order to **ACCEPTED** (preparing) and a new **Mark Packed** button moves ACCEPTED → **PACKED** (ready for pickup, triggers dispatch); the rider's pickup scan moves PACKED → **OUT_FOR_DELIVERY** and the handover moves it to **DELIVERED**. The seller Orders board **auto-refreshes every 6 s**, and inside the native seller app a newly arrived order **rings the phone** until the NEW queue empties. Admins get a **stale-order alert bell** (store not accepted > 3 min, accepted/packed with no rider > 5 min, rider stuck at pickup, rider offline) with a chime and an acknowledge button, and Manual allocation can pass `immediate: true` to land a job already accepted with no 45 s window. The rider's stop card also gains a **Navigate** button that opens the phone's maps app. | Add sits beside each price and becomes `− 1 +`.** `VariantPickerSheet` no longer selects a row with a round tick. Every row shows its price at the right edge with an **Add** button next to it; tapping Add turns that spot into a `− 1 +` stepper for that SKU (down to 0 returns the Add). Shoppers can therefore take several sibling sizes/packs and several of each in one pass. `confirmVariant` becomes `confirmVariants(selections)` — each chosen SKU lands as its own cart line with its own unit count, then the vendor page opens once. `AddonPickerSheet` keeps its tick + stepper. No route changed. |
| 1.114 | 2 Dec 2026 | **The variant sheet drops the tick: Add sits beside each price and becomes `− 1 +`.** `VariantPickerSheet` no longer selects a row with a round tick. Every row shows its price at the right edge with an **Add** button next to it; tapping Add turns that spot into a `− 1 +` stepper for that SKU (down to 0 returns the Add). Shoppers can therefore take several sibling sizes/packs and several of each in one pass. `confirmVariant` becomes `confirmVariants(selections)` — each chosen SKU lands as its own cart line with its own unit count, then the vendor page opens once. `AddonPickerSheet` keeps its tick + stepper. No route changed. |
| 1.113 | 2 Dec 2026 | **The login phone field hard-stops at 10 digits.** The number input now takes digits only and refuses an 11th digit (typed or pasted), shows a live **n/10** counter at the right edge of the field, and guides inline: "N more digits to go", then a danger border plus "That number doesn't look right…" once 10 digits fail `isValidPhone`. A pasted `+91 98765 43210` normalises to the 10-digit national part. **Send code** stays disabled until the number is valid. No route changed. |
| 1.112 | 2 Dec 2026 | **The "Add ⌃" caret and option sheet now reach the Home/Mart rows the first backfill missed.** Migration `0171` only grouped products that already had a `store_id`; `0175` assigned the remaining owners later, so the Home **Daily Essentials** cards (`md-1`…`md-6`, e.g. Organic Whole Milk), vendor-page recommendations and other size-bearing MART lines still reported `hasVariants = false` while Sponsored picks (already owned) showed the caret. `0176_variant_backfill_mart_after_ownership.sql` re-runs the stated-size rule for those 22 rows, so their Add pill reads **Add ⌃** and opens the same variant sheet as every other pack. No screen, route or button was added or removed. |
| 1.111 | 2 Dec 2026 | **The options sheet takes quantities: tick a row, then `− 1 +`.** In both pickers — `AddonPickerSheet` (food add-ons) and `VariantPickerSheet` (sibling size/pack SKUs) — a chosen row keeps its round tick and its right edge becomes a `− 1 +` stepper, and the sheet has one **Add to cart** button in the footer carrying the running total instead of a per-row add. `addToCart` gains a trailing `units` argument so one tap can put N of the same line in the cart; `addonPrice` is `Σ price × quantity` and the cart line reads `Milk ×2`. The mart/home feed's edge copy is now bounded to the origin's own 300 s SDUI TTL, so a rail can no longer show a two-hour-old body (an item without the caret or its owner) while "View all" reads the live catalogue. No route changed. |
| 1.110 | 2 Dec 2026 | **One Add path and one vendor page, everywhere.** Every Add that is not already inside the item's own page now goes through the single `requestQuickAdd` service and its one `QuickAddOverlay` at the app root: Home rails, Mart deals / daily essentials / deals landing / catalogue grids, pharma home and category rows, search rows, favourites and the product-detail related rail all ask for the sibling size or add-ons first, add the confirmed line, then open the owning page — vendor profile (`SubApp` with `initialVendorStoreId`), restaurant profile (`FoodApp` → `RestaurantProfile`), or medical shop (`MedicalShopDetails`). The duplicate vendor page (`SubApp` vendor profile route + `VendorDetailScreen`) is removed, so a vendor can no longer open as a near-copy of its profile; already being on that vendor's page no longer pushes a second one. Restaurant menu/profile keep their inline add-ons since they are the item's own page. | — and the scoped cart pill no longer hides previously-added items.** Home cards and food category/search dish rows run through a new `useQuickAdd` flow: a dish with real add-ons opens the add-on sheet, a product with sibling SKUs opens a new `VariantPickerSheet` (variants read from `GET /product/{id}`; a failed read adds the base item rather than inventing options), and only the confirmed line is added. After the add, Home opens the vendor / restaurant / medical page with the item preselected — restaurant menu scrolled to the dish (`focusDish`), vendor page and medical shop seeded with the item's category in their search (`initialQuery`, new param on `MedicalShopDetails`). Food category drill-in and Food home's **Today's Special** now land on the serving restaurant instead of staying put. Separately, the restaurant pill counts through `restaurantCartCount` (scope `FOOD` + `storeId`) instead of the legacy `restaurantId` tag, and every Mart/pharma/deal add now tags `storeId`, so a hydrated or previously-added line shows its pill without waiting for another add. |
| 1.108 | 2 Dec 2026 | **A closed shop's Add is now black and disabled everywhere, never hidden.** Every product row returned by the gateway carries its selling store's `openTime`/`closeTime` (joined from `directory.stores`), so a card knows the shop is shut without a second read; the app registers both store and product windows in `storeHoursStore`. On Home, Mart, Food, Pharma, search, favourites and the product-detail footer, an item from a shop outside its hours keeps its **Add** pill in the layout but renders it black with a disabled a11y state (an existing stepper reads black and disabled too), and the item image is greyscaled. No route changed; the server still rejects the order with `409 store_closed`. |
| 1.107 | 2 Dec 2026 | **An item with size/pack options now says so on its Add pill: "Add ⌃".** The shared `AddToCartControl` takes a `hasOptions` flag and draws a small upward caret tight to the word "Add" (the pill widens by the caret's footprint, so the label never wraps); screen readers hear "Add <item> to cart, options available". The flag comes from `hasVariants` on catalog responses (server-set: a sibling SKU exists in the item's variant group), carried through Mart deals, daily essentials, search rows, Home ad cards and pharma popular medicines. Tapping Add is unchanged — it still adds the one SKU and opens the vendor page. No route or endpoint changed. |
| 1.106 | 2 Dec 2026 | **The Faazio Coins token now sits beside the search field on all four shopping homes.** A shared `FaazioCoinButton` (navy token tile, gold ₹ coin — the same coin art as the promo banners) renders at the right end of the search row on the Home hub, Food home, Mart home and Pharma home, and opens `FaazioRewards`. The search field keeps its full behaviour on each screen; the coin is a labelled button with a 44dp hit area. A guest who taps it goes through the shared sign-in gate (`runAuthGate`) and lands on Faazio Rewards after signing in, matching the account-bound rules of the ledger. No route or endpoint was added or removed. |
| 1.105 | 2 Dec 2026 | **Product options on the whole catalogue, not three samples.** Migrations `0171`–`0174` give every size-bearing live product a sibling SKU in its variant group (317 groups / 636 rows): a stated pack (`200 g`, `1 L`, `30 tablets`) gets the adjacent standard size, a `1 piece` grocery or medicine line gets its category's standard pack, and a dish serving gets a "Large" portion. Each sibling carries its own price scaled from the base and its own stock row, so the PDP option chips now appear on milk, rice, medicine strips and dishes alike. No screen or route changed. |
| 1.104 | 2 Dec 2026 | **A food dish tapped on the Home feed now opens its restaurant directly.** The card skips Product detail (and the Food home) and pushes the restaurant profile with the menu scrolled to that dish; the match is the dish id first, then the dish name, because a Home row is a catalog product id while the menu is the venue's own dishes. Non-food cards keep Product detail; a food card with no store id or no readable store row falls back to Product detail instead of inventing a restaurant. |
| 1.103 | 2 Dec 2026 | **The blood board gains a district pill, a blood-group pill and a header group editor, and requests now expire.** The old funnel button is gone: under the search field two pills open bottom sheets — a district list read from `GET /geo/districts` (with search and **All districts**) and the ABO/Rh chip grid (**Any group**) — and a pick filters the board straight away. The header shows the donor's current group in an edit pill next to the bell (writes `PUT /donors/me`) and the bell opens **Notifications**, where `BLOOD_REQUEST_NEW` entries appear. The **Ask Blood** sheet adds a **Request expires in** dropdown (1, 2, 5 or 7 days, default 2): the server stamps `blood.requests.expires_at` (migration `0170`), the board hides a request once the deadline passes, and an hourly sweeper deletes expired rows so the PII leaves the database. The "You can make a difference" banner now sizes its art and text so the droplet badge no longer overflows. |
| 1.102 | 2 Dec 2026 | **Super Admin seller ledger gains a per-store Customer visibility switch.** One switch shows or hides the seller name and registered address in the customer app: on, the Mart/Food/Pharma cards and store, restaurant and medical-shop details show the real shop name and address; off, those surfaces render **"Faazio store"** and omit the address. Writes `PUT /admin/seller-stores/{id}/customer-visibility` (`showSellerName` + `showAddress`, migration `0169`) and reloads the ledger. No route was added or removed. |
| 1.101 | 2 Dec 2026 | **The Food home search field moves up beside the back button.** `FoodHeader` is now a single row — the back chevron, then the search field filling the rest of the row to its right — instead of a back-button row with the search bar beneath it, so the header is one line shorter and the hero banner / category rail start higher. The field itself is unchanged: typing still filters the **Today's Special Near You** dish rail and the **Restaurants** grid, **✕** still clears it, the SDUI `header_theme` tint still applies and the flush-to-banner spacing still holds while a promo is live. No route, button or endpoint was added or removed. |
| 1.100 | 2 Dec 2026 | **FaazioCoins drops the Order Streak and Your Rewards cards.** The coins screen now ends after **Coins History**: the streak dot row, the "Your Rewards" discount-card tile and its "complete a streak" empty state are removed, along with their now-unused styles and store selectors (`streakCount`, `lastOrderDay`, `discountCard`, `milestones`). Nothing else is affected — the gateway still returns streak/card data and the You-page streak card still shows the flames and the **My coins** pill; no route or endpoint was added or removed. |
| 1.99 | 2 Dec 2026 | **The Pharma home gets the same curated category image rail as Mart.** `SubAppWrapper` passes `CategoryImageRail` (`app="PHARMA"`, `categoryApp="PHARMA"`) to `PharmaScreen` as `headerRail`, drawn as its stacked tile grid directly under the hero and above Quick Reorder / Top Offers / Popular Medicines, with the shape from `GET /categories/rail-layout?app=PHARMA`. A tile opens the Pharma category drill-in; a failed read renders no rail rather than fixture tiles. The tree behind it is the new **PHARMA taxonomy v2** (migration `0168`, `pharma_atomic_taxonomy_v2.xlsx`: 22 roots / 143 leaves, 20 roots on the rail), which replaces the 64 legacy nodes, re-labels and links 137 of the 145 live PHARMA listings and repoints all 10 PHARMA stores; the 8 sexual-wellness listings stay unlinked (out of the sheet's scope). No route was added or removed. |
| 1.98 | 2 Dec 2026 | **FaazioRewards (Coins) is rebuilt to the reference layout.** The screen is now a back chevron + **Coins** title, a blue **Your Coins** hero (gold coin-stack art, live balance with a coin badge, "1 coin = ₹0.01 · Redeem in whole rupees"), a **How You Earn** card (gift badge; Mart / Food / Pharma rows printing the served rates; the spent-on-Food-only note), then **Coins History** with **Coins Received** / **Coins Used** tiles, the ledger (latest 3, with **View All** once there are more) or the "No transactions yet" receipt illustration. **Order Streak** and **Your Rewards** (the discount card or its empty state) move below in the same card language. Data paths, `GET /rewards` reconcile and the ledger labels are unchanged; no route was added or removed. |
| 1.97 | 2 Dec 2026 | **The Home hub header loses its horizontal category chip rail.** The rail that sat under the search bar (`HeaderCategoryRail` on the Home tab) is no longer rendered — the pinned header is the location row, the search bar and the Mart / Food / Pharma tiles, and the feed starts directly under the sector row (the rail's height is no longer reserved). Nothing else changes: `GET /categories/rail`, `usePagedRail` and the component stay in place for a later reinstatement, Mart's stacked image rail under the banner is untouched, and no route was added or removed. |
| 1.96 | 2 Dec 2026 | **The Mart category rail carries a section title: "What's on your mind?"** The heading sits above the stacked tile grid under the hero banner, styled like the Mart section headers (16sp / 800 / ink, Tamil `உங்கள் மனதில் என்ன?`), and is drawn only when the rail has tiles — an empty or failed read still renders no rail and therefore no heading. |
| 1.95 | 2 Dec 2026 | **Mart's category rail moves out of the header into a stacked image grid under the banner.** The horizontal chip strip that lived in the pinned Mart header is gone; `CategoryImageRail` now draws its categories as a stacked grid (3 rows by default, 4 / 5 / 3 tiles per row for medium / small / large, up to 24 tiles, labels on or off) as the first section under the hero banner. Each tile is square art (`rail_image_url`, migration `0167`) cropped 1:1 in the portal with the banner's own cropper; a category with no art yet draws its category icon and, failing that, a neutral glyph like the Food rail. The superadmin owns the shape and the art (**Categories → rail layout card + rail image field**); a tile opens the Mart category drill-in and a failed read renders no rail rather than a fixture grid. No screen or route was added. |
| 1.94 | 2 Dec 2026 | **Mart "Add" opens the same vendor profile as a vendor card.** Adding from Deals of the Day, Daily Essentials, the sponsored showcase or a Mart search card no longer pushes the standalone vendor details page; it opens the in-wrapper vendor drill-in that **Local Vendors Near You** uses (store taken from the nearby rail, else the standalone page, prefetched), so the back control returns to the feed. Food and Pharma adds are unchanged. No routes changed. |
| 1.93 | 1 Dec 2026 | **Coins promo banners on Home, Mart and Pharma, and a My coins pill on the You page.** A new `CoinsPromoBanners` pair (deep-navy plate, gold coins, stars) sits above **Daily Essentials** on Home and Mart and above **Health essentials** on Pharma: **Earn Faazio Coins / Get food offers** and **Win Streak / Get offers** both open the You tab's streak page. The You-page streak card gains a gold-outline **My coins** pill to the left of **Order now** that opens FaazioRewards; the ledger now labels a spend **Offer applied · food order** and the activity card reads **Coins & applied offers**. Coins stay spendable on Food orders only (the existing `coins_not_redeemable` server guard). No new routes: the cards reuse the `You` tab and the existing FaazioRewards screen. |
| 1.92 | 1 Dec 2026 | **Medical-shop details gains a Pharma-specific disclaimer and licence footer.** The page ends with availability/pricing responsibility, prescription and medical-advice notices, then the pharmacy's actual Drug License No and registered address when present; missing licence data remains hidden. The public store contract now includes the optional drug-licence number for PHARMA stores. No routes changed. |
| 1.91 | 1 Dec 2026 | **Home "Add" opens the item's store; Pharma prescription pill clears the navbar.** On the Home hub, Mart, Food and Pharma home feeds, tapping **Add** still increments the line to **1** and now also opens that item's **vendor / restaurant / medical-shop details** page in the same tap (rows without a store id stay a no-op). Food home's **Today's Special** cards gain the **Add** control that does the same. The Pharma **Upload Prescription** floating pill is lifted above the floating bottom navbar (and above the cart pill when one is showing). No routes changed. |
| 1.90 | 1 Dec 2026 | **The discount-streak counter matches the live streak.** My Account no longer lights a phantom first flame at `0/7`: the `n/7` counter and the flames/dots both use the effective server streak (a missed calendar day reads 0), and both account wrappers reconcile `GET /rewards` on focus. The server now counts streak days on the IST calendar and heals an expired stored streak to 0 on read. The 6th/7th milestone labels (**5%**, **10%**) are a little smaller. No routes changed. |
| 1.89 | 1 Dec 2026 | **The Pharma bottom navbar trades Search for Alerts.** The PHARMA preset of `SubAppWrapper.tsx` now renders **Home / Alerts / Cart / History / Donor**: the **Search** tab is gone and a **bell** tab opens the shared `Notifications` inbox, where the medicals' order confirmations land as `ORDER_*` / `RX_READY` rows. Medicine search still runs from the pinned header's search field. No routes changed. |
| 1.88 | 1 Dec 2026 | **The Food home header loses its Pre-order switch.** `FoodHeader` now carries only the back chevron and the search field; the **Pre-order** filter chip (`ScheduleToggle`) is removed from the header and the Food home grid no longer filters by `acceptsScheduledOrders`. The unused `ScheduleToggle` component and the store's `scheduleOnly` field are deleted. No routes changed. |
| 1.87 | 1 Dec 2026 | **The Food home diet filter drops out of the header and sits under the banner.** `FoodHeader` now carries only the back chevron and the pre-order switch; the **All / Veg / Non-Veg** pills (the full `DietToggle`, with the green-dot / red-triangle veg marks) render centred on their own line in `FoodDietBar` directly below the Food hero banner and above the category rail. The restaurant profile's footer now shows the drawn **FSSAI mark** in the label's own orange / dark blue / green / brown instead of a grey "fssai" word mark. No routes changed. |
| 1.86 | 1 Dec 2026 | **The restaurant profile pins its search bar and diet pills.** The top bar on `RestaurantProfile` carries only the back button. The **Search in {restaurant name}** box sits below the **Menu** title with the **All / Veg / Non-Veg** pills under it; that bar is sticky — scrolled past, it pins directly under the back bar while the store card, offers and store info scroll away beneath it, and it returns to its in-page position at the top of the page. A **Menu** disc tap scrolls each section title clear of the pinned bar. No routes changed. |
| 1.85 | 1 Dec 2026 | **The restaurant profile ends with a Disclaimer + seller identity block.** Below the menu, the page shows the standing disclaimer (restaurant decides menu & pricing; nutrition approximate; some assets AI-generated), then the seller's **FSSAI Licence No** with the fssai mark and its registered pickup address under the restaurant name. Both are the seller's own store record (`stores.fssai_number`, `stores.address`); a seller with neither shows no licence/address line. The store API now returns `fssaiNumber`. No routes changed. |
| 1.84 | 1 Dec 2026 | **The full-menu page pins its search bar and diet pill.** `RestaurantMenu`'s header now carries only the back button: the **Search in {restaurant name}** box and the **All / Veg / Non-Veg** pills sit in one sticky bar that stays at the top while the restaurant name and dish sections scroll underneath. No routes changed. |
| 1.83 | 1 Dec 2026 | **The diet pill is three separate pills with FSSAI marks.** `DietToggle` now renders **All / Veg / Non-Veg** as spaced rounded pills: the active pill is **black** (was green/red/brown) with white text and a white veg mark; inactive pills are light with a thin border, dark text and the green-dot / red-triangle mark. The Food home & search headers use the same pills in a compact (mark-less) variant to fit the header row. No routes changed. |
| 1.82 | 1 Dec 2026 | **The restaurant profile header is down to the back button.** The **All / Veg / Non-Veg** diet pill and the header search icon are gone from `RestaurantProfile`'s pinned top bar; the pill now sits just under the **Search in {restaurant name}** box at the top of the menu list, and searching the menu happens only through that box (and the **Menu** disc's sheet). The full-menu page (`RestaurantMenu`) keeps the pill in its header. No routes changed. |
| 1.81 | 1 Dec 2026 | **The restaurant menu is a sectioned list, and a Menu disc jumps between sections.** The horizontal cuisine chip rail (with its default **Bestsellers** pill) is removed from both the restaurant profile and the full-menu page: dishes now list under one title per cuisine, with the dish count on the right, and no-cuisine dishes appear in a trailing **Other dishes** section. A black round **Menu** disc sits bottom-right just above the cart pill on the restaurant profile; it opens a bottom sheet with an X, a search box over the menu and one row per section (dish count shown) — picking a row closes the sheet and scrolls the page to that section. No routes changed. |
| 1.80 | 1 Dec 2026 | **Badges become dots.** The Home notification bell and the bottom-navbar **Cart** icon now show a plain red dot when anything is unread / in the cart, instead of a count. The bell keeps the unread count in its accessibility label and on the **Notifications** page; the cart count itself is unchanged everywhere it is shown as a number. No routes changed. |
| 1.79 | 1 Dec 2026 | **The Home header gains a notification bell.** The right end of the logo/location row now carries a white bell that opens the durable notification inbox, with a red unread badge (`9+` cap) fed by `GET /notifications/unread-count` and refreshed on every Home focus while signed in. Guests see the bell with no badge. No routes changed. |
| 1.78 | 30 Nov 2026 | **Favourites pills scroll, and the streak card shows milestones as numbers.** The All / Mart / Food / Pharma pills are now a horizontally scrollable rail. On My Account the discount-streak card drops the brown wash over the hero artwork, the first five flames are larger, the 6th and 7th slots render as big **5%** and **10%** milestones, and the per-flame percentage captions are gone. Tamil "Order now" now reads **ஆர்டர் செய்** (the "இப்போது" prefix is removed). No routes changed. |
| 1.77 | 30 Nov 2026 | **Mart store-search results are a 4-up grid.** The dedicated store-search page (`SubApp` vendor profile, opened from a Mart vendor's search icon / **Search in {vendor name}** box) now renders its matching products in the same 4-column grid as the vendor page instead of one-per-row. Pharma store pages keep their list rows. No routes changed. |
| 1.76 | 30 Nov 2026 | **Denser Mart grids and square Add buttons.** Mart product grids and homepage Mart rails (Deals of the Day, Daily Essentials, Sponsored Showcase) now lay out **4-up** (`MART_GRID_COLUMNS`/`MART_GRID_CARD_WIDTH`). The shared add-to-cart control is now a **square Add button with mild rounded corners** instead of a pill, everywhere it appears (product cards, rails, search rows, Mart deals, Pharma cards, Food menu/search); the `− qty +` stepper keeps the same mild radius. No routes changed. |
| 1.75 | 1 Dec 2026 | **Vendor/restaurant search placeholders use the store or restaurant name.** Food menu/profile search shows **Search in {restaurant name}** (was “Search in menu”); `RestaurantMenu` uses the same. Mart/Pharma vendor pages (vendor drill-in, `SubApp` vendor profile, medical shop details) show **Search in {vendor name}** (was “Search in this store/medical”). Tamil `Search in …` placeholders translate via `translateUi`. No routes changed. |
| 1.74 | 30 Nov 2026 | **Notifications ask the OS first.** The custom "Notifications are off" sheet no longer appears before the system dialog. The native prompt is raised after the language choice (**Continue**) and on the first Home visit; the sheet is reserved for a permanent block (Android `never_ask_again` / iOS `DENIED`) and offers **Open settings**. The repeated ask on every Home foreground is removed (cooldown kept). `android.permission.POST_NOTIFICATIONS` remains declared for all flavors. No routes changed. |
| 1.73 | 30 Nov 2026 | **Search accepts voice.** Every server-backed search field (Home hub, Mart, Food, Pharma) now shows a microphone; speaking a term (English or Tamil, up to three recognizer alternatives) fills the field and runs `GET /search/voice`, ranked by a pg_trgm word-similarity index over English + Tamil/Malayalam/Telugu/Hindi phonetic aliases built offline from Aksharantar. Errors show an inline banner and keyboard search still works. No routes changed. |
| 1.72 | 30 Nov 2026 | **Seller ads become a prepaid pay-per-click engine.** `/seller/ads` is now a 3-step wizard — pick the three product rails (each shown inside a mobile-context preview), pick your own products (category / subcategory / search), then set a budget and top up the ad wallet. Views are free; a unique valid tap debits the wallet at the placement's CPC (MART ₹2, FOOD/PHARMA ₹4), and a campaign auto-stops at its budget. The board shows Views (free), Clicks, CTR, budget and revenue from click-attributed orders. `/admin/super/ads` now edits the rate card and inspects every wallet + campaign, replacing the old approve/reject-only board. Guest views/clicks dedupe per IST day by device id and merge onto the account at sign-in, so nothing is double-counted or double-billed. |
| 1.70 | 30 Nov 2026 | **The Food header is search-only, and that search covers dishes as well as restaurants.** the district label is removed from the Food home header, so the top bar is just the search field. Typing now filters the **Today's Special Near You** rail (retitled **Dishes** while searching, Tamil names included) as well as the **Restaurants** grid, the dish rail hides when nothing matches, and the grid's empty copy reads "No dishes or restaurants match your search." when neither matches. The separate search bar under "Restaurants" remains gone. No routes or other buttons changed. |
| 1.71 | 30 Nov 2026 | **The notification permission is now offered on the first language page.** `LanguageSelectionScreen` asks on mount (root `NotificationPermissionSheet`), so the OS prompt appears during onboarding instead of waiting for Home; an already-granted or unavailable build shows nothing. Home still re-checks on each launch. |
| 1.70 | 30 Nov 2026 | **Seller category picking is searchable, and the restaurant profile drops "approx. for two".** On portal `/seller/products/new` the **Category** sheet now has a search box that filters taxonomy leaves by name or parent name. On the customer restaurant profile the highlights row shows rating + reviews only — the price-for-two tile (`₹… / approx. for two`) is removed. |
| 1.69 | 30 Nov 2026 | **A banner published on Growth → Banners now actually replaces the surface's banner.** The layout could hold several hero widgets and the app rendered the first *live* one by priority, so a poster published for **Food** was appended behind the `0148` bootstrap heroes (`hero_rush_091`, `hero_default_001`) and never appeared. Publishing now keeps exactly one hero — the surface's `hero_<vertical>` at priority 1 — and evicts any other hero; the client resolver also sorts by priority instead of trusting array order. Migration `0159` normalises the stored layouts the same way and removes a stale Chennai (`TCH`) district override that was serving an old test creative, so a district falls back to the All-India banner. No screens, routes or buttons changed. |
| 1.71 | 3 Dec 2026 | **The super-admin Sellers directory searches by contact phone and email.** On `/admin/super/sellers` the search box now matches a seller's contact number (typed in any shape — `+91 98765 43210`, `09876543210` or bare digits all find the same row) and its email address, on top of business name, district and state; it matches as you type, case-insensitively. Each row gained a muted contact line (phone · email) under the business name so a phone or email match is visible, and the box widened to fit its longer placeholder. No routes or buttons changed. |
| 1.70 | 2 Dec 2026 | **The splash greets a returning user.** Above the Faazio wordmark, a signed-in returning user now sees **"Welcome, <first name>"** with **"Let's order something"** under it in the upper part of the screen, well clear of the wordmark, fading in as the "Fa → Faazio" reveal finishes. The name is read from the saved Keychain session under the splash — no network call and nothing new stored on the device — so a **first launch or a signed-out device shows no greeting lines at all** rather than an empty or "Guest" line. The bottom credit ("Product of FA CREATORS") is a little larger. No screens, routes or buttons changed. |
| 1.70 | 5 Dec 2026 | **A licence re-upload now actually reaches the review card, and Super Admin can review documents in place.** Fulfilling an `FSSAI` / `SHOP_LICENSE` / `DRUG_LICENSE` request writes the file onto the shop row the card reads (`fssai_cert_*`, `drug_license_cert_*`) in the same transaction as the KYC history, `DRUG_LICENSE` becomes its own document class (migration `0198` backfills older fulfilments), Pharma shops request `DRUG_LICENSE` instead of `SHOP_LICENSE`, and licence requests carry `storeId`. `/admin/super/sellers/[id]` gains a **Shop photos and licences** section with the same shop cards, **View certificate**, **Verify** and **Request re-upload** actions as the district console. |
| 1.69 | 1 Dec 2026 | **One banner frame on every surface, enforced by the server and the app.** The hero band is drawn at a fixed **7:2** on Home, Mart, Food and Pharma regardless of what a stored layout says, and the SDUI control plane now rejects any other `media.aspect_ratio` on publish and serves `7:2` in the compiled layout — so a Mart poster published before the 7:2 cropper can no longer render a taller band than Home or Food. Pharma renders the same band the moment its first poster is published. No screens, routes or buttons changed. |
| 1.68 | 30 Nov 2026 | **Food home search moved into the header.** The separate restaurant search bar below the "Restaurants" title is gone; the header's location + search row (themed or plain) is now a live input that filters the restaurant grid by name as you type, with an **✕** to clear. The Food search tab/screen is unchanged. |
| 1.67 | 30 Nov 2026 | **Seller images preview in a popup, and the shop itself is requestable.** On `/admin/district/sellers/[id]`, every image — KYC rows (**View**), the shop licence (**View certificate**) and shop photos — opens in an in-page preview dialog (whole frame, prev/next across the gallery, PDF embedded) instead of a new tab. The shop card gains **Request re-upload** (licence) and **Request new photos** (`SHOP_PHOTO`, targeted at that shop; the upload appends to the shop's `directory.stores` gallery), and each button disables while its ask is pending. `otp_verified` is now tri-state and left `null` on submission (migration `0158`), so the panel reads **Not recorded** instead of a permanent **Yes**. |
| 1.66 | 30 Nov 2026 | **The seller payout board no longer has a Refresh button.** On the super-admin seller ledger (`/admin/super/sellers/[id]`) and **Manual payouts**, the board is SWR-only: it re-polls `GET /admin/seller/payouts` while the tab is visible (weak-ETag `304`s while nothing changed), revalidates at once after **Mark as paid**, and updates without a click. No routes or other buttons changed. |
| 1.65 | 30 Nov 2026 | Sell with us **photo capture is light-safe**: the camera flash defaults to **auto** with an auto → on → off toggle (it was hardcoded off, so dim KYC/shop captures were stored near-black), the review step shows the whole frame (`contain`) with a "dark or blurry? retake" prompt, and shop photos carry their own framing hint. On the admin side, the seller page renders shop photos at natural aspect instead of square crops, and the gateway applies the JPEG EXIF orientation before the AVIF re-encode so portrait captures are not stored sideways. |
| 1.64 | 30 Nov 2026 | **"Approximate" location is handled instead of silently treated as a denial.** Android now declares both `ACCESS_COARSE_LOCATION` and `ACCESS_FINE_LOCATION` and requests both in one OS dialog, so the Precise / Approximate choice users pick on Android 12+ and iOS 14+ is detected (`requestLocationAccess` → `approximate`, store `accuracy: 'reduced'`). A coarse fix is accepted — stores, fees and ETAs still load — and the new **Precise location sheet** appears over the onboarding picker and the **Use my location** pin picker: **Use precise location** opens the iOS full-accuracy sheet or the Android precise re-prompt (falling back to app Settings once the OS stops asking), and **Keep approximate — I'll set my pin manually** continues with the coarse area and the manual pin. Precision is re-read on every foreground resume, so a change in Settings lands without a restart. |
| 1.63 | 30 Nov 2026 | **The duplicate "Fa" splash before the welcome screen is gone, and notifications are asked on Home.** The app root now hydrates the funnel stage and location under the branded splash and only mounts the navigator once they settle, so `AppNavigator` no longer paints a second **Fa / Product of FA CREATORS** screen right before **Onboarding**. Notification permission is now checked every time the app opens while **Home** is showing: if alerts are not granted the sheet's OS dialog is raised on each launch; if granted, nothing appears. The old 0.9 s-after-sign-in ask is removed. No routes or buttons changed. |
| 1.61 | 30 Nov 2026 | **The banner poster is now positioned by hand instead of blind centre-crop.** Uploading a poster on **Growth → Banners** opens a crop dialog with a frame locked to the hero's 7:2 shape — the admin **drags** the picture to move it and **slides / scrolls** to zoom, so only the chosen region is uploaded at 1600×457 (WebP). **Adjust crop** reopens the same picture, and the **Preview** card shows the exact 7:2 fit before publishing. No mobile screens, routes or buttons changed. |
| 1.60 | 30 Nov 2026 | **Blood requests broadcast to a district, not a hand-picked donor.** The **Ask Blood** sheet is now one form — blood group, a searchable **District** dropdown (district master), **Patient name**, and a **Contact number** with a fixed `+91` prefix and a **Same as my login number** checkbox — and the donor search/result step is gone. Posting notifies every customer in that district, the board keeps listing active *and* expired requests, and the request page's **Call** dials `tel:+91…` through the native dialer. The `BLOOD_REQUEST_NEW` notification opens the request itself, or the board when the payload has no id. |
| 1.59 | 30 Nov 2026 | **Pharma's banner now fuses with its header exactly like Mart.** The published `pharma/home` SDUI hero is still the first scrolling row below the pinned search header, but while it is live the header drops its rounded bottom and a Pharma-teal backdrop continues the header gradient behind the poster, so header + banner read as one rounded-bottom band. The wrapper fetches the `pharma` layout itself (same as `mart`) so it knows when a hero is live instead of the band self-polling. No routes or buttons changed. |
| 1.58 | 30 Nov 2026 | **A rejected Sell with us application resubmits in place.** Submitting again from the rejected card now rewrites the applicant's own REJECTED application (`Repo.matchRejectedApplication` in `CreateExtended` — match by account, phone or contact email), returns it to **Under review**, clears the rejection reason, keeps the rejection history, and replaces the old shops and documents (the shop gallery is inherited when none is re-sent). Previously the second submit collided with the contact-email unique index and failed with `409 email_taken`. |
| 1.57 | 30 Nov 2026 | Sell with us, after submitting: the **under-review card** now lists the application exactly as the gateway stored it — **Shop**, **Category**, **Licence** (FSSAI / drug licence per category, with *document attached* or *document missing*), **Address**, **Phone** and the **Submitted** date, above the existing Application ID / Contract / Compliance rows. A **rejected** application shows the moderator's reason, the compliance note when validation failed, a **What to fix** list naming each submitted field that is actually blank (licence number, licence document, shop address, shop photo, owner PAN), and **Fix in the seller portal**, which opens the portal at the page that edits the first failing field (`/seller/stores` or `/seller/settings`) after sign-in. |
| 1.56 | 30 Nov 2026 | **No white gap between the Food header and its banner.** While a promo is published for **Food**, the search bar drops its bottom margin and `FoodHeader` its foot padding, and the poster loses its top inset, so the SDUI banner meets the header flush edge to edge (the header keeps normal breathing room when no promo is live). No screens, routes or buttons changed. |
| 1.55 | 30 Nov 2026 | **The cart pill is the height of the bottom navbar.** The pill grew from a 36 px badge to a full bottom-bar-height capsule (same `FLOATING_NAV.BAR_H`), with a larger icon, count and **Order Now** label, the same capsule radius and navbar shadow, right-aligned with the navbar's own screen-edge margin on Home, Mart, Food and Pharma. It still hugs its content and stays right-aligned. No routes or behaviour changed. |
| 1.54 | 29 Nov 2026 | **No white safe-area strip at the bottom of the app.** The customer root is now fully edge-to-edge — each screen's own background reaches the bottom edge instead of a fixed white band showing below the floating bottom nav. The floating navs, cart pill, pay/cart footers and the offline page add the real device inset themselves, so they stay the same distance above the gesture bar. No screen, route or button changes. |
| 1.55 | 30 Nov 2026 | **Scrolling back to the top no longer pulls a refresh.** On the customer Home, Food, Pharma and category drill-in surfaces the pull-to-refresh control is only armed when the finger touched down with the list already at the top (`usePullToRefreshGate`), so a fling into the top edge stops cleanly — no spinner, no reload, no "toing". A deliberate second pull at the top refreshes as before. |
| 1.54 | 30 Nov 2026 | **The Home feed no longer moves its scroll frame.** When the **Mart / Food / Pharma** sector images collapse, the reclaimed height is now closed inside the feed's own content (a top spacer) instead of by translating the `FlatList`: moving the scroll view under a resting finger changed the touch coordinate Android's `RecyclerView` reads from, which came back as a phantom `onScroll` delta and could re-trigger the collapse/expand latch mid-gesture. A bottom rubber-band no longer flips the header or the bottom nav. Look, screens and buttons are unchanged. |
| 1.53 | 29 Nov 2026 | **The Home header no longer jumps on a slight scroll.** Reaching the top used to snap the collapse accumulator to zero in one frame, slamming the location row and the **Mart / Food / Pharma** sector row open — a visible jump. The header now reaches the top smoothly (downward deltas only; the rubber-band spring-back is ignored), and the sector images became a latched, hysteretic toggle (collapse after a small scroll, return only at the top, `withTiming` on each edge) with a dead-band, so a slight/held scroll can no longer make them flicker between hide and show. No screen, route or button changes. |
| 1.53 | 30 Nov 2026 | **The banner is a full-width strip, half as tall.** The SDUI hero (Home · Mart · Food · Pharma) now runs edge to edge on the x axis — the card's 16 dp gutter, its rounded corners and the Food screen's extra gutter are gone — and its frame is 7:2 instead of 16:10, so the poster is half its previous height. It squares off at the header and rounds its two bottom corners, and no band colour shows below it (the 12 dp foot gap under Home, Mart and Pharma is gone). Super-admin **Banners** previews and normalises uploads at the same 7:2 frame (1600×457 WebP). No screen, route or button changes. |
| 1.50 | 29 Nov 2026 | **The pin-your-delivery-point map is its own page.** Tapping the Home header location chip now pushes a dedicated **PinLocation** screen (slide-in, own **← Back** header and native back gesture) instead of opening the map as an in-place overlay over the feed. The map, balloon, **Use my location** and **Confirm point** behaviour are unchanged; confirming writes the same `pinned` origin and returns to Home. The saved-address editor still reuses the same map inline. |
| 1.52 | 29 Nov 2026 | **The cart pill label is "Order Now".** The compact badge reads icon · count · **Order Now** · arrow on Home, Mart, Food and Pharma. No routes or behaviour changed. |
| 1.51 | 29 Nov 2026 | **The cart pill says "Order all".** The compact badge now reads icon · count · **Order all** · arrow on Home, Mart, Food and Pharma, so the tap target states its action. No routes or behaviour changed. |
| 1.50 | 29 Nov 2026 | **Compact right-aligned cart pill, and Mart cart controls are scoped.** The pill shrank to an icon + count + arrow badge hugging the bottom-right corner on Home, Mart, Food and Pharma (it no longer stretches the gutter span), and it now lifts off the Mart navbar by that bar's own height. In **Mart**, the sub-app header cart button, the vendor page's basket button and the product-detail cart button now open the cart scoped to Mart (or to the open vendor), matching the pill — previously they opened every line in the cart. |
| 1.49 | 29 Nov 2026 | **One shared cart, separate pills.** A wide elongated pill now sits just above the bottom bar and shows how many units belong to the surface you are on. Main-app **Home** gets a teal common-cart pill (every unit); **Mart** a Mart-yellow pill, **Pharma** a teal pill, **Food** a Food pill for all restaurants; a vendor page (**Mart vendor details**, **restaurant profile/menu**, **medical shop details**) keeps its sector colour but counts only that vendor's lines. Tapping a pill opens **Cart** scoped to it — the common pill shows every line, a sector pill only that vertical's lines, a vendor pill only that vendor's lines — and quantity changes or **Clear cart** there never touch other vendors' or verticals' items. Cart lines carry their vertical + vendor, resolved server-side from the catalog (nothing new stored). |
| 1.48 | 29 Nov 2026 | **The Mart banner sits on Faazio yellow, mirrored from Home's blue.** When a Mart promo is live, the yellow header's bottom is squared and the banner carries a `baseLift → base` yellow backdrop whose bottom two corners are rounded, so the header and banner read as one yellow band. Sub-app headers no longer cast a drop shadow. No screen, route or button changes. |
| 1.47 | 29 Nov 2026 | **The Home location row opens a pin-your-delivery-point map.** Tapping the header location chip now opens the full-screen **Pin your delivery point** picker (previously it opened the `Location` search screen; "Enter address" in the location nudge still does). The picker shows a large **red balloon pin** fixed at the exact map centre whose pointed tip is the confirmed coordinate. **Use my location** now animates the map to the device fix at a tight zoom so the tip lands on the user, then re-resolves the address; dragging/panning still re-resolves on settle. No route-table changes. |
| 1.47 | 02 Dec 2026 | **Hot Brand Deals is now two stacked, untitled district-scoped sponsored carousels.** The section under the Home banner no longer shows one carousel per store with that store's name — it stacks **mart + pharmacy ads** on the first carousel and **food ads** on the second, each mixed across sellers and shuffled every time Home opens, served from `GET /ads/live?district=<your district>` (migration `0165`: a campaign either serves all districts or only the ones its seller targeted, and a seller can target only their own district). A stack with no live ad collapses; when neither has one the shelf says so instead of showing fixtures. Seller side: launching a campaign is now **two steps** — pick products, then one screen with *Where it shows*, *Who sees it* (All districts / My district), CPC, budget and top-up — with the Home placement preselected. |
 **Mart and Pharma posters scroll away, and slow scrolling no longer wobbles.** The SDUI hero poster on **Mart** and **Pharma** is now the first row of the feed instead of being pinned in the header, so it slides up behind the pinned search bar as you scroll and returns to its place when the feed reaches the top — the same behaviour as the Home feed. The bottom nav now reserves its space as a static content inset (as Home already did) instead of animating the scroll viewport's padding every frame, which removes the sudden up-and-down wobble during slow scrolling. No screen, route or button changes. |
| 1.45 | 29 Nov 2026 | **Closed shops go grey, and the seller stores page is sector-aware.** The seller **Stores** page now shows the fee % and "Pure vegetarian" only for FOOD (the fee still drives settlement), explains under **Vendor live in the app** whether the shop is visible to customers, shows a derived **Open/Closed** badge with the open–close window (orders outside it are rejected with `409 store_closed`), lets the seller type English that transliterates into the Tamil shop-name/description fields, and drops the retired **Restock defaults** and **Compliance defaults** blocks (migrations `0155`/`0156`). In the customer app, a shop outside its active hours renders its vendor card and every item card in greyscale with a **Closed** chip and a `Closed · 09:00 – 21:00` note, and the add control is hidden. |
| 1.44 | 29 Nov 2026 | **Home sector images now track the real scroll position.** The **Mart / Food / Pharma** tile images are driven by the actual feed offset instead of the header collapse accumulator, so they stay hidden for the whole scroll and only appear when the feed truly rests at the top. Previously, scrolling down and then part-way back up could re-show them (and the labels/rail shift with them) while the feed was still far from the top. |
| 1.43 | 29 Nov 2026 | **Home opens on real rows, and never on a "Loading…" line.** Every first-frame read now fires under the branded splash instead of after Home mounts — the feed, the header category chips, and the banner layout with its poster download — so on a normal launch the Home body paints rows on its first frame. The location check and the coverage read already started there. When a read genuinely has nothing yet, Home shows a **skeleton** (grey rail-shaped placeholder cards) in place of the old "Loading your feed…" line, and the Deals-of-the-day rail, Hot Brand Deals banner and Discover grid do the same instead of a spinner or "Loading deals…". No screen, route or button changes. |
| 1.42 | 29 Nov 2026 | **Home sector images show only at the very top.** The **Mart / Food / Pharma** tile images in the Home header now collapse on the first scroll instead of fading gradually over the first half of the header collapse; the labels and category rail reclaim the space in the same beat, so the images are visible only while the feed rests at the top. Reaching the top — even after a fast fling that rubber-bands and springs back — reliably re-expands the header and shows the images again. |
| 1.41 | 29 Nov 2026 | **The published banner now lives in the Mart and Pharma headers, and the Home banner is flush.** Mart and Pharma render the SDUI hero *inside* their brand header band (below the search/rail), with the header's bottom two corners rounded; the header grows to fit and the feed scrolls beneath it. The Home hero's extra top gap is removed so the poster sits flush under the header. Authoring is unchanged on **Banners** (`hero_mart` / `hero_pharma`). |
| 1.40 | 29 Nov 2026 | **Home promo paints on the first frame and the edge shares the poll.** The app keeps the last published promo on the device (per Home/Mart/Food/Pharma + district, 24 h cap) and paints it before the network answers, then revalidates in the background; the poster download starts as soon as the layout parses instead of after it. Home also renders the banner slot while the feed is still loading. On the server, `GET /sdui/layout` is now answerable by Cloudflare for 30 s (`Cloudflare-CDN-Cache-Control`, device still `no-cache` + `304`), and a publish or rollback purges the edge for PAN_INDIA and every district together with the Valkey flush, so the poster changes on the next poll without a restart. |
| 1.40 | 01 Dec 2026 | **FaazioCoins earn per app and spend on Food only.** A super-admin now sets, on **Rewards**, how many rupees earn one coin for **Mart**, **Food** and **Pharma** (₹100 / ₹50 / ₹50 out of the box) and which app coins may be spent on (Food by default). The rate in force at payment is snapped onto the order, so old orders keep their rate. **FaazioRewards** shows the served rates on a *How you earn* card and states the spend rule; the payment step offers the coin row **only** on the spendable app, and the gateway rejects a redemption anywhere else (`coins_not_redeemable`). |
| 1.39 | 29 Nov 2026 | **Home hero blue fades to white and never leaves a gap.** The banner above **Hot Brand Deals** now paints a Faazio-blue→white vertical fade behind the poster instead of a flat blue block. Its blue top is tucked under the opaque header, so while the header collapses on scroll the visible top of the banner always meets the header bottom — no white or blue sliver — and the banner then scrolls under the header. The header itself stays solid Faazio blue. |
| 1.38 | 29 Nov 2026 | **Home header is one solid Faazio-blue band.** The blue-to-white fade at the bottom of the Home header is gone; the header stays Faazio blue through the search bar and category rail. The SDUI hero above **Hot Brand Deals** now sits on the same Faazio blue (instead of the white feed layer), so the header and the published banner read as one blue band. With no published promo the hero band is absent — no blue strip and no empty box. |
| 1.37 | 29 Nov 2026 | **A published banner reaches the app without a restart.** The SDUI hero read (`GET /sdui/layout`) is now revalidated (`no-cache` + version/epoch `ETag`, bodyless `304` when unchanged) and the app polls it (~30 s) only while the surface is focused and the app is foregrounded, refetching on screen focus and on foreground. A super-admin publish/takedown on **Banners** lands within one focused poll instead of needing an app refresh, and nothing polls in the background. |
| 1.36 | 29 Nov 2026 | **Banner upload takes any picture.** The super-admin **Banners** page (Home · Mart · Food · Pharma) is now image-only: upload any size or shape and it is centre-cropped and scaled to the hero's 16:10 frame (1600×1000 WebP) before upload — no minimum-size or ratio rejection. The **Headline/Subtitle**, **Call to action** and **Coupon code** fields are removed; a banner is a non-tappable poster. **Starts/Ends** are optional — leave both blank and the poster stays live until it is replaced. Publishing writes only the SDUI control plane: the Mongo house-fallback mirror is gone, so an unpublished surface has no hero at all. |
| 1.35 | 29 Nov 2026 | **Home header simplified, sector row moved below search.** The location chip is now larger/bolder with a white filled pin; the **account** and **wallet** icons on the right of the location row are removed (both stay reachable via the **You** tab). The **Mart / Food / Pharma** tiles now sit **below** the search bar instead of above it. Routes are unchanged. |
| 1.34 | 29 Nov 2026 | **No fallback banners in the app.** The editorial house-banner layer is gone: `SduiHeroBand` renders only a published `GET /sdui/layout` promo widget and otherwise nothing, and `HouseHero` is deleted with the `heroBanners` / `heroCouponCode` feed fields. Home, Mart, Food and Pharma behave the same (no stand-in poster), and the super-admin **Banners** page is the only place a hero is authored. |
| 1.33 | 29 Nov 2026 | **Payment Options is stripped to the money and the methods.** The pale-blue "to pay" card becomes a plain white card with only **Total**, **GST** (included) and **Discount** (`-` when none applied) — ordered-value, delivery-fee, surge rows and the fee/secure explanatory copy are removed. The address card drops the "Delivery in / Ready for pickup in" ETA line. The floating bottom navigation is hidden on the PAYMENT step. |
| 1.32 | 29 Nov 2026 | **The fulfilment step asks one question.** All prices, fee sentences, per-row order totals, the "Your delivery bill" statement and the footer total are removed from the delivery-or-pickup step — it shows only the headline, the two rows and **Continue to payment**, now the same green as the bag's Continue. The floating tab bar is hidden on the BAG and FULFILMENT steps and returns afterwards. |
| 1.32 | 30 Nov 2026 | **Customer app asks for notification permission properly.** A new sheet (Allow notifications / Open settings / Not now) is the single owner of the OS dialog: asked 0.9 s after sign-in, on order confirmed and on prescription submitted, with a 3-day (undetermined) / 14-day (denied) cooldown. The status is read first, so an undetermined answer raises the real OS dialog, a denial routes to the phone's notification settings, and an already-granted phone just re-registers the push token (also on foreground). `startCustomerPush` no longer fires `requestPermission` blindly. Docs: `customer/profile/notifications.md`. |
| 1.31 | 29 Nov 2026 | **Checkout asks "Delivery or pickup?" before payment, as a bill.** The fulfilment step (new Step 2 between BAG and PAYMENT) is restyled as a quiet paper statement: eyebrow *Delivery or pickup*, the headline "How would you like it?", each row stating its own order total ("₹245.42 for this order"), an itemised Items / Delivery / GST statement card with the total in plain words once a row is picked, and **Continue to payment**. The **Delivery / Pickup toggle is removed from the payment step** — it is priced for the mode chosen in the previous step. The super-admin **Order pricing** page is rebuilt as a rate sheet (Menu markup / GST & other charges / Delivery card / Surge & offers in one panel) with the phone preview drawn on the same warm paper. Docs: `choose-fulfilment.md` updated. |
| 1.31 | 29 Nov 2026 | **Home hub header and sector row.** The Faazio wordmark is gone from the header: the row is the location chip (pin, address, chevron) on the left and **account** / **wallet** icons on the right (You tab, FaazioRewards). **Mart / Food / Pharma** are image tiles (transparent cutouts, label underneath, hairline dividers) instead of pill buttons; routes are unchanged. The SDUI Home hero gained an **art-only** mode: a widget with no eyebrow/headline/subtitle/code renders its poster full-bleed at 16:10 with no copy column, CTA or scrim. |
| 1.30 | 29 Nov 2026 | Customer app headings and cards: every decorative dot before a section title is gone (sponsored rail on Home, Mart and the Deals landing page included) and section titles are ink at weight 800. Every Home item now carries the **Add** pill — the Hot Brand Deals ad cards and the sponsored rail included — so the paid placements no longer differ from editorial cards. The 'i' buttons are removed across the customer app: the sponsored rail's "Why sponsored?" sheet, the FaazioCoins explainer sheet (the earn/redeem rule now sits inline) and the decorative 'i' beside *Other Requests Nearby*. |
| 1.29 | 29 Nov 2026 | **Banners are now one SDUI pipeline on every surface.** `GET /ads/hero` and every `/ads/campaigns*` route are retired (migration `0153`), so a published banner can no longer compete with a seller creative. All four surfaces — Home hub, Mart, Food, Pharma — render the same `SduiHeroBand` widget from `GET /sdui/layout`, with the editorial house banner as fallback and nothing when neither exists. The seller **Ads** page is now a rails-only board (the five-step hero wizard and its `heroCampaigns` data are deleted); the super-admin **Ads** board approves/rejects product rails. `Layout control plane` is rebuilt as a plain **Layout history** page (version table + district pointers + restore); **App content (SDUI)** becomes **App layout** — a trimmed rail/`productIds`/campaign editor with no poster editor, because **Banners** is the only place a poster is authored. |

| 1.30 | 29 Nov 2026 | **App layout trimmed + posters consolidated in data.** Every per-component stock-photo fallback (`MartImage`, `PharmaImage`, food `RemoteImage`, pharma service) now reads one owner, `sduiPosterFallbacks` in `data/home/sdui.ts`, so a surface has one fallback poster instead of a literal per component. The **App layout** page drops its count-only *Refs* column, its banner editor and its verbose meta line; the row count lives in the card title. The Mart feed registry no longer claims the hero is a buyable `MART_HERO` ad — it is the SDUI banner, authored on **Banners**. |
| 1.28 | 29 Nov 2026 | **Category and shop banners removed.** `CATEGORY_TOP` and `STORE_TOP` (migration `0152`) are gone from the customer app — the category drill-in starts with its sub-category sections and the shop / medical-shop / restaurant profiles open on their info board with no ad band. The seller **Shop-page ads** playlist and its `POST /ads/campaigns/reorder` endpoint are deleted; the super-admin **Banners** page now offers four surfaces (Home · Mart · Food · Pharma). Database columns are kept as documented dead columns. |
| 1.27 | 29 Nov 2026 | Ads split into two pipelines with two owners. **Banners** are now authored by the super admin at **Growth → Banners** (`/admin/super/banners`): pick a surface (Home / Mart / Food / Pharma / Category), upload the 16:9 poster, headline/subtitle/CTA/optional coupon, optional start–end window, then publish. The seller console **no longer has a Shop-page ad playlist** (`StorefrontPlaylist` deleted) — sellers buy **product rails** only (`HOME_TOP` / `SPONSORED_SHOWCASE` / `SECTOR_RAIL`), so the seller Ads page keeps its rail campaign view and the hero wizard's remaining placements. Customer-side banner surfaces are unchanged visually; Food home is the only screen that renders a super-admin banner today. |
| 1.26 | 29 Nov 2026 | Customer app startup: the neutral white logo/spinner screen that briefly appeared between the branded splash and the welcome/first route is gone. The layer-2 branded splash (`SplashFallback`) now covers the startup hydration gate and every lazy-screen `Suspense` fallback; no navigation or button changes. |
| 1.26 | 29 Nov 2026 | Seller console navigation slimmed: **Business Hub**, **Analytics**, **Inventory**, **Promotions**, **Stores** and **Platform fee** are gone from the left sidebar and the hamburger (`/seller/explore`); their routes still render (no menu entry links to them). **Pricing** is renamed **Price history**. No order, payment or catalog behaviour changed. |
| 1.25 | 28 Nov 2026 | Sell with us (customer app): the **category** is now a required choice — the Mart / Food / Pharma chips start unselected and step 1 refuses with *"Choose a category — Mart, Food or Pharma."* until one is picked. |
| 1.24 | 28 Nov 2026 | Sell with us no longer asks for a **business name**: the field is gone from the app's step 1, the landing enquiry and the portal (DB column dropped, migration `0150`). An account is named by its one shop — `shopName` (first shop, owner-name fallback) — everywhere a business name used to show, and the portal's seller settings shows **Shop name** as a read-only row. The district seller page (`/admin/district/sellers/[id]`) is now laid out as the app's form, stacked: **1 · Business account**, **2 · Owner PAN & licence** (with Documents on file), **2 · Payout account**, each with its own **Edit**; **Decision** and the one-time credential follow. |
| 1.23 | 28 Nov 2026 | Customer sign-in OTP: the Android SMS auto-reader is now gated on a Google Play Services availability check probed under the layer-2 splash (in parallel with startup). HMS-only Huawei / de-bloated ROMs silently fall back to manual 6-digit entry instead of a failed auto-read; no screen or button changes. |
| 1.22 | 28 Nov 2026 | Seller review (`/admin/district/sellers/[id]`) **Registered details → Edit**: fixed GSTIN/IFSC validation. The GSTIN check now matches the gateway (15 chars + mod-36 checksum, blank allowed because GSTIN is optional), so valid seeded GSTINs no longer show as invalid, and the **Save details** button is no longer disabled — clicking it surfaces the exact format problem. Added valid sample placeholders (`27AAPFU0939F1ZV`, `HDFC0001234`). |
| 1.24 | 28 Nov 2026 | Super admin **Sellers → View** opens a new **3.6.1 seller ledger**: window chips (Today / 7 days / 30 days), orders, gross sales, platform fee, seller net, average orders per day and views → orders, per-day charts, per-store **Edit fee**, a product table filtered by category/price/sort, and the seller's balance with **Mark as paid**. New **Operations → Product visits** page (daily visits + per-store views vs orders). Seller **Settings → Bank** gains a weekly/monthly **payout cycle** control. Customer app product pages now report a visit (`POST /product/{id}/view`, migration `0151`). |
| 1.21 | 28 Nov 2026 | Seller review (`/admin/district/sellers/[id]`): added a **3.5.1** flow — the district admin can now correct a bad payout **IFSC**/bank name/account holder from **Registered details → Edit** (account number stays masked). Compliance is re-run on that save and at **Verify KYC & activate**, so a corrected IFSC clears a stale `FAILED` block; the **Decision** card shows the blocking reason. |
| 1.20 | 28 Nov 2026 | Admin notifications console (`/admin/{district,super}/notifications`): added a **Seller activity** feed (new registrations, KYC document uploads, fulfilled document requests) read from the seller tables, each card opening the seller detail. Outbox rows are now clickable (seller detail / order / product destination) and all descriptive copy was removed. |
| 1.19 | 28 Nov 2026 | Seller review: missing KYC documents are now shown as **cards** with a **Request** button (the document-type dropdown and admin-side upload are gone). The `SELLER_DOC_REQUEST` push and in-app notification now deep-link straight to the customer-app **Sell with us** screen so the applicant can upload. |
| 1.18 | 28 Nov 2026 | Seller review: the admin KYC row **Replace** action became **Request** — the admin asks the applicant to re-upload. The customer-app Sell with us screen now shows "Faazio has requested you to upload your <document>" with a **Capture & upload** button that fulfils the request (`sellers.document_requests`, migration `0147`). |
| 1.18 | 28 Nov 2026 | One account, one vendor: the seller console no longer has a shop switcher — an account owns exactly one shop (DB-enforced, migration `0149`), so the header/sidebar show the shop name and nothing switches. **Stores** offers **Create your shop** only when the account has none; a second shop requires a new seller account. Super-admin and district seller pages show a single **Vendor**, and multi-vendor seed data was split so every shop has its own account. |
| 1.17 | 28 Nov 2026 | Sell with us: removed every per-question/input description and the bottom security/autosave notes. The step 2 submit button is now a single large **Submit** button that is always enabled — tapping it with missing or invalid fields shows a red inline message naming what to fill in. |
| 1.16 | 28 Nov 2026 | Sell with us: the **Shop number** `+91` is now plain inline text at the start of the field (the separate dial-code box is gone), so the field and its label line up like every other input. |
| 1.15 | 28 Nov 2026 | Sell with us step 2: the **Signature** block is gone (Send OTP / 6-digit code / Verify / resend countdown / "OTP verified" panel), and the three agreement tick-boxes (Terms of Service, Seller / Partner Agreement, content & IP licence) with their **Read** sheets are gone as well. Submitting the application is the acceptance; the gateway's required consent flags are sent with it. Step 2 now ends on **Back to business account**. |
| 1.14 | 28 Nov 2026 | My Account: the **Edit** pill moved to the far right of the identity row (it used to sit beside the name) and is now white with ink text/icon instead of the gold wash. The decorative crown that occupied that corner was removed. |
| 1.14 | 28 Nov 2026 | Sell with us: the two-step rail (**1 Business account / 2 Licence & payout**), the blue **Partner with Faazio** banner and the whole **Platform fee** question (title, description, rate-card dropdown, summary and retry row) are gone. The wizard now opens straight on the Business account form and step 2 starts at **Owner PAN & licence**; the shop is put on the lowest-commission rate card the gateway publishes, disclosed in the Terms of Service summary the applicant accepts. |
| 1.13 | 28 Nov 2026 | Sell with us: the **Shop number** now uses a fixed **+91** prefix and accepts 10 digits only, with a **Same as owner number** tick below the field that mirrors the owner number (field read-only while ticked, kept in step with later owner edits). |
| 1.12 | 28 Nov 2026 | My Account hero band: the **My Account** title is gone (the account name is the band's heading) and the **Edit** pill now sits directly right of the name, capped at 22 characters with a trailing ellipsis so a long name never crowds it. Top row keeps only the back button and the bell. Guests see no Edit pill (there is no name row for them). |
| 1.11 | 27 Nov 2026 | Sign-in funnel: onboarding **Skip** now opens the phone-auth screen instead of guest Home; **Skip** on the phone and OTP steps advances to the location picker, which has no escape (**Browse without a location** removed). The funnel stage persists across app restarts. Home / Mart header category rail no longer shows a dead **Retry** when the rail is unavailable (401) or the super admin has turned every element off. |
| 1.11 | 6 Dec 2026 | Media fix: `/assets/{key}` 302s are sent `private, no-store` (+ `CDN-Cache-Control: no-store`) so the edge can never replay an expired presigned URL, stored `/assets/…` records are rewritten to `img.faazio.com` on read/render, publish canonicalises hero slides and drops Unsplash seed art, and the Home hero prefers a real authored slide (else the published layout hero). No screen, button or destination changes. |
| 1.10 | 27 Nov 2026 | Sell with us: **Pin your shop** now shows a native map with a draggable marker (tap/drag onto the shop), with address search and “use my current location” as fallbacks. Fixed the shop-photo upload returning a gateway 500 for full-resolution phone photos (AVIF conversion now runs on a detached 45 s deadline instead of the 10 s request timeout). |
| 1.9 | 26 Nov 2026 | Customer sign-in reordered to phone → OTP → name. After OTP, an existing account signs straight in with its stored name; only a first-time account is asked for a name (backed by `GET /profile` `hasName`). Skip stays on the phone step; the name step is not skippable. |
| 1.8 | 26 Nov 2026 | Super admin **Supply → Food master** page: read-only atomic cuisine taxonomy (147 rows), carousel → cuisine map (24), store onboarding rules (11) and sample dish templates (15), all from migration `0145`. Seller dish form now shows the picked leaf’s cuisine; Food category drill-in shows a one-line cuisine subtitle. FOOD menus re-mapped off the over-loaded Chicken bucket. |
| 1.8 | 28 Nov 2026 | Food home now renders the server-published SDUI layout: district-targeted themed header (maroon search row), a scheduled hero with server-clock countdown and swap-to-fallback/lock-on-expiry, and the `FESTIVE40` offer deep link landing on the Cart with the code prefilled. Unresolvable hero actions render no CTA. Paid-hero path unchanged when no layout is published. |
| 1.7 | 26 Nov 2026 | Every non-ad item card (Mart, Mart home rails, Home grids + rails, Pharma) now shares the unit/price/name body: unit + **Add** on one line under the image, price below, name last. Paid ad cards are exempt. Pharma grid cards now show their price. Also fixed the Add-tap crash (Reanimated easing), and backfilled `unit` on all 822 catalogue rows (0144). |
| 1.6 | 26 Nov 2026 | Food home category rail below the ad banner: FOOD taxonomy roots render as circular chips (server icon or rounded food-glyph fallback) and open a Food category drill-in with leaf pills + dish results. |
| 1.5 | 26 Nov 2026 | 3-column item cards: body reordered to unit (left) + **Add** (right) directly under the image, then price, then item name. The Home 3-up grids and the Daily Essentials grid now mount the card-level Add control (previously tap-to-view only). |
| 1.4 | 26 Nov 2026 | Mart product cards: removed the badge/tag labels (Best Seller, % OFF, price-claim notes); the paid-placement AD disclosure stays. Also fixed the Mart floating nav leaving a blank band behind it when auto-hidden. No navigation/button changes. |
| 1.3 | 26 Nov 2026 | Mart item cards: product ratings removed from every Mart card, item names now 2 lines, and the Daily Essentials "View All" page is a 3-column tap-to-view Home-style grid (no rating, no card-level add). Navigation/buttons unchanged. |
| 1.2 | 26 Nov 2026 | OTP send/verify hard timeout (20 s) — adds the "Verification timed out…" recovery state; no screen/button changes |
| 1.1 | 26 Nov 2026 | Guest browsing (no forced login): Main Tabs as the signed-out default, Skip on onboarding/login, auth gates at checkout/favourites/rewards/prescription, guest cart merge on sign-in |
| 1.0 | 26 Nov 2026 | First complete visual workflow guide for customer app + partner web portal |

> This document is a living reference. If a screen, route, tab or button changes, update the matching diagram and the quick-reference table in the same change.


## Change log — 0212 (seller change requests, 4th tab, one shop status)

- **Seller web portal, mobile bar:** three tabs → **Orders · Shop · Money · Notifications**, the
  Notifications tab carrying an unread pill.
- **Orders page:** one status reading. The strip shows *Paused by you* / *Closed (Scheduled hours:
  HH:MM – HH:MM)* / *Accepting orders* / *Not live yet* from the gateway's `isOpen`, and its locked
  **Not live yet** switch says *Pending Super Admin verification — your shop will go live once
  approved*; the header chip is a plain **Shop status** link, so a green "Online" can no longer sit
  beside a paused switch. **Rush** (Open early / take orders now) is offered on every sector — Mart and
  Pharma as well as Food.
- **Settings → Bank & shop:** the applied bank account, the cash-on-delivery switch and the shop
  details now **submit a change request** (*"Change request submitted for Super Admin approval."*)
  instead of writing live. Full flow:
  [seller/web-portal/change-requests.md](user-interaction-workflow/seller/web-portal/change-requests.md).
- **Super Admin → Supply → Seller change requests:** new review board with Current → Requested pills,
  Approve and Reject (reason required).
- **Money tab:** the Product GST / Platform GST rows are gone and "Gross order value" is now
  **Total item sales** (same wording everywhere, incl. the payout board and the Super Admin seller
  KPIs).
