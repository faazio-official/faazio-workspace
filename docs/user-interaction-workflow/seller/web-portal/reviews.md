# Seller reviews & complaints (web portal)

**Status:** Live (PostgreSQL-backed)
**App:** `client/web/platform`
**Route:** `/seller/reviews`
**Trigger:** Explore hub → Reviews, or the rating card on the seller overview.

## Flow

| Step | What happens |
|---|---|
| 1 | `useSellerReviews()` calls `GET /seller/reviews` (scoped to the signed-in seller's shops, newest first, limit 100). |
| 2 | The summary card shows the average, the rating count and the 5→1 breakdown computed from the returned rows. |
| 3 | **Complaints** tab filters the same rows to `rating <= 2`. |
| 4 | Search filters by customer name; the 1–5 chips filter by exact rating. |
| 5 | **Reply** opens a sheet; posting writes `PUT /seller/reviews/{id}/reply` with `{ reply }`. |
| 6 | On success the sheet closes, a toast confirms, and the list refetches from the gateway (no local append). |
| 7 | Rows already carrying a `reply` render "Your reply" with `repliedAt` and no Reply button. |
| 8 | Rows with `hidden: true` (admin moderation) show "Hidden by admin moderation" instead of the comment body. |

DB: `reviews.reviews` (`reply`, `replied_at`, `hidden`). Gateway: `internal/reviews` →
`SellerReviews` / `ReplySellerReview`.

## States

- Loading: two skeleton cards while the first fetch is in flight.
- Empty: "No reviews yet"; per-filter empty: "No reviews match that filter".
- Complaints empty: dedicated empty state (a good outcome, not an error).
- Write failure: toast "Could not publish the reply"; the sheet stays open with the typed text.

## Not available here

Flagging a review for moderation is a super-admin action (`PUT /admin/reviews/{id}/moderate`); the
seller console no longer pretends to flag locally.
