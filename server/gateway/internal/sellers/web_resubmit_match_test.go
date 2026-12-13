package sellers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// TestWebResubmitMatchesLegacyPhoneFormat is the phone identity of 0197 applied to the two matchers
// that run inside the write transaction. A row written before that migration stores the bare 10 digits
// an operator typed; today's form submits the same number as "+91 …". They are one merchant, so a
// resubmission promotes that row back to PENDING_REVIEW instead of inserting a second sellers.sellers
// row the login can never reach — and instead of colliding with sellers_phone_active_uniq.
func TestWebResubmitMatchesLegacyPhoneFormat(t *testing.T) {
	for _, status := range []string{"REJECTED", "INQUIRY"} {
		t.Run(status, func(t *testing.T) {
			pool := testenv.Pool(t)
			h := handlerRouter(t, pool)
			ctx := context.Background()
			const phoneKey = "9876500200"
			email := "legacy-phone-" + status + "@example.com"
			resubmitEmail := "legacy-phone-" + status + "-new@example.com"
			cleanupMerchants(t, email, resubmitEmail)

			// The row the merchant already holds, in the one shape 0197 rewrote on existing data: the
			// phone as it was typed (no +91), in a status the duplicate guard does not block.
			held, err := New(pool).Create(ctx, "", Seller{
				OwnerName: "Legacy Owner", GSTIN: "33ABCDE1234F1Z5", PAN: "ABCDE1234F",
				BusinessAddress: "12 Market Road", ContactPhone: "+91" + phoneKey,
				ContactEmail: email, StateCode: "PY", DistrictCode: "PY1", Source: "web",
			})
			if err != nil {
				t.Fatalf("seed application: %v", err)
			}
			if _, err := pool.Exec(ctx, `
				update sellers.sellers set phone = $2, status = $3::seller_status where seller_id = $1`,
				held.SellerID, phoneKey, status); err != nil {
				t.Fatalf("seed %s application: %v", status, err)
			}

			// The merchant resubmits from the landing page: same owner number, corrected address.
			sent := do(t, h, http.MethodPost, "/public/sellers",
				publicBodyFor("+91 98765 00200", resubmitEmail, "Legacy Store"), nil)
			if sent.Code != http.StatusCreated {
				t.Fatalf("resubmit status = %d body=%s", sent.Code, sent.Body.String())
			}
			var created Seller
			if err := json.Unmarshal(sent.Body.Bytes(), &created); err != nil {
				t.Fatal(err)
			}
			if created.SellerID != held.SellerID {
				t.Fatalf("resubmit created %q, want the merchant's row %q promoted",
					created.SellerID, held.SellerID)
			}
			if created.Status != "PENDING_REVIEW" {
				t.Fatalf("promoted status = %q, want PENDING_REVIEW", created.Status)
			}

			var rows int
			if err := pool.QueryRow(ctx, `
				select count(*) from sellers.sellers
				 where right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) = $1`,
				phoneKey).Scan(&rows); err != nil {
				t.Fatal(err)
			}
			if rows != 1 {
				t.Fatalf("applications for one owner phone = %d, want 1", rows)
			}
		})
	}
}
