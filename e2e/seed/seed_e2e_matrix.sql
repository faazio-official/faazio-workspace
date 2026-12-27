-- Complete local E2E state matrix. Invoked by seed_e2e_rich.sh after baseline seed.
-- Idempotent: every row has a stable e2e-* id and upserts in place. Local E2E only.

-- ── Customer personas ─────────────────────────────────────────────────────────
insert into checkout.users (user_id, name, email, phone, district_code, default_address_id)
values
  ('e2e-cust-rich', 'E2E Rich Customer', 'e2e-cust-rich@e2e.local', '+919000000201', 'TTC', 'e2e-addr-rich-1'),
  ('e2e-cust-empty', 'E2E Empty Customer', 'e2e-cust-empty@e2e.local', '+919000000202', 'TTC', null)
on conflict (user_id) do update
  set name = excluded.name, email = excluded.email, phone = excluded.phone,
      district_code = excluded.district_code, default_address_id = excluded.default_address_id;

insert into checkout.addresses (address_id, user_id, label, name, phone, address, is_default, latitude, longitude, district_code)
values
  ('e2e-addr-rich-1', 'e2e-cust-rich', 'Home', 'E2E Rich Customer', '+919000000201', '12 E2E Street, Lalgudi, Tamil Nadu', true, 10.8712, 78.8197, 'TTC'),
  ('e2e-addr-rich-2', 'e2e-cust-rich', 'Work', 'E2E Rich Customer', '+919000000201', '48 E2E Avenue, Lalgudi, Tamil Nadu', false, 10.8760, 78.8250, 'TTC')
on conflict (address_id) do update
  set user_id = excluded.user_id, label = excluded.label, name = excluded.name, phone = excluded.phone,
      address = excluded.address, is_default = excluded.is_default, latitude = excluded.latitude,
      longitude = excluded.longitude, district_code = excluded.district_code;

-- ── Seller portal personas, stores and products ───────────────────────────────
insert into sellers.sellers (seller_id, owner_name, state_code, phone, status, district_code, contact_email, source)
values
  ('sel-e2e-food', 'E2E Food Seller', 'TN', '+919000000301', 'ACTIVE', 'TTC', 'e2e-seller-food@e2e.local', 'web'),
  ('sel-e2e-mart', 'E2E Mart Seller', 'TN', '+919000000302', 'ACTIVE', 'TTC', 'e2e-seller-mart@e2e.local', 'web'),
  ('sel-e2e-pharma', 'E2E Pharma Seller', 'TN', '+919000000303', 'ACTIVE', 'TTC', 'e2e-seller-pharma@e2e.local', 'app'),
  ('sel-e2e-nophone', 'E2E No Phone Seller', 'TN', null, 'ACTIVE', 'TTC', 'e2e-seller-no-phone@e2e.local', 'web'),
  ('sel-e2e-empty', 'E2E Empty Seller', 'TN', '+919000000305', 'ACTIVE', 'TTC', 'e2e-seller-empty@e2e.local', 'web')
on conflict (seller_id) do update
  set owner_name = excluded.owner_name, state_code = excluded.state_code, phone = excluded.phone,
      status = excluded.status, district_code = excluded.district_code, contact_email = excluded.contact_email;

insert into sellers.bank_accounts (bank_account_id, seller_id, account_number_masked, ifsc, beneficiary_name, created_at, bank_name, upi_id)
values
  ('e2e-bank-food', 'sel-e2e-food', 'XXXXXX4321', 'HDFC0001234', 'E2E Food Seller', now(), 'HDFC Bank', 'e2e-food@upi')
on conflict (bank_account_id) do update
  set seller_id = excluded.seller_id, account_number_masked = excluded.account_number_masked, ifsc = excluded.ifsc,
      beneficiary_name = excluded.beneficiary_name, bank_name = excluded.bank_name, upi_id = excluded.upi_id;

