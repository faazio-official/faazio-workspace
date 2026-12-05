package categories

import (
	"context"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

// The list query joins taxonomy.categories to itself for the parent is_active rule, so every column
// in rowSelect must be table-qualified or Postgres fails with 42702 "column reference id is ambiguous".
func TestRowSelectQualifiesJoinedColumns(t *testing.T) {
	selectList := rowSelect[:strings.Index(rowSelect, headerLabelsSelect)]
	for _, col := range []string{"id", "app", "name", "slug", "parent_id", "is_active", "sort_order"} {
		if strings.Contains(selectList, "select "+col+",") || strings.Contains(selectList, ", "+col+",") {
			t.Errorf("rowSelect selects bare %q; qualify it with taxonomy.categories.", col)
		}
	}
	if !strings.Contains(selectList, "taxonomy.categories.id") {
		t.Fatal("rowSelect must select taxonomy.categories.id")
	}
}

func TestListReadsCategoriesFromDatabase(t *testing.T) {
	pool := testenv.Pool(t)
	items, err := NewRepo(pool).List(context.Background(), ListOptions{App: "MART", ActiveOnly: true})
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	for _, c := range items {
		if c.ID == "" {
			t.Fatalf("category with empty id: %+v", c)
		}
		if c.App != "MART" {
			t.Fatalf("category %s has app %q, want MART", c.ID, c.App)
		}
	}
}
