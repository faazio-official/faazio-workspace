package catalog

import (
	"context"
	"go/ast"
	"go/parser"
	"go/token"
	"strconv"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/testenv"
)

func TestSearchFTSCoffee(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)

	got, err := repo.Search(context.Background(), "coffee", "", "", 0)
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if len(got) == 0 {
		t.Fatal("expected FTS hits for 'coffee'")
	}

	// App scoping must filter to the requested brand.
	mart, err := repo.Search(context.Background(), "coffee", "MART", "", 0)
	if err != nil {
		t.Fatalf("Search(MART): %v", err)
	}
	if len(mart) == 0 {
		t.Fatal("expected MART coffee hits")
	}
	for _, p := range mart {
		if p.App != "MART" {
			t.Fatalf("app-scoped result leaked %s", p.App)
		}
	}
}

func TestByIDAndByIDsOrder(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	hits, err := repo.Search(ctx, "coffee", "", "", 3)
	if err != nil || len(hits) == 0 {
		t.Fatalf("seed lookup failed: %v (%d hits)", err, len(hits))
	}
	id := hits[0].ID

	p, ok, err := repo.ByID(ctx, id)
	if err != nil || !ok {
		t.Fatalf("ByID(%s): ok=%v err=%v", id, ok, err)
	}
	if p.ID != id || p.Name == "" {
		t.Fatalf("ByID mismatch: %+v", p)
	}
	if p.Price <= 0 {
		t.Fatalf("expected rupees price > 0, got %d", p.Price)
	}

	// ByIDs must preserve the requested id order.
	if len(hits) >= 2 {
		first, second := hits[0].ID, hits[1].ID
		batch, err := repo.ByIDs(ctx, []string{second, first, "does-not-exist"})
		if err != nil {
			t.Fatalf("ByIDs: %v", err)
		}
		if len(batch) != 2 || batch[0].ID != second || batch[1].ID != first {
			t.Fatalf("order not preserved: %+v", batch)
		}
	}

	if _, ok, _ := repo.ByID(ctx, "does-not-exist"); ok {
		t.Fatal("unknown id must report ok=false")
	}
}

func TestByStorePageActiveOnly(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	storeID := "st-cat-" + manageID("")
	sellerID := "sel-cat-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code)
		values ($1,'O','KA')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, rating, seller_id, approval_status)
		values ($1,'MART','Vendor List Test', 4.0, $2, 'ACTIVE')`, storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID)
	})

	// Two ACTIVE rows (ratings 4.9, 4.1) + one DRAFT row (rating 5.0) that must never surface.
	// 4.9 is deliberately not float4-exact, which is what exercises the cursor regression below.
	active1, active2, draft := "prod-"+manageID(""), "prod-"+manageID(""), "prod-"+manageID("")
	seed := func(id string, rating float64, status string) {
		if _, err := pool.Exec(ctx, `
			insert into catalog.products (id, app, category, name, price_paisa, store_id, rating, status)
			values ($1,'MART','Test','Unit', 10000, $2, $3, $4)`, id, storeID, rating, status); err != nil {
			t.Fatalf("seed product %s: %v", id, err)
		}
	}
	seed(active1, 4.9, "ACTIVE")
	seed(active2, 4.1, "ACTIVE")
	seed(draft, 5.0, "DRAFT")
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from catalog.products where id = any($1)`, []string{active1, active2, draft})
	})

	// Callers pass limit+1: asking for 2 returns both ACTIVE rows, DRAFT excluded.
	page, err := repo.ByStorePage(ctx, storeID, 2, 0, "", false)
	if err != nil {
		t.Fatalf("ByStorePage: %v", err)
	}
	if len(page) != 2 {
		t.Fatalf("first page n=%d, want 2", len(page))
	}
	if page[0].ID != active1 || page[0].Rating != 4.9 {
		t.Fatalf("expected %s (4.9) first, got %s (%v)", active1, page[0].ID, page[0].Rating)
	}
	if page[0].RatingRaw == page[0].Rating {
		t.Fatal("RatingRaw lost the stored float4 value; cursor regression would go undetected")
	}
	if page[0].StoreID != storeID {
		t.Fatalf("storeId = %q, want %q", page[0].StoreID, storeID)
	}
	for _, p := range page {
		if p.ID == draft {
			t.Fatal("DRAFT product leaked into the ACTIVE list")
		}
	}

	// Keyset cursor resumes after the first row. Use RatingRaw: the cursor must carry the exact
	// stored `real` value, not the 1-dp display rating (a rounded cursor drops boundary rows).
	next, err := repo.ByStorePage(ctx, storeID, 1, page[0].RatingRaw, page[0].ID, true)
	if err != nil {
		t.Fatalf("ByStorePage cursor: %v", err)
	}
	if len(next) == 0 || next[0].ID != active2 {
		t.Fatalf("keyset page = %+v, want %s first", next, active2)
	}
}

