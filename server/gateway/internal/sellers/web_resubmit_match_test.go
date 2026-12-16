package sellers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// TestWebResubmitPrefersEmailAndMatchesRejectedByPhone pins the matcher rules applied to the two
// matchers that run inside the write transaction (matchOpenInquiry / matchRejectedApplication).
// An open INQUIRY row is matched by CONTACT EMAIL first — the portal-login identity — with the
// owner phone only as a fallback for a legacy row that carries no email at all (the pre-0197 shape,
// where the phone may still be stored as the bare digits typed).
//
// A REJECTED row is matched by the owner account, the contact email, OR the normalised ten-digit
// owner / shop phone even when an email is on file: a merchant resubmitting a rejected application
// — correcting the email as they do — always rewrites THAT row in place instead of inserting a
// second seller row.
func TestWebResubmitPrefersEmailAndMatchesRejectedByPhone(t *testing.T) {
	for _, status := range []string{"REJECTED", "INQUIRY"} {
		t.Run(status+"/phone fallback on a legacy row with no email", func(t *testing.T) {
			pool := testenv.Pool(t)
			h := handlerRouter(t, pool)
			ctx := context.Background()
			const phoneKey = "9876500200"
			email := "legacy-phone-" + status + "@example.com"
			resubmitEmail := "legacy-phone-" + status + "-new@example.com"
			cleanupMerchants(t, email, resubmitEmail)
			t.Cleanup(func() {
				_, _ = pool.Exec(ctx, `delete from directory.stores where
					right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) = $1`, phoneKey)
			})

			// The row the merchant already holds, in the one shape 0197 rewrote on existing data: the
			// phone as it was typed (no +91), no contact email, in a status the guard does not block.
			held, err := New(pool).Create(ctx, "", Seller{
				OwnerName: "Legacy Owner", GSTIN: "33ABCDE1234F1Z5", PAN: "ABCDE1234F",
				BusinessAddress: "12 Market Road", ContactPhone: "+91" + phoneKey,
				ContactEmail: email, StateCode: "PY", DistrictCode: "PY1", Source: "web",
			})
			if err != nil {
				t.Fatalf("seed application: %v", err)
			}
			if _, err := pool.Exec(ctx, `
				update sellers.sellers set phone = $2, contact_email = '', status = $3::seller_status
				 where seller_id = $1`, held.SellerID, phoneKey, status); err != nil {
				t.Fatalf("seed %s application: %v", status, err)
			}

			// The merchant resubmits from the landing page: same owner number, a fresh email.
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

	t.Run("REJECTED row matches by owner phone even with another email on file", func(t *testing.T) {
		pool := testenv.Pool(t)
		h := handlerRouter(t, pool)
		ctx := context.Background()
		const (
			ownerKey = "9876500210"
			shopKey  = "9876500211"
			email    = "legacy-other-email@example.com"
			newEmail = "legacy-other-email-new@example.com"
		)
		cleanupMerchants(t, email, newEmail)
		t.Cleanup(func() {
			_, _ = pool.Exec(ctx, `delete from directory.stores where
				right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) = $1`, shopKey)
		})

		held, err := New(pool).Create(ctx, "", Seller{
			OwnerName: "Legacy Owner", GSTIN: "33ABCDE1234F1Z5", PAN: "ABCDE1234F",
			BusinessAddress: "12 Market Road", ContactPhone: "+91" + ownerKey,
			ContactEmail: email, StateCode: "PY", DistrictCode: "PY1", Source: "web",
		})
		if err != nil {
			t.Fatalf("seed application: %v", err)
		}
		if _, err := pool.Exec(ctx,
			`update sellers.sellers set status = 'REJECTED'::seller_status where seller_id = $1`,
			held.SellerID); err != nil {
			t.Fatalf("reject: %v", err)
		}

		// Same owner number, its own shop phone and a new login email: the rejected attempt is the
		// SAME merchant resubmitting, so it is rewritten in place — a second row would leave the
		// first attempt behind as a duplicate account.
		sent := do(t, h, http.MethodPost, "/public/sellers",
			publicBodyForShop("+91 98765 00210", shopKey, newEmail, "Second Store"), nil)
		if sent.Code != http.StatusCreated {
			t.Fatalf("resubmit status = %d body=%s", sent.Code, sent.Body.String())
		}
		var created Seller
		if err := json.Unmarshal(sent.Body.Bytes(), &created); err != nil {
			t.Fatal(err)
		}
		if created.SellerID != held.SellerID {
			t.Fatalf("resubmit created %q, want the rejected row %q rewritten in place",
				created.SellerID, held.SellerID)
		}
		if created.Status != "PENDING_REVIEW" {
			t.Fatalf("resubmitted status = %q, want PENDING_REVIEW", created.Status)
		}
		var rows int
		if err := pool.QueryRow(ctx, `
			select count(*) from sellers.sellers
			 where right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) = $1`,
			ownerKey).Scan(&rows); err != nil {
			t.Fatal(err)
		}
		if rows != 1 {
			t.Fatalf("applications for one owner phone = %d, want 1", rows)
		}
	})
}
