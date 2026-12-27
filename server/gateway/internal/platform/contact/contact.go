// Package contact is the single source of truth for direct native phone-calling
// contacts: E.164 normalization, display formatting and the server-enforced
// visibility policy. In-app voice and masked/toll-free calling are parked
// (ENABLE_IN_APP_VOICE / ENABLE_TOLL_FREE_MASKING, both default false) — only
// direct `tel:` numbers flow through this package, and only inside the
// per-pair active-fulfillment windows defined by CanExposeDirectPhone.
package contact

import (
	"strings"
	"unicode"
)

// Role identifies one side of an order communication pair.
type Role string

const (
	RoleCustomer Role = "CUSTOMER"
	RoleSeller   Role = "SELLER"
	RoleRider    Role = "RIDER"
)

// ContactView is the structured contact projection order endpoints attach to
// active-fulfillment payloads. Available=false always carries an honest reason;
// callers must render the muted state, never a fake or placeholder number.
type ContactView struct {
	Label             string `json:"label"`
	PhoneDisplay      string `json:"phone_display,omitempty"`
	PhoneE164         string `json:"phone_e164,omitempty"`
	Available         bool   `json:"available"`
	UnavailableReason string `json:"unavailable_reason,omitempty"`
}

// NormalizeE164 coerces an Indian/international phone string to E.164
// ("+91XXXXXXXXXX"). Garbage (empty, no digits, absurd length) returns "" so
// callers can project an honest null instead of a broken tel: link.
func NormalizeE164(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	var b strings.Builder
	if strings.HasPrefix(raw, "+") {
		b.WriteByte('+')
	}
	for _, r := range raw {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	digits := strings.TrimPrefix(b.String(), "+")
	// 10 = national Indian subscriber number, 12 = 91-prefixed without +,
	// 11-15 = plausible international E.164.
	if digits == "" || len(digits) < 10 || len(digits) > 15 {
		return ""
	}
	if len(digits) == 11 && strings.HasPrefix(digits, "0") {
		digits = digits[1:]
	}
	if len(digits) == 10 {
		return "+91" + digits
	}
	if len(digits) == 12 && strings.HasPrefix(digits, "91") {
		return "+" + digits
	}
	if !strings.HasPrefix(b.String(), "+") {
		return ""
	}
	return b.String()
}

// Display formats an E.164 number for UI labels: "+91 98765 43210" for Indian
// numbers, otherwise the raw E.164 string. Input must come from NormalizeE164.
func Display(e164 string) string {
	if len(e164) == 13 && strings.HasPrefix(e164, "+91") {
		return "+91 " + e164[3:8] + " " + e164[8:]
	}
	return e164
}

// Contact builds a ContactView from a raw stored phone column value, applying
// the normalization so garbage columns surface as an honest unavailable contact.
func Contact(label, rawPhone string) ContactView {
	e164 := NormalizeE164(rawPhone)
	if e164 == "" {
		return ContactView{Label: label, Available: false, UnavailableReason: "PHONE_UNAVAILABLE"}
	}
	return ContactView{
		Label:        label,
		PhoneDisplay: Display(e164),
		PhoneE164:    e164,
		Available:    true,
	}
}

// Unavailable builds the muted ContactView for a contact the policy (or a
// missing column) withholds. Reason is a stable machine code.
func Unavailable(label, reason string) ContactView {
	return ContactView{Label: label, Available: false, UnavailableReason: reason}
}

// checkoutActiveStatuses are the checkout.orders states in which the seller may
// see the customer's login phone and the customer may see the shop phone:
// accepted through delivery. NEW (unaccepted), REJECTED, RETURNED, DELIVERED,
// CANCELLED and legacy aliases are outside the window.
var checkoutActiveStatuses = map[string]bool{
	"ACCEPTED":        true,
	"PACKED":          true,
	"OUT_FOR_DELIVERY": true,
}

// CanExposeDirectPhone is the single reusable policy for the six order
// communication pairs. It answers whether viewerRole may see targetRole's
// direct phone for an order in orderState, given whether the viewer is the
// currently assigned rider. Reassignment isolation and stacked-order isolation
// fall out of the isAssignedRider check: callers must pass the viewer's own
// per-order/per-stop assignment, never shared screen state.
func CanExposeDirectPhone(viewerRole, targetRole Role, orderState string, isAssignedRider bool) bool {
	if viewerRole == RoleRider {
		// Rider ↔ seller (shop) and rider ↔ customer: only the currently
		// assigned rider on an ACCEPTED delivery job, through pickup/drop or
		// RTO completion. ASSIGNED (unaccepted offer), REJECTED,
		// ROUTE_COMPLETE and CANCELLED are outside the window.
		if !isAssignedRider {
			return false
		}
		if targetRole == RoleSeller {
			// Shop phone stays visible through the RTO return leg.
			return orderState == "ACCEPTED" || orderState == "RTO"
		}
		return targetRole == RoleCustomer && orderState == "ACCEPTED"
	}
	if viewerRole == RoleSeller {
		// Seller ↔ customer: accepted through delivery. Seller ↔ rider is
		// projected by the delivery-side join (assigned rider only) and stays
		// visible for the whole active leg: ACCEPTED or the RTO return leg.
		if targetRole == RoleCustomer {
			return checkoutActiveStatuses[orderState]
		}
		if targetRole == RoleRider {
			return orderState == "ACCEPTED" || orderState == "RTO"
		}
		return false
	}
	if viewerRole == RoleCustomer {
		// Customer ↔ rider: assignment through OUT_FOR_DELIVERY (stop on
		// DELIVERED/CANCELLED/FAILED/RTO_COMPLETED). Customer ↔ seller (shop):
		// accepted through delivery.
		if targetRole == RoleRider {
			return isAssignedRider && orderState == "OUT_FOR_DELIVERY"
		}
		if targetRole == RoleSeller {
			return checkoutActiveStatuses[orderState]
		}
	}
	return false
}

// SanitizeForLog blanks a phone before it can reach a log line, analytics
// event or span attribute. Raw phone numbers are PII and never logged.
func SanitizeForLog(raw string) string {
	if raw == "" {
		return ""
	}
	if !strings.ContainsFunc(raw, unicode.IsDigit) {
		return raw
	}
	return "[redacted-phone]"
}
