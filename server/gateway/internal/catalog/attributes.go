package catalog

import "strings"

// retiredAttributeKeys are product-attribute keys the platform no longer collects.
// Return/refund policy is not a seller-set product field: refunds are handled by the
// order flow, so any key of this shape that arrives on a listing write is dropped
// before the row is stored. The seller web portal no longer sends them; this guard
// keeps legacy or third-party clients from re-introducing them.
var retiredAttributeKeys = []string{
	"returnpolicy",
	"refundpolicy",
	"returnwindowdays",
	"refundwindowdays",
	"replacementpolicy",
	"returnable",
}

func isRetiredAttributeKey(key string) bool {
	norm := strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(key, "_", ""), "-", ""))
	for _, retired := range retiredAttributeKeys {
		if norm == retired {
			return true
		}
	}
	return false
}

// sanitizeProductAttributes returns a copy of attrs with retired refund/return keys
// removed at every nesting level. Nested maps that end up empty are dropped so a
// stripped legalMetrology block does not persist as "{}". Returns nil for a nil input.
func sanitizeProductAttributes(attrs map[string]any) map[string]any {
	if attrs == nil {
		return nil
	}
	out := make(map[string]any, len(attrs))
	for key, value := range attrs {
		if isRetiredAttributeKey(key) {
			continue
		}
		switch typed := value.(type) {
		case map[string]any:
			if nested := sanitizeProductAttributes(typed); len(nested) > 0 {
				out[key] = nested
			}
		default:
			out[key] = value
		}
	}
	return out
}
