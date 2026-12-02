package main

import (
	"bufio"
	"context"
	"fmt"
	"github.com/faazio/server/gateway/internal/platform/cache"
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
	url := envVal("./.env", "DATABASE_URL")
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

	if os.Args[1] == "purge" {
		purge(ctx)
		return
	}
	for _, q := range os.Args[1:] {
		fmt.Println("--- SQL:", q)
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

func purge(ctx context.Context) {
	url := envVal("./.env", "VALKEY_URL")
	c, err := cache.Connect(ctx, url)
	if err != nil {
		fmt.Println("cache connect:", err)
		os.Exit(1)
	}
	ids := []string{"gr-p3", "gr-p3-200ml", "gr-p3-500ml", "m-f1-kebab", "m-f1-kebab-half",
		"m-f1-kebab-bucket", "ph-f1", "ph-f1-box"}
	keys := []string{"faazio:v1:catalog:store-products:store-g1",
		"faazio:v1:catalog:store-products:store-f1",
		"faazio:v1:catalog:store-products:store-p2"}
	for _, id := range ids {
		keys = append(keys, cache.Product(id), cache.Stock(id))
	}
	c.Del(ctx, keys...)
	fmt.Println("deleted", len(keys), "keys")
}
