-- 0199_store_manual_status.sql — seller-controlled manual open/close + rush mode (0155 companion)
-- and seller review replies. The manual toggle is the authority while set: a manually closed shop
-- is closed everywhere (directory cards, cart, checkout) even inside its scheduled window; an
-- active rush window keeps a shop orderable outside its scheduled window. Checkout enforces the
-- same columns (StoreFeeProfiles → ErrStoreClosed), so the Customer app can never order from a
-- manually closed store even on a stale storefront cache.

alter table directory.stores
  add column if not exists manual_closed boolean not null default false,
  add column if not exists manual_close_reason text not null default '' check (char_length(manual_close_reason) <= 500),
  add column if not exists rush_until timestamptz;

-- Seller replies to store reviews (0018 added the hidden flag). One reply per review, edited in
-- place; the timestamp powers "edited" affordances.
alter table reviews.vendor_reviews
  add column if not exists seller_reply text not null default '' check (char_length(seller_reply) <= 2000),
  add column if not exists seller_reply_at timestamptz;

create index if not exists vendor_reviews_vendor_created_idx
  on reviews.vendor_reviews (vendor_id, created_at desc);