// TestSearchActiveOnly pins that FTS search surfaces ACTIVE rows only: a PENDING_REVIEW listing
// (and any other non-ACTIVE status) must never reach a shopper through GET /search, which is what
// backs both the global search screen and the category drill-in. Mirrors the ByStorePage guarantee.
func TestSearchActiveOnly(t *testing.T) {
	pool := testenv.Pool(t)
	repo := New(pool)
	ctx := context.Background()

	storeID := "st-search-" + manageID("")
	sellerID := "sel-search-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code)
		values ($1,'O','KA')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, rating, seller_id, approval_status)
		values ($1,'MART','Search Vendor Test', 4.0, $2, 'ACTIVE')`, storeID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, storeID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID)
	})

	// A unique probe token lives in both rows' search_tokens, so the only difference is status.
	const probe = "zzsearchactiveprobe"
	active, pending := "prod-"+manageID(""), "prod-"+manageID("")
	seed := func(id, status string) {
		if _, err := pool.Exec(ctx, `
			insert into catalog.products (id, app, category, name, search_tokens, price_paisa, store_id, rating, status)
			values ($1,'MART','Test','Search Probe', ARRAY[$2]::text[], 10000, $3, 4.0, $4)`,
			id, probe, storeID, status); err != nil {
			t.Fatalf("seed product %s: %v", id, err)
		}
	}
	seed(active, "ACTIVE")
	seed(pending, "PENDING_REVIEW")
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from catalog.products where id = any($1)`, []string{active, pending})
	})

	got, err := repo.Search(ctx, probe, "MART", "", 0)
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if len(got) != 1 || got[0].ID != active {
		t.Fatalf("Search returned %d rows (%+v), want only ACTIVE %s", len(got), got, active)
	}
}

// TestProductQueriesMatchScanShape pins every SELECT that feeds scanProducts / scanSellerProducts
// to the exact number of Scan destinations, in order. The 38-vs-40 mismatch that made
// GET /products/nearby answer 500 code=catalog_unavailable is the failure this catches: a projection
// and its scanner can only drift when nobody compares them.
func TestProductQueriesMatchScanShape(t *testing.T) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "repo.go", nil, 0)
	if err != nil {
		t.Fatalf("parse repo.go: %v", err)
	}

	consts := map[string]string{}
	destCount := map[string]int{}
	for _, decl := range file.Decls {
		switch d := decl.(type) {
		case *ast.GenDecl:
			if d.Tok != token.CONST {
				continue
			}
			for _, spec := range d.Specs {
				vs, ok := spec.(*ast.ValueSpec)
				if !ok {
					continue
				}
				for i, name := range vs.Names {
					if i >= len(vs.Values) {
						continue
					}
					if sql, ok := resolveSQLExpr(vs.Values[i], nil); ok {
						consts[name.Name] = sql
					}
				}
			}
		case *ast.FuncDecl:
			if d.Body == nil || d.Name == nil {
				continue
			}
			switch d.Name.Name {
			case "scanProducts", "scanSellerProduct":
				ast.Inspect(d.Body, func(n ast.Node) bool {
					call, ok := n.(*ast.CallExpr)
					if !ok {
						return true
					}
					sel, ok := call.Fun.(*ast.SelectorExpr)
					if ok && sel.Sel.Name == "Scan" {
						destCount[d.Name.Name] = len(call.Args)
					}
					return true
				})
			}
		}
	}

	// The customer projection is 48 wide: 45 carried the variant_order / CollapseVariants pick and the
	// selling store's manual pause + publication state, 0213 added the shop's pause expiry and
	// its temporary hours override, and 0224 added the item's timing-only schedule flag so a timed
	// dish is gated by its own window. Both projections are pinned here so widening a projection
	// without widening its Scan fails loudly.
	if got := destCount["scanProducts"]; got != 48 {
		t.Fatalf("scanProducts has %d Scan destinations, want 48", got)
	}
	if destCount["scanSellerProduct"] == 0 {
		t.Fatal("scanSellerProduct has no Scan call")
	}

	// Scanner each function's query feeds, and the destination count that scanner expects.
	type scanner struct {
		dest int
	}
	scanners := map[string]scanner{
		"scanProducts":      {dest: destCount["scanProducts"]},
		"scanSellerProduct": {dest: destCount["scanSellerProduct"]},
	}

	checked := 0
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Body == nil || fn.Name == nil {
			continue
		}
		var want scanner
		found := false
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			ident, ok := call.Fun.(*ast.Ident)
			if !ok {
				return true
			}
			name := ident.Name
			if name == "scanSellerProducts" {
				name = "scanSellerProduct"
			}
			if sc, ok := scanners[name]; ok {
				want, found = sc, true
			}
			return true
		})
		if !found {
			continue
		}

		// Verify every product projection this function executes, positional order included.
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || (sel.Sel.Name != "Query" && sel.Sel.Name != "QueryRow") {
				return true
			}
			if len(call.Args) < 2 {
				return true
			}
			sql, ok := resolveSQLExpr(call.Args[1], consts)
			if !ok || !strings.HasPrefix(strings.ToLower(strings.TrimSpace(sql)), "select p.") {
				return true
			}
			got, ok := productSelectWidth(sql)
			if !ok {
				t.Fatalf("%s: could not measure SELECT width", fn.Name.Name)
			}
			checked++
			if got != want.dest {
				t.Errorf("%s: SELECT has %d columns but its scanner expects %d", fn.Name.Name, got, want.dest)
			}
			return true
		})
	}
	if checked == 0 {
		t.Fatal("no product projection was checked; the query walker is broken")
	}
	if checked < 12 {
		t.Fatalf("only %d product projections checked, want at least 12", checked)
	}
}

