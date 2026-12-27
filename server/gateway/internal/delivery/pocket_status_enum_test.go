package delivery

import (
	"os"
	"strings"
	"testing"
)

// The delivery_orders.status column is the public.delivery_order_status enum
// (ASSIGNED / ACCEPTED / REJECTED / ROUTE_COMPLETE / CANCELLED / RTO). It has no
// 'DELIVERED' or 'FAILED' value, so any SQL literal using them makes the pocket,
// tips and trips reads fail at runtime with 22P02 (invalid input value for enum).
// This guard keeps the money/history SQL in parity_money.go on the real labels.
func TestParityMoneyQueriesUseRealOrderStatusLabels(t *testing.T) {
	src, err := os.ReadFile("parity_money.go")
	if err != nil {
		t.Fatalf("read parity_money.go: %v", err)
	}
	for _, line := range strings.Split(string(src), "\n") {
		for _, bad := range []string{"'DELIVERED'", "'FAILED'"} {
			if strings.Contains(line, bad) && strings.Contains(line, "status") {
				t.Errorf("parity_money.go uses %s on a status column (not in delivery_order_status): %s", bad, strings.TrimSpace(line))
			}
		}
	}
}
