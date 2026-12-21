# Super Admin → Accountings (FILING / INTERNAL accounting basis)

**Status:** Implemented (requires migration `0259_accounting_basis.sql` applied; gateway + portal verified by unit/type checks only — DB-backed integration and Playwright not run yet)
**App:** `client/web/platform` (`/admin/super/accountings`; `/admin/super` redirects here)
**Owner-only write capability:** `accountings.basis.manage` (SUPER_ADMIN)

## Trigger

A Super Admin opens **Accountings** in the sidebar (`/admin/super/accountings`). Every Super Admin
session reads the **FILING** basis by default; the Executive summary (filter bar, 6 KPI cards,
Payments, Orders by app, District matrix) reads on that basis.

## Basis toggle (owner only)

- **Long-press 500 ms** on the sidebar **Accountings** item, or **Ctrl+Shift+B** anywhere in the
  admin shell → `POST /admin/accountings/basis` switches the session between `FILING` and `INTERNAL`.
- Success shows only the toast `Basis updated.` Non-owners get `403` and no toast.
- A 6px dot left of the sidebar label is **green for INTERNAL**, **grey for FILING**.

## Bases

| Basis | Orders counted | Totals used |
|---|---|---|
| `FILING` (default) | Only `published_scope = true` orders | `coalesce(adjusted_total_paisa, total_charged_paisa)` (`total_charged_paisa` is never mutated) |
| `INTERNAL` | Every paid order | Raw `total_charged_paisa`, plus the Consistency panel and adjustment log |

## INTERNAL-only panel

Rendered only while the session basis is INTERNAL:

- **Adjustments** — `reversal`, `downgrade` (new total in ₹ → paisa, per-line unit prices
  redistributed), `status_override` (`CANCELLED` → `Cancelled`, or `NO_SHOW`), `writeoff` (total 0,
  stays in FILING). Every write requires one of `CUSTOMER_RETURN`, `DUPLICATE_ORDER`, `FRAUD`,
  `GOODWILL`, `DATA_CORRECTION`, locks the order row, writes the order + one
  `accounting.adjustment_log` row in one transaction, and honours `Idempotency-Key` /
  `X-Idempotency-Key` replay.
- **Bulk correction window** — reverses published `COD_CASH` / `COD_UPI` orders placed in the IST
  date range; rejected if a bulk window was created in the last 7 days or the range overlaps one.
- **Consistency** — monthly FILING/INTERNAL ratio (warn < 0.70), distinct bulk-window days in the
  trailing 7 days (warn > 1), FILING totals that are exact ₹1,000 multiples (warn > 3), daily
  `filing_invoice_no` gaps with **Re-sequence** (rewrites only `filing_invoice_no` for that IST day;
  legal `tax.tax_invoices.invoice_number` is never touched).
- **Adjustment log** — newest 50 `accounting.adjustment_log` rows from the financials response.

## Export

Footer links **Export CSV** and **Export GSTR** call `GET /admin/accountings/export?format=csv|gstr`
(plus the current geo filters) on the active session basis. CSV columns: `order_id`, `placed_at`,
`status`, `payment_mode`, `total_paisa`, `taxable_value_paisa`, `product_tax_paisa`, `hsn` (HSN is
blank until populated). GSTR groups by rate slab and adds an HSN summary.

## API

- `GET /admin/analytics/financials` — basis-aware; returns `basis`, INTERNAL-only `consistency` + `adjustmentLog`.
- `GET /admin/accountings/basis`, `POST /admin/accountings/basis`
- `POST /admin/accountings/orders/{orderId}/reverse|downgrade|writeoff`
- `PATCH /admin/accountings/orders/{orderId}/status`
- `POST /admin/accountings/bulk-windows`
- `GET /admin/accountings/consistency?month=YYYY-MM`
- `POST /admin/accountings/invoice-sequence/resequence`
- `GET /admin/accountings/export?format=csv|gstr`

Writes require the owner-only capability; reads map to `analytics.read`.
