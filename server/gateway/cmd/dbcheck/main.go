package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
)

type probe struct{ label, sql string }

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		fmt.Println("CONNECT-ERR:", err)
		os.Exit(1)
	}
	defer conn.Close(ctx)

	probes := []probe{
		{"0148 admins.sdui_layout_versions", `select count(*)::text from information_schema.tables where table_schema='admins' and table_name='sdui_layout_versions'`},
		{"0149 stores_one_per_seller_uniq", `select count(*)::text from pg_indexes where indexname='stores_one_per_seller_uniq'`},
		{"0150 sellers.business_name gone", `select (count(*)=0)::text from information_schema.columns where table_schema='sellers' and table_name='sellers' and column_name='business_name'`},
		{"0151 catalog.product_views", `select count(*)::text from information_schema.tables where table_schema='catalog' and table_name='product_views'`},
		{"0152 CATEGORY/STORE_TOP inactive", `select (count(*)=0)::text from ads.placements where placement in ('CATEGORY_TOP','STORE_TOP') and is_active`},
		{"0153 seeded layout 0002 home", `select count(*)::text from admins.sdui_layout_versions where id='5d0c3f7e-1a41-4c8e-9a77-0148f00d0002'`},
		{"0153 seeded layout 0003 mart", `select count(*)::text from admins.sdui_layout_versions where id='5d0c3f7e-1a41-4c8e-9a77-0148f00d0003'`},
		{"0153 seeded layout 0004 pharma", `select count(*)::text from admins.sdui_layout_versions where id='5d0c3f7e-1a41-4c8e-9a77-0148f00d0004'`},
		{"0154 tax.order_pricing_settings", `select count(*)::text from information_schema.tables where table_schema='tax' and table_name='order_pricing_settings'`},
		{"0157 blood.requests.district_code", `select count(*)::text from information_schema.columns where table_schema='blood' and table_name='requests' and column_name='district_code'`},
		{"0158 sellers.otp_verified nullable", `select (is_nullable='YES')::text from information_schema.columns where table_schema='sellers' and table_name='sellers' and column_name='otp_verified'`},
	}
	for _, p := range probes {
		var out string
		if err := conn.QueryRow(ctx, p.sql).Scan(&out); err != nil {
			out = "ERR " + err.Error()
		}
		fmt.Printf("%-34s -> %s\n", p.label, out)
	}

	fmt.Println("== food TCH pointer widgets")
	var ids string
	err = conn.QueryRow(ctx, `select jsonb_path_query_array(v.payload,'$.widgets[*].widget_id')::text
	 from admins.sdui_layout_pointers p join admins.sdui_layout_versions v on v.id=p.version_id
	 where p.vertical='food' and p.screen='home' and p.district_id='TCH'`).Scan(&ids)
	fmt.Println("  ", ids, err)
}
