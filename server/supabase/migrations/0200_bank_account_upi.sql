-- 0200_bank_account_upi.sql — optional UPI payout handle on the seller's settlement account.
--
-- Bank transfer stays the required settlement destination; a UPI ID is an extra convenience handle
-- the seller can hand to support, so it is nullable-but-defaulted and never a substitute for IFSC.

alter table sellers.bank_accounts
  add column if not exists upi_id text not null default '';

comment on column sellers.bank_accounts.upi_id is
  'Optional UPI VPA (name@bank) for seller settlements; empty when the seller pays out by bank only.';
