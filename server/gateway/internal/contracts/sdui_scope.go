package contracts

import "strings"

func CanonicalDistrict(district string) string {
	switch strings.ToUpper(strings.TrimSpace(district)) {
	case "", "GLOBAL", "ALL", "PAN_INDIA", "PANINDIA", "INDIA":
		return ""
	default:
		return strings.ToUpper(strings.TrimSpace(district))
	}
}
