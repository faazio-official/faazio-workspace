# "Sell with us": Landing Page vs Customer App — read-only forensic trace

**Scope.** Static trace only. It was produced by reading the code, not by running it: no code was
edited to write it and nothing was executed against a database. Every claim below is a citation to
source; the few places where the code *cannot* settle the question are marked **[needs DB]** and are
answered by the query in §3.

**Method.** Read in full: `client/web/landingpage/src/routes/sell-with-us.tsx`,
`client/web/landingpage/src/components/sell-with-us/seller-registration.tsx`,
`client/web/landingpage/src/lib/seller-registration.ts`,
`client/web/landingpage/src/lib/gateway-client.ts`,
`client/mobile/src/features/seller-onboarding/SellerRegistrationScreen.tsx` (lines 880–1236),
`client/mobile/src/services/api/GatewayClient.ts` (2590–2770),
`server/gateway/internal/sellers/handler.go` (160–1256, 1410–1561),
`server/gateway/internal/sellers/repo.go` (610–1450),
`server/gateway/internal/portal/seller_login.go`, `internal/portal/handler.go` (60–345),
`internal/portal/tokens.go`, `internal/directory/handler.go` (300–420, 535–660, 1560–1580),
`internal/directory/repo.go` (990–1090), `internal/server/router.go` (330–450),
`internal/platform/cache/cache.go` (320–380), plus
`client/web/platform/src/lib/api/{index.ts,hooks.ts}` and `components/sellers/ShopStatusStrip.tsx`.

Path correction: the mobile screen is `client/mobile/src/features/seller-onboarding/SellerRegistrationScreen.tsx`
(there is no `client/mobile/src/features/seller/` directory). Lines 971–1063 are exactly the submit path,
as quoted in the request. `GatewayClient.ts:2598-2601` is exactly `POST /sellers`, confirmed.

---

## 1. Landing Page "Sell with us" (`client/web/landingpage`)

### 1.1 Entry and form

| Piece | Citation |
|---|---|
| Route `/sell-with-us` | `src/routes/sell-with-us.tsx:13-16` (`createFileRoute("/sell-with-us")`) |
| Form root | `src/components/sell-with-us/seller-registration.tsx:68` (`SellerRegistration`) |
| Two steps only | `:406-421` (1 Business & shop details, 2 KYC & bank details) |
| Gateway origin | `src/lib/config.ts:17` `DEFAULT_GATEWAY_URL = "https://api.faazio.com"`, resolved in `:30-37` |

### 1.2 Exact endpoints called on submit

| Purpose | Endpoint | Citation |
|---|---|---|
| States list | `GET /public/geo/states` | `src/lib/gateway-client.ts:188-190` |
| Districts list | `GET /public/geo/districts` | `:192-195` |
| Rate cards | `GET /public/sellers/contract-tiers` | `:197-199` |
| Categories | `GET /public/categories?app=&top_level=true` (+`parent_id`) | `:201-213` |
| **KYC document upload** (passbook, licence) | **`POST /public/media/kyc`** — raw bytes, `Content-Type: <file.type>`, response `{key, assetId}` | `:215-227`; called from `components/sell-with-us/document-field.tsx:53` |
| **Shop photo upload** | **`POST /media/avif`** — raw bytes, response `{key, assetId, url}` | `:229-237`; called from `components/sell-with-us/shop-photos-field.tsx:69` |
| **Application submit** | **`POST /public/sellers`** | `:239-244` (`submitSellerApplication`), dispatched from `seller-registration.tsx:286` |

There is **no other write**. The file exports six functions and none of them is `POST /sellers`,
`GET /sellers/me`, `PATCH /sellers/{id}` or `POST /seller/stores`
(`src/lib/gateway-client.ts:188-244`).

### 1.3 Exact JSON payload (`buildApplication`, `src/lib/seller-registration.ts:239-315`)

