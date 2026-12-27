-- 0268_store_offer_scope.sql
-- Why: 0225 creates seller store offers with scope 'STORE'::campaign_scope, but the enum only had
-- GLOBAL and STATE, so creating a seller offer failed with SQLSTATE 22P02.
--
-- Additive only. Idempotent.

alter type campaign_scope add value if not exists 'STORE';
