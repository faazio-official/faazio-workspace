package sellers

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/faazio/server/gateway/internal/contracts"
)

// maxShopPhotos bounds the public shop-front gallery a single registration may attach.
const maxShopPhotos = 5

// ShopPhoto is one public shop-front image: the media registry id plus its object key.
type ShopPhoto struct {
	AssetID string `json:"assetId"`
	Key     string `json:"key"`
	URL     string `json:"url,omitempty"`
}

func decodeShopPhotos(raw []byte) []ShopPhoto {
	out := []ShopPhoto{}
	if len(raw) == 0 {
		return out
	}
	var rows []ShopPhoto
	if err := json.Unmarshal(raw, &rows); err != nil {
		return out
	}
	return rows
}

func dedupeIDs(ids []string) []string {
	out := make([]string, 0, len(ids))
	seen := map[string]struct{}{}
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	return out
}

// validInquiryTransition gates the status change of a legacy INQUIRY row. Enquiries are no longer
// created (the landing page now runs the full 2-step registration), but rows recorded before that
// change can still be promoted or rejected by an admin.
func validInquiryTransition(status string) bool {
	return status == "PENDING_REVIEW" || status == "REJECTED"
}

// normalizeIndianPhone returns the canonical Indian mobile number for an owner-phone input:
// "+91XXXXXXXXXX" for any 10-digit national number, with or without a +91 / 0 prefix, spaces, dashes
// or brackets. It returns "" when the value cannot be a 10-digit Indian number, so callers can treat
// that as "no phone" instead of persisting a half-typed number. Every write of sellers.sellers.phone
// goes through it (0197), which is what makes a landing-page submission and an app login with the
// same number compare equal.
func normalizeIndianPhone(raw string) string {
	digits := phoneDigits(raw)
	switch {
	case len(digits) == 10:
		return "+91" + digits
	case len(digits) == 11 && strings.HasPrefix(digits, "0"):
		return "+91" + digits[1:]
	case len(digits) == 12 && strings.HasPrefix(digits, "91"):
		return "+91" + digits[2:]
	case len(digits) == 13 && strings.HasPrefix(digits, "091"):
		return "+91" + digits[3:]
	default:
		return ""
	}
}

// phoneMatchKey is the trailing-10-digit identity the database lookups compare: the same expression as
// the stores_phone_active_uniq index (right(regexp_replace(phone, '\D', '', 'g'), 10)) and the plain
// sellers_phone_digits_idx on the owner phone (0233), so a lookup by key can use either index. It
// returns "" when the value holds fewer than 10 digits.
func phoneMatchKey(raw string) string {
	digits := phoneDigits(raw)
	if len(digits) < 10 {
		return ""
	}
	return digits[len(digits)-10:]
}

// samePhone reports whether two phone strings identify the same Indian number.
func samePhone(a, b string) bool {
	ka, kb := phoneMatchKey(a), phoneMatchKey(b)
	return ka != "" && ka == kb
}

// maskPhone renders a merchant phone for a merchant-facing message or an audit entry: "+91 98****3210".
func maskPhone(raw string) string {
	key := phoneMatchKey(raw)
	if key == "" {
		return ""
	}
	return "+91 " + key[:2] + "****" + key[6:]
}

// maskEmail renders a merchant email for an audit entry without the full address: "ravi@shop.in"
// becomes "r***@shop.in". A value with no "@" is masked whole, never echoed as typed.
func maskEmail(raw string) string {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return ""
	}
	at := strings.LastIndex(trimmed, "@")
	if at <= 0 {
		return trimmed[:1] + "***"
	}
	return trimmed[:1] + "***" + trimmed[at:]
}

// phoneDigits keeps only the decimal digits of a phone string.
func phoneDigits(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// searchDigits normalises the digit run of a free-text search for the phone columns of the roster
// (0233): "+91 98765 43210" and "098765-43210" become "9876543210" (the trailing ten digits), and a
// partial number like "98765" stays as typed so it still narrows the board. Fewer than three digits
// is "" — a one or two digit fragment would match nearly every number and turn the search into a
// full scan of the table.
func searchDigits(raw string) string {
	digits := phoneDigits(raw)
	if len(digits) < 3 {
		return ""
	}
	if len(digits) > 10 {
		return digits[len(digits)-10:]
	}
	return digits
}

// likeContains wraps a search term into a case-insensitive "contains" pattern for ILIKE, escaping
// LIKE's own wildcards so a query of "%" or "_" matches those literal characters instead of every
// row.
func likeContains(q string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return "%" + r.Replace(q) + "%"
}

// claimShopPhotos promotes the submitted drafts to ACTIVE and records them on the seller row. It is
// the registration path's photo claim, for the shops an account application carries.
func claimShopPhotos(ctx context.Context, q contracts.Querier, claimer contracts.PhotoClaimer, ids []string, sellerID string) ([]string, error) {
	if len(ids) == 0 || claimer == nil {
		return nil, nil
	}
	return claimer.Claim(ctx, q, ids, "SHOP", sellerID)
}