```
ownerName        : business.ownerName.trim()                    :252
gstin            : payout.gstin.trim().toUpperCase()            :253
pan              : payout.pan.trim().toUpperCase()              :254
businessAddress  : vendor.address.trim()                        :255   <- typed shop address only
contactPhone     : toE164(business.contactPhone)                :256
contactEmail     : business.contactEmail.trim()                 :257
stateCode        : payout.stateCode.trim().toUpperCase()        :258   <- client-derived from the pin
districtCode     : payout.districtCode.trim().toUpperCase()     :259   <- client-derived from the pin
latitude/longitude                                             :260-262  (only when both non-null)
otpVerified      : false                                       :263   <- literal, never true
source           : "web"                                       :264
vendors[0].name              : vendor.name.trim()              :267
vendors[0].app               : vendor.app (MART|FOOD|PHARMA)   :268
vendors[0].categoryId        : vendor.categoryId               :269
vendors[0].subCategoryId     : leaves[0] ?? ""                 :270
vendors[0].subCategoryIds    : leaves                           :271
vendors[0].dietaryMode       : vendor.dietaryMode               :272
vendors[0].platformFeePct    : commissionPct (tier)             :273
vendors[0].address           : vendor.address.trim()             :274
vendors[0].phone             : toE164(vendor.phone)              :275
vendors[0].latitude/longitude: ?? 0                             :276-277
fssaiNumber/fssaiFileKey/fssaiAssetId            (non-PHARMA)   :278-297
drugLicenseNumber/drugLicenseFileKey/drugLicenseAssetId (PHARMA):278-297
vendors[0].shopPhotoIds      : photos.map(assetId)               :299
bankName/bankAccountNumber/bankIfsc/bankBeneficiary             :302-305  (always sent)
passbookFileKey          : payout.passbook?.key ?? ""            :306
passbookAssetId          : only when a passbook exists           :307
contractTier             : tierCode (chosen from the fetched list, default = cheapest)  :308
termsAccepted / partnerAgreementAccepted / ipLicenseGranted : true  :311-313
```

`source: "web"` and `otpVerified: false` are the two payload facts with server-side consequences
(§2.1). Anything the payload *does not* contain matters just as much: there is **no `sellerId`**, no
`addingShop` flag, no `user_id`, and the type itself has no such field
(`src/lib/gateway-client.ts:140-186`).

### 1.4 Does the landing page handle "existing seller / add a store"? — **only by handing over.**

* A `409 application_already_exists` sets `existingApplication` (`seller-registration.tsx:300-303`) and
  the form is replaced by a read-only card (`:340-389`) that names the shop, the status and the masked
  number, with three actions: **Sign in to Seller Console to manage or add a shop →**
  (`https://app.faazio.com/seller/stores`, `src/lib/site.ts` `SELLER_CONSOLE_STORES_URL`), and
  "Use a different email" / "Use a different phone number" (`:319-337`, `:379-385`). It still cannot
  view the application or add a shop **itself** — the console is the one place that can, so the card
  hands the existing merchant there instead of leaving them at a dead end.
* Success is also terminal: `sent` renders "Application received / Reference: {sent.sellerId}" and never
  re-reads anything (`:391-400`).
* The landing page never calls `GET /sellers/me`, so it has no idea whether the merchant already holds an
  account, an approved shop, or a rejected one.

`SellerRegistrationScreen.tsx` is the opposite by design: it reads `GET /sellers/me`
(`:1089-1114`, client `GatewayClient.ts:2608-2611`), lists every shop with Live/Under review
(`:1098-1110`, `:1162-1209`), and offers **Register another shop** (`:1211-1227`) which carries the
reviewed account identity forward (`startAnotherShop`, `:1117-1149`) and submits with `addingShop = true`,
which *skips* the bank + passbook block entirely (`validatePayout` `:939-954`; payload `:987-989`,
`:1050-1053`).

### 1.5 Field-by-field vs `SellerRegistrationScreen.tsx:971-1063`

