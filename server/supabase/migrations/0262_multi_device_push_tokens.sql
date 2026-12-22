-- 0262_multi_device_push_tokens.sql
-- Why: push_tokens was keyed on (user_id, token_kind), so a seller signing in on a second device
-- replaced the first device's token in Register and the first device silently stopped receiving
-- order pushes. A user now holds one row per device token; a dead token (FCM UNREGISTERED) is
-- pruned by ExpireToken and a token claimed by another login is evicted by Register.
alter table notifications.push_tokens drop constraint if exists push_tokens_pkey;
alter table notifications.push_tokens
  add constraint push_tokens_pkey primary key (user_id, token_kind, token);
