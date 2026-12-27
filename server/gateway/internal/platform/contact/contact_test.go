package contact

import "testing"

func TestNormalizeE164(t *testing.T) {
	cases := []struct{ in, want string }{
		{"9876543210", "+919876543210"},
		{"+91 98765 43210", "+919876543210"},
		{"919876543210", "+919876543210"},
		{"09876543210", "+919876543210"},
		{"+1 415 555 2671", "+14155552671"},
		{"", ""},
		{"abc", ""},
		{"12345", ""},
		{"12345678901234567890", ""},
		{"shop-phone", ""},
	}
	for _, tc := range cases {
		if got := NormalizeE164(tc.in); got != tc.want {
			t.Fatalf("NormalizeE164(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestDisplay(t *testing.T) {
	if got := Display("+919876543210"); got != "+91 98765 43210" {
		t.Fatalf("Display indian = %q", got)
	}
	if got := Display("+14155552671"); got != "+14155552671" {
		t.Fatalf("Display intl = %q", got)
	}
}

func TestContact(t *testing.T) {
	c := Contact("Shop", "9876543210")
	if !c.Available || c.PhoneE164 != "+919876543210" || c.PhoneDisplay != "+91 98765 43210" {
		t.Fatalf("Contact = %+v", c)
	}
	blank := Contact("Shop", "  ")
	if blank.Available || blank.PhoneE164 != "" || blank.UnavailableReason == "" {
		t.Fatalf("blank shop phone must be honest unavailable, got %+v", blank)
	}
}

func TestCanExposeDirectPhone(t *testing.T) {
	type pair struct {
		viewer, target Role
		state          string
		assigned       bool
	}
	cases := []struct {
		name string
		pair pair
		want bool
	}{
		// Customer ↔ Seller (shop): accepted through delivery only.
		{"cust->seller ACCEPTED", pair{RoleCustomer, RoleSeller, "ACCEPTED", false}, true},
		{"cust->seller PACKED", pair{RoleCustomer, RoleSeller, "PACKED", false}, true},
		{"cust->seller OUT_FOR_DELIVERY", pair{RoleCustomer, RoleSeller, "OUT_FOR_DELIVERY", false}, true},
		{"cust->seller NEW hides", pair{RoleCustomer, RoleSeller, "NEW", false}, false},
		{"cust->seller DELIVERED hides", pair{RoleCustomer, RoleSeller, "DELIVERED", false}, false},
		{"cust->seller CANCELLED hides", pair{RoleCustomer, RoleSeller, "CANCELLED", false}, false},
		{"cust->seller REJECTED hides", pair{RoleCustomer, RoleSeller, "REJECTED", false}, false},
		{"cust->seller RETURNED hides", pair{RoleCustomer, RoleSeller, "RETURNED", false}, false},

		// Seller ↔ Customer (login phone).
		{"seller->cust ACCEPTED", pair{RoleSeller, RoleCustomer, "ACCEPTED", false}, true},
		{"seller->cust PACKED", pair{RoleSeller, RoleCustomer, "PACKED", false}, true},
		{"seller->cust OUT_FOR_DELIVERY", pair{RoleSeller, RoleCustomer, "OUT_FOR_DELIVERY", false}, true},
		{"seller->cust DELIVERED hides", pair{RoleSeller, RoleCustomer, "DELIVERED", false}, false},
		{"seller->cust CANCELLED hides", pair{RoleSeller, RoleCustomer, "CANCELLED", false}, false},
		{"seller->cust RETURNED hides", pair{RoleSeller, RoleCustomer, "RETURNED", false}, false},

		// Customer ↔ Rider: assignment through OUT_FOR_DELIVERY, assigned rider only.
		{"cust->rider OUT_FOR_DELIVERY assigned", pair{RoleCustomer, RoleRider, "OUT_FOR_DELIVERY", true}, true},
		{"cust->rider unassigned hides", pair{RoleCustomer, RoleRider, "OUT_FOR_DELIVERY", false}, false},
		{"cust->rider DELIVERED hides", pair{RoleCustomer, RoleRider, "DELIVERED", true}, false},
		{"cust->rider CANCELLED hides", pair{RoleCustomer, RoleRider, "CANCELLED", true}, false},
		{"cust->rider FAILED hides", pair{RoleCustomer, RoleRider, "FAILED", true}, false},
		{"cust->rider RTO_COMPLETED hides", pair{RoleCustomer, RoleRider, "RTO_COMPLETED", true}, false},

		// Rider ↔ Customer (per stop, own accepted job).
		{"rider->cust ACCEPTED assigned", pair{RoleRider, RoleCustomer, "ACCEPTED", true}, true},
		{"rider->cust unassigned hides", pair{RoleRider, RoleCustomer, "ACCEPTED", false}, false},
		{"rider->cust ASSIGNED offer hides", pair{RoleRider, RoleCustomer, "ASSIGNED", true}, false},
		{"rider->cust DELIVERED hides", pair{RoleRider, RoleCustomer, "DELIVERED", true}, false},
		{"rider->cust ROUTE_COMPLETE hides", pair{RoleRider, RoleCustomer, "ROUTE_COMPLETE", true}, false},

		// Rider ↔ Seller (shop), including RTO return leg.
		{"rider->seller ACCEPTED assigned", pair{RoleRider, RoleSeller, "ACCEPTED", true}, true},
		{"rider->seller RTO allowed", pair{RoleRider, RoleSeller, "RTO", true}, true},
		{"rider->seller unassigned hides", pair{RoleRider, RoleSeller, "ACCEPTED", false}, false},

		// Seller ↔ Rider.
		{"seller->rider ACCEPTED", pair{RoleSeller, RoleRider, "ACCEPTED", true}, true},
		{"seller->rider RTO allowed", pair{RoleSeller, RoleRider, "RTO", true}, true},
		{"seller->rider ASSIGNED offer hides", pair{RoleSeller, RoleRider, "ASSIGNED", false}, false},
		{"seller->rider CANCELLED hides", pair{RoleSeller, RoleRider, "CANCELLED", true}, false},
		{"seller->rider ROUTE_COMPLETE hides", pair{RoleSeller, RoleRider, "ROUTE_COMPLETE", false}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanExposeDirectPhone(tc.pair.viewer, tc.pair.target, tc.pair.state, tc.pair.assigned); got != tc.want {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}

func TestSanitizeForLog(t *testing.T) {
	if got := SanitizeForLog("9876543210"); got != "[redacted-phone]" {
		t.Fatalf("got %q", got)
	}
	if got := SanitizeForLog(""); got != "" {
		t.Fatalf("got %q", got)
	}
}
