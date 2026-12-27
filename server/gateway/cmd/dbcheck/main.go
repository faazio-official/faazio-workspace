package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
)

// probe asserts one piece of applied schema or data. want is the exact text the query must return,
// so "false", "0" or an error all fail the run.
type probe struct{ label, sql, want string }

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		fmt.Println("CONNECT-ERR:", err)
		os.Exit(1)
	}
	defer conn.Close(ctx)

	var failed []string
	probes := []probe{
		{"0148 admins.sdui_layout_versions", `select count(*)::text from information_schema.tables where table_schema='admins' and table_name='sdui_layout_versions'`, "1"},
		// 0149's one-vendor-per-account index is deliberately dropped by 0192: one account now owns
		// one shop per Mart category. A DB that still carries it rejects the second shop.
		{"0149/0192 one-vendor index dropped", `select (count(*)=0)::text from pg_indexes where indexname='stores_one_per_seller_uniq'`, "true"},
		{"0192 stores mart category guard", `select count(*)::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='directory' and p.proname='stores_mart_category_guard'`, "1"},
		{"0150 sellers.business_name gone", `select (count(*)=0)::text from information_schema.columns where table_schema='sellers' and table_name='sellers' and column_name='business_name'`, "true"},
		{"0151 catalog.product_views", `select count(*)::text from information_schema.tables where table_schema='catalog' and table_name='product_views'`, "1"},
		{"0152 CATEGORY/STORE_TOP inactive", `select (count(*)=0)::text from ads.placements where placement in ('CATEGORY_TOP','STORE_TOP') and is_active`, "true"},
		// The four 0153 layout-version rows are content: admins publish and retire versions, so this
		// asserts the control-plane shape, not any specific version id.
		{"0153 sdui_layout_versions shape", `select (count(*)=2)::text from information_schema.columns where table_schema='admins' and table_name='sdui_layout_versions' and column_name in ('payload','schema_version')`, "true"},
		{"0153 sdui_layout_pointers axes", `select (count(*)=3)::text from information_schema.columns where table_schema='admins' and table_name='sdui_layout_pointers' and column_name in ('vertical','screen','district_id')`, "true"},
		{"0154 tax.order_pricing_settings", `select count(*)::text from information_schema.tables where table_schema='tax' and table_name='order_pricing_settings'`, "1"},
		{"0157 blood.requests.district_code", `select count(*)::text from information_schema.columns where table_schema='blood' and table_name='requests' and column_name='district_code'`, "1"},
		{"0158 sellers.otp_verified nullable", `select (is_nullable='YES')::text from information_schema.columns where table_schema='sellers' and table_name='sellers' and column_name='otp_verified'`, "true"},

		{"0194 delivery_stops.pickup_otp_*", `select (count(*)=4)::text from information_schema.columns where table_schema='delivery' and table_name='delivery_stops' and column_name in ('pickup_otp_code','pickup_otp_hash','pickup_otp_expires_at','pickup_otp_attempts')`, "true"},
		{"0194 delivery_order_status RTO", `select (count(*)=1)::text from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname='delivery_order_status' and e.enumlabel='RTO'`, "true"},
		{"0194 delivery_orders.rto_at/rto_reason", `select (count(*)=2)::text from information_schema.columns where table_schema='delivery' and table_name='delivery_orders' and column_name in ('rto_at','rto_reason')`, "true"},
		{"0195 catalog.products.availability_slots", `select (count(*)=1)::text from information_schema.columns where table_schema='catalog' and table_name='products' and column_name='availability_slots'`, "true"},
		{"0195 directory.menus.availability_slots", `select (count(*)=1)::text from information_schema.columns where table_schema='directory' and table_name='menus' and column_name='availability_slots'`, "true"},
		{"0234 directory.store_menu_sections", `select count(*)::text from information_schema.tables where table_schema='directory' and table_name='store_menu_sections'`, "1"},
		{"0234 menus.store_section_id", `select (count(*)=1)::text from information_schema.columns where table_schema='directory' and table_name='menus' and column_name='store_section_id'`, "true"},
		{"0234 directory.dish_variant_groups", `select count(*)::text from information_schema.tables where table_schema='directory' and table_name='dish_variant_groups'`, "1"},
		{"0234 directory.dish_variants", `select count(*)::text from information_schema.tables where table_schema='directory' and table_name='dish_variants'`, "1"},
		{"0234 directory.dish_modifier_groups", `select count(*)::text from information_schema.tables where table_schema='directory' and table_name='dish_modifier_groups'`, "1"},
		{"0234 directory.dish_modifiers", `select count(*)::text from information_schema.tables where table_schema='directory' and table_name='dish_modifiers'`, "1"},
		// RLS is a Supabase-only concern: 0234 enables it inside the auth-schema guard, so a plain
		// Postgres test database (no auth schema) legitimately has it off. Require all five tables
		// to carry RLS only where Supabase's auth schema exists.
		{"0234 menu tables RLS", `select (case when not exists (select 1 from pg_namespace where nspname='auth') then true else (select count(*)=5 from pg_tables where schemaname='directory' and tablename in ('store_menu_sections','dish_variant_groups','dish_variants','dish_modifier_groups','dish_modifiers') and rowsecurity) end)::text`, "true"},
		{"0195 is_item_available_ist()", `select (count(*)=1)::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='is_item_available_ist'`, "true"},
		{"0196 catalog.products.variant_group_id", `select (count(*)=1)::text from information_schema.columns where table_schema='catalog' and table_name='products' and column_name='variant_group_id'`, "true"},
		{"0199 directory.stores manual close + rush", `select (count(*)=3)::text from information_schema.columns where table_schema='directory' and table_name='stores' and column_name in ('manual_closed','manual_close_reason','rush_until')`, "true"},
		{"0213 stores hours override / pause / rush buffer", `select (count(*)=3)::text from information_schema.columns where table_schema='directory' and table_name='stores' and column_name in ('open_override_until','paused_until','rush_prep_buffer_mins')`, "true"},
		{"0213 stores_rush_food_only guard", `select (count(*)=1)::text from pg_constraint where conname='stores_rush_food_only' and conrelid='directory.stores'::regclass`, "true"},
		{"0213 no non-FOOD kitchen rush", `select (count(*)=0)::text from directory.stores where app <> 'FOOD' and (rush_until is not null or rush_prep_buffer_mins <> 0)`, "true"},
		{"0213 checkout.orders.estimated_prep_mins", `select (count(*)=1)::text from information_schema.columns where table_schema='checkout' and table_name='orders' and column_name='estimated_prep_mins'`, "true"},
		{"0203 delivery_boys face gate columns", `select (count(*)=3)::text from information_schema.columns where table_schema='delivery' and table_name='delivery_boys' and column_name in ('face_embedding','face_registered_at','face_verified_at')`, "true"},
		{"0203 face embedding width guard", `select (count(*)=1)::text from pg_constraint where conname='delivery_boys_face_embedding_192'`, "true"},
		{"0204 rider_slot_bookings table", `select count(*)::text from information_schema.tables where table_schema='delivery' and table_name='rider_slot_bookings'`, "1"},
		{"0204 delivery_orders.tip_paisa", `select (count(*)=1)::text from information_schema.columns where table_schema='delivery' and table_name='delivery_orders' and column_name='tip_paisa'`, "true"},
		{"0204 payout_settings slot columns", `select (count(*)=4)::text from information_schema.columns where table_schema='delivery' and table_name='payout_settings' and column_name in ('slot_capacity','slot_hourly_min_paisa','slot_hourly_max_paisa','slot_peak_hours')`, "true"},
		{"0199 reviews.vendor_reviews reply", `select (count(*)=2)::text from information_schema.columns where table_schema='reviews' and table_name='vendor_reviews' and column_name in ('seller_reply','seller_reply_at')`, "true"},
		{"0200 sellers.bank_accounts.upi_id", `select (count(*)=1)::text from information_schema.columns where table_schema='sellers' and table_name='bank_accounts' and column_name='upi_id'`, "true"},
		{"0199 vendor_reviews_vendor_created_idx", `select (count(*)=1)::text from pg_indexes where schemaname='reviews' and indexname='vendor_reviews_vendor_created_idx'`, "true"},
		{"0196 products_variant_group_label_uidx", `select (count(*)=1)::text from pg_indexes where indexname='products_variant_group_label_uidx'`, "true"},
		{"0196 live rows carry variant_group_id", `select (count(*)=0)::text from catalog.products where variant_group_id is null and deleted_at is null`, "true"},
		// 0233: an owner phone may own many seller accounts (one account per shop phone), so the
		// one-active-application-per-owner-phone index is gone and a plain search index replaced it.
		{"0233 sellers_phone_active_uniq dropped", `select (count(*)=0)::text from pg_indexes where indexname='sellers_phone_active_uniq'`, "true"},
		{"0233 sellers_phone_digits_idx", `select (count(*)=1 and bool_and(not i.indisunique))::text from pg_index i where i.indexrelid = to_regclass('sellers.sellers_phone_digits_idx')`, "true"},
		{"0198 kyc_doc_type DRUG_LICENSE", `select (count(*)=1)::text from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname='kyc_doc_type' and e.enumlabel='DRUG_LICENSE'`, "true"},
		{"0198 stores drug licence cert cols", `select (count(*)=2)::text from information_schema.columns where table_schema='directory' and table_name='stores' and column_name in ('drug_license_cert_key','drug_license_cert_asset_id')`, "true"},
		{"0201 stores_live_requires_active_approval", `select (count(*)=1)::text from pg_constraint where conname='stores_live_requires_active_approval' and conrelid='directory.stores'::regclass`, "true"},
		{"0201 no live store without ACTIVE", `select (count(*)=0)::text from directory.stores where is_live and approval_status <> 'ACTIVE'`, "true"},
		{"0206 dining_venues dropped", `select (count(*)=0)::text from information_schema.tables where table_schema='directory' and table_name='dining_venues'`, "true"},
		{"0206 no orphan menu venue_id", `select (count(*)=0)::text from directory.menus m where not exists (select 1 from directory.stores s where s.id = m.venue_id)`, "true"},
		{"0207 stores_live_food_requires_fssai", `select (count(*)=1)::text from pg_constraint where conname='stores_live_food_requires_fssai' and conrelid='directory.stores'::regclass`, "true"},
		{"0207 no live food store without an FSSAI", `select (count(*)=0)::text from directory.stores where is_live and app = 'FOOD'::app_brand and coalesce(fssai_number,'') !~ '^[0-9]{14}$'`, "true"},
		{"0207 seed FSSAI numbers are 14 digits", `select (count(*)=0)::text from directory.stores where app = 'FOOD'::app_brand and coalesce(fssai_number,'') <> '' and fssai_number !~ '^[0-9]{14}$'`, "true"},
		{"0208 ads.sales_deductions table", `select count(*)::text from information_schema.tables where table_schema='ads' and table_name='sales_deductions'`, "1"},
		{"0208 ad_order_status SCHEDULED", `select (count(*)=1)::text from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname='ad_order_status' and e.enumlabel='SCHEDULED'`, "true"},
		{"0208 ad_orders schedule columns", `select (count(*)=3)::text from information_schema.columns where table_schema='ads' and table_name='ad_orders' and column_name in ('title','starts_at','ends_at')`, "true"},
		{"0208 ad_order_items item_type/sub_category", `select (count(*)=2)::text from information_schema.columns where table_schema='ads' and table_name='ad_order_items' and column_name in ('item_type','sub_category_id')`, "true"},
		// A billed click must always be a real deduction: the funding row is what the seller's payout
		// subtracts, so a spend counter ahead of its deductions is money with no ledger.
		{"0208 every billed click has a deduction", `select (count(*)=0)::text from ads.ad_clicks c where c.billed and not exists (select 1 from ads.sales_deductions d where d.click_id = c.click_id)`, "true"},
		{"0209 sellers login provisioning columns", `select (count(*)=2)::text from information_schema.columns where table_schema='sellers' and table_name='sellers' and column_name in ('login_state','login_block_reason')`, "true"},
		{"0209 login_state vocabulary guard", `select (count(*)=1)::text from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='sellers' and t.relname='sellers' and c.contype='c' and pg_get_constraintdef(c.oid) like '%login_state%'`, "true"},
		{"0209 sellers_login_state_idx", `select (count(*)=1)::text from pg_indexes where indexname='sellers_login_state_idx'`, "true"},
		// A directory row scoped to a district code the master does not know is invisible to a shopper
		// in that district (the feed filters on district_code) and never appears in any other one.
		{"no orphan store district_code", `select (count(*)=0)::text from directory.stores s where coalesce(s.district_code,'') <> '' and not exists (select 1 from admins.district_master m where m.district_code = s.district_code)`, "true"},
		// 0212: the per-shop COD switch and the seller-filed change-request queue. A shop field the
		// seller can move without a request would bypass the Super Admin review entirely.
		{"0212 directory.stores.accepts_cod", `select (count(*)=1)::text from information_schema.columns where table_schema='directory' and table_name='stores' and column_name='accepts_cod'`, "true"},
		{"0212 seller_detail_change_requests", `select count(*)::text from information_schema.tables where table_schema='sellers' and table_name='seller_detail_change_requests'`, "1"},
		{"0212 one pending change per field", `select (count(*)=1)::text from pg_indexes where schemaname='sellers' and indexname='seller_detail_change_requests_one_pending_idx'`, "true"},
		{"0239 delivery_boys control columns", `select (count(*)=10)::text from information_schema.columns where table_schema='delivery' and table_name='delivery_boys' and column_name in ('upi_qr_url','upi_qr_asset_id','health_score','order_blocked_until','incentive_restricted_until','daily_reject_count','daily_reject_date','referral_code','referred_by_rider_id','zone_head_id')`, "true"},
		{"0239 delivery_boys referral_code unique", `select (count(*)=1)::text from pg_indexes where schemaname='delivery' and indexname='delivery_boys_referral_code_uidx'`, "true"},
		{"0239 rider_blackmarks table", `select count(*)::text from information_schema.tables where table_schema='delivery' and table_name='rider_blackmarks'`, "1"},
		{"0239 blackmark reasons constrained", `select count(*)::text from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='delivery' and t.relname='rider_blackmarks' and c.contype='c' and pg_get_constraintdef(c.oid) like '%FACE_MISMATCH%' and pg_get_constraintdef(c.oid) like '%OVERRIDE_ABUSE%' and pg_get_constraintdef(c.oid) like '%DELAY%' and pg_get_constraintdef(c.oid) like '%ADMIN%'`, "1"},
		{"0239 delivery.incentive_rules table", `select count(*)::text from information_schema.tables where table_schema='delivery' and table_name='incentive_rules'`, "1"},
		{"0239 delivery.rider_incentives table", `select count(*)::text from information_schema.tables where table_schema='delivery' and table_name='rider_incentives'`, "1"},
		{"0239 delivery.rider_referrals table", `select count(*)::text from information_schema.tables where table_schema='delivery' and table_name='rider_referrals'`, "1"},
		{"0239 delivery.rider_health_events table", `select count(*)::text from information_schema.tables where table_schema='delivery' and table_name='rider_health_events'`, "1"},
		// 0241: face KYC hardening. Hashed credentials (never raw), a permanent pgvector anchor,
		// single-use challenges, immutable logs and one secondary template per pose.
		{"0241 pgvector extension", `select (count(*)=1)::text from pg_extension where extname='vector'`, "true"},
		{"0241 delivery_boys KYC/face columns", `select (count(*)=18)::text from information_schema.columns where table_schema='delivery' and table_name='delivery_boys' and column_name in ('dl_number_hash','rc_number_hash','bank_account_hash','dl_number_masked','rc_number_masked','district_code','face_embedding_anchor','face_check_required','face_check_reason','face_check_due_at','orders_since_face_check','next_face_check_after_orders','face_consecutive_fails','face_retry_window_until','duplicate_face_flag','duplicate_face_match_rider_id','pending_vehicle_type','pending_vehicle_review')`, "true"},
		{"0241 face_embedding_anchor vector(192)", `select format_type(a.atttypid, a.atttypmod) from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='delivery' and c.relname='delivery_boys' and a.attname='face_embedding_anchor' and not a.attisdropped`, "vector(192)"},
		{"0241 delivery_boys check constraints", `select count(*)::text from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='delivery' and t.relname='delivery_boys' and c.contype='c' and c.conname in ('delivery_boys_face_check_reason_ck','delivery_boys_next_face_check_ck','delivery_boys_face_fails_nonneg','delivery_boys_orders_since_face_check_nonneg')`, "4"},
		{"0241 hashed-ID unique indexes", `select count(*)::text from pg_indexes where schemaname='delivery' and indexname in ('delivery_boys_dl_hash_uq','delivery_boys_rc_hash_uq','delivery_boys_bank_hash_uq') and indexdef like '%UNIQUE%' and indexdef like '%WHERE%'`, "3"},
		{"0241 face anchor hnsw index", `select (count(*)=1)::text from pg_indexes where schemaname='delivery' and indexname='delivery_boys_face_anchor_hnsw' and indexdef like '%USING hnsw%' and indexdef like '%face_embedding_anchor%'`, "true"},
		{"0241 face KYC tables", `select count(*)::text from information_schema.tables where table_schema='delivery' and table_name in ('rider_face_embeddings','face_challenges','face_verification_logs')`, "3"},
		{"0241 one template per rider pose", `select (count(*)=1)::text from pg_indexes where schemaname='delivery' and tablename='rider_face_embeddings' and indexdef like '%UNIQUE%(rider_id, pose)%'`, "true"},
		// 0274: face audit columns on the decision log; face_challenges is deprecated (Valkey
		// GETDEL nonces) but the table must still exist — never dropped.
		{"0274 face_verification_logs audit columns", `select (count(*)=2)::text from information_schema.columns where table_schema='delivery' and table_name='face_verification_logs' and column_name in ('nonce_hash','model_version')`, "true"},
		{"0274 nonce audit index", `select (count(*)=1)::text from pg_indexes where schemaname='delivery' and indexname='face_verification_logs_nonce_idx'`, "true"},
		{"0274 face_challenges table retained", `select (count(*)=1)::text from information_schema.tables where table_schema='delivery' and table_name='face_challenges'`, "true"},
		// 0247: a zone with no H3 cell is DRAFT, never a fake LIVE. 0246's backfill had stamped
		// every active-district zone LIVE, which the gateway's Go-Live guard cannot produce.
		{"0247 no LIVE zone without an H3 cell", `select (count(*)=0)::text from delivery.zones z where z.status in ('LIVE','SOFT_LAUNCH') and not exists (select 1 from delivery.zone_h3_cells c where c.zone_id = z.zone_id)`, "true"},
		// 0249: the front/back KYC pair plus the fix-and-resubmit review state. AADHAAR and PAN
		// keep their pre-0249 meaning as the front slot, so no stored row is renamed.
		{"0249 AADHAAR_BACK + PAN_BACK doc types", `select (count(*)=2)::text from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname='delivery_doc_type' and e.enumlabel in ('AADHAAR_BACK','PAN_BACK')`, "true"},
		{"0249 AADHAAR + PAN front slots kept", `select (count(*)=2)::text from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname='delivery_doc_type' and e.enumlabel in ('AADHAAR','PAN')`, "true"},
		{"0249 CHANGES_REQUESTED partner status", `select (count(*)=1)::text from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname='delivery_partner_status' and e.enumlabel='CHANGES_REQUESTED'`, "true"},
		// 0255: one live job per (customer order, store) and the STALE_AUTO_DISPATCH alert kind.
		{"0255 active delivery job unique index", `select (count(*)=1)::text from pg_indexes where schemaname='delivery' and indexname='delivery_orders_active_customer_order_idx'`, "true"},
		{"0255 alert kind STALE_AUTO_DISPATCH", `select (count(*)=1)::text from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='admins' and t.relname='order_alerts' and c.contype='c' and pg_get_constraintdef(c.oid) like '%STALE_AUTO_DISPATCH%'`, "true"},
		// 0256 + seed-zones: the taluk seed columns exist and a retired placeholder can never leak
		// back into resolution (it stays inactive with its cells stripped).
		{"0256 zones placeholder + pincodes columns", `select (count(*)=2)::text from information_schema.columns where table_schema='delivery' and table_name='zones' and column_name in ('is_legacy_placeholder','pincodes')`, "true"},
		{"0256 legacy placeholders inactive and empty", `select (count(*)=0)::text from delivery.zones where is_legacy_placeholder and (is_active or cardinality(h3_cells) > 0 or exists (select 1 from delivery.zone_h3_cells c where c.zone_id = delivery.zones.zone_id))`, "true"},
		// 0257: the maps billing tables live in ops (no client grants). The pricing seed must cover
		// every India SKU plus the two zero-cost buckets the tracker records instead of skipping.
		{"0257 ops maps billing tables", `select (count(*)=4)::text from information_schema.tables where table_schema='ops' and table_name in ('maps_billing_settings','maps_sku_pricing','maps_usage_monthly_agg','maps_usage_events')`, "true"},
		{"0257 maps billing settings singleton", `select (count(*)=1)::text from ops.maps_billing_settings where id = 1`, "true"},
		{"0257 maps India SKU seed", `select (count(*)=13)::text from ops.maps_sku_pricing where sku_key in ('nav_request_india','compute_routes_essentials_india','compute_route_matrix_essentials_india','compute_routes_pro_india','compute_route_matrix_pro_india','compute_routes_enterprise_india','compute_route_matrix_enterprise_india','dynamic_maps_india','geocoding_india','autocomplete_requests_india','external_deeplink_nav','valkey_route_cache_hit','haversine_fallback')`, "true"},
		// 0258: JIT dispatch hold, explicit-reject cooldown and drop photo proof on the delivery job.
		{"0258 checkout.orders JIT columns", `select (count(*)=2)::text from information_schema.columns where table_schema='checkout' and table_name='orders' and column_name in ('prep_time_minutes','dispatch_after_at')`, "true"},
		{"0258 delivery_boys reject cooldown columns", `select (count(*)=2)::text from information_schema.columns where table_schema='delivery' and table_name='delivery_boys' and column_name in ('explicit_reject_streak','offer_pause_until')`, "true"},
		{"0258 delivery_orders proof + surge columns", `select (count(*)=3)::text from information_schema.columns where table_schema='delivery' and table_name='delivery_orders' and column_name in ('drop_photo_key','surge_amount_paisa','surge_expires_at')`, "true"},
		{"0258 dispatch_after partial index", `select (count(*)=1)::text from pg_indexes where schemaname='checkout' and indexname='orders_dispatch_after_idx'`, "true"},
		// 0259: accounting basis + adjustment ledger.
		{"0259 orders accounting columns", `select (count(*)=9)::text from information_schema.columns where table_schema='checkout' and table_name='orders' and column_name in ('published_scope','adjustment_kind','adjustment_amount_paisa','reason_code','adjusted_at','adjusted_by','original_total_paisa','adjusted_total_paisa','filing_invoice_no')`, "true"},
		{"0259 order_items accounting columns", `select (count(*)=2)::text from information_schema.columns where table_schema='checkout' and table_name='order_items' and column_name in ('adjusted_unit_price_paisa','hsn')`, "true"},
		{"0259 accounting tables", `select (count(*)=2)::text from information_schema.tables where table_schema='accounting' and table_name in ('adjustment_log','bulk_windows')`, "true"},
		{"0259 portal_session_basis table", `select (count(*)=1)::text from information_schema.tables where table_schema='admins' and table_name='portal_session_basis'`, "true"},
		{"0259 order_status NO_SHOW", `select (count(*)=1)::text from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname='order_status' and e.enumlabel='NO_SHOW'`, "true"},
		{"0259 accounting indexes", `select (count(*)=5)::text from pg_indexes where indexname in ('orders_published_scope_idx','orders_adjustment_idx','orders_filing_invoice_idx','adjustment_log_order_idx','bulk_windows_created_idx')`, "true"},
		// 0269: delivery partner parity — slot metadata, go-online gate config (per-hub QR + login
		// radius), rider app preferences, Pocket withdrawal ledger and partner content tables.
		{"0269 delivery_boys prefs", `select (count(*)=6)::text from information_schema.columns where table_schema='delivery' and table_name='delivery_boys' and column_name in ('dark_theme','app_language','audio_language','support_language','order_alert_sound','fleet_coach_id')`, "true"},
		{"0269 zones go-online gate", `select (count(*)=7)::text from information_schema.columns where table_schema='delivery' and table_name='zones' and column_name in ('qr_scan_required','base_store_id','base_store_name','base_store_latitude','base_store_longitude','login_radius_m','qr_token_hash')`, "true"},
		{"0269 rider_slot_bookings metadata", `select (count(*)=8)::text from information_schema.columns where table_schema='delivery' and table_name='rider_slot_bookings' and column_name in ('tier','no_min_login_hours','break_minutes','unlock_at','est_min_paisa','est_max_paisa','payout_disclaimer','base_store_id')`, "true"},
		{"0269 payout_settings withdrawal", `select (count(*)=2)::text from information_schema.columns where table_schema='delivery' and table_name='payout_settings' and column_name in ('withdraw_min_paisa','withdraw_enabled')`, "true"},
		{"0269 notifications.outbox.category", `select count(*)::text from information_schema.columns where table_schema='notifications' and table_name='outbox' and column_name='category'`, "1"},
		{"0269 slot_overrides and partner tables", `select (count(*)=9)::text from information_schema.tables where table_schema='delivery' and table_name in ('slot_overrides','pocket_withdrawals','partner_benefits','partner_stories','partner_training_videos','partner_audio_guides','fleet_coaches','rider_assets','rider_agreements')`, "true"},
		// 0270: rider-scoped support tickets and rider avatar URL.
		{"0270 tickets rider_id", `select count(*)::text from information_schema.columns where table_schema='support' and table_name='tickets' and column_name='rider_id'`, "1"},
		{"0270 tickets_rider_idx", `select (count(*)=1)::text from pg_indexes where schemaname='support' and indexname='tickets_rider_idx'`, "true"},
		{"0270 delivery_boys avatar_url", `select count(*)::text from information_schema.columns where table_schema='delivery' and table_name='delivery_boys' and column_name='avatar_url'`, "1"},
	}
	for _, p := range probes {
		var got string
		if err := conn.QueryRow(ctx, p.sql).Scan(&got); err != nil {
			fmt.Printf("%-42s -> ERR %v\n", p.label, err)
			failed = append(failed, fmt.Sprintf("%s: probe failed: %v", p.label, err))
			continue
		}
		if got != p.want {
			fmt.Printf("%-42s -> %s (want %s)\n", p.label, got, p.want)
			failed = append(failed, fmt.Sprintf("%s: got %q, want %q", p.label, got, p.want))
			continue
		}
		fmt.Printf("%-42s -> %s\n", p.label, got)
	}

	fmt.Println("== food hero pointer")
	// Informational: PAN_INDIA pointer vs district overrides. 0159 drops a district override that has
	// no canonical hero, so "no TCH row" is a legitimate state, not a failure.
	var rows string
	err = conn.QueryRow(ctx, `select coalesce(string_agg(coalesce(district_id,'PAN_INDIA'),',' order by district_id nulls first),'') from admins.sdui_layout_pointers where vertical='food' and screen='home'`).Scan(&rows)
	if err != nil {
		fmt.Println("   ERR", err)
		failed = append(failed, fmt.Sprintf("food hero pointer: %v", err))
	} else if rows == "" {
		fmt.Println("   no food/home pointer — layout falls back to the vertical default")
	} else {
		fmt.Println("  ", rows)
	}

	// Repository reads: the same SQL the SDUI Food/Mart compile pass runs. These catch a query the
	// schema still describes but Postgres rejects (dropped column, placeholder/argument mismatch).
	fmt.Println("== directory repository reads")
	runRepoProbes(ctx, os.Getenv("DATABASE_URL"), &failed)

	if len(failed) > 0 {
		fmt.Printf("\nFAIL: %d check(s) failed\n", len(failed))
		for _, f := range failed {
			fmt.Println("  -", f)
		}
		os.Exit(1)
	}
	fmt.Println("\nOK: every schema probe matches")
}
