package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func envURL() string {
	if v := os.Getenv("DATABASE_URL"); v != "" {
		return v
	}
	for _, p := range []string{"../.env", ".env"} {
		f, err := os.Open(p)
		if err != nil {
			continue
		}
		defer f.Close()
		s := bufio.NewScanner(f)
		for s.Scan() {
			line := strings.TrimSpace(s.Text())
			if strings.HasPrefix(line, "DATABASE_URL=") {
				return strings.Trim(strings.TrimPrefix(line, "DATABASE_URL="), `"'`)
			}
		}
	}
	return ""
}

type q struct{ label, sql string }

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, envURL())
	if err != nil {
		fmt.Println("CONNECT-ERR:", err)
		os.Exit(1)
	}
	defer conn.Close(ctx)

	queries := []q{
		{"v2 roots (22)", `select count(*)::text from taxonomy.categories where app='PHARMA' and id like 'cat\_ph2\_%'`},
		{"v2 roots on rail", `select count(*)::text from taxonomy.categories where app='PHARMA' and id like 'cat\_ph2\_%' and show_on_home_rail`},
		{"v2 leaves (143)", `select count(*)::text from taxonomy.categories where app='PHARMA' and id like 'sub\_ph2\_%'`},
		{"gst rows for v2", `select count(*)::text from tax.category_gst_rates g join taxonomy.categories c on c.id=g.category_id where c.app='PHARMA' and (c.id like 'cat\_ph2\_%' or c.id like 'sub\_ph2\_%') and g.is_active`},
		{"PHARMA headers", `select count(*)::text from taxonomy.category_headers where header='PHARMA'`},
		{"legacy PHARMA active", `select count(*)::text from taxonomy.categories where app='PHARMA' and id not like 'cat\_ph2\_%' and id not like 'sub\_ph2\_%' and is_active`},
		{"live PHARMA listings", `select count(*)::text from catalog.products where app='PHARMA' and deleted_at is null`},
		{"  linked to v2", `select count(*)::text from catalog.products p join taxonomy.categories c on c.id=p.taxonomy_category_id where p.app='PHARMA' and p.deleted_at is null and (c.id like 'cat\_ph2\_%' or c.id like 'sub\_ph2\_%')`},
		{"  linked legacy/other", `select count(*)::text from catalog.products p left join taxonomy.categories c on c.id=p.taxonomy_category_id where p.app='PHARMA' and p.deleted_at is null and p.taxonomy_category_id is not null and (c.id is null or (c.id not like 'cat\_ph2\_%' and c.id not like 'sub\_ph2\_%'))`},
		{"  unlinked", `select count(*)::text from catalog.products where app='PHARMA' and deleted_at is null and taxonomy_category_id is null`},
		{"PHARMA stores", `select count(*)::text from directory.stores where app='PHARMA'`},
		{"  stores on v2", `select count(*)::text from directory.stores s join taxonomy.categories c on c.id=s.seller_category_id where s.app='PHARMA' and (c.id like 'sub\_ph2\_%' or c.id like 'cat\_ph2\_%')`},
		{"  stores legacy/null", `select count(*)::text from directory.stores s left join taxonomy.categories c on c.id=s.seller_category_id where s.app='PHARMA' and (s.seller_category_id is null or c.id is null or (c.id not like 'sub\_ph2\_%' and c.id not like 'cat\_ph2\_%'))`},
	}

	for _, p := range queries {
		var out string
		if err := conn.QueryRow(ctx, p.sql).Scan(&out); err != nil {
			out = "ERR " + err.Error()
		}
		fmt.Printf("%-26s -> %s\n", p.label, out)
	}

	rows, err := conn.Query(ctx, `select p.id, p.name, coalesce(p.category,'-')
	  from catalog.products p
	  left join taxonomy.categories c on c.id = p.taxonomy_category_id
	 where p.app='PHARMA' and p.deleted_at is null
	   and (p.taxonomy_category_id is null
	        or c.id is null
	        or (c.id not like 'cat\_ph2\_%' and c.id not like 'sub\_ph2\_%'))
	 order by p.name limit 200`)
	if err == nil {
		fmt.Println("== listings not on the v2 tree")
		n := 0
		for rows.Next() {
			var id, name, cat string
			rows.Scan(&id, &name, &cat)
			fmt.Printf("   %-28s %-40s %s\n", id, name, cat)
			n++
		}
		rows.Close()
		fmt.Println("   (", n, "rows )")
	}
}