| Field | Landing page | Customer app | Effect at the gateway |
|---|---|---|---|
| endpoint | `POST /public/sellers` (`gateway-client.ts:240`) | `POST /sellers` (`GatewayClient.ts:2600`) | different handler, different auth, different matching (§2) |
| `source` | `"web"` (`:264`) | **omitted** (`:1036-1063`) | gateway forces `web` for public (`handler.go:702-703`), defaults `app` (`:704-707`) |
| `otpVerified` | `false` (`:263`) | `true` (`:1058`) | public skips the OTP gate (`handler.go:938-948`); app requires both the flag and `auth.OTPSigned` (`:929-937`) |
| `addingShop` | **no concept** | yes (`:987-989`, `:1050-1053`) | `addShopOnly` branch → `AddVendor` (`handler.go:1067-1089`) is unreachable from the web |
| `businessAddress` | `vendor.address` (`:255`) | `v.shopAddress` (`:1042`) | same column |
| `vendors[].address` | `vendor.address` (`:274`) | `v.pinnedAddress.trim() \|\| v.shopAddress.trim()` (`:1023`) | the app sends the reverse-geocoded full address, the web the typed one |
| `contactPhone` | `toE164(business.contactPhone)` (`:256`) | `phoneE164` (`:1043`) | public: format-only check (`handler.go:939-942`); app: token-bound OTP (`:934`) |
| `stateCode` / `districtCode` | from the pinned shop, `resolveShopArea` (`seller-registration.tsx:205-228`) | `form.stateCode` / `form.districtCode` (`:1045-1046`) | both must be an active master pair (`handler.go:913-924`) |
| top-level `latitude/longitude` | only when both present (`:260-262`) | always (`:1047-1048`) | required (`handler.go:925-928`) |
| `platformFeePct` | `commissionPct` of the cheapest tier (`:273`, default tier `seller-registration.tsx:182-191`) | `selectedTier.commissionPct` (`:1020`) | resolved server-side from `contractTier` anyway (`handler.go:970-979`, `:1107-1110`) |
| `categoryId` / `subCategoryIds` | sent, validated client-side (`validateBusiness` `:175-176`) | sent, validated (`:907-910`) | MART demands both (`handler.go:802-820`) |
| `passbookFileKey` | `payout.passbook?.key ?? ""` (`:306`) | `passbook?.key ?? ''` (`:1054`) | must be a storage key for a first application (`handler.go:1025-1028`) |
| KYC upload path | `POST /public/media/kyc`, anonymous, asset owner = generated "applicant" id (`internal/media/handler.go:101`, `:518-522`) | `POST /media/upload-url` → R2 `PUT` → `POST /media/confirm`, owner `seller-<uid>` (`GatewayClient.ts:2700-2741`; owner id `SellerRegistrationScreen.tsx:985`) | different asset owner; the KYC row still stores the key (`repo.go:1181-1187`) |
| shop photos | `POST /media/avif` (`gateway-client.ts:230`) | `POST /media/avif` (`GatewayClient.ts:2750-2770`) | identical; both claimed in the create tx (`repo.go:1188-1212`) |
| `termsAccepted` ×3 | literal `true` (`:311-313`) | literal `true` (`:1060-1062`) | required (`handler.go:965-969`) |

---

## 2. Go Gateway — `createPublic` (`POST /public/sellers`) vs `create` (`POST /sellers`)

### 2.1 Routes and the shape of both handlers

| Route | Handler | Citation |
|---|---|---|
| `POST /sellers` (auth required) | `create` → `createApplication(w,r,false)` | `internal/sellers/handler.go:165`, `:573-575` |
| `POST /public/sellers` (anonymous) | `createPublic` → `createApplication(w,r,true)` | `:168`, `:609-618` |
| Per-IP public cap 5/UTC-day | `allowPublicApplication` | `:620-628`, const `:570` |
| `PATCH /sellers/{id}/status` | `setStatus` | `:203`, `:1134-1244` |
| `POST /sellers/{id}/provision-login` | `provisionSellerLogin` | `:207`, `:1501-1561` |

The only structural difference inside `createApplication` is the account identity and its consequences:

```
handler.go:675-688   accountID = auth.UserID(ctx);  existing, hasAccount = repo.GetByUserID(accountID)
                     addShopOnly = hasAccount && (status ACTIVE|PENDING_REVIEW)   // :687
                     // public:  accountID stays "", hasAccount false, addShopOnly false  -> comment :674
handler.go:701-712   public forces source = "web"; non-public defaults "app", rejects anything else
handler.go:735-742   exactly one vendor, always
handler.go:929-937   non-public only: otpVerified && auth.OTPSigned(contactPhone)
handler.go:938-948   public only: validPublicPhone(contactPhone) and validPublicPhone(vendor.phone)
handler.go:1067-1089 addShopOnly -> repo.AddVendor(existing.SellerID, ...) and RETURN (no new account)
handler.go:1091-1131 otherwise: build the Seller row, compliance, repo.CreateExtended(accountID, ...)
```

### 2.2 Q1 — how does `createApplication` match an existing `sellers.sellers` row?

Two **independent** matchers run, in this order, and they do not use the same SQL.

**(a) The duplicate guard — `FindActiveByPhoneOrEmail`** (`repo.go:781-814`), run for every submit
that is not `addShopOnly` (`handler.go:985`):

