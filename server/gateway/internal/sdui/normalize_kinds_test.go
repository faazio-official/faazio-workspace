package sdui

import (
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
)

// A section the Studio authored keeps its kind verbatim — including a kind this build does not know,
// because rewriting it on the read path silently changes what the editor saved.
func TestNormalizeKindsKeepsAuthoredKind(t *testing.T) {
	in := []contracts.SduiSection{
		{ID: "adBanner", Kind: "productRail"},
		{ID: "dealsOfDay", Kind: "studioRail"},
	}
	out := NormalizeKinds(in)
	for i, section := range out {
		if section.Kind != in[i].Kind {
			t.Fatalf("section %q: kind rewritten to %q, want %q", section.ID, section.Kind, in[i].Kind)
		}
	}
}

// A pre-kind document row (empty kind) is still stamped from the legacy table, so old Mongo documents
// keep rendering.
func TestNormalizeKindsStampsLegacyRows(t *testing.T) {
	out := NormalizeKinds([]contracts.SduiSection{{ID: "adBanner"}})
	if out[0].Kind != "heroCarousel" {
		t.Fatalf("legacy row kind = %q, want heroCarousel", out[0].Kind)
	}
}
