package checkout

import "testing"

// The refund idempotency key must be stable across retries and per (payment, reason) so Razorpay
// deduplicates a retried worker attempt instead of refunding twice.
func TestRefundIdempotencyKey(t *testing.T) {
	a := RefundIdempotencyKey("pay_123", "out_of_stock")
	b := RefundIdempotencyKey("pay_123", "Out Of Stock")
	if a != b {
		t.Fatalf("key changed for equivalent reason: %q vs %q", a, b)
	}
	if a != "refund:pay_123:out_of_stock" {
		t.Fatalf("key = %q, want refund:pay_123:out_of_stock", a)
	}
	if got := RefundIdempotencyKey("pay_123", "customer_cancelled"); got == a {
		t.Fatalf("different reasons must produce different keys, both %q", got)
	}
	if got := RefundIdempotencyKey("pay_124", "out_of_stock"); got == a {
		t.Fatalf("different payments must produce different keys, both %q", got)
	}
	if got := RefundIdempotencyKey("pay_123", "   "); got != "refund:pay_123:cancelled" {
		t.Fatalf("blank reason key = %q, want refund:pay_123:cancelled", got)
	}
}