```sql
where status::text in ('PENDING_REVIEW','ACTIVE','SUSPENDED')           -- repo.go:799
  and ( ($1 <> '' and right(coalesce(phone,''),10) = $1)                 -- :800  last 10 digits
     or ($2 <> '' and lower(contact_email) = $2) )                        -- :801  lower(email)
order by updated_at desc nulls last limit 1
```

Answer, per source:

* `POST /public/sellers` — **if found, it always refuses**: `if found && (public || …)` →
  `409 application_already_exists` with `matchedField`, `status`, `businessName`, `maskedPhone`
  (`handler.go:991-1012`). It is the *first* write-blocking gate, and it runs **before** any INSERT.
  `public` is unconditionally true, so a landing-page submission for a phone **or** email that already
  has a PENDING_REVIEW/ACTIVE/SUSPENDED row can never create anything.
* `POST /sellers` — refuses only when the matched row belongs to a *different* account
  (`existingApp.UserID != accountID`, `handler.go:991`); when it is the caller's own ACTIVE or
  PENDING_REVIEW row, `addShopOnly` was already set at `:687` and the guard is skipped entirely.

**(b) The promotion matchers inside the write transaction** (`CreateExtended`, `repo.go:1002-1254`) —
only reached when (a) did not refuse:

| Matcher | SQL predicate | Citation |
|---|---|---|
| `matchOpenInquiry` | `status='INQUIRY' and ($1<>'' and right(regexp_replace(coalesce(phone,''),'\D','','g'),10) = $1 or lower(contact_email) = lower($2))` — **last 10 digits**, the guard's identity | `repo.go:1343-1365` |
| `matchRejectedApplication` | `status='REJECTED' and (user_id = $1 or ($2<>'' and right(regexp_replace(coalesce(phone,''),'\D','','g'),10) = $2) or lower(contact_email) = lower($3))` — **last 10 digits**, and `user_id` is `""` for a web submit | `repo.go:1375-1398` |

A match **rewrites that same row** (`update … where seller_id = $1`, `repo.go:1074-1102` for a
rejected row with `delete from directory.stores … and is_live = false` first at `:1067`; `:1103-1132`
for an INQUIRY row). No match → a brand-new row, `seller_id = "sel-" + shortID()` (`:1134-1159`).

Both matchers now compare the **last 10 digits**, the same expression the duplicate guard
(`FindActiveByPhoneOrEmail`, `:800`) and the `sellers_phone_active_uniq` index use, because a row
written before `0197` still holds the number as the operator typed it (`9876543210`) while the form
sends `+91XXXXXXXXXX`. Comparing the stored string verbatim made a resubmission of the merchant's own
number miss its row: it either inserted a **second** `sellers.sellers` row (REJECTED, which the guard
and the index both exclude) or hit `sellers_phone_active_uniq` and surfaced as a misleading `409`.

### 2.3 Q2 — does `POST /public/sellers` create a new `seller_id` while `portal_users.seller_id`
still points at the old one, or does it fail / skip `directory.stores`?

**Neither of the two options as stated.** The code is unambiguous:

1. For an existing PENDING_REVIEW / ACTIVE / SUSPENDED phone or email the public endpoint **fails with
   409 before any write** (`handler.go:991-1012`). It does not create a row, it does not touch
   `directory.stores`, and it does not change `admins.portal_users`.
2. When it does create a row, the store insert is **not skippable**:
   * `len(req.Vendors) == 0` → 400 (`handler.go:735-738`); `> 1` → 400 (`:739-742`); every shop-level
     field is validated before the transaction is even opened (`:743-907`).
   * the row insert and the store insert are in **one transaction**: `tx` opened at `repo.go:1027`,
     `defer tx.Rollback(ctx)` at `:1031`, `commit` at `:1249-1252`.
   * the store insert is unconditional per vendor seed: `repo.go:1188-1232`
     (`insert into directory.stores … values (…, $4=seller_id, …, false, …)` at `:1214-1229`), with
     `seller_id = created.SellerID` — the same value just written/updated at `:1055-1155`.
   * the only error the code special-cases is the contact-email unique index → `ErrEmailTaken` → 409
     (`repo.go:1156-1163`, `handler.go:1122-1125`); everything else rolls the whole transaction back
     (`handler.go:1119-1131` → `500 seller_create_failed`).