insert into directory.stores (id, app, name, seller_id, categories, rating, reviews_count, delivery_time, distance, cover_image, emoji, desc_text, district_code, approval_status, is_live, phone, open_time, close_time, fssai_number, drug_license_number)
values
  ('store-e2e-food', 'FOOD', 'E2E Food Kitchen', 'sel-e2e-food', '{E2E,Biryani}', 4.5, 128, '25-35 min', '2.1 km', '', '🍛', 'Local E2E food store', 'TTC', 'ACTIVE', true, '+919000000301', '00:00', '23:59', '12345678901234', ''),
  ('store-e2e-mart', 'MART', 'E2E Mart Express', 'sel-e2e-mart', '{E2E,Grocery}', 4.4, 96, '15-25 min', '1.8 km', '', '🛒', 'Local E2E grocery store', 'TTC', 'ACTIVE', true, '+919000000302', '00:00', '23:59', '', ''),
  ('store-e2e-pharma', 'PHARMA', 'E2E Pharma Care', 'sel-e2e-pharma', '{E2E,Pharmacy}', 4.6, 74, '20-30 min', '2.4 km', '', '💊', 'Local E2E pharmacy', 'TTC', 'ACTIVE', true, '+919000000303', '00:00', '23:59', '', 'TN-E2E-PHARMA-001'),
  ('store-e2e-nophone', 'MART', 'E2E No Phone Store', 'sel-e2e-nophone', '{E2E}', 4.2, 12, '20-30 min', '2.0 km', '', '📦', 'Store with blank phone', 'TTC', 'ACTIVE', true, null, '00:00', '23:59', '', ''),
  ('store-e2e-empty', 'MART', 'E2E Empty Store', 'sel-e2e-empty', '{E2E}', 4.0, 0, '20-30 min', '2.0 km', '', '🧺', 'Intentional empty state store', 'TTC', 'ACTIVE', true, '+919000000305', '00:00', '23:59', '', '')
on conflict (id) do update
  set app = excluded.app, name = excluded.name, seller_id = excluded.seller_id, district_code = excluded.district_code,
      approval_status = excluded.approval_status, is_live = excluded.is_live, phone = excluded.phone,
      open_time = excluded.open_time, close_time = excluded.close_time,
      fssai_number = excluded.fssai_number, drug_license_number = excluded.drug_license_number;

update directory.stores set phone = null where id = 'store-e2e-nophone';

insert into catalog.products (id, app, category, name, price_paisa, mrp_paisa, store_id, status, in_stock, is_prescription, image_url)
values
  ('e2e-food-instock', 'FOOD', 'Biryani', 'E2E Chicken Biryani', 19900, 24900, 'store-e2e-food', 'ACTIVE', true, false, 'http://127.0.0.1:3100/e2e/e2e-food.jpg'),
  ('e2e-food-low', 'FOOD', 'Biryani', 'E2E Veg Biryani', 14900, 17900, 'store-e2e-food', 'ACTIVE', true, false, 'https://images.unsplash.com/photo-1589302168068-964664d93dc0?fm=jpg&fit=crop&q=80&w=400&h=400'),
  ('e2e-food-oos', 'FOOD', 'Snacks', 'E2E Out Of Stock Samosa', 4900, 5900, 'store-e2e-food', 'ACTIVE', false, false, 'https://images.unsplash.com/photo-1601050690597-df0568f70950?fm=jpg&fit=crop&q=80&w=400&h=400'),
  ('e2e-food-draft', 'FOOD', 'Specials', 'E2E Unpublished Special', 9900, 12900, 'store-e2e-food', 'DRAFT', false, false, ''),
  ('e2e-mart-instock', 'MART', 'Dairy', 'E2E Milk 1L', 6500, 7000, 'store-e2e-mart', 'ACTIVE', true, false, 'https://images.unsplash.com/photo-1550583724-b2692b85b150?fm=jpg&fit=crop&q=80&w=400&h=400'),
  ('e2e-mart-oos', 'MART', 'Bakery', 'E2E Bread Loaf', 4500, 5000, 'store-e2e-mart', 'ACTIVE', false, false, 'https://images.unsplash.com/photo-1509440159596-0249088772ff?fm=jpg&fit=crop&q=80&w=400&h=400'),
  ('e2e-mart-draft', 'MART', 'Grocery', 'E2E Unpublished Atta', 29900, 34900, 'store-e2e-mart', 'DRAFT', false, false, ''),
  ('e2e-pharma-rx', 'PHARMA', 'Prescription', 'E2E Rx Amoxicillin 500mg', 12000, 14000, 'store-e2e-pharma', 'ACTIVE', true, true, 'https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?fm=jpg&fit=crop&q=80&w=400&h=400'),
  ('e2e-pharma-otc', 'PHARMA', 'OTC', 'E2E Paracetamol 500mg', 3500, 4000, 'store-e2e-pharma', 'ACTIVE', true, false, 'https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?fm=jpg&fit=crop&q=80&w=400&h=400'),
  ('e2e-nophone-product', 'MART', 'Grocery', 'E2E No Phone Rice 1kg', 8500, 9500, 'store-e2e-nophone', 'ACTIVE', true, false, '')
