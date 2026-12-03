-- 0182 — Store sub-category (customer app "Sell with us": Category → Sub-category pickers).
-- A shop keeps its parent category in seller_category_id (0069); the finer taxonomy row picked
-- from the same app pool goes here. Names are resolved on read via taxonomy.categories joins.
alter table directory.stores
  add column if not exists seller_subcategory_id text references taxonomy.categories (id);

create index if not exists stores_subcategory_idx on directory.stores (seller_subcategory_id);
