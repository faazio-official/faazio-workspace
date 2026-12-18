package sellers

import (
	"strings"
	"testing"
)

// TestDetailRequestProjectionSelectsSellerPhone pins the review projection against the live
// sellers.sellers columns: the owner phone is `phone` (migrations 0015/0063; `contact_phone` was
// never on the table), so a projection asking for `s.contact_phone` fails at SQL planning and takes
// GET /admin/seller-change-requests down with a 500.
func TestDetailRequestProjectionSelectsSellerPhone(t *testing.T) {
	if strings.Contains(detailRequestColumns, "contact_phone") {
		t.Fatalf("detailRequestColumns selects s.contact_phone, which sellers.sellers does not have: %s", detailRequestColumns)
	}
	if !strings.Contains(detailRequestColumns, "coalesce(s.phone,'')") {
		t.Fatalf("detailRequestColumns must select the seller phone column: %s", detailRequestColumns)
	}
}
