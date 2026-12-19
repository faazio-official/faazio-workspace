// Command seed-zones tiles the staged Tamil Nadu + Puducherry taluk GeoJSONs into real
// delivery.zones at H3 resolution 8 (one zone per taluk), and retires the 0245 district-code
// placeholder zones that the 0245 seed created (zone_code = district_code, 19 res-7 cells).
//
// Dry run is the default and writes nothing:
//
//	go run ./cmd/seed-zones -env .env
//	go run ./cmd/seed-zones -env .env -apply
//
// The staged GeoJSONs live in scripts/geo-seed/raw/ (real LGD 2023 subdistrict polygons, see
// scripts/geo-seed/raw/SOURCE.txt). Every new zone is inserted PAUSED / is_active = false so
// nothing resolves riders until an operator flips it LIVE in the Zones console. A legacy
// placeholder referenced by live work (rider, order, booking, checkout order cell, neighboring
// zone) is kept with is_legacy_placeholder = true, is_active = false and its cells stripped so
// operations can triage it; an unreferenced placeholder is deleted.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"text/tabwriter"
	"time"
	"unicode"

	"github.com/faazio/server/gateway/internal/geo"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const seedResolution = 8

type featureCollection struct {
	Type     string       `json:"type"`
	Features []geoFeature `json:"features"`
}

type geoFeature struct {
	Properties map[string]any `json:"properties"`
	Geometry   geojsonGeom    `json:"geometry"`
}

type geojsonGeom struct {
	Type        string          `json:"type"`
	Coordinates json.RawMessage `json:"coordinates"`
}

type districtRow struct {
	Code      string
	Name      string
	StateCode string
	StateName string
	Active    bool
}

type zonePlan struct {
	ZoneID   string
	ZoneCode string
	ZoneName string
	District districtRow
	Cells    []string
}

type districtStat struct {
	District districtRow
	Zones    int
	Cells    int
}

type buildResult struct {
	Plans          []zonePlan
	Errors         []string
	Stats          map[string]*districtStat
	TotalCells     int
	OverlapCells   int
	OverlapSamples []string
}

type placeholderRow struct {
	ZoneID       string
	ZoneCode     string
	ZoneName     string
	DistrictCode string
	Cells        int
}

type refCounts struct {
	BoysZone       int
	BoysHub        int
	OrdersZone     int
	Bookings       int
	CheckoutOrders int
	NeighborZones  int
}

func (r refCounts) total() int {
	return r.BoysZone + r.BoysHub + r.OrdersZone + r.Bookings + r.CheckoutOrders + r.NeighborZones
}

func (r *refCounts) add(o refCounts) {
	r.BoysZone += o.BoysZone
	r.BoysHub += o.BoysHub
	r.OrdersZone += o.OrdersZone
	r.Bookings += o.Bookings
	r.CheckoutOrders += o.CheckoutOrders
	r.NeighborZones += o.NeighborZones
}

type querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// districtAliases maps the folded LGD district spelling to the folded admins.district_master
// spelling. Every alias is a real rename between the two vocabularies, never fuzzy matching.
var districtAliases = map[string]string{
	"kanniyakumari": "kanyakumari",
	"thenilgiris":   "nilgiris",
	"thiruvallur":   "tiruvallur",
	"thiruvarur":    "tiruvarur",
	"tuticorin":     "thoothukudi",
	"pondicherry":   "puducherry",
}