on conflict (id) do update
  set app = excluded.app, category = excluded.category, name = excluded.name, price_paisa = excluded.price_paisa,
      mrp_paisa = excluded.mrp_paisa, store_id = excluded.store_id, status = excluded.status,
      in_stock = excluded.in_stock, is_prescription = excluded.is_prescription, image_url = excluded.image_url;

insert into inventory.stock (product_id, available, price_paisa, is_prescription, stock_qty, min_qty, max_qty, low_stock_threshold, batch_no, expiry_date)
values
  ('e2e-food-instock', true, 19900, false, 50, 1, 100, 10, null, null),
  ('e2e-food-low', true, 14900, false, 5, 1, 100, 10, null, null),
  ('e2e-food-oos', true, 4900, false, 0, 1, 100, 10, null, null),
  ('e2e-mart-instock', true, 6500, false, 40, 1, 100, 10, null, null),
  ('e2e-mart-oos', true, 4500, false, 0, 1, 100, 10, null, null),
  ('e2e-pharma-rx', true, 12000, true, 25, 1, 100, 10, 'AMX500', current_date + 365),
  ('e2e-pharma-otc', true, 3500, false, 60, 1, 100, 10, 'PCM500', current_date + 365),
  ('e2e-nophone-product', true, 8500, false, 30, 1, 100, 10, null, null)
on conflict (product_id) do update
  set available = excluded.available, price_paisa = excluded.price_paisa,
      is_prescription = excluded.is_prescription, stock_qty = excluded.stock_qty,
      min_qty = excluded.min_qty, max_qty = excluded.max_qty,
      low_stock_threshold = excluded.low_stock_threshold, batch_no = excluded.batch_no,
      expiry_date = excluded.expiry_date, updated_at = now();