3. It also writes `user_id` as NULL for a web submit: `nullIfEmpty(userID)` with `userID = ""`
   (`repo.go:1145`, `handler.go:1100`), which is why the *app* later has to `ClaimByPhone`
   (`repo.go:690-743`).

So: **an approved seller with zero `directory.stores` rows is not reachable from `POST /public/sellers`
+ approval.** Which is exactly why the observed "0 rows" has to be explained by *which seller the
login points at*, or by rows that were removed later — §2.5 and §3.

### 2.4 Q3 — what happens on approval when a login already exists for that email/phone?

`PATCH /sellers/{id}/status` → `setStatus` (`handler.go:1134-1244`). For `ACTIVE` it revalidates
compliance (`:1187-1202`), writes the status and publishes **every shop of that seller_id**
(`repo.go:1432-1438`: `update directory.stores set approval_status='ACTIVE', is_live=true where seller_id=$1`),
then mints the credential (`handler.go:1225-1241` → `provisionLogin`, `:1440-1465`).
`provisionLogin` calls `ProvisionSellerLogin(ctx, s.SellerID, email, s.OwnerName, forceOverride=false)`
with `email = s.ContactEmail` unless an alternate `loginEmail` was supplied (`:1163-1167`, `:1444-1447`).

`ProvisionSellerLogin` (`internal/portal/seller_login.go:72-96`) then:

1. **reuse by seller** — `BySellerID(sellerID)` → returns that same seller's existing login (`:82-86`).
2. **reuse/refuse by email** — `ByEmailLower(email)` → `resolveCollision` (`:89-93`):
   `collisionVerdict` (`:52-65`) is the whole answer:

   | Situation | Verdict |
   |---|---|
   | email belongs to an ADMIN account | `collisionSkip` "email belongs to an admin account …" (`:54-55`) |
   | email belongs to a seller **staff** login | `collisionSkip` (`:56-57`) |
   | email belongs to **this** seller | `collisionReuse` (`:58-59`) |
   | email belongs to **another** seller, `forceOverride == false` | **`collisionSkip`** with `loginTakenReason` (`:60-61`) |
   | email belongs to another seller, `forceOverride == true` | `collisionOverride` (`:62-63`) |

3. a skip returns `SellerLogin{Skipped:true, Reason, ExistingSellerID, ExistingUserID}` (`:105-113`) **and
   nothing is written to `admins.portal_users`** — the colliding row keeps its **old** `seller_id`.

The handler then records the verdict **on the new seller row**:
`loginVerdict` (`handler.go:1420-1430`) → `LoginStateSkipped` + the reason, persisted by
`SaveLoginProvision` (`handler.go:1454-1455`, `:1470-1475`), columns `sellers.sellers.login_state` /
`login_block_reason` with the `PENDING_APPROVAL|PROVISIONED|SKIPPED|FAILED` check
(`server/supabase/migrations/0209_seller_login_provision_state.sql:27-30`). The approval itself still
commits (comment `handler.go:1438-1439`, "a provisioning failure must never roll back an approval").

**The collision is now answered BEFORE the approval commits** (`handler.go` `setStatus` →
`loginCollision` → `CheckSellerLoginConflict`, `internal/portal/seller_login.go`): an `ACTIVE` patch with
no `loginEmail` and no `forceOverride` asks the same `collisionVerdict` first, and a `collisionSkip`
returns `409 login_email_conflict` with `existingSellerId`, `existingUserId`, `existingEmail`,
`existingBusinessName`, `existingStoreCount` — so the seller stays in review instead of being approved
with a dead login. The three fixes:

| Fix | Call | What moves |
|---|---|---|
| **Merge the shop into that account** (recommended) | `POST /sellers/{id}/merge-into/{targetSellerId}` (SUPER_ADMIN, `handler.go` `mergeSellerInto` → `repo.go` `MergeSellerInto`) | every `directory.stores` row of `{id}` is repointed at `{targetSellerId}` and published, `{id}` becomes `REJECTED` with `login_state='SKIPPED'` + `login_block_reason='Merged store(s) into {target}'`; the ONE existing login now sees both shops |
| **Different login email** | `PATCH /sellers/{id}/status {"status":"ACTIVE","loginEmail":"…"}` | the approval mints on that address; `contact_email` is never rewritten |
| **Transfer the existing login** | `PATCH /sellers/{id}/status {"status":"ACTIVE","forceOverride":true}` or `POST /sellers/{id}/provision-login {"forceOverride":true}` (already ACTIVE) | `collisionOverride` → `ReassignSellerLogin`, and the previous owner is recorded `SKIPPED` + audited (`handler.go:1456-1463`) |