// districtSlugs are the immutable 3-letter district segments used in zone_code
// (e.g. TN-TRY-LALGUDI for Lalgudi in Tiruchirappalli). Keyed by folded district name.
var districtSlugs = map[string]string{
	"ariyalur":        "ARL",
	"chengalpattu":    "CGL",
	"chennai":         "CHN",
	"coimbatore":      "CBE",
	"cuddalore":       "CDL",
	"dharmapuri":      "DHP",
	"dindigul":        "DGL",
	"erode":           "ERD",
	"kallakurichi":    "KKL",
	"kanchipuram":     "KPM",
	"kanyakumari":     "KKM",
	"karur":           "KRR",
	"krishnagiri":     "KGI",
	"madurai":         "MDU",
	"mayiladuthurai":  "MYD",
	"nagapattinam":    "NGP",
	"namakkal":        "NMK",
	"nilgiris":        "NLG",
	"perambalur":      "PRB",
	"pudukkottai":     "PDK",
	"ramanathapuram":  "RMD",
	"ranipet":         "RNP",
	"salem":           "SLM",
	"sivaganga":       "SVG",
	"tenkasi":         "TNK",
	"thanjavur":       "TNJ",
	"theni":           "THN",
	"thoothukudi":     "TUT",
	"tiruchirappalli": "TRY",
	"tirunelveli":     "TVL",
	"tirupathur":      "TPT",
	"tiruppur":        "TPR",
	"tiruvallur":      "TLA",
	"tiruvannamalai":  "TVM",
	"tiruvarur":       "TVR",
	"vellore":         "VLR",
	"villupuram":      "VPM",
	"virudhunagar":    "VNR",
	"karaikal":        "KRK",
	"mahe":            "MAH",
	"puducherry":      "PDY",
	"yanam":           "YNM",
}

var foldMap = map[rune]rune{
	'á': 'a', 'à': 'a', 'â': 'a', 'ä': 'a', 'ã': 'a', 'å': 'a',
	'é': 'e', 'è': 'e', 'ê': 'e', 'ë': 'e',
	'í': 'i', 'ì': 'i', 'î': 'i', 'ï': 'i',
	'ó': 'o', 'ò': 'o', 'ô': 'o', 'ö': 'o', 'õ': 'o',
	'ú': 'u', 'ù': 'u', 'û': 'u', 'ü': 'u',
	'ñ': 'n', 'ç': 'c', 'ý': 'y', 'ÿ': 'y',
}

