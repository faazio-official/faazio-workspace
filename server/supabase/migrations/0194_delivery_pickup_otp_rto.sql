-- 0194_delivery_pickup_otp_rto.sql — seller→rider pickup OTP + mid-trip Return-to-Origin.
--
-- Replaces the stateless HMAC pickup QR (0088) with a 4-digit pickup code the seller reads out at the
-- counter. The code is bound to the pickup stop, lives 2 hours, and is capped at 5 verification
-- attempts, mirroring the customer handover OTP (0042 customer_otp_hash / 0045 otp_attempts).
--   * pickup_otp_code is the seller-visible plaintext so reopening the console shows the same digits.
--   * pickup_otp_hash is what POST /delivery/pickup/verify compares (SHA-256 of code + stop id).
alter table delivery.delivery_stops
  add column if not exists pickup_otp_code       text,
  add column if not exists pickup_otp_hash       text,
  add column if not exists pickup_otp_expires_at timestamptz,
  add column if not exists pickup_otp_attempts   int not null default 0;

comment on column delivery.delivery_stops.pickup_otp_code is
  'Seller-visible 4-digit pickup code (1000-9999). Rendered in the seller console.';
comment on column delivery.delivery_stops.pickup_otp_hash is
  'SHA-256 of the pickup code + stop id; compared by POST /delivery/pickup/verify.';
comment on column delivery.delivery_stops.pickup_otp_attempts is
  'Failed pickup-code attempts; the gateway refuses further guesses at 5. Reset when a code is issued.';

-- A cancelled order whose goods are already on the bike cannot be CANCELLED: the rider still holds
-- them. The job moves to RTO, keeps the rider's capacity, and closes when the rider hands the parcel
-- back at the store (POST /delivery/{orderId}/rto/returned).
do $$ begin
  alter type delivery_order_status add value if not exists 'RTO';
exception when duplicate_object then null; end $$;

alter table delivery.delivery_orders
  add column if not exists rto_at     timestamptz,
  add column if not exists rto_reason text not null default '';