insert into admins.portal_users (user_id, email, display_name, password_hash, role, active, must_change, seller_id, district_code, scope_districts, scope_jillas, scope_zones)
values
  ('pu-e2e-seller-food', 'e2e-seller-food@e2e.local', 'E2E Food Seller', :'hash', 'SELLER', true, false, 'sel-e2e-food', null, '{}', '{}', '{}'),
  ('pu-e2e-seller-mart', 'e2e-seller-mart@e2e.local', 'E2E Mart Seller', :'hash', 'SELLER', true, false, 'sel-e2e-mart', null, '{}', '{}', '{}'),
  ('pu-e2e-seller-pharma', 'e2e-seller-pharma@e2e.local', 'E2E Pharma Seller', :'hash', 'SELLER', true, false, 'sel-e2e-pharma', null, '{}', '{}', '{}'),
  ('pu-e2e-seller-nophone', 'e2e-seller-no-phone@e2e.local', 'E2E No Phone Seller', :'hash', 'SELLER', true, false, 'sel-e2e-nophone', null, '{}', '{}', '{}'),
  ('pu-e2e-seller-empty', 'e2e-seller-empty@e2e.local', 'E2E Empty Seller', :'hash', 'SELLER', true, false, 'sel-e2e-empty', null, '{}', '{}', '{}'),
  ('pu-e2e-super-sub', 'super-sub@e2e.local', 'E2E Super Sub Admin', :'hash', 'SUPER_SUB_ADMIN', true, false, null, null, '{}', '{}', '{}'),
  ('pu-e2e-super-zonal', 'super-zonal@e2e.local', 'E2E Super Zonal Admin', :'hash', 'SUPER_ZONAL_ADMIN', true, false, null, null, '{TTC}', '{}', '{}'),
  ('pu-e2e-jilla-sub', 'jilla-sub@e2e.local', 'E2E Jilla Sub Admin', :'hash', 'JILLA_SUB_ADMIN', true, false, null, 'TTC', '{}', '{TTC}', '{}'),
  ('pu-e2e-zonal-sub', 'zonal-sub@e2e.local', 'E2E Zonal Sub Admin', :'hash', 'ZONAL_SUB_ADMIN', true, false, null, 'TTC', '{}', '{}', '{LALGUDI}')
on conflict (user_id) do update
  set email = excluded.email, display_name = excluded.display_name, password_hash = excluded.password_hash,
      role = excluded.role, active = true, must_change = false, seller_id = excluded.seller_id,
      district_code = excluded.district_code, scope_districts = excluded.scope_districts,
      scope_jillas = excluded.scope_jillas, scope_zones = excluded.scope_zones,
      failed_attempts = 0, locked_until = null;

-- ── Customer orders in every status + split checkout ─────────────────────────
insert into checkout.orders (order_id, order_number, user_id, address_id, placed_at, status, status_date, fulfillment, total_paisa, vendor_store_ids, payment_status, payment_mode, created_at)
values
  ('e2e-ord-new', '#E2ENEW', 'e2e-cust-rich', 'e2e-addr-rich-1', now() - interval '15 minutes', 'NEW', now() - interval '15 minutes', 'DELIVERY', 19900, '{store-e2e-food}', 'PAID', 'UPI', now() - interval '15 minutes'),
  ('e2e-ord-accepted', '#E2EACC', 'e2e-cust-rich', 'e2e-addr-rich-1', now() - interval '30 minutes', 'ACCEPTED', now() - interval '25 minutes', 'DELIVERY', 19900, '{store-e2e-food}', 'PAID', 'UPI', now() - interval '30 minutes'),
  ('e2e-ord-packed', '#E2EPCK', 'e2e-cust-rich', 'e2e-addr-rich-1', now() - interval '45 minutes', 'PACKED', now() - interval '35 minutes', 'DELIVERY', 19900, '{store-e2e-food}', 'PAID', 'UPI', now() - interval '45 minutes'),
  ('e2e-ord-ofd', '#E2EOFD', 'e2e-cust-rich', 'e2e-addr-rich-1', now() - interval '60 minutes', 'OUT_FOR_DELIVERY', now() - interval '50 minutes', 'DELIVERY', 19900, '{store-e2e-food}', 'PAID', 'UPI', now() - interval '60 minutes'),
  ('e2e-ord-delivered', '#E2EDLV', 'e2e-cust-rich', 'e2e-addr-rich-1', now() - interval '1 day', 'Delivered', now() - interval '23 hours', 'DELIVERY', 19900, '{store-e2e-food}', 'PAID', 'UPI', now() - interval '1 day'),
  ('e2e-ord-cancelled', '#E2ECAN', 'e2e-cust-rich', 'e2e-addr-rich-1', now() - interval '2 days', 'Cancelled', now() - interval '2 days' + interval '10 minutes', 'DELIVERY', 19900, '{store-e2e-food}', 'PAID', 'UPI', now() - interval '2 days'),
  ('e2e-ord-split-food', '#E2ESPF', 'e2e-cust-rich', 'e2e-addr-rich-1', now() - interval '20 minutes', 'ACCEPTED', now() - interval '18 minutes', 'DELIVERY', 19900, '{store-e2e-food}', 'PAID', 'UPI', now() - interval '20 minutes'),
  ('e2e-ord-split-mart', '#E2ESPM', 'e2e-cust-rich', 'e2e-addr-rich-1', now() - interval '20 minutes', 'ACCEPTED', now() - interval '18 minutes', 'DELIVERY', 6500, '{store-e2e-mart}', 'PAID', 'UPI', now() - interval '20 minutes')
