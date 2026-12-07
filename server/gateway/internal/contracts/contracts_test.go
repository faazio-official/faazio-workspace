package contracts

import "testing"

// variantRow builds one catalog row of a variant group for the fold tests.
func variantRow(id, group string, order int, price int64) Product {
	return Product{ID: id, Name: id, VariantGroupID: group, VariantOrder: order, Price: price}
}

// TestCollapseVariantsPicksPrimaryPackDeterministically pins the fold: one card per group, held at
// the group's first position, carrying the group's primary pack (variantOrder, then price, then id)
// and HasVariants so the card offers its options instead of a bare Add.
func TestCollapseVariantsPicksPrimaryPackDeterministically(t *testing.T) {
	in := []Product{
		{ID: "milk", Name: "Milk", Price: 60},
		variantRow("g-500", "g", 1, 480), // pinned/served ahead of its smaller pack
		{ID: "bread", Name: "Bread", Price: 40},
		variantRow("g-250", "g", 0, 245),
	}
	out := CollapseVariants(in)
	if len(out) != 3 {
		t.Fatalf("out = %d rows, want 3 (one card per group)", len(out))
	}
	if out[0].ID != "milk" || out[1].ID != "g-250" || out[2].ID != "bread" {
		t.Fatalf("order = %s,%s,%s; want milk,g-250,bread", out[0].ID, out[1].ID, out[2].ID)
	}
	if !out[1].HasVariants {
		t.Fatalf("surviving pack HasVariants = false, want true (2 siblings)")
	}
	if out[0].HasVariants || out[2].HasVariants {
		t.Fatalf("a group-less row was marked HasVariants")
	}
}

// TestCollapseVariantsBreaksTiesByPriceThenID covers groups whose rows share a pack order: the
// cheaper pack leads, and equal prices fall back to the id so the pick is total and stable.
func TestCollapseVariantsBreaksTiesByPriceThenID(t *testing.T) {
	byPrice := CollapseVariants([]Product{variantRow("g-b", "g", 0, 300), variantRow("g-a", "g", 0, 200)})
	if len(byPrice) != 1 || byPrice[0].ID != "g-a" || !byPrice[0].HasVariants {
		t.Fatalf("price tie-break = %+v, want g-a with HasVariants", byPrice)
	}
	byID := CollapseVariants([]Product{variantRow("g-y", "g", 0, 200), variantRow("g-x", "g", 0, 200)})
	if len(byID) != 1 || byID[0].ID != "g-x" {
		t.Fatalf("id tie-break = %+v, want g-x", byID)
	}
}

// TestCollapseVariantsKeepsSingleRowGroupsHonest: a group with one row at hand never invents an
// option caret, and keeps the HasVariants the read itself computed.
func TestCollapseVariantsKeepsSingleRowGroupsHonest(t *testing.T) {
	quiet := CollapseVariants([]Product{variantRow("g-1", "g", 0, 100)})
	if len(quiet) != 1 || quiet[0].HasVariants {
		t.Fatalf("lone row = %+v, want HasVariants false", quiet)
	}
	lone := variantRow("g-1", "g", 0, 100)
	lone.HasVariants = true // the read found an ACTIVE sibling outside this page
	if kept := CollapseVariants([]Product{lone}); len(kept) != 1 || !kept[0].HasVariants {
		t.Fatalf("kept = %+v, want the read's HasVariants preserved", kept)
	}
	if got := CollapseVariants(nil); got != nil {
		t.Fatalf("CollapseVariants(nil) = %+v, want nil", got)
	}
}
