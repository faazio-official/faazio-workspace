package checkout

import "time"

// RiderApproachBufferSeconds is how many minutes of a shop's prep window the rider is expected
// to spend reaching the shop. Dispatch holds the offer until accepted_at + prep − buffer so a
// rider is not sent to wait at the counter while the food is still cooking.
const RiderApproachBufferSeconds int64 = 8 * 60

// MaxPrepTimeMinutes mirrors the 0213 bound on checkout.orders.estimated_prep_mins.
const MaxPrepTimeMinutes = 180

// ComputeDispatchAfter is the pure JIT hold formula:
//
//	dispatch_after_at = accepted_at + prep_time_minutes − rider approach buffer
//
// Short prep times (prep <= buffer) clamp to now so an order is never held in the past and the
// dispatch worker can offer it immediately. A zero/negative prep time also clamps to now.
func ComputeDispatchAfter(acceptedAt time.Time, prepMinutes int, approachSeconds int64, now time.Time) time.Time {
	if prepMinutes < 0 {
		prepMinutes = 0
	}
	if prepMinutes > MaxPrepTimeMinutes {
		prepMinutes = MaxPrepTimeMinutes
	}
	if approachSeconds < 0 {
		approachSeconds = 0
	}
	due := acceptedAt.Add(time.Duration(prepMinutes)*time.Minute -
		time.Duration(approachSeconds)*time.Second)
	if due.Before(now) {
		return now
	}
	return due
}

// BumpDispatchAfter moves a held order's dispatch_after_at by delta minutes (+5 min quick
// preset) without ever moving it into the past: the result clamps to now and the total prep
// time is capped at MaxPrepTimeMinutes.
func BumpDispatchAfter(current time.Time, deltaMinutes int, now time.Time) time.Time {
	next := current.Add(time.Duration(deltaMinutes) * time.Minute)
	if next.Before(now) {
		return now
	}
	if max := now.Add(MaxPrepTimeMinutes * time.Minute); next.After(max) {
		return max
	}
	return next
}