**Answer: yes — without `forceOverride` a colliding `admins.portal_users` row keeps the OLD
`seller_id`, so the approval is refused (`409 login_email_conflict`) instead of leaving the newly
approved seller with no credential and `login_state='SKIPPED'`.** An already-stranded row (approved
before this guard) is recovered from `/admin/super/sellers`: **Resolve Login** re-runs the same
activation, which either mints on a freed address or opens the same three-action dialog. Only an explicit
override repoints the credential: `POST /sellers/{id}/provision-login
{"forceOverride":true}` (`handler.go:1486`, `:1523`) → `collisionOverride` → `ReassignSellerLogin`
(`seller_login.go:133-151` → `internal/portal/repo.go:593-598`, `update admins.portal_users set
seller_id = $2 …`), and the previous owner is recorded `SKIPPED` + audited (`handler.go:1456-1463`).

`admins.portal_users.seller_id` is `REFERENCES sellers.sellers(seller_id) ON DELETE CASCADE` and
`CHECK ((role='SELLER' AND seller_id IS NOT NULL …))` with one live row per `lower(email)`
(`docs/architecture/db-schema.md:2148-2188`). So a login can never be orphaned onto a *missing* seller
and two live logins can never share an email — the only possible mismatch is **login → wrong (existing)
seller**.

### 2.5 Why the portal can say "No shop linked to this account yet" — two different causes

The console message is rendered from `activeStore == null`, **not** from `stores.length`:

* `GET /seller/stores` route: `internal/directory/handler.go:83`; handler `:372-397`;
  scope `managementScope` returns the **token's** `seller_id` and an empty district for a SELLER
  (`:1565-1569`); the `?sellerId=` override is ignored for a SELLER (`:378-380`).
* repo read `SellerStores` (`internal/directory/repo.go:997-1053`):
  `where ($1 = '' or s.seller_id = $1) and ($2 = '' or exists (… se.district_code = $2))` (`:1007-1010`)
  — **no `approval_status`, `is_live` or status filter**, left joins only. A 200 `[]` therefore means
  literally *zero rows with that `seller_id`*.
* Cache cannot fake an empty list for another seller: the key is `SellerStores(QueryKey(sellerID, district))`
  (`internal/platform/cache/cache.go:370-371`) and `QueryKey` is `sha256(sellerID\x00district)`
  (`:326-329`); approval purges the sellers subtree (`internal/server/router.go:407-408`) and every
  `/seller/stores` write purges the store subtree (`:388-393`).
* **But the console also drops rows it did receive**: `useActiveStore` keeps only rows whose
  `sellerId` equals the *session's* `session.sellerId` (`client/web/platform/src/lib/api/hooks.ts:1266-1270`),
  `activeStore` is `null` for an empty filtered list (`:1281-1283`), and `ShopStatusStrip` renders the
  empty state on `activeStore == null` alone (`components/sellers/ShopStatusStrip.tsx:128-137`,
  copy at `:111-126`). Row `sellerId` comes from the gateway field `SellerID json:"sellerId,omitempty"`
  (`internal/directory/repo.go:878`) via `mapSellerStoreRow` (`index.ts:3259`).

So "No shop linked to this account yet" means **one of two disjoint states**, and the screen cannot
tell them apart:

| State | Cause | What the merchant sees |
|---|---|---|
| A. gateway returned `[]` | the token's `seller_id` owns no `directory.stores` row | same message |
| B. gateway returned rows | the rows' `sellerId` ≠ the *persisted* `session.sellerId` (stale account card / another account in the same browser) | same message |

The observation "`GET /seller/stores` returned 0 matching rows" asserts A. Under the code traced above,
A cannot be produced by landing-page submission + approval; it requires the login's `seller_id` to be a
seller that owns no shop — and the only in-code way for that to coexist with "the merchant believes they
just registered the newer shop" is the mismatch in Q3 (login still on the older seller) combined with
that older seller having no `directory.stores` child, or a shop row that was removed outside these
pipelines. **[needs DB — §3 distinguishes A, B and the login/email collision in one read]**

### 2.6 Divergence list (ranked by what each can explain)