// resolveSQLExpr flattens a Go expression into the SQL text it builds: a literal, a const name, or a
// `+` concatenation of the two.
func resolveSQLExpr(expr ast.Expr, consts map[string]string) (string, bool) {
	switch e := expr.(type) {
	case *ast.BasicLit:
		if e.Kind != token.STRING {
			return "", false
		}
		s, err := strconv.Unquote(e.Value)
		if err != nil {
			return "", false
		}
		return s, true
	case *ast.Ident:
		if consts == nil {
			return "", false
		}
		s, ok := consts[e.Name]
		return s, ok
	case *ast.ParenExpr:
		return resolveSQLExpr(e.X, consts)
	case *ast.BinaryExpr:
		if e.Op != token.ADD {
			return "", false
		}
		left, okLeft := resolveSQLExpr(e.X, consts)
		right, okRight := resolveSQLExpr(e.Y, consts)
		return left + right, okLeft && okRight
	}
	return "", false
}

// productSelectWidth counts the top-level comma-separated entries of a SELECT list, stopping at the
// first top-level `from` and ignoring commas inside parentheses, quotes or nested subqueries.
func productSelectWidth(sql string) (int, bool) {
	s := strings.TrimSpace(sql)
	lower := strings.ToLower(s)
	if !strings.HasPrefix(lower, "select ") {
		return 0, false
	}
	body := s[len("select "):]
	depth := 0
	inQuote := false
	list := ""
scan:
	for i := 0; i < len(body); i++ {
		c := body[i]
		if inQuote {
			if c == '\'' {
				inQuote = false
			}
			continue
		}
		switch c {
		case '\'':
			inQuote = true
		case '(':
			depth++
		case ')':
			depth--
		case ' ', '\t', '\n', '\r':
			if depth != 0 {
				continue
			}
			j := i
			for j < len(body) && (body[j] == ' ' || body[j] == '\t' || body[j] == '\n' || body[j] == '\r') {
				j++
			}
			if strings.HasPrefix(strings.ToLower(body[j:]), "from") {
				after := body[j+len("from"):]
				if after == "" || strings.ContainsAny(after[:1], " \t\n\r") {
					list = body[:i]
					break scan
				}
			}
		}
	}
	if list == "" {
		return 0, false
	}
	count := 1
	depth, inQuote = 0, false
	for i := 0; i < len(list); i++ {
		switch list[i] {
		case '\'':
			inQuote = !inQuote
		case '(':
			if !inQuote {
				depth++
			}
		case ')':
			if !inQuote {
				depth--
			}
		case ',':
			if !inQuote && depth == 0 {
				count++
			}
		}
	}
	return count, true
}