func main() {
	dir := flag.String("dir", "", "directory of taluk GeoJSON files (default: scripts/geo-seed/raw)")
	apply := flag.Bool("apply", false, "write the zones and retire legacy placeholders (default is dry-run)")
	envPath := flag.String("env", ".env", "path to the .env file holding DATABASE_URL when unset")
	flag.Parse()

	resolvedDir, err := resolveDir(*dir)
	if err != nil {
		fatalf("seed-zones: %v", err)
	}

	features, err := loadFeatures(resolvedDir)
	if err != nil {
		fatalf("seed-zones: %v", err)
	}
	if len(features) == 0 {
		fatalf("seed-zones: no features in %s", resolvedDir)
	}

	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		if *envPath == "" {
			fatalf("seed-zones: DATABASE_URL unset and no -env supplied")
		}
		v, err := readEnvValue(*envPath, "DATABASE_URL")
		if err != nil {
			fatalf("seed-zones: %v", err)
		}
		dbURL = v
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		fatalf("seed-zones: connect: %v", err)
	}
	defer pool.Close()

	districts, err := loadDistricts(ctx, pool)
	if err != nil {
		fatalf("seed-zones: districts: %v", err)
	}
	if err := validateDistrictSlugs(districts); err != nil {
		fatalf("seed-zones: %v", err)
	}

	active := 0
	for _, d := range districts {
		if d.Active {
			active++
		}
	}
	fmt.Printf("loaded %d districts (%d active, %d inactive) and %d taluk features from %s\n",
		len(districts), active, len(districts)-active, len(features), resolvedDir)

	result := buildPlans(features, districts)
	printDistrictTable(districts, result)

	fmt.Printf("\n== errors (%d)\n", len(result.Errors))
	for _, e := range result.Errors {
		fmt.Println("  -", e)
	}
	if len(result.Errors) == 0 {
		fmt.Println("  (none)")
	}

	fmt.Println("\n== polygon overlaps")
	fmt.Printf("intra-seed shared cells: %d\n", result.OverlapCells)
	for _, s := range result.OverlapSamples {
		fmt.Println("  -", s)
	}
	dbCollisions, dbSamples, dbCells, err := existingCellCollisions(ctx, pool, result.Plans)
	if err != nil {
		fatalf("seed-zones: existing cells: %v", err)
	}
	fmt.Printf("new cells already owned by a DB zone: %d (existing zone_h3_cells total: %d)\n",
		dbCollisions, dbCells)
	for _, s := range dbSamples {
		fmt.Println("  -", s)
	}

	placeholders, err := loadPlaceholders(ctx, pool)
	if err != nil {
		fatalf("seed-zones: placeholders: %v", err)
	}
	fmt.Printf("\n== legacy placeholders (zone_code = district_code)\n")
	fmt.Printf("found %d placeholder(s), %d cell(s)\n", len(placeholders), placeholderCellCount(placeholders))
	var totals refCounts
	deletable, retained := 0, 0
	for _, ph := range placeholders {
		refs, err := placeholderRefs(ctx, pool, ph)
		if err != nil {
			fatalf("seed-zones: placeholder refs %s: %v", ph.ZoneCode, err)
		}
		totals.add(refs)
		if refs.total() == 0 {
			deletable++
			continue
		}
		retained++
		fmt.Printf("  refs %-8s cells=%d boys.zone=%d boys.hub=%d orders=%d bookings=%d checkout=%d neighbors=%d\n",
			ph.ZoneCode, ph.Cells, refs.BoysZone, refs.BoysHub, refs.OrdersZone,
			refs.Bookings, refs.CheckoutOrders, refs.NeighborZones)
	}
	fmt.Printf("reference counts: boys.zone_id=%d boys.hub_zone=%d orders.zone_id=%d bookings.zone_id=%d checkout.orders.delivery_zone_id=%d neighbor_zone_ids=%d\n",
		totals.BoysZone, totals.BoysHub, totals.OrdersZone, totals.Bookings, totals.CheckoutOrders, totals.NeighborZones)
	fmt.Printf("plan: %d deletable (zero refs), %d retained + cells stripped\n", deletable, retained)

	if !*apply {
		fmt.Println("\ndry run — nothing was written")
		if len(result.Errors) > 0 {
			os.Exit(1)
		}
		return
	}

	if len(result.Errors) > 0 {
		fatalf("seed-zones: refusing to apply while %d feature error(s) exist", len(result.Errors))
	}
	if err := verifyApplySchema(ctx, pool); err != nil {
		fatalf("seed-zones: %v", err)
	}

	createdZones, skippedZones, createdCells := 0, 0, 0
	for _, p := range result.Plans {
		created, skipped, err := seedZone(ctx, pool, p)
		if err != nil {
			fatalf("seed-zones: %s: %v", p.ZoneCode, err)
		}
		if skipped {
			skippedZones++
			continue
		}
		createdZones++
		createdCells += created
	}
	fmt.Printf("\nseeded %d zone(s), %d cell(s); skipped %d zone(s) that already own cells\n",
		createdZones, createdCells, skippedZones)

	deleted, stripped := 0, 0
	for _, ph := range placeholders {
		action, err := retirePlaceholder(ctx, pool, ph)
		if err != nil {
			fatalf("seed-zones: retire %s: %v", ph.ZoneCode, err)
		}
		switch action {
		case "deleted":
			deleted++
		case "retained":
			stripped++
		}
	}
	fmt.Printf("retired placeholders: %d deleted (zero refs), %d retained with cells stripped\n", deleted, stripped)
}

func resolveDir(flagVal string) (string, error) {
	if flagVal != "" {
		return flagVal, nil
	}
	for _, candidate := range []string{"scripts/geo-seed/raw", "../../scripts/geo-seed/raw"} {
		if st, err := os.Stat(candidate); err == nil && st.IsDir() {
			return candidate, nil
		}
	}
	return "", errors.New("scripts/geo-seed/raw not found; pass -dir")
}

