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
