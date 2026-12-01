package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
)

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		fmt.Println("CONNECT-ERR:", err)
		os.Exit(1)
	}
	defer conn.Close(ctx)

	q := func(label, sql string) {
		rows, err := conn.Query(ctx, sql)
		if err != nil {
			fmt.Println(label, "ERR", err)
			return
		}
		defer rows.Close()
		fmt.Println("==", label)
		for rows.Next() {
			var a, b string
			if err := rows.Scan(&a, &b); err == nil {
				fmt.Printf("  %-40s %s\n", a, b)
			}
		}
	}

	q("product images", `select coalesce(image_url,'<null>'), count(*)::text from catalog.products where image_url is not null group by 1 order by 2 desc limit 5`)
	q("store covers", `select coalesce(cover_image_url,'<null>'), count(*)::text from directory.stores where cover_image_url is not null group by 1 order by 2 desc limit 5`)
	q("media asset urls", `select left(public_url, 80), count(*)::text from media.assets where public_url is not null group by 1 order by 2 desc limit 6`)
}
