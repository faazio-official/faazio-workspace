package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"strings"

	"github.com/jackc/pgx/v5"
)

func envVal(path, key string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	s := bufio.NewScanner(f)
	for s.Scan() {
		line := strings.TrimSpace(s.Text())
		if strings.HasPrefix(line, key+"=") {
			return strings.Trim(strings.TrimPrefix(line, key+"="), `"'`)
		}
	}
	return ""
}

func main() {
	url := envVal("server/gateway/.env", "DATABASE_URL")
	if url == "" {
		url = os.Getenv("DATABASE_URL")
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		fmt.Println("connect:", err)
		os.Exit(1)
	}
	defer conn.Close(ctx)

	queries := []string{
		`select app, status, count(*) from catalog.products where deleted_at is null group by 1,2 order by 1,2`,
		`select count(*) filter (where variant_group_id is not null) as grouped,
		        count(*) filter (where pack_type is not null) as with_pack,
		        count(*) filter (where net_qty is not null) as with_qty,
		        count(*) as total
		   from catalog.products where deleted_at is null`,
		`select app, count(*) filter (where variant_group_id is not null) as grouped, count(*) as total
		   from catalog.products where deleted_at is null group by 1 order by 1`,
		`select p.id, p.name, p.unit, coalesce(p.pack_type,'-'), coalesce(p.net_qty::text,'-'), coalesce(p.net_unit,'-'),
		        coalesce(p.variant_group_id,'-'), coalesce(p.variant_label,'-'), p.price_paisa
		   from catalog.products p
		  where p.deleted_at is null and p.variant_group_id is not null
		  order by p.variant_group_id, p.variant_order limit 40`,
		`select p.name, p.unit, coalesce(p.pack_type,'-'), coalesce(p.net_qty::text,'-')
		   from catalog.products p where p.deleted_at is null and p.pack_type is null limit 10`,
	}
	for i, q := range queries {
		fmt.Printf("\n--- Q%d\n", i+1)
		rows, err := conn.Query(ctx, q)
		if err != nil {
			fmt.Println("err:", err)
			continue
		}
		for rows.Next() {
			vals, err := rows.Values()
			if err != nil {
				fmt.Println("row err:", err)
				break
			}
			strs := make([]string, len(vals))
			for j, v := range vals {
				strs[j] = fmt.Sprint(v)
			}
			fmt.Println(strings.Join(strs, " | "))
		}
		rows.Close()
	}
}