| # | Divergence | Citation | Explains "no shop on the new store" |
|---|---|---|---|
| D1 | The landing page has **no add-a-shop path**: any existing PENDING/ACTIVE/SUSPENDED phone **or** email is 409'd, so the "newer store" was never written | `handler.go:991-1012`, card `seller-registration.tsx:339-383` | **Yes, fully** — nothing was created; the merchant only has the older account |
| D2 | The app's add-a-shop path writes `directory.stores` on the **existing** `seller_id` (`AddVendor`), which is the only way to get "a newer store" on an approved account | `handler.go:1067-1089`, `repo.go:1270-1334` | Yes — that is the intended flow the web lacks |
| D3 | On approval of a *new* web seller whose contact email already owns another seller's login, provisioning **skips** and the new seller records `SKIPPED`; the login keeps the old `seller_id` | `seller_login.go:52-65`, `105-113`; `handler.go:1454-1455`, `1420-1430`; `0209:27-30` | Yes, when the merchant then signs in with the **old** login |
| D4 | Phone-format skew between the 409 guard (`right(…,10)`) and the promote matchers — both matchers now compare the same last 10 digits, so a REJECTED/INQUIRY row written before `0197` is promoted instead of spawning a second seller row | `repo.go:1343-1398` vs `:800`; `repo.go:1014` | Fixed (not a divergence any more; `web_resubmit_match_test.go` pins it) |
| D5 | The console silently hides rows whose `sellerId` ≠ the persisted session's `sellerId` | `hooks.ts:1266-1270` | Yes, **without** a gateway `[]` (state B) |
| D6 | The portal message does not distinguish "gateway returned nothing" from "rows were filtered out" | `ShopStatusStrip.tsx:111-126`, `:131` | Yes — this is why the report needs §3 |
| D7 | KYC uploads take a different route and a different asset owner (anonymous `/public/media/kyc` vs presign+confirm as `seller-<uid>`) | `gateway-client.ts:215-227` vs `GatewayClient.ts:2700-2741` | No — but it changes review/ownership, not the shop list |
| D8 | The web sends the typed address only; the app prefers the reverse-geocoded one | `seller-registration.ts:274` vs `SellerRegistrationScreen.tsx:1023` | No — cosmetic on the review card |

---

## 3. Exact read-only diagnostic query

One statement, read-only, no CTE writes, no functions with side effects. Run it on the gateway database
(the one holding `sellers` / `directory` / `admins`), e.g. in the Supabase SQL editor. It prints, for the
most recent landing-page submissions: the seller row, every shop it owns, every login attached to it, and
any **other live login that holds the same email** (the collision case) with whether *that* login's seller
owns any shop.

```sql
select s.seller_id,
       s.status::text                                        as seller_status,
       s.login_state,
       nullif(s.login_block_reason, '')                      as login_block_reason,
       s.source,
       s.created_at,
       s.owner_name,
       s.phone,
       s.contact_email,
       coalesce(s.user_id, '(none)')                         as app_user_id,
       s.district_code,
       (select count(*) from directory.stores st
         where st.seller_id = s.seller_id)                    as store_rows,
       (select coalesce(jsonb_agg(jsonb_build_object(
                   'storeId',        st.id,
                   'name',           st.name,
                   'app',            st.app::text,
                   'approvalStatus', st.approval_status::text,
                   'isLive',         st.is_live,
                   'createdAt',      st.created_at) order by st.created_at), '[]'::jsonb)
          from directory.stores st
         where st.seller_id = s.seller_id)                    as stores,
       (select coalesce(jsonb_agg(jsonb_build_object(
                   'portalUserId', pu.user_id,
                   'email',        pu.email,
                   'role',         pu.role,
                   'active',       pu.active,
                   'trashed',      pu.deleted_at is not null,
                   'lastLoginAt',  pu.last_login_at) order by pu.created_at), '[]'::jsonb)
          from admins.portal_users pu
         where pu.seller_id = s.seller_id)                    as logins_on_this_seller,
       (select coalesce(jsonb_agg(jsonb_build_object(
                   'portalUserId',    o.user_id,
                   'loginEmail',      o.email,
                   'loginSellerId',   o.seller_id,
                   'role',            o.role,
                   'thatSellerShops', (select count(*) from directory.stores x
                                        where x.seller_id = o.seller_id)) order by o.created_at), '[]'::jsonb)
          from admins.portal_users o
         where o.deleted_at is null
           and coalesce(o.seller_id, '') <> s.seller_id
           and lower(o.email) = lower(s.contact_email))       as logins_on_the_same_email
  from sellers.sellers s
 where s.source = 'web'
 order by s.created_at desc
 limit 25;
```

