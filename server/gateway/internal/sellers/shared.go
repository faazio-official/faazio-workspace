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

// claimShopPhotos promotes the submitted drafts to ACTIVE and records them on the seller row. It is
// shared by the registration and add-shop paths so both attach photos the same way.
func claimShopPhotos(ctx context.Context, q contracts.Querier, claimer contracts.PhotoClaimer, ids []string, sellerID string) ([]string, error) {
	if len(ids) == 0 || claimer == nil {
		return nil, nil
	}
	return claimer.Claim(ctx, q, ids, "SHOP", sellerID)
}