on conflict (order_id) do update
  set user_id = excluded.user_id, address_id = excluded.address_id, status = excluded.status,
      status_date = excluded.status_date, total_paisa = excluded.total_paisa,
      vendor_store_ids = excluded.vendor_store_ids, payment_status = excluded.payment_status,
      payment_mode = excluded.payment_mode;

insert into checkout.order_items (line_id, order_id, product_id, name, variant, qty, unit_price_paisa, store_id, image_url, item_removed, is_oos)
values
  ('e2e-line-new', 'e2e-ord-new', 'e2e-food-instock', 'E2E Chicken Biryani', 'Regular', 1, 19900, 'store-e2e-food', '', false, false),
  ('e2e-line-accepted', 'e2e-ord-accepted', 'e2e-food-instock', 'E2E Chicken Biryani', 'Regular', 1, 19900, 'store-e2e-food', '', false, false),
  ('e2e-line-packed', 'e2e-ord-packed', 'e2e-food-instock', 'E2E Chicken Biryani', 'Regular', 1, 19900, 'store-e2e-food', '', false, false),
  ('e2e-line-ofd', 'e2e-ord-ofd', 'e2e-food-instock', 'E2E Chicken Biryani', 'Regular', 1, 19900, 'store-e2e-food', '', false, false),
  ('e2e-line-delivered', 'e2e-ord-delivered', 'e2e-food-instock', 'E2E Chicken Biryani', 'Regular', 1, 19900, 'store-e2e-food', '', false, false),
  ('e2e-line-cancelled', 'e2e-ord-cancelled', 'e2e-food-instock', 'E2E Chicken Biryani', 'Regular', 1, 19900, 'store-e2e-food', '', false, false),
  ('e2e-line-split-food', 'e2e-ord-split-food', 'e2e-food-instock', 'E2E Chicken Biryani', 'Regular', 1, 19900, 'store-e2e-food', '', false, false),
  ('e2e-line-split-mart', 'e2e-ord-split-mart', 'e2e-mart-instock', 'E2E Milk 1L', '1L', 1, 6500, 'store-e2e-mart', '', false, false)
on conflict (line_id) do update
  set order_id = excluded.order_id, product_id = excluded.product_id, name = excluded.name,
      qty = excluded.qty, unit_price_paisa = excluded.unit_price_paisa, store_id = excluded.store_id;

-- ── Favourites: active, OOS, unpublished ─────────────────────────────────────
insert into favourites.items (user_id, product_id)
values
  ('e2e-cust-rich', 'e2e-mart-instock'),
  ('e2e-cust-rich', 'e2e-mart-oos'),
  ('e2e-cust-rich', 'e2e-mart-draft')
on conflict do nothing;

-- ── Pharma Rx: upload awaiting quote + quoted awaiting customer ──────────────
insert into pharma.prescriptions (id, user_id, vendor_id, fulfillment, pages, note, image_paths, status, quoted_total_paisa)
values
  ('e2e-rx-rich-upload', 'e2e-cust-rich', 'sel-e2e-pharma', 'DELIVERY', 1, 'E2E upload awaiting quote', '{e2e/rx-upload.jpg}', 'RECEIVED', 0),
  ('e2e-rx-rich-quoted', 'e2e-cust-rich', 'sel-e2e-pharma', 'DELIVERY', 1, 'E2E quote awaiting customer accept', '{e2e/rx-quoted.jpg}', 'QUOTED', 12000)
