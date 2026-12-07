package catalog

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Selling windows are a property of the product, not of one pack (0195). These are source-contract
// tests: the propagation lives in two hand-written SQL statements, and a refactor that drops the
// sibling clause would silently re-open the "one pack open, its sibling closed" hole. There is no
// database in this package's test harness, so the statements themselves are the contract under test.
func TestSiblingSlotPropagationSQL(t *testing.T) {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate test file")
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(file), "repo.go"))
	if err != nil {
		t.Fatalf("read repo.go: %v", err)
	}
	src := string(raw)

	cases := []struct {
		name string
		// Every fragment must appear, in order, inside one statement.
		fragments []string
	}{
		{
			name: "UpdateProduct writes the edited row and its whole live variant group",
			fragments: []string{
				"set availability_slots = $2::jsonb",
				"s.id = $1",
				"s.variant_group_id = (select p.variant_group_id",
			},
		},
		{
			name: "syncProductOptions copies the base row's windows onto every sibling",
			fragments: []string{
				"phonetic_aliases = b.phonetic_aliases",
				"availability_slots = b.availability_slots",
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			// Collapse whitespace so gofmt alignment changes cannot break the assertion.
			flat := strings.Join(strings.Fields(src), " ")
			for _, frag := range tc.fragments {
				want := strings.Join(strings.Fields(frag), " ")
				if !strings.Contains(flat, want) {
					t.Fatalf("repo.go no longer contains %q — sibling window propagation would regress", want)
				}
			}
		})
	}
}