func loadFeatures(dir string) ([]geoFeature, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var files []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".geojson") {
			files = append(files, filepath.Join(dir, e.Name()))
		}
	}
	sort.Strings(files)
	if len(files) == 0 {
		return nil, fmt.Errorf("no .geojson files in %s", dir)
	}
	var out []geoFeature
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", file, err)
		}
		var fc featureCollection
		if err := json.Unmarshal(raw, &fc); err != nil {
			return nil, fmt.Errorf("parse %s: %w", file, err)
		}
		out = append(out, fc.Features...)
	}
	return out, nil
}

func loadDistricts(ctx context.Context, pool *pgxpool.Pool) ([]districtRow, error) {
	rows, err := pool.Query(ctx, `
		select dm.district_code, dm.district_name, dm.state_code::text,
		       coalesce(s.name, ''), dm.is_active
		  from admins.district_master dm
		  left join admins.states s on s.state_code = dm.state_code
		 where dm.deleted_at is null
		   and dm.state_code in ('TN', 'PY')
		 order by dm.state_code, dm.district_name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []districtRow
	for rows.Next() {
		var d districtRow
		if err := rows.Scan(&d.Code, &d.Name, &d.StateCode, &d.StateName, &d.Active); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func validateDistrictSlugs(districts []districtRow) error {
	seen := map[string]string{}
	for _, d := range districts {
		slug := districtSlug(d.Name)
		if slug == "" {
			return fmt.Errorf("district %s has no slug", d.Code)
		}
		if prev, ok := seen[slug]; ok {
			return fmt.Errorf("district slug %s collides: %s and %s", slug, prev, d.Code)
		}
		seen[slug] = d.Code
	}
	return nil
}

func districtSlug(districtName string) string {
	key := foldString(districtName)
	if slug, ok := districtSlugs[key]; ok {
		return slug
	}
	if len(key) < 3 {
		return strings.ToUpper(key)
	}
	return strings.ToUpper(key[:3])
}

func buildPlans(features []geoFeature, districts []districtRow) buildResult {
	res := buildResult{Stats: map[string]*districtStat{}}
	for _, d := range districts {
		res.Stats[d.Code] = &districtStat{District: d}
	}
	seenCodes := map[string]string{}
	owners := map[string]string{}
	overlapSeen := map[string]bool{}

	for _, feature := range features {
		props := lowerKeys(feature.Properties)
		stateName := firstString(props, "stname", "state", "st_name", "state_name")
		districtName := firstString(props, "dtname", "district", "district_name", "districtname")
		talukName := firstString(props, "sdtname", "subdistrict", "sub_district", "taluk", "taluk_name")
		if talukName == "" {
			res.Errors = append(res.Errors, fmt.Sprintf("%s / %s: missing taluk name", stateName, districtName))
			continue
		}
		if len([]rune(talukName)) > 80 {
			res.Errors = append(res.Errors, fmt.Sprintf("%s / %s: taluk name longer than 80 chars", stateName, talukName))
			continue
		}
		district, ok := matchDistrict(districts, stateName, districtName)
		if !ok {
			res.Errors = append(res.Errors, fmt.Sprintf("unmatched district %q / %q (taluk %q)", stateName, districtName, talukName))
			continue
		}
		polygons, err := polygonsOf(feature.Geometry)
		if err != nil || len(polygons) == 0 {
			res.Errors = append(res.Errors, fmt.Sprintf("%s: unreadable geometry: %v", talukName, err))
			continue
		}
		cells := cellsForPolygons(polygons, seedResolution)
		if len(cells) == 0 {
			res.Errors = append(res.Errors, fmt.Sprintf("%s / %s: polygon produced no H3 cells", district.Name, talukName))
			continue
		}
		talukSlug := slugify(talukName)
		if talukSlug == "" {
			res.Errors = append(res.Errors, fmt.Sprintf("%s / %s: empty taluk slug", district.Name, talukName))
			continue
		}
		zoneCode := district.StateCode + "-" + districtSlug(district.Name) + "-" + talukSlug
		if prev, dup := seenCodes[zoneCode]; dup {
			res.Errors = append(res.Errors, fmt.Sprintf("duplicate zone_code %s (%q and %q)", zoneCode, prev, talukName))
			continue
		}
		seenCodes[zoneCode] = talukName

		plan := zonePlan{
			ZoneID:   "zn_" + strings.ToLower(strings.ReplaceAll(zoneCode, "-", "_")),
			ZoneCode: zoneCode,
			ZoneName: talukName,
			District: district,
			Cells:    cells,
		}
		res.Plans = append(res.Plans, plan)
		stat := res.Stats[district.Code]
		stat.Zones++
		stat.Cells += len(cells)
		res.TotalCells += len(cells)

		for _, cell := range cells {
			prev, owned := owners[cell]
			if owned && prev != zoneCode {
				if !overlapSeen[cell] {
					overlapSeen[cell] = true
					res.OverlapCells++
					if len(res.OverlapSamples) < 10 {
						res.OverlapSamples = append(res.OverlapSamples,
							fmt.Sprintf("%s shared by %s and %s", cell, prev, zoneCode))
					}
				}
				continue
			}
			if !owned {
				owners[cell] = zoneCode
			}
		}
	}
	sort.Slice(res.Plans, func(i, j int) bool { return res.Plans[i].ZoneCode < res.Plans[j].ZoneCode })
	return res
}

func printDistrictTable(districts []districtRow, result buildResult) {
	sorted := append([]districtRow(nil), districts...)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].StateCode != sorted[j].StateCode {
			return sorted[i].StateCode < sorted[j].StateCode
		}
		return sorted[i].Name < sorted[j].Name
	})
	w := tabwriter.NewWriter(os.Stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(w, "STATE\tCODE\tDISTRICT\tACTIVE\tZONES\tCELLS")
	totalZones := 0
	for _, d := range sorted {
		stat := result.Stats[d.Code]
		active := "yes"
		if !d.Active {
			active = "no"
		}
		zones, cells := 0, 0
		if stat != nil {
			zones, cells = stat.Zones, stat.Cells
		}
		totalZones += zones
		fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%d\t%d\n", d.StateCode, d.Code, d.Name, active, zones, cells)
	}
	fmt.Fprintf(w, "TOTAL\t\t%d districts\t\t%d\t%d\n", len(sorted), totalZones, result.TotalCells)
	_ = w.Flush()
}

func existingCellCollisions(ctx context.Context, pool *pgxpool.Pool, plans []zonePlan) (int, []string, int, error) {
	var all []string
	for _, p := range plans {
		all = append(all, p.Cells...)
	}
	var total int
	if err := pool.QueryRow(ctx, `select count(*) from delivery.zone_h3_cells`).Scan(&total); err != nil {
		return 0, nil, 0, err
	}
	collided := 0
	var samples []string
	const batchSize = 5000
	for i := 0; i < len(all); i += batchSize {
		end := i + batchSize
		if end > len(all) {
			end = len(all)
		}
		rows, err := pool.Query(ctx, `
			select h3_cell, zone_id
			  from delivery.zone_h3_cells
			 where h3_cell = any($1::text[])`, all[i:end])
		if err != nil {
			return 0, nil, 0, err
		}
		for rows.Next() {
			var cell, zoneID string
			if err := rows.Scan(&cell, &zoneID); err != nil {
				rows.Close()
				return 0, nil, 0, err
			}
			collided++
			if len(samples) < 10 {
				samples = append(samples, fmt.Sprintf("%s already owned by %s", cell, zoneID))
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return 0, nil, 0, err
		}
		rows.Close()
	}
	return collided, samples, total, nil
}

func loadPlaceholders(ctx context.Context, pool *pgxpool.Pool) ([]placeholderRow, error) {
	rows, err := pool.Query(ctx, `
		select z.zone_id, z.zone_code, z.zone_name, z.district_code,
		       (select count(*) from delivery.zone_h3_cells c where c.zone_id = z.zone_id)
		  from delivery.zones z
		 where z.zone_code = z.district_code
		 order by z.zone_code`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []placeholderRow
	for rows.Next() {
		var ph placeholderRow
		if err := rows.Scan(&ph.ZoneID, &ph.ZoneCode, &ph.ZoneName, &ph.DistrictCode, &ph.Cells); err != nil {
			return nil, err
		}
		out = append(out, ph)
	}
	return out, rows.Err()
}

func placeholderCellCount(placeholders []placeholderRow) int {
	n := 0
	for _, ph := range placeholders {
		n += ph.Cells
	}
	return n
}

func placeholderRefs(ctx context.Context, q querier, ph placeholderRow) (refCounts, error) {
	var r refCounts
	err := q.QueryRow(ctx, `
		select
		  (select count(*) from delivery.delivery_boys where zone_id = $1),
		  (select count(*) from delivery.delivery_boys where hub_zone = $2),
		  (select count(*) from delivery.delivery_orders where zone_id = $1),
		  (select count(*) from delivery.rider_slot_bookings where zone_id = $1),
		  (select count(*) from checkout.orders
		    where delivery_zone_id in (select h3_cell from delivery.zone_h3_cells where zone_id = $1)),
		  (select count(*) from delivery.zones
		    where zone_id <> $1 and $1 = any(neighbor_zone_ids))`,
		ph.ZoneID, ph.ZoneCode).
		Scan(&r.BoysZone, &r.BoysHub, &r.OrdersZone, &r.Bookings, &r.CheckoutOrders, &r.NeighborZones)
	return r, err
}

func verifyApplySchema(ctx context.Context, pool *pgxpool.Pool) error {
	var n int
	if err := pool.QueryRow(ctx, `
		select count(*) from information_schema.columns
		 where table_schema = 'delivery' and table_name = 'zones'
		   and column_name in ('is_legacy_placeholder', 'pincodes')`).Scan(&n); err != nil {
		return err
	}
	if n != 2 {
		return errors.New("delivery.zones is missing is_legacy_placeholder/pincodes; apply 0256_zone_taluk_columns.sql first")
	}
	return nil
}

func seedZone(ctx context.Context, pool *pgxpool.Pool, p zonePlan) (created int, skipped bool, err error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return 0, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var zoneID, status string
	var ownedCount int
	err = tx.QueryRow(ctx, `
		select z.zone_id, z.status,
		       (select count(*) from delivery.zone_h3_cells c where c.zone_id = z.zone_id)
		  from delivery.zones z
		 where z.zone_code = $1`, p.ZoneCode).Scan(&zoneID, &status, &ownedCount)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		zoneID = p.ZoneID
		if _, err := tx.Exec(ctx, `
			insert into delivery.zones
			  (zone_id, zone_code, zone_name, district_code, state_code, h3_cells, is_active,
			   status, resolution, boundary_version)
			values ($1, $2, $3, $4, $5, '{}'::text[], false, 'PAUSED', $6, 1)`,
			zoneID, p.ZoneCode, p.ZoneName, p.District.Code, p.District.StateCode, seedResolution); err != nil {
			return 0, false, err
		}
	case err != nil:
		return 0, false, err
	case ownedCount > 0:
		return 0, true, nil
	default:
		if status != "LIVE" && status != "SOFT_LAUNCH" {
			if _, err := tx.Exec(ctx, `
				update delivery.zones
				   set status = 'PAUSED', is_active = false, resolution = $2, updated_at = now()
				 where zone_id = $1`, zoneID, seedResolution); err != nil {
				return 0, false, err
			}
		}
	}

	tag, err := tx.Exec(ctx, `
		insert into delivery.zone_h3_cells (h3_cell, zone_id, resolution, assigned_by)
		select cell, $2, $3, 'seed_zones'
		  from unnest($1::text[]) as cell
		on conflict (h3_cell) do nothing`, p.Cells, zoneID, seedResolution)
	if err != nil {
		return 0, false, err
	}
	created = int(tag.RowsAffected())

	var owned []string
	if err := tx.QueryRow(ctx, `
		select coalesce(array_agg(h3_cell order by h3_cell), '{}'::text[])
		  from delivery.zone_h3_cells
		 where zone_id = $1`, zoneID).Scan(&owned); err != nil {
		return 0, false, err
	}
	lat, lng, area := centroidArea(owned, seedResolution)
	if _, err := tx.Exec(ctx, `
		update delivery.zones
		   set h3_cells = $2, resolution = $3, updated_at = now(),
		       centroid_lat = coalesce($4, centroid_lat),
		       centroid_lng = coalesce($5, centroid_lng),
		       area_sq_km = coalesce($6, area_sq_km)
		 where zone_id = $1`, zoneID, owned, seedResolution, lat, lng, area); err != nil {
		return 0, false, err
	}

	var version int
	if err := tx.QueryRow(ctx, `select boundary_version from delivery.zones where zone_id = $1`, zoneID).
		Scan(&version); err != nil {
		return 0, false, err
	}
	if _, err := tx.Exec(ctx, `
		insert into delivery.zone_boundary_history
		  (history_id, zone_id, boundary_version, h3_cells, changed_by, reason)
		values ($1, $2, $3, $4, 'seed_zones', 'Taluk polygon tiling (H3 res 8)')
		on conflict (zone_id, boundary_version) do nothing`,
		fmt.Sprintf("zbh_%s_%d", zoneID, version), zoneID, version, owned); err != nil {
		return 0, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, false, err
	}
	return created, false, nil
}

func retirePlaceholder(ctx context.Context, pool *pgxpool.Pool, ph placeholderRow) (string, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	refs, err := placeholderRefs(ctx, tx, ph)
	if err != nil {
		return "", err
	}
	action := "deleted"
	if refs.total() == 0 {
		if _, err := tx.Exec(ctx, `delete from delivery.zones where zone_id = $1`, ph.ZoneID); err != nil {
			return "", err
		}
	} else {
		action = "retained"
		if _, err := tx.Exec(ctx, `
			update delivery.zones
			   set is_legacy_placeholder = true, is_active = false, status = 'PAUSED',
			       h3_cells = '{}'::text[], updated_at = now()
			 where zone_id = $1`, ph.ZoneID); err != nil {
			return "", err
		}
		if _, err := tx.Exec(ctx, `delete from delivery.zone_h3_cells where zone_id = $1`, ph.ZoneID); err != nil {
			return "", err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return "", err
	}
	return action, nil
}

// --- shared GeoJSON + H3 helpers (mirrors cmd/seed-india-h3-zones) ---

func matchDistrict(districts []districtRow, stateName, districtName string) (districtRow, bool) {
	key := foldString(districtName)
	if alias, ok := districtAliases[key]; ok {
		key = alias
	}
	stateCode := stateCodeFor(stateName)
	var only districtRow
	matches := 0
	for _, d := range districts {
		if foldString(d.Name) != key {
			continue
		}
		if stateCode != "" && d.StateCode != stateCode {
			continue
		}
		only = d
		matches++
	}
	if matches == 1 {
		return only, true
	}
	return districtRow{}, false
}

func stateCodeFor(stateName string) string {
	switch foldString(stateName) {
	case "tamilnadu":
		return "TN"
	case "puducherry", "pondicherry":
		return "PY"
	}
	return ""
}

func foldString(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if repl, ok := foldMap[r]; ok {
			b.WriteRune(repl)
			continue
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func slugify(s string) string {
	var b strings.Builder
	needDash := false
	for _, raw := range s {
		r := unicode.ToLower(raw)
		if repl, ok := foldMap[r]; ok {
			r = repl
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			if needDash && b.Len() > 0 {
				b.WriteByte('-')
			}
			needDash = false
			b.WriteRune(unicode.ToUpper(r))
			continue
		}
		needDash = true
	}
	return b.String()
}

func lowerKeys(in map[string]any) map[string]any {
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[strings.ToLower(strings.TrimSpace(k))] = v
	}
	return out
}

func firstString(props map[string]any, keys ...string) string {
	for _, key := range keys {
		if v, ok := props[key]; ok {
			if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	return ""
}

func polygonsOf(geom geojsonGeom) ([][][][2]float64, error) {
	switch geom.Type {
	case "Polygon":
		var coords [][][2]float64
		if err := json.Unmarshal(geom.Coordinates, &coords); err != nil {
			return nil, err
		}
		return [][][][2]float64{convertPolygon(coords)}, nil
	case "MultiPolygon":
		var coords [][][][2]float64
		if err := json.Unmarshal(geom.Coordinates, &coords); err != nil {
			return nil, err
		}
		out := make([][][][2]float64, 0, len(coords))
		for _, poly := range coords {
			out = append(out, convertPolygon(poly))
		}
		return out, nil
	default:
		return nil, fmt.Errorf("unsupported geometry %q", geom.Type)
	}
}

func convertPolygon(rings [][][2]float64) [][][2]float64 {
	out := make([][][2]float64, 0, len(rings))
	for _, ring := range rings {
		loop := make([][2]float64, 0, len(ring))
		for _, p := range ring {
			loop = append(loop, [2]float64{p[1], p[0]}) // [lng,lat] -> [lat,lng]
		}
		out = append(out, loop)
	}
	return out
}

func cellsForPolygons(polygons [][][][2]float64, resolution int) []string {
	seen := map[string]bool{}
	for _, polygon := range polygons {
		if len(polygon) == 0 || len(polygon[0]) < 3 {
			continue
		}
		for _, cell := range geo.CellsForPolygon(polygon[0], polygon[1:], resolution) {
			seen[cell] = true
		}
	}
	out := make([]string, 0, len(seen))
	for cell := range seen {
		out = append(out, cell)
	}
	sort.Strings(out)
	return out
}

func centroidArea(cells []string, resolution int) (lat, lng, area *float64) {
	var sumLat, sumLng float64
	count := 0
	for _, cell := range cells {
		cLat, cLng, ok := geo.GeoCellCenter(cell)
		if !ok {
			continue
		}
		sumLat += cLat
		sumLng += cLng
		count++
	}
	if count > 0 {
		a := sumLat / float64(count)
		b := sumLng / float64(count)
		lat, lng = &a, &b
	}
	if len(cells) > 0 {
		perCell := 5.16
		if resolution == 8 {
			perCell = 0.737
		}
		v := math.Round(float64(len(cells))*perCell*100) / 100
		area = &v
	}
	return lat, lng, area
}

func readEnvValue(path, key string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()

	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		k, v, ok := strings.Cut(line, "=")
		if !ok || strings.TrimSpace(k) != key {
			continue
		}
		v = strings.TrimSpace(v)
		if len(v) >= 2 {
			if (v[0] == '"' && v[len(v)-1] == '"') || (v[0] == '\'' && v[len(v)-1] == '\'') {
				v = v[1 : len(v)-1]
			}
		}
		if v == "" {
			return "", fmt.Errorf("%s is empty in %s", key, path)
		}
		return v, nil
	}
	if err := sc.Err(); err != nil {
		return "", err
	}
	return "", fmt.Errorf("%s not found in %s", key, path)
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}
