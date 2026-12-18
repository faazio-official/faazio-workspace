-- 0253_analytics_revenue_indexes.sql
-- Why: the Super Admin money board (GET /admin/analytics/financials) now reads status- and
-- payment-filtered IST-day windows over checkout.orders, the geo slice probes
-- directory.stores.district_code per order row, and platform ads revenue is summed from
-- ads.sales_deductions by created_at. None of those three scans had an index covering the
-- predicate (docs/architecture/revenue-forensics.md §3 "Indexes").
--
-- 0251/0252 are taken by the payments one-paid-per-order fix, so this lands as 0253.
--
-- Additive only (never rewrites 0001–0252). Idempotent: create index if not exists. No data
-- change, no destructive statement.

-- Status-filtered GMV / revenue windows: `status not in (...) and placed_at >= ...`.
create index if not exists orders_status_placed_idx
  on checkout.orders (status, placed_at desc);

-- Geo slice filter (`finance.go` GeoFilter.where): directory.stores.district_code = $n.
-- 0188 already created this exact partial index; re-declared with the same name so the three
-- revenue indexes read as one set and a database that skipped 0188 still gets it.
create index if not exists stores_district_idx
  on directory.stores (district_code)
  where district_code is not null;

-- Date-windowed platform ads revenue: ads.sales_deductions is the realized click ledger (0208).
create index if not exists sales_deductions_created_idx
  on ads.sales_deductions (created_at desc);
