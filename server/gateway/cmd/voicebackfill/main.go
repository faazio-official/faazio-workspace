// Command voicebackfill fills catalog.products.phonetic_aliases (and, with -table
// menus, directory.menus.phonetic_aliases) for rows written before migration
// 0161. New/edited rows are enriched inline by the seller handlers; this is a
// one-off catch-up so existing dishes are voice-searchable immediately.
//
//	go run ./cmd/voicebackfill -env .env -table all -dry
//	go run ./cmd/voicebackfill -env .env -table all
//
// It only writes the derived alias column — no name/display field is touched.
//
// -vocab-out dumps the live catalog vocabulary (distinct lowercase words from
// product and menu names) instead of writing aliases; cmd/voicegen consumes that
// file with -vocab so the offline dictionary covers Mart/Food/Pharma too:
//
//	go run ./cmd/voicebackfill -env .env -vocab-out ../internal/voice/catalog_vocab.txt
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/voice"
	"github.com/jackc/pgx/v5"
)

func main() {
	envPath := flag.String("env", "", "path to the .env file holding DATABASE_URL")
	table := flag.String("table", "all", "products | menus | all")
	dry := flag.Bool("dry", false, "print planned updates without writing")
	vocabOut := flag.String("vocab-out", "", "dump catalog vocabulary to this path instead of backfilling")
	flag.Parse()

	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" && *envPath != "" {
		if v, err := readEnvValue(*envPath, "DATABASE_URL"); err == nil {
			dbURL = v
		}
	}
	if dbURL == "" {
		fmt.Fprintln(os.Stderr, "voicebackfill: DATABASE_URL unset (pass -env server/gateway/.env)")
		os.Exit(1)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	conn, err := pgx.Connect(ctx, dbURL)
	if err != nil {
		fmt.Fprintln(os.Stderr, "voicebackfill: connect:", err)
		os.Exit(1)
	}
	defer conn.Close(ctx)

	if *vocabOut != "" {
		n, err := dumpVocabulary(ctx, conn, *vocabOut)
		if err != nil {
			fmt.Fprintln(os.Stderr, "voicebackfill: vocab:", err)
			os.Exit(1)
		}
		fmt.Printf("vocab: %d words -> %s\n", n, *vocabOut)
		return
	}

	if *table == "products" || *table == "all" {
		n, err := backfillProducts(ctx, conn, *dry)
		if err != nil {
			fmt.Fprintln(os.Stderr, "voicebackfill: products:", err)
			os.Exit(1)
		}
		fmt.Printf("products: %d rows enriched\n", n)
	}
	if *table == "menus" || *table == "all" {
		n, err := backfillMenus(ctx, conn, *dry)
		if err != nil {
			fmt.Fprintln(os.Stderr, "voicebackfill: menus:", err)
			os.Exit(1)
		}
		fmt.Printf("menus: %d rows enriched\n", n)
	}
}

func backfillProducts(ctx context.Context, conn *pgx.Conn, dry bool) (int, error) {
	rows, err := conn.Query(ctx, `
		select id, name from catalog.products
		 where deleted_at is null
		 order by id`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	type row struct{ id, name string }
	var batch []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.name); err != nil {
			return 0, err
		}
		batch = append(batch, r)
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	n := 0
	for _, r := range batch {
		aliases := voice.Enrich(r.name)
		if aliases == "" {
			continue
		}
		if dry {
			fmt.Printf("products %s <- %.80s\n", r.id, aliases)
			n++
			continue
		}
		if _, err := conn.Exec(ctx,
			`update catalog.products set phonetic_aliases = $2 where id = $1`,
			r.id, aliases); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

func backfillMenus(ctx context.Context, conn *pgx.Conn, dry bool) (int, error) {
	rows, err := conn.Query(ctx, `
		select venue_id, dish_id, name from directory.menus
		 order by venue_id, dish_id`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	type row struct{ venueID, dishID, name string }
	var batch []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.venueID, &r.dishID, &r.name); err != nil {
			return 0, err
		}
		batch = append(batch, r)
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	n := 0
	for _, r := range batch {
		aliases := voice.Enrich(r.name)
		if aliases == "" {
			continue
		}
		if dry {
			fmt.Printf("menus %s/%s <- %.80s\n", r.venueID, r.dishID, aliases)
			n++
			continue
		}
		if _, err := conn.Exec(ctx,
			`update directory.menus set phonetic_aliases = $3 where venue_id = $1 and dish_id = $2`,
			r.venueID, r.dishID, aliases); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

var vocabWordRe = regexp.MustCompile(`[A-Za-z]{3,}`)

// dumpVocabulary writes the distinct lowercase words found in product and menu
// names, one per line, sorted. These are the canonical spellings cmd/voicegen
// looks up in the Aksharantar corpus; -vocab is the only artifact it needs, so
// the raw corpus and the database never reach the generator's inputs.
func dumpVocabulary(ctx context.Context, conn *pgx.Conn, path string) (int, error) {
	rows, err := conn.Query(ctx, `
		select name from catalog.products where deleted_at is null
		union all
		select name from directory.menus`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	words := map[string]struct{}{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return 0, err
		}
		for _, w := range vocabWordRe.FindAllString(name, -1) {
			words[strings.ToLower(w)] = struct{}{}
		}
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	list := make([]string, 0, len(words))
	for w := range words {
		list = append(list, w)
	}
	sort.Strings(list)
	if err := os.WriteFile(path, []byte(strings.Join(list, "\n")+"\n"), 0o644); err != nil {
		return 0, err
	}
	return len(list), nil
}

// readEnvValue reads a single KEY=VALUE line from a dotenv file (migrate's
// helper kept local so this command has no extra dependency).
func readEnvValue(path, key string) (string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok || strings.TrimSpace(k) != key {
			continue
		}
		return strings.Trim(strings.TrimSpace(v), `"'`), nil
	}
	return "", fmt.Errorf("%s not found in %s", key, path)
}
