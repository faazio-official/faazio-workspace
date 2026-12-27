---
id: notifications.push-outbox
title: Durable notification outbox and push delivery
domain: notifications
tier: spine
status: VERIFIED
evidence: VERIFIED_RUNTIME
roles: [system, all_roles]
entities: [notifications.outbox, notifications.push_tokens]
statuses_events: [PENDING, SENT, FAILED, SELLER_ORDER_NEW]
contracts:
  - server/gateway/internal/notifications/repo.go
  - server/supabase/migrations/0058_notifications_retry.sql
source_globs:
  - server/gateway/internal/notifications/*.go
tests:
  - server/gateway/internal/notifications/worker_test.go
  - server/gateway/internal/notifications/repo_retry_test.go
  - server/gateway/internal/notifications/token_unregistered_test.go
adrs: []
last_reviewed: 2026-12-23
---

# Durable notification outbox and push delivery

## Purpose & Scope

Every domain flow enqueues user-facing notifications durably; the worker drains the outbox to
push providers with retries and token hygiene. Out of scope: copy/localization policy per event.

## Preconditions & Permissions (RBAC / Auth / Scoping)

- This package is the single writer of `notifications.outbox` and `push_tokens`.
- Outbox rows carry no PII beyond `user_id`; payload `data` must stay PII-free (no prescriptions,
  payments, tokens, secrets).

## Intended Contract

- **Given** a domain event such as `SELLER_ORDER_NEW`, **When** enqueued via the notifier,
  **Then** one `PENDING` outbox row exists and is delivered on a worker drain (100-row batches).
- **Invariant:** transient send failures schedule retry via `attempts` / `next_attempt_at`
  (migration `0058_notifications_retry.sql`); permanent failure records `FAILED`.
- **Invariant:** unregistered/invalid push tokens are pruned and never block other recipients.
- **Invariant:** reader/writer sides of each notification match the producer's event literal and
  payload shape (e.g. `SELLER_ORDER_NEW` from `checkout.place-order`).

## Canonical State Transitions & Machine Contracts

| From | Event / Action | To | Trigger Role | Guard | Side Effect |
|---|---|---|---|---|---|
| none | `Enqueue` / `EnqueueMany` | `PENDING` | any domain flow | payload PII-free | outbox row |
| `PENDING` | worker drain success | `SENT` | system | provider accepts | token confirmed |
| `PENDING` | transient failure | `PENDING` | system | retry budget left | `attempts++`, `next_attempt_at` |
| `PENDING` | permanent failure | `FAILED` | system | retries exhausted | failure recorded |
| `PENDING` | token unregistered | token pruned | system | provider response | token removed, row handled |

Migration `0058_notifications_retry.sql` adds `attempts`, `next_attempt_at`, `updated_at` and the
retry index.

## Cross-Role Handoff Table

| Step | Role | Action / Interface | Writes / Emits | Next Role Reads | Gate / Notification | Code vs Contract |
|---|---|---|---|---|---|---|
| 1 | producer (checkout/delivery/sellers) | `EnqueueSeller` / `Enqueue` | `notifications.outbox` | worker | PII-free payload | MATCH |
| 2 | system worker | `DrainOnce` tick | provider + token status | recipient | retry budget | MATCH |
| 3 | recipient client | push received / in-app inbox | read state | recipient | token registration | MATCH |

## Actual Code Today vs. Contract (Gaps Only)

No gap confirmed in static review of this package. Runtime tests executed 2026-12-23 with Go 1.24.6 (exit `0`); cross-flow producer gap recorded in `checkout.place-order` (`handler.go:761` discards `EnqueueSeller` errors).

## Verification & Linked Tests

- `server/gateway/internal/notifications/worker_test.go`
- `server/gateway/internal/notifications/repo_retry_test.go`
- `server/gateway/internal/notifications/token_unregistered_test.go`
- Verify: `cd server/gateway && go test -count=1 ./internal/notifications/`
- Executed 2026-12-23 with cached Go 1.24.6: both packages exited 0.

## Open Questions & Decisions

- Dead-letter/alerting threshold for permanently failed rows.
