-- 0249 — Rider KYC front/back sets and the "changes requested" review loop.
--
-- Why: every KYC document was captured as one photo, so an Aadhaar or PAN card could only be
-- reviewed from one side (the back carries the address / signature an admin has to check), and a
-- returned application had no state of its own — an admin either left it PENDING_REVIEW forever or
-- permanently REJECTED it, with the rider re-typing the whole form from a blank screen.
--
-- This migration adds, expand-only and idempotent (0001-0248 untouched):
--   * AADHAAR_BACK and PAN_BACK document types. AADHAAR and PAN keep their existing meaning as
--     the FRONT slot, so every row stored before this migration stays valid and is never renamed.
--   * CHANGES_REQUESTED as a partner status: pending review, permanent rejection and a
--     fix-and-resubmit application stay three clearly separated states. A rider in
--     CHANGES_REQUESTED resubmits through POST /delivery/register (the same path an APPLIED
--     rider uses) and lands back in PENDING_REVIEW; ACTIVE/VERIFIED/SUSPENDED/BLACKLISTED riders
--     still cannot re-apply. The admin's note travels on delivery_boys.rejection_reason and on the
--     flagged delivery_documents rows (status REUPLOAD_REQUESTED + rejection_reason), which
--     already exist — no column is added.
--
-- `alter type ... add value` cannot run inside a transaction block on older Postgres, and the
-- migration runner sends one statement at a time (cmd/migrate), so each value is added on its own.
-- No row is written against a new enum value in this file.

alter type delivery_doc_type add value if not exists 'AADHAAR_BACK';
alter type delivery_doc_type add value if not exists 'PAN_BACK';
alter type delivery_partner_status add value if not exists 'CHANGES_REQUESTED';

comment on column delivery.delivery_documents.doc_type is
  'KYC slot. AADHAAR / PAN are the FRONT capture, AADHAAR_BACK / PAN_BACK the reverse; DL_*, RC_* and INSURANCE_* are front/back pairs; SELFIE is the live face photo.';
comment on column delivery.delivery_boys.rejection_reason is
  'Why an admin rejected the application or asked for changes (carried with status REJECTED or CHANGES_REQUESTED); cleared when the rider resubmits.';