on conflict (id) do update
  set user_id = excluded.user_id, vendor_id = excluded.vendor_id, status = excluded.status,
      quoted_total_paisa = excluded.quoted_total_paisa, note = excluded.note, image_paths = excluded.image_paths;

-- ── Support tickets, policies, contract tiers, weather, festivals ────────────
insert into support.tickets (ticket_id, user_id, seller_id, rider_id, subject, body, status, state_code)
values
  ('e2e-ticket-open', 'e2e-cust-rich', null, null, 'E2E open ticket', 'Order issue needing support', 'OPEN', 'TN'),
  ('e2e-ticket-resolved', 'e2e-cust-rich', null, null, 'E2E resolved ticket', 'Resolved support history', 'RESOLVED', 'TN'),
  ('e2e-ticket-rider-open', null, null, 'e2e-rider-local', 'E2E rider open ticket', 'Rider support issue', 'OPEN', 'TN'),
  ('e2e-ticket-rider-resolved', null, null, 'e2e-rider-local', 'E2E rider resolved ticket', 'Rider support resolved', 'RESOLVED', 'TN')
on conflict (ticket_id) do update
  set subject = excluded.subject, body = excluded.body, status = excluded.status;

insert into tax.tax_rule_versions (id, version, status, effective_from, vertical, charge_type, tax_regime, rate_bps, hsn_or_sac, display_mode, legal_ref, ca_confirmed, reason, created_by)
values
  ('e2e-tax-draft', 9001, 'DRAFT', now(), 'MART', 'GOODS', 'SEC_9_5_DEEMED_SUPPLIER', 500, '2106', 'INCLUSIVE', 'E2E draft rule', true, 'E2E draft', 'pu-e2e-super-1'),
  ('e2e-tax-published', 9002, 'PUBLISHED', now() - interval '1 day', 'MART', 'GOODS', 'SEC_9_5_DEEMED_SUPPLIER', 500, '2106', 'INCLUSIVE', 'E2E published rule', true, 'E2E published', 'pu-e2e-super-1')
on conflict (id) do nothing;

insert into sellers.contract_tiers (tier_code, name, description, commission_pct, settlement_days, settlement_terms, rate_card_version, is_active, vertical, commission_bps, closing_fee_fixed_paisa, pg_fee_bps, payout_cycle_days)
values
  ('STARTER', 'Starter', 'Starter tier', 12.0, 7, 'WEEKLY', 'v1', true, 'MART', 1200, 0, 0, 7),
  ('STANDARD', 'Standard', 'Standard tier', 10.0, 7, 'WEEKLY', 'v1', true, 'MART', 1000, 0, 0, 7),
  ('ENTERPRISE', 'Enterprise', 'Enterprise tier', 8.0, 3, 'TWICE_WEEKLY', 'v1', true, 'MART', 800, 0, 0, 3)
on conflict (tier_code) do update
  set name = excluded.name, is_active = excluded.is_active, commission_bps = excluded.commission_bps;

insert into sellers.contract_assignments (id, seller_id, tier_id, custom_commission_bps, effective_from, expires_at, reason, actor_id)
values
  ('e2e-contract-override', 'sel-e2e-food', 'STANDARD', 950, now() - interval '1 day', now() + interval '30 days', 'E2E effective-dated override', 'pu-e2e-super-1')
on conflict (id) do update
  set seller_id = excluded.seller_id, tier_id = excluded.tier_id, custom_commission_bps = excluded.custom_commission_bps,
      effective_from = excluded.effective_from, expires_at = excluded.expires_at;

insert into ops.weather_overrides (id, district_code, vertical, mode, rain_fee_paisa, rider_share_bps, eta_pad_minutes, expires_at, reason, actor_id, created_at)
values
  ('e2e-weather-rain', 'TTC', 'MART', 'AUTO_RULE', 2000, 7500, 10, now() + interval '2 hours', 'E2E rain override', 'pu-e2e-super-1', now())
