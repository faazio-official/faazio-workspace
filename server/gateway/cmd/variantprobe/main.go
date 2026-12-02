// Command variantprobe prints read-only catalog shape for the variant backfill.
// Scratch tool, removed once the backfill is written.
package main

import (
	"bufio"
	"context"
	"flag"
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
	file := flag.String("file", "", "sql file to run inside a transaction (rolled back unless -apply)")
	apply := flag.Bool("apply", false, "commit the -file transaction instead of rolling back")
	flag.Parse()
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, envURL())
	if err != nil {
		fmt.Println("CONNECT-ERR:", err)
		os.Exit(1)
	}
	defer conn.Close(ctx)

	if *file != "" {
		sqlBytes, rerr := os.ReadFile(*file)
		if rerr != nil {
			fmt.Println("READ-ERR:", rerr)
			os.Exit(1)
		}
		body := strings.Join(strings.Split(string(sqlBytes), "\n"), "\n")
		tx, terr := conn.Begin(ctx)
		if terr != nil {
			fmt.Println("TX-ERR:", terr)
			os.Exit(1)
		}
		if _, eerr := tx.Conn().PgConn().Exec(ctx, body).ReadAll(); eerr != nil {
			fmt.Println("EXEC-ERR:", eerr)
			_ = tx.Rollback(ctx)
			os.Exit(1)
		}
		for _, x := range []q{
			{"siblings added", `select count(*)::text from catalog.products where id like '%-v2'`},
			{"groups after", `select app::text || ' ' || count(*)::text from catalog.products where variant_group_id is not null and deleted_at is null group by app order by 1`},
			{"label lengths", `select coalesce(max(octet_length(variant_label)),0)::text from catalog.products where variant_group_id is not null`},
			{"sample", `select id || ' | ' || base_label || ' -> ' || sib_label || ' | ' || coalesce(sib_short,'') || ' | ' || (price_paisa/100)::text || ' -> ' || (sib_price/100)::text || ' | ' || coalesce(mrp_paisa/100::text,'-') || ' -> ' || coalesce((sib_mrp/100)::text,'-') from _vcand order by random() limit 12`},
		} {
			fmt.Println("##", x.label)
			rows, qerr := tx.Query(ctx, x.sql)
			if qerr != nil {
				fmt.Println("  ERR:", qerr)
				continue
			}
			for rows.Next() {
				var v string
				if serr := rows.Scan(&v); serr != nil {
					fmt.Println("  SCAN-ERR:", serr)
					break
				}
				fmt.Println("  ", v)
			}
			rows.Close()
		}
		if *apply {
			fmt.Println("APPLIED:", tx.Commit(ctx))
		} else {
			fmt.Println("ROLLED BACK:", tx.Rollback(ctx))
		}
		return
	}

	queries := []q{
		{"group id prefixes", `select label || ' ' || n::text from (select left(variant_group_id, 12) as label, count(*) as n from catalog.products where variant_group_id is not null and deleted_at is null group by 1) t order by n desc limit 20`},
		{"sibling id shapes", `select label || ' ' || n::text from (select case when id like '%-v2' then 'ends -v2' else 'other' end as label, count(*) as n from catalog.products where variant_group_id is not null and deleted_at is null group by 1) t order by n desc`},
		{"FOOD placeholder shape", `select (name ~ '/[0-9]+$')::text || ' /2suffix ' || count(*)::text from catalog.products where app='FOOD' and deleted_at is null group by 1`},
		{"FOOD groups with real dish names", `select count(distinct variant_group_id)::text || ' groups, placeholder rows: ' || count(*) filter (where name ~ '/[0-9]+$')::text || ' of ' || count(*)::text from catalog.products where app='FOOD' and variant_group_id is not null and deleted_at is null`},
		{"group samples", `select g || ' | ' || lbl || ' | ' || (pr/100)::text || ' | ' || st || ' | ' || un || ' | ' || pg || '/' || count(*) over (partition by g)::text from (
		    select variant_group_id as g, variant_order as ord, variant_label as lbl, price_paisa as pr,
		           coalesce(mrp_paisa,0) as st, unit as un, name as pg
		      from catalog.products where variant_group_id is not null and deleted_at is null and status='ACTIVE') t
		    order by g, ord limit 40`},
		{"milk sample", `select variant_group_id || ' | ' || variant_order::text || ' | ' || name || ' | ' || unit || ' | ' || price_paisa::text || ' | ' || coalesce(variant_label,'') from catalog.products where category='Milk Dairy' and variant_group_id is not null order by variant_group_id, variant_order limit 16`},
		{"food sample", `select variant_group_id || ' | ' || variant_order::text || ' | ' || name || ' | ' || unit || ' | ' || price_paisa::text || ' | ' || coalesce(variant_label,'') from catalog.products where app='FOOD' and variant_group_id is not null order by variant_group_id, variant_order limit 10`},
		{"pharma sample", `select variant_group_id || ' | ' || variant_order::text || ' | ' || name || ' | ' || unit || ' | ' || price_paisa::text || ' | ' || coalesce(variant_label,'') from catalog.products where app='PHARMA' and variant_group_id is not null order by variant_group_id, variant_order limit 10`},
		{"sibling rows live", `select app::text || ' ' || count(*)::text from catalog.products where id like '%-v2' group by app order by 1`},
		{"groups live", `select app::text || ' ' || count(*)::text from catalog.products where variant_group_id is not null and deleted_at is null group by app order by 1`},
		{"stock for siblings", `select count(*)::text from inventory.stock where product_id like '%-v2'`},
		{"live products by app", `select app::text || ' ' || count(*)::text from catalog.products where deleted_at is null group by app order by 1`},
		{"with variant_group_id", `select app::text || ' ' || count(*)::text from catalog.products where deleted_at is null and variant_group_id is not null group by app order by 1`},
		{"products with store", `select app::text || ' ' || count(*)::text from catalog.products where deleted_at is null and store_id is not null group by app order by 1`},
		{"MART grocery units", `select label || ' | ' || n::text from (select category || ' | ' || lower(btrim(coalesce(unit,''))) as label, count(*) as n
		    from catalog.products where deleted_at is null and status='ACTIVE' and store_id is not null
		     and category in ('Milk Dairy','Fruits','Vegetable','Meat','Grain & pulses','Flour','Oil & Ghee','Dry Fruits','Beverages','Snacks','Biscuit & Cookies','Bakery Item','Home care (cleaning)','Personal care','Chocolate & candy','Cosmetics','Baby Care','Pet Care')
		   group by 1) t order by label`},
		{"PHARMA medicine units", `select label || ' | ' || n::text from (select category || ' | ' || lower(btrim(coalesce(unit,''))) as label, count(*) as n
		    from catalog.products where deleted_at is null and status='ACTIVE' and store_id is not null and app='PHARMA'
		   group by 1) t order by label`},
		{"FINAL candidates (store-scoped, measurable, excl 1 piece)", `with p as (
		    select app, id, unit, lower(btrim(coalesce(unit,''))) as u, store_id
		      from catalog.products
		     where deleted_at is null and status='ACTIVE' and variant_group_id is null and store_id is not null)
		   select app::text || ' | ' || kind || ' | ' || count(*)::text from (select app, case
		     when u ~ '^[0-9.]+ ?(kg|g)$' then 'mass'
		     when u ~ '^[0-9.]+ ?(ml|l)$' then 'volume'
		     when u ~ '^[0-9.]+ ?(tablet|tablets|capsule|capsules|gummy|gummies|sachet|sachets|strip|strips|lozenge|lozenges|dozen)$' then 'count'
		     when u ~ '^[0-9.]+ ?(piece|pieces|pcs|pc)$' and u not in ('1 piece','1 pc','1pieces') then 'count'
		     when u ~ '^[0-9.]+ ?servings?$' then 'serving' else 'skip' end as kind from p) t
		   where kind <> 'skip' group by app, kind order by app, kind`},
		{"PARSED candidates by app+kind", `with p as (
		    select app, id, name, unit, store_id,
		           lower(btrim(coalesce(unit,''))) as u
		      from catalog.products
		     where deleted_at is null and status='ACTIVE' and variant_group_id is null)
		   select app::text || ' | ' || kind || ' | ' || count(*)::text
		     from (select app, case
		             when u ~ '^[0-9.]+ ?(kg|g)$' then 'mass'
		             when u ~ '^[0-9.]+ ?(ml|l)$' then 'volume'
		             when u ~ '^[0-9.]+ ?(piece|pieces|pcs|pc|tablet|tablets|capsule|capsules|gummy|gummies|sachet|sachets|strip|strips|lozenge|lozenges|dozen)$' then 'count'
		             when u ~ '^[0-9.]+ ?servings?$' then 'serving'
		             else 'other' end as kind
		           from p) t
		    group by app, kind order by app, kind`},
		{"PARSED other units", `select label || ' | ' || n::text from (select lower(btrim(coalesce(unit,''))) as label, count(*) as n
		    from catalog.products where deleted_at is null and status='ACTIVE' and variant_group_id is null
		   group by 1) t order by n desc, label limit 30`},
		{"ALL categories by app", `select app::text || ' | ' || category || ' | ' || n::text || ' | units=' || u from (select app, category, count(*) as n, count(distinct lower(btrim(coalesce(unit,'')))) as u from catalog.products where deleted_at is null group by app, category) t order by app, n desc, category`},
		{"MART top categories", `select label || ' ' || n::text from (select category as label, count(*) as n from catalog.products where deleted_at is null and app='MART' group by 1) t order by n desc, label limit 25`},
		{"MART units", `select label || ' ' || n::text from (select unit as label, count(*) as n from catalog.products where deleted_at is null and app='MART' group by 1) t order by n desc, label limit 30`},
		{"PHARMA units", `select label || ' ' || n::text from (select coalesce(unit,'-') as label, count(*) as n from catalog.products where deleted_at is null and app='PHARMA' group by 1) t order by n desc, label limit 20`},
		{"FOOD units", `select label || ' ' || n::text from (select coalesce(unit,'-') as label, count(*) as n from catalog.products where deleted_at is null and app='FOOD' group by 1) t order by n desc, label limit 25`},
		{"MART sample rows", `select id || ' | ' || category || ' | ' || name || ' | ' || coalesce(unit,'-') || ' | ' || coalesce(store_id,'-') from catalog.products where deleted_at is null and app='MART' order by random() limit 25`},
		{"PHARMA sample rows", `select id || ' | ' || category || ' | ' || name || ' | ' || coalesce(unit,'-') from catalog.products where deleted_at is null and app='PHARMA' order by random() limit 12`},
		{"FOOD sample rows", `select id || ' | ' || category || ' | ' || name || ' | ' || coalesce(unit,'-') from catalog.products where deleted_at is null and app='FOOD' order by random() limit 12`},
		{"multi-unit name groups by app", `select app::text || ' groups=' || count(*)::text || ' products=' || sum(n)::text from (
		    select app, store_id, lower(btrim(name)) as nm, count(distinct lower(btrim(unit))) as u, count(*) as n
		      from catalog.products where deleted_at is null and store_id is not null
		     group by app, store_id, 1, 3 having count(distinct lower(btrim(unit))) > 1) t group by app order by 1`},
		{"sample multi-unit groups", `select app::text || ' | ' || nm || ' | ' || u::text || ' units | ' || n::text from (
		    select app, store_id, lower(btrim(name)) as nm, count(distinct lower(btrim(unit))) as u, count(*) as n
		      from catalog.products where deleted_at is null and store_id is not null
		     group by app, store_id, 1, 3 having count(distinct lower(btrim(unit))) > 1) t order by random() limit 15`},
		{"stores live by app", `select app::text || ' ' || count(*)::text from directory.stores where is_live group by app order by 1`},
		{"stock columns", `select column_name || ' ' || data_type from information_schema.columns where table_schema='inventory' and table_name='stock' order by ordinal_position`},
		{"stock rows", `select count(*)::text from inventory.stock`},
	}
	for _, x := range queries {
		fmt.Println("##", x.label)
		rows, err := conn.Query(ctx, x.sql)
		if err != nil {
			fmt.Println("  ERR:", err)
			continue
		}
		for rows.Next() {
			var s string
			if err := rows.Scan(&s); err != nil {
				fmt.Println("  SCAN-ERR:", err)
				break
			}
			fmt.Println("  ", s)
		}
		rows.Close()
	}
}