How to read it:

| What you see | Verdict |
|---|---|
| `store_rows = 0` | State A — the seller genuinely owns no `directory.stores` row. That shop was never written (or was removed outside these pipelines); check `sellers.seller_request_history` / `sellers.audit` for a delete. |
| `store_rows > 0` and `logins_on_this_seller` is `[]` | D3 — approval skipped provisioning (`login_state = 'SKIPPED'`, reason in `login_block_reason`); nobody can sign in as this seller. |
| `logins_on_the_same_email` is non-empty, `thatSellerShops > 0` | D3 in the field — the merchant signed in on the **older** account; the newer shop is on the other `seller_id`. Fix: re-issue `PATCH /sellers/{new}/status` with `loginEmail`, or `POST /sellers/{new}/provision-login {"forceOverride":true}` only if the old account is genuinely abandoned. |
| `store_rows > 0` **and** `logins_on_this_seller` has a live login | State B — the gateway answered rows; the console is dropping them client-side (`hooks.ts:1266-1270`) or is holding a stale account card. Not a server bug. |
| `login_state` backfilled to `SKIPPED` with `'No login provisioned on activation'` | an older activation that never attempted provisioning (`0209:48-59`). |

---

## 4. What this trace proves, and what it cannot

Proved by the code:

1. The landing page calls **only** `POST /public/sellers` (+ `/public/media/kyc`, `/media/avif`,
   `/public/geo/*`, `/public/categories`, `/public/sellers/contract-tiers`), sends `source:"web"`,
   `otpVerified:false`, `user_id` NULL, and has **no** add-a-shop and no `/sellers/me` of its own — its
   only path for an existing merchant is the 409 card's **Sign in to Seller Console** link (§1.4).
2. `POST /public/sellers` **409s before any write** for any existing live application, so it cannot
   create a second account for a merchant who already has one.
3. When it does create, the seller row and its one `directory.stores` row are written in **one
   transaction**; the store insert cannot be skipped.
4. On approval, an email/phone that already owns another seller's login **skips** provisioning, keeps
   the old `seller_id`, and marks the new seller `SKIPPED`; only `forceOverride` repoints the login.
5. `GET /seller/stores` filters on nothing but `seller_id` (and district for admins), so a 200 `[]`
   means zero rows for the token's seller — while the console can also show the same empty state for a
   non-empty response it filtered client-side.

Not provable statically, hence §3: which of those two states this specific merchant is in, whether the
"newer store" was ever written, and which `seller_id` their login actually points at.

---

## 5. Update — migration 0233 (many accounts per owner phone)

This trace was written when one owner phone mapped to one seller account (`0197`/`0232`). Since
`0233` the rule is **one shop phone = one account; an owner phone may own many accounts**:

- `sellers_phone_active_uniq` is dropped and replaced by the plain index `sellers_phone_digits_idx`;
  `stores_phone_active_uniq` (one shop phone across all shops) is kept and is what now identifies an
  account. The §4 point 2 ("409s for any existing live application") applies only to the **shop
  phone** and the **contact email** — a second application under the same owner number with a fresh
  shop phone and a fresh contact email creates a second account, with its own portal login (minted
  from its own contact email on approval) and its own payouts.
- The duplicate guard is `Repo.FindActiveConflict` (`matchedField` = `shop_phone` / `email` /
  `both`); `FindConflictByPhone`, `sellers_phone_active_uniq` and the 0192 add-shop branch
  (`Repo.AddVendor`, `ErrShopCategoryExists`) are gone. `POST /sellers` always runs a full account
  application (bank + passbook required), bound to the caller's `user_id` when signed in.
- The resubmit matchers (`matchOpenInquiry` / `matchRejectedApplication`) match the contact email
  first and fall back to the owner phone only for a legacy row with no email on file.
- The Super Admin Sellers board reads `GET /sellers?q=&cursor=&limit=` — server-side search over
  owner name, shop name, contact email, owner phone, shop phone, district and state, keyset-paged on
  `(created_at, seller_id)` with `X-Total-Count` / `X-Next-Cursor` headers — and shows **Owner
  phone** and **Shop phone** as separate columns with a "Same owner · N accounts" badge.

