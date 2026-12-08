package main

import (
	"context"
	"fmt"
	"time"

	"github.com/faazio/server/gateway/internal/directory"
	"github.com/faazio/server/gateway/internal/platform/db"
)

// repoProbe exercises a repository READ against the live schema. A repo method issues its own SQL, so
// a probe here catches what a schema probe cannot: a query the compiler accepts but Postgres rejects
// at run time (a dropped column in an ORDER BY, a placeholder/argument mismatch). The NewestDishes
// `m.created_at` ordering and the Venues `$3` binding both shipped green through `go build` and
// 503'd / 500'd the live Food feed, which is what this gate exists to prevent.
type repoProbe struct {
	label string
	run   func(context.Context, *directory.Repo) error
}

// repoProbes covers every directory read the SDUI Food/Mart compile path calls, in district-scoped and
// nationwide form: an empty district is a legitimate result, a SQL error never is.
func repoProbes() []repoProbe {
	return []repoProbe{
		{"directory.NewestDishes district", func(ctx context.Context, r *directory.Repo) error {
			_, err := r.NewestDishes(ctx, "TTC", nil, 3)
			return err
		}},
		{"directory.NewestDishes nationwide", func(ctx context.Context, r *directory.Repo) error {
			_, err := r.NewestDishes(ctx, "", nil, 3)
			return err
		}},
		{"directory.NewestDishes taxonomy scope", func(ctx context.Context, r *directory.Repo) error {
			_, err := r.NewestDishes(ctx, "", []string{"groceries"}, 3)
			return err
		}},
		{"directory.CuisinePills district", func(ctx context.Context, r *directory.Repo) error {
			_, err := r.CuisinePills(ctx, "TTC", 3)
			return err
		}},
		{"directory.CuisinePills nationwide", func(ctx context.Context, r *directory.Repo) error {
			_, err := r.CuisinePills(ctx, "", 3)
			return err
		}},
		{"directory.Venues app+district", func(ctx context.Context, r *directory.Repo) error {
			_, err := r.Venues(ctx, "FOOD", "TTC")
			return err
		}},
		{"directory.Venues nationwide", func(ctx context.Context, r *directory.Repo) error {
			_, err := r.Venues(ctx, "FOOD", "")
			return err
		}},
	}
}

// runRepoProbes opens the same pool the gateway uses and reports each failure on its own line, with
// the rows the read returned, so a `0 rows` result and a `column does not exist` result never read the
// same in the output.
func runRepoProbes(ctx context.Context, url string, failed *[]string) {
	pool, err := db.Connect(ctx, url)
	if err != nil || pool == nil {
		fmt.Println("repo probes                          -> SKIP (no DATABASE_URL)")
		if err != nil {
			*failed = append(*failed, fmt.Sprintf("repo pool: %v", err))
		}
		return
	}
	defer pool.Close()
	repo := directory.New(pool)

	for _, p := range repoProbes() {
		qctx, cancel := context.WithTimeout(ctx, 25*time.Second)
		err := p.run(qctx, repo)
		cancel()
		if err != nil {
			fmt.Printf("%-36s -> ERR %v\n", p.label, err)
			*failed = append(*failed, fmt.Sprintf("%s: %v", p.label, err))
			continue
		}
		fmt.Printf("%-36s -> ok\n", p.label)
	}
}
