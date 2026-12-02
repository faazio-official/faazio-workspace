package categories

import (
	"context"
	"fmt"
	"strings"
)

// RailLayout is the superadmin-owned shape of a sub-app category rail (0167): how many rows the grid
// stacks, the tile size the app draws, how many curated tiles are shown, and whether labels are
// drawn under the art. It is a per-app setting, not per-district.
type RailLayout struct {
	App        string `json:"app"`
	Rows       int    `json:"rows"`
	TileSize   string `json:"tileSize"`
	MaxItems   int    `json:"maxItems"`
	ShowLabels bool   `json:"showLabels"`
}

// DefaultRailLayout is what the app draws when an app has no row yet (a Mart-shaped 3-row grid).
func DefaultRailLayout(app string) RailLayout {
	return RailLayout{App: app, Rows: 3, TileSize: "md", MaxItems: 24, ShowLabels: true}
}

// SquareRailImage is the frame every rail tile is cropped to: a 1:1 WebP at this edge length. It is
// shared with the portal cropper so authored art always matches what the app draws.
const SquareRailImage = 512

// GetRailLayout reads the app's rail shape, falling back to DefaultRailLayout when no row exists.
func (r *Repo) GetRailLayout(ctx context.Context, app string) (RailLayout, error) {
	app = strings.ToUpper(strings.TrimSpace(app))
	layout := DefaultRailLayout(app)
	if r.pool == nil {
		return layout, fmt.Errorf("categories: database not configured")
	}
	_ = r.pool.QueryRow(ctx, `
		select rows, tile_size, max_items, show_labels
		  from taxonomy.rail_layouts
		 where app = $1::app_brand`, app).
		Scan(&layout.Rows, &layout.TileSize, &layout.MaxItems, &layout.ShowLabels)
	return layout, nil
}

// SetRailLayout upserts the app's rail shape and returns the stored value.
func (r *Repo) SetRailLayout(ctx context.Context, app string, in RailLayout, actor string) (RailLayout, error) {
	app = strings.ToUpper(strings.TrimSpace(app))
	if r.pool == nil {
		return RailLayout{}, fmt.Errorf("categories: database not configured")
	}
	_, err := r.pool.Exec(ctx, `
		insert into taxonomy.rail_layouts (app, rows, tile_size, max_items, show_labels, updated_by)
		values ($1::app_brand, $2, $3, $4, $5, $6)
		on conflict (app) do update
		  set rows = excluded.rows,
		      tile_size = excluded.tile_size,
		      max_items = excluded.max_items,
		      show_labels = excluded.show_labels,
		      updated_by = excluded.updated_by,
		      updated_at = now()`,
		app, in.Rows, in.TileSize, in.MaxItems, in.ShowLabels, actor)
	if err != nil {
		return RailLayout{}, err
	}
	return r.GetRailLayout(ctx, app)
}
