# Faazio Docs

Operational and architectural documentation for the **Faazio SuperApp**.

## Reading order (for a new contributor)

1. `AGENTS.md` (root) — core mandate, hard rules, verify commands.
2. `ARCHITECTURE.md` (root) — high-level mobile + backend design.
3. **`UI_DESIGN_SYSTEM.md`** — required before any UI work (web platform, landing page, mobile app).
4. **`DEVELOPER_ONBOARDING.md`** — get a device booting in ~15 minutes.
5. `data/DATA_CONTROL.md` — data ownership & status matrix (authoritative).
6. **`user-interaction-workflow/README.md`** — authoritative end-to-end flows per app (customer, seller, delivery, shared).
7. **`FAAZIO_USER_FLOW_GUIDE.md`** — client-facing visual map of the customer app + partner web portal (Mermaid diagrams + button tables).
8. `PAGE_CATALOG.md` (root) — every screen/path in the app.
9. `PENDING_WORK.md` (root) — repo-level backlog (server/DB/web/data); app-only backlog lives in `client/mobile/PENDING_WORK.md`.

## Map

| Doc | Purpose | Audience |
|---|---|---|
| [DEVELOPER_ONBOARDING.md](./DEVELOPER_ONBOARDING.md) | Numbered getting-started guide (setup → run → verify) | Everyone |
| [UI_DESIGN_SYSTEM.md](./UI_DESIGN_SYSTEM.md) | **UI authority** + **brand colour SSOT** (Faazio Blue §5): unslop direction, nine passes, tokens, theme contract, per-surface playbooks, done checklist | Anyone touching UI |
| [FAAZIO_USER_FLOW_GUIDE.md](./FAAZIO_USER_FLOW_GUIDE.md) | **Client-facing visual workflow guide**: customer-app + partner-portal screens, buttons, Mermaid diagrams and quick-reference tables. Must be updated on every flow change (AGENTS.md hard rule 16) | Clients / product / QA / everyone |
| [UI_AUDIT_RUBRIC.md](./UI_AUDIT_RUBRIC.md) | **Super Admin UI & metrics rubric**: KPI-card rules, cognitive psychology laws (Hick, Miller, Fitts), DOM geometry audit standard, analytics event taxonomy (customer app → Go → Postgres), per-domain metric checklist | Engineers / product / QA |
| [SUPERADMIN_AUDIT.md](./SUPERADMIN_AUDIT.md) | **Super Admin audit tracker**: every `/admin/super` route with prod errors, missing stats cards/metrics, UX issues, status (`PENDING`/`IN_PROGRESS`/`BLOCKED`/`DONE`) and verbatim per-route evidence | Engineers / product |
| [BRAND_COLOR_MIGRATION.md](./BRAND_COLOR_MIGRATION.md) | Historical royal-purple → brand-blue accent change log + revert command (colour definition lives in [UI_DESIGN_SYSTEM.md](./UI_DESIGN_SYSTEM.md) §5) | Design / maintainers |
| [architecture/mvp-backend.md](./architecture/mvp-backend.md) | **Production authority**: Go Chi modular monolith over Supabase + MongoDB + Valkey (production runtime; contexts, endpoints, RLS) | Engineers / infra |
| [architecture/monolith-breakdown.md](./architecture/monolith-breakdown.md) | **Refactor authority**: context → package → schema → scaling-service ownership, boundaries, extraction playbook | Engineers / infra |
| [architecture/mobile-app.md](./architecture/mobile-app.md) | Deep dive: RN app internals (modules, state, nav, boundaries) | Engineers |
| [architecture/web-portal.md](./architecture/web-portal.md) | Deep dive: Next.js Partner Portal (routing split, migration decisions, data seam) | Engineers |
| [architecture/admin-hierarchy.md](./architecture/admin-hierarchy.md) | Authority: roles, capability registry, route map, grants (expiry/limits/scope), approvals, enforcement gate | Engineers |
| [architecture/data-layer-sdui.md](./architecture/data-layer-sdui.md) | Deep dive: `data/` layer + SDUI path + GatewayClient | Engineers |
| [architecture/sdui-product-rail-zero-items.md](./architecture/sdui-product-rail-zero-items.md) | Forensic trace: why a sub-category-scoped SDUI product rail resolves 0 rows while the Mart Vendor page lists products (SQL diff, Studio picker, inspector field audit) | Engineers / merchandising |
| [architecture/sell-with-us-web-vs-app.md](./architecture/sell-with-us-web-vs-app.md) | Forensic trace: `/sell-with-us` (`POST /public/sellers`) vs the customer app (`POST /sellers`) — exact payloads, the 409 duplicate guard, the app-only add-a-shop path, why an approved landing-page applicant can land on "No shop linked to this account yet" (login-provisioning collision), and the read-only diagnostic SQL. Point-in-time evidence, not an authority | Engineers / seller ops |
| [architecture/ads-system-audit.md](./architecture/ads-system-audit.md) | End-to-end audit of the ads system (customer surfaces, seller wizard + wallet, Super Admin console vs SDUI Studio, `GET /ads/live` engine + billing) with a Seller→Super Admin→Customer mismatch matrix. Point-in-time evidence, not an authority | Engineers / product |
| [architecture/delivery-forensics.md](./architecture/delivery-forensics.md) | Point-in-time forensic audit of the delivery-partner app across 22 requirements (A1–E22): face gate, online/offline + slot engine, health score/capacity gaps, order lifecycle + masked calling, COD QR vs rider QR, pocket/earnings separation, referrals, Super Admin consoles, GST math and the AI-slop UI register, each marked LIVE / PARTIAL / MISSING / SLOP with file:line evidence. Point-in-time evidence, not an authority | Engineers / product |
| [dispatch-audit-report.md](./dispatch-audit-report.md) | **Order → dispatch → delivery lifecycle audit vs. a Swiggy/Zomato reference**: state machine + enum/transitions, drop-atomicity, double-assign races, `delivery.zones` ops columns (spillover/pricing_override/manual surge — schema vs. consumers), `unserved_h3_demand`, Valkey/GEO gaps, JIT hold + offer-TTL + expiry workers, seller WebView alarm/poll, rider GPS cadence + swipe progression, Super Admin live metrics/alert bell/manual assign — every item BUILT / PARTIAL / MISSING / BROKEN with file:line citations, plus a silent-failure/mock register and a P0–P3 parity PR order. Point-in-time evidence, not an authority | Engineers / product |
| [faazio-delivery-full-audit.md](./faazio-delivery-full-audit.md) | **Full read-only audit across the Delivery Partner app, Seller order surface, Super Admin Zones/Incentives consoles, Go gateway, Postgres schema, Valkey cache and both design systems**: live status of the recent fixes (dispatch sweeper `payment_method` 42703, `GET /admin/zones` N+1, MapLibre/pmtiles/OSM-iframe removal), the zones z11 map issues (white bbox, duplicate labels, dead App toggles), all 9 target areas (offer card, zones/spillover, slots, face KYC, floating cash, payouts, incentives/surge, rejections/cooldowns, onboarding kit, seller parity + GPS cadence + drop proof + scale-out), a 17-entry silent-failure/dead-switch/preview-mock register, the exact design-token sheet (platform + mobile) and a P0–P3 delta list. Point-in-time evidence, not an authority | Engineers / product |
| [architecture/delivery-face-gate-forensics.md](./architecture/delivery-face-gate-forensics.md) | Read-only forensic audit of rider registration + admin approval, the on-device face gate (liveness, alignment, degenerate-vector bypass, replay/rate-limit) and server-side `face_verified_at` enforcement across `client/mobile`, `client/web/platform`, `server/gateway` and `server/supabase/migrations`, with file:line evidence and a top-5 remediation list. Point-in-time evidence, not an authority | Engineers / security |
| [architecture/pipeline-forensic-inspection.md](./architecture/pipeline-forensic-inspection.md) | Point-in-time forensic inspection of 6 end-to-end pipelines (multi-seller split orders + financials, session revocation + admin hierarchy + district verticals, User 360 + referrals, onboarding parity + seller devices + coupons/store offers, product analytics + regional penetration + combos + overrides, transliteration + timing-only availability), each with file:line evidence and a 14-entry cross-cutting gap register. Point-in-time evidence, not an authority | Engineers / product |
| [architecture/revenue-forensics.md](./architecture/revenue-forensics.md) | Read-only forensic audit of **Total Sales (GMV) and Platform Revenue Breakdown** (commission/platform fee, ads fee, delivery charge cut-out): every Super Admin page that renders money + its endpoints, the analytics Go SQL (`/analytics/series`, `/analytics/ranks`, `/admin/analytics/financials`), the DB reality per revenue stream (snapshot vs live-derive, pass-through GST/TCS/TDS/tips, ads `sales_deductions`) and a per-metric gap table. Point-in-time evidence, not an authority | Engineers / product |
| [architecture/server-gateway-plan.md](./architecture/server-gateway-plan.md) | Deep dive: production monolith + scaling-stage Go Chi microservices plan | Engineers / infra |
| [architecture/db-schema.md](./architecture/db-schema.md) | Deep dive: production DB schemas + scaling-stage microservice targets (tables, datatypes, sample rows) | Engineers / infra |
| [architecture/caching-cloudflare-valkey.md](./architecture/caching-cloudflare-valkey.md) | Deep dive: Cloudflare edge + Aiven Valkey cache layer | Engineers / infra |
| [user-interaction-workflow/README.md](./user-interaction-workflow/README.md) | **Flow authority**: end-to-end user interactions per app (trigger → steps → state → API → DB → success/error/empty) | Everyone |
| [user-interaction-workflow/KNOWN_GAPS.md](./user-interaction-workflow/KNOWN_GAPS.md) | Living audit of partial/incomplete flows and no-mocks violations | Engineers / reviewers |
| [engineering/QA_DISCOVERY.md](./engineering/QA_DISCOVERY.md) | Forensic audit of the working tree (modules, workflows, database, API, testing, defects) | Engineers / product |
| [engineering/THREE_LAYER_FOUNDATION_PLAN.md](./engineering/THREE_LAYER_FOUNDATION_PLAN.md) | Three-layer engineering foundation: Batch 0 preparation report and Batch 1–4 implementation plan (docs, Graphify, verification) | Engineers / agents |
| [RUNBOOKS/RELEASE.md](./RUNBOOKS/RELEASE.md) | Build, sign, and ship Android + iOS | Release / DevOps |
| [RUNBOOKS/CI_PIPELINE.md](./RUNBOOKS/CI_PIPELINE.md) | GitHub Actions build + release flow (Android/server, gh CLI, secrets) plus the Codemagic iOS pipeline | Release / DevOps |
| [RUNBOOKS/IOS_RELEASE_WITHOUT_MACOS.md](./RUNBOOKS/IOS_RELEASE_WITHOUT_MACOS.md) | iOS releases from Linux — Codemagic builds/signs/uploads, submit to App Store review from the browser, no macOS needed | Release / DevOps |
| [RUNBOOKS/APPSTORE_API_KEY.md](./RUNBOOKS/APPSTORE_API_KEY.md) | App Store Connect API key (.p8) creation + Codemagic environment variable setup | Release / DevOps |
| [RUNBOOKS/DATA_FIXTURES.md](./RUNBOOKS/DATA_FIXTURES.md) | Authoring rules for `@data/*` fixtures | Engineers |
| [RUNBOOKS/DATABASE_MIGRATIONS.md](./RUNBOOKS/DATABASE_MIGRATIONS.md) | Apply Supabase migrations from a dev terminal (Render never runs them) | Engineers / ops |
| [RUNBOOKS/CODE_GRAPH.md](./RUNBOOKS/CODE_GRAPH.md) | Local Graphify code graph: AST-only build/refresh, token-capped queries, opencode + mlai wiring, post-commit hook, MCP | Engineers / agents |
| [RUNBOOKS/FIREBASE_AUTH.md](./RUNBOOKS/FIREBASE_AUTH.md) | Firebase Phone OTP setup, gateway verification, Part 6 anti-abuse backlog | Engineers / release |
| [RUNBOOKS/PORTAL_AUTH.md](./RUNBOOKS/PORTAL_AUTH.md) | Gateway-native portal superadmin provisioning, rotation, unlock, incident revoke | Ops / security |
| [RUNBOOKS/TROUBLESHOOTING.md](./RUNBOOKS/TROUBLESHOOTING.md) | adb / Metro / Gradle / boundary failure fixes | Engineers |

## Conventions

- **Terminology:** **"web app" / "the web app"** means the **web platform** — `client/web/` (Next.js Partner Portal at `client/web/platform/`, plus the landing page at `client/web/landingpage/`). **"app" / "mobile app"** means the React Native SuperApp at `client/mobile/`.
- **Architecture deep-dives** live under `docs/architecture/`.
- **User-flow docs** live under `docs/user-interaction-workflow/<app>/<domain>/`; any flow change updates its page in the same change.
- **Visual flow guide:** `docs/FAAZIO_USER_FLOW_GUIDE.md` must be updated (matching diagram **and** button table) in the same change as any user-facing flow, screen, route, tab or button change — by every agent/harness (opencode, Cline, Claude Code, etc.).
- **Operational guides / runbooks** live under `docs/RUNBOOKS/`.
- When you add a doc, add it to this index and to the `docs/` tree in root `AGENTS.md`.
