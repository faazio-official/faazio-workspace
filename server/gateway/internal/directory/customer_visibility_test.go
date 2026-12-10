package directory

import (
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
)

func TestApplyCustomerStoreView(t *testing.T) {
	t.Run("hidden identity is replaced by the generic label", func(t *testing.T) {
		s := contracts.Store{
			Name:           "Darling Mobiles",
			NameTA:         "டார்லிங் மொபைல்ஸ்",
			Address:        "12 MG Road",
			ShowSellerName: false,
			ShowAddress:    false,
		}
		applyCustomerStoreView(&s)
		if s.Name != "Faazio store" || s.NameTA != "" || s.Address != "" {
			t.Fatalf("hidden store leaked identity: %+v", s)
		}
	})

	t.Run("visible identity is untouched", func(t *testing.T) {
		s := contracts.Store{
			Name:           "Darling Mobiles",
			NameTA:         "டார்லிங் மொபைல்ஸ்",
			Address:        "12 MG Road",
			ShowSellerName: true,
			ShowAddress:    true,
		}
		applyCustomerStoreView(&s)
		if s.Name != "Darling Mobiles" || s.NameTA == "" || s.Address != "12 MG Road" {
			t.Fatalf("visible store was altered: %+v", s)
		}
	})
}