on conflict (id) do update
  set expires_at = excluded.expires_at, rain_fee_paisa = excluded.rain_fee_paisa, reason = excluded.reason;

insert into ops.festival_calendar (id, name, start_date, end_date, surge_paisa, active, created_by, district_code, verticals)
values
  ('e2e-festival-active', 'E2E Active Festival', current_date - 1, current_date + 1, 1000, true, 'pu-e2e-super-1', 'TTC', '{MART,FOOD}'),
  ('e2e-festival-upcoming', 'E2E Upcoming Festival', current_date + 5, current_date + 7, 1500, true, 'pu-e2e-super-1', 'TTC', '{MART,FOOD}')
on conflict (id) do update
  set name = excluded.name, start_date = excluded.start_date, end_date = excluded.end_date,
      surge_paisa = excluded.surge_paisa, active = excluded.active;

-- Local real HTTP image for photo ids whose Unsplash object now returns 404 (checked 2026-12-26).
-- Keeps E2E catalog/SDUI imagery on the local stack instead of dead external URLs.
do $$
declare
  local_img text := 'http://127.0.0.1:3100/e2e/e2e-food.jpg';
  dead text[] := array[
    'https://images.unsplash.com/photo-1511690656952-34342bb7c2f1?fm=jpg&fit=crop&q=80&w=400&h=400',
    'https://images.unsplash.com/photo-1514516345957-51be1cae4a29?fm=jpg&fit=crop&q=80&w=400&h=400',
    'https://images.unsplash.com/photo-1559454403-b8fb8b2d0b8e?fm=jpg&fit=crop&q=80&w=400&h=400',
    'https://images.unsplash.com/photo-1576460049974-5f96bd33f1a3?fm=jpg&fit=crop&q=80&w=400&h=400',
    'https://images.unsplash.com/photo-1580481077494-e3299ac2fef6?fm=jpg&fit=crop&q=80&w=400&h=400',
    'https://images.unsplash.com/photo-1593095948071-474c5cc2c1cf?fm=jpg&fit=crop&q=80&w=200&h=200',
    'https://images.unsplash.com/photo-1593095948071-474c5cc2c1cf?fm=jpg&fit=crop&q=80&w=400&h=400',
    'https://images.unsplash.com/photo-1599490659213-e2b9527bb087?fm=jpg&fit=crop&q=80&w=200&h=200',
    'https://images.unsplash.com/photo-1584637828277-43228b442c02?fm=jpg&fit=crop&q=80&w=400&h=400',
    'https://images.unsplash.com/photo-1599490659213-e2b9527bb087?fm=jpg&fit=crop&q=80&w=400&h=400',
    'https://images.unsplash.com/photo-1607619056574-7b8d304f2c38?fm=jpg&fit=crop&q=80&w=200&h=200',
    'https://images.unsplash.com/photo-1607619056574-7b8d304f2c38?fm=jpg&fit=crop&q=80&w=400&h=400',
    'https://images.unsplash.com/photo-1608248597481-496100c80836?fm=jpg&fit=crop&q=80&w=400&h=400',
    'https://images.unsplash.com/photo-1626700051175-6518c4793f4f?fm=jpg&fit=crop&q=80&w=400&h=400',
    'https://images.unsplash.com/photo-1631553097084-9f0b5cb3caa9?fm=jpg&fit=crop&q=80&w=400&h=400'
  ];
  u text;
begin
  foreach u in array dead loop
    update catalog.products set image_url = local_img where image_url = u;
    update taxonomy.categories set rail_image_url = local_img where rail_image_url = u;
    update directory.menus set image = local_img where image = u;
    update directory.stores set cover_image = local_img where cover_image = u;
    update admins.sdui_layout_versions
       set payload = replace(payload::text, u, local_img)::jsonb
     where payload::text like '%' || u || '%';
  end loop;
end $$;
