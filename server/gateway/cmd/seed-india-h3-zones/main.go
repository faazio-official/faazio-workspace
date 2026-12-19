// Command seed-india-h3-zones tiles the open India district boundary GeoJSON
// (DataMeet datameet/maps or geohacker/india) into pre-built H3 delivery zones:
// delivery.zones (status PAUSED, is_active = false) with their cells in
// delivery.zone_h3_cells (the single boundary source of truth).
//
// The boundary GeoJSON is one-time seed material, kept outside git — download it into a
// gitignored path such as server/gateway/.seed/ (or pass any path) and run from
// server/gateway:
//
//	go run ./cmd/seed-india-h3-zones -file .seed/india_district.geojson -dry-run
//	go run ./cmd/seed-india-h3-zones -file .seed/india_district.geojson
//
// Each GeoJSON feature is matched to admins.district_master by (state, normalized district
// name), else by district code; unmatched features are logged for a manual mapping. A
// district gets resolution 7 (~5.16 km² cells), or resolution 8 (~0.74 km²) for the dense
// metros unless -resolution overrides it. Every zone is inserted PAUSED / is_active = false
// so nothing resolves riders until an operator flips it LIVE in the Zones console, and an
// existing zone that already owns cells is never overwritten.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"math"
	"os"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/faazio/server/gateway/internal/geo"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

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
}

type zoneRow struct {
	ZoneID     string
	Status     string
	Resolution int
	Cells      int
}

// Dense metros whose districts need resolution-8 hexagons (~0.74 km²) for usable zones.
var denseMetros = map[string]bool{
	"chennai": true, "coimbatore": true, "madurai": true, "bengaluru": true,
	"bangalore": true, "mumbai": true, "navimumbai": true, "thane": true,
	"delhi": true, "newdelhi": true, "hyderabad": true, "kolkata": true,
	"pune": true, "ahmedabad": true, "surat": true, "lucknow": true,
	"jaipur": true, "kanpur": true, "nagpur": true, "indore": true,
	"bhopal": true, "visakhapatnam": true, "patna": true, "vadodara": true,
	"ghaziabad": true, "ludhiana": true, "agra": true, "nashik": true,
	"faridabad": true, "meerut": true, "rajkot": true, "varanasi": true,
	"srinagar": true, "amritsar": true, "prayagraj": true, "ranchi": true,
	"howrah": true, "jabalpur": true, "gwalior": true, "vijayawada": true,
	"jodhpur": true, "raipur": true, "kota": true, "guwahati": true,
	"chandigarh": true, "mysuru": true, "mysore": true, "tiruchirappalli": true,
	"salem": true, "tirunelveli": true, "erode": true, "vellore": true,
	"tiruppur": true, "kochi": true, "thiruvananthapuram": true,
}

func main() {
	file := flag.String("file", "", "India district boundary GeoJSON (written to a gitignored path)")
	dryRun := flag.Bool("dry-run", false, "print cell counts and unmatched districts without writing")
	resolution := flag.Int("resolution", 0, "H3 resolution (7 or 8); 0 picks 8 for dense metros, else 7")
	stateFilter := flag.String("state", "", "optional 2-letter state code to limit the seed")
	flag.Parse()

	if strings.TrimSpace(*file) == "" {
		fmt.Fprintln(os.Stderr, "seed-india-h3-zones: -file is required")
		os.Exit(2)
	}
	if *resolution != 0 && *resolution != 7 && *resolution != 8 {
		fmt.Fprintln(os.Stderr, "seed-india-h3-zones: -resolution must be 7 or 8")
		os.Exit(2)
	}
	raw, err := os.ReadFile(*file)
	if err != nil {
		fmt.Fprintln(os.Stderr, "seed-india-h3-zones: read:", err)
		os.Exit(1)
	}
	var fc featureCollection
	if err := json.Unmarshal(raw, &fc); err != nil {
		fmt.Fprintln(os.Stderr, "seed-india-h3-zones: parse:", err)
		os.Exit(1)
	}
	if len(fc.Features) == 0 {
		fmt.Fprintln(os.Stderr, "seed-india-h3-zones: no features in", *file)
		os.Exit(1)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	pool, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "seed-india-h3-zones: connect:", err)
		os.Exit(1)
	}
	defer pool.Close()

	districts, err := loadDistricts(ctx, pool)
	if err != nil {
		fmt.Fprintln(os.Stderr, "seed-india-h3-zones: districts:", err)
		os.Exit(1)
	}
	fmt.Printf("loaded %d active districts\n", len(districts))

	matched, unmatched := 0, []string{}
	filled, skipped, totalCells := 0, 0, 0

	for _, feature := range fc.Features {
		props := lowerKeys(feature.Properties)
		districtName := firstString(props, "district", "district_name", "districtname", "dtname", "district_nam")
		stateName := firstString(props, "st_nm", "state_name", "statename", "state", "st_name")
		stateCode := firstString(props, "st_code", "state_code", "statecode")
		districtCode := firstString(props, "district_c", "district_code", "districtcode", "dtcode", "dt_code")
		if *stateFilter != "" && !strings.EqualFold(stateCode, *stateFilter) &&
			!strings.EqualFold(stateName, *stateFilter) {
			continue
		}
		row, ok := matchDistrict(districts, districtName, stateName, stateCode, districtCode, *stateFilter)
		if !ok {
			unmatched = append(unmatched, fmt.Sprintf("%s / %s (%s)", displayName(stateName, stateName),
				displayName(districtName, districtCode), displayName(stateCode, "?")))
			continue
		}
		matched++

		polygons, err := polygonsOf(feature.Geometry)
		if err != nil || len(polygons) == 0 {
			fmt.Printf("skip %s (%s): unreadable geometry: %v\n", row.Name, row.Code, err)
			continue
		}
		res := *resolution
		if res == 0 {
			res = 7
			if denseMetros[normalize(row.Name)] {
				res = 8
			}
		}
		cells := cellsForPolygons(polygons, res)
		if len(cells) == 0 {
			fmt.Printf("skip %s (%s): polygon produced no H3 cells\n", row.Name, row.Code)
			continue
		}
		if *dryRun {
			filled++
			totalCells += len(cells)
			fmt.Printf("would fill %-28s %-6s %s res %d -> %d cells\n",
				row.Name, row.Code, row.StateCode, res, len(cells))
			continue
		}

		existing, found, err := findZone(ctx, pool, row.Code)
		if err != nil {
			fmt.Fprintln(os.Stderr, "seed-india-h3-zones: zone lookup:", err)
			os.Exit(1)
		}
		if found && existing.Cells > 0 {
			skipped++
			fmt.Printf("skip %-28s %-6s: already has %d cells\n", row.Name, row.Code, existing.Cells)
			continue
		}
		created, err := seedDistrictZone(ctx, pool, row, polygons, cells, res, feature.Geometry, existing, found)
		if err != nil {
			fmt.Fprintln(os.Stderr, "seed-india-h3-zones:", row.Code, err)
			os.Exit(1)
		}
		filled++
		totalCells += created
		fmt.Printf("seeded %-28s %-6s %s res %d -> %d cells (PAUSED)\n",
			row.Name, row.Code, row.StateCode, res, created)
	}

	fmt.Printf("\nmatched %d, filled %d districts, %d cells, skipped %d (already had cells)\n",
		matched, filled, totalCells, skipped)
	if len(unmatched) > 0 {
		sort.Strings(unmatched)
		fmt.Printf("unmatched features (%d) — map these manually:\n", len(unmatched))
		for _, name := range unmatched {
			fmt.Println("  -", name)
		}
	}
	if *dryRun {
		fmt.Println("dry run — nothing was written")
	}
}

func loadDistricts(ctx context.Context, pool *pgxpool.Pool) ([]districtRow, error) {
	rows, err := pool.Query(ctx, `
		select dm.district_code, dm.district_name, dm.state_code::text, coalesce(s.name, '')
		  from admins.district_master dm
		  left join admins.states s on s.state_code = dm.state_code
		 where dm.is_active and dm.deleted_at is null
		 order by dm.district_code`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]districtRow, 0)
	for rows.Next() {
		var d districtRow
		if err := rows.Scan(&d.Code, &d.Name, &d.StateCode, &d.StateName); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// matchDistrict resolves one GeoJSON feature to admins.district_master: exact normalized
// (state, district name) first, then district name alone if only one state has it, else the
// district code. No fuzzy matching — an unmatched feature is reported for manual mapping.
func matchDistrict(districts []districtRow, districtName, stateName, stateCode, districtCode, stateFilter string) (districtRow, bool) {
	nName := normalize(districtName)
	nState := normalize(stateName)
	nCode := normalize(districtCode)
	stateOK := func(d districtRow) bool {
		if stateFilter != "" &&
			!strings.EqualFold(d.StateCode, stateFilter) && normalize(d.StateName) != normalize(stateFilter) {
			return false
		}
		if stateCode != "" && !strings.EqualFold(d.StateCode, stateCode) {
			return false
		}
		if stateCode == "" && nState != "" && normalize(d.StateName) != nState {
			return false
		}
		return true
	}
	if nName != "" {
		for _, d := range districts {
			if normalize(d.Name) == nName && stateOK(d) {
				return d, true
			}
		}
		// No state-name match (DataMeet spells the state differently): accept the district
		// name only when it is unique across the whole master.
		var only districtRow
		matches := 0
		for _, d := range districts {
			if normalize(d.Name) == nName && stateFilterOK(d, stateFilter) {
				only = d
				matches++
			}
		}
		if matches == 1 {
			return only, true
		}
	}
	if nCode != "" {
		for _, d := range districts {
			if normalize(d.Code) == nCode && stateFilterOK(d, stateFilter) {
				return d, true
			}
		}
	}
	return districtRow{}, false
}

func stateFilterOK(d districtRow, stateFilter string) bool {
	if stateFilter == "" {
		return true
	}
	return strings.EqualFold(d.StateCode, stateFilter) || normalize(d.StateName) == normalize(stateFilter)
}

func normalize(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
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

func displayName(value, fallback string) string {
	if value != "" {
		return value
	}
	return fallback
}

// polygonsOf returns a GeoJSON Polygon or MultiPolygon as [polygon][loop][latitude, longitude]
// (GeoJSON stores [longitude, latitude]; the H3 polyfill takes [latitude, longitude]).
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

// cellsForPolygons polyfills every polygon (outer ring minus its holes) and unions the cells,
// so a district split into islands still gets one deduplicated cell set.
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

func findZone(ctx context.Context, pool *pgxpool.Pool, districtCode string) (zoneRow, bool, error) {
	var z zoneRow
	err := pool.QueryRow(ctx, `
		select z.zone_id, z.status, z.resolution,
		       (select count(*) from delivery.zone_h3_cells c where c.zone_id = z.zone_id)
		  from delivery.zones z
		 where z.district_code = $1
		 order by (z.zone_code = $1) desc, z.created_at asc
		 limit 1`, districtCode).
		Scan(&z.ZoneID, &z.Status, &z.Resolution, &z.Cells)
	if errors.Is(err, pgx.ErrNoRows) {
		return zoneRow{}, false, nil
	}
	if err != nil {
		return zoneRow{}, false, err
	}
	return z, true, nil
}

// seedDistrictZone writes one transaction: insert (or reuse) the district's PAUSED zone, insert
// every cell with ON CONFLICT (h3_cell) DO NOTHING (never stealing another zone's cell),
// mirror the owned cells into delivery.zones.h3_cells with centroid/area, and keep the
// normalized district boundary on admins.district_master for server-side re-tiling.
func seedDistrictZone(ctx context.Context, pool *pgxpool.Pool, row districtRow, polygons [][][][2]float64,
	cells []string, resolution int, geometry geojsonGeom, existing zoneRow, found bool) (int, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	zoneID := "zn_" + row.Code
	if found {
		zoneID = existing.ZoneID
		// Keep a LIVE / SOFT_LAUNCH zone as the operator left it; only a zero-cell shell
		// becomes the paused seed zone.
		if existing.Status != "LIVE" && existing.Status != "SOFT_LAUNCH" {
			if _, err := tx.Exec(ctx, `
				update delivery.zones
				   set status = 'PAUSED', is_active = false, updated_at = now()
				 where zone_id = $1`, zoneID); err != nil {
				return 0, err
			}
		}
	} else {
		if _, err := tx.Exec(ctx, `
			insert into delivery.zones
			  (zone_id, zone_code, zone_name, district_code, state_code, h3_cells, is_active,
			   status, resolution, boundary_version)
			values ($1, $2, $3, $4, $5, '{}'::text[], false, 'PAUSED', $6, 1)`,
			zoneID, row.Code, row.Name, row.Code, row.StateCode, resolution); err != nil {
			return 0, err
		}
	}

	created := 0
	for _, cell := range cells {
		tag, err := tx.Exec(ctx, `
			insert into delivery.zone_h3_cells (h3_cell, zone_id, resolution, assigned_by)
			values ($1, $2, $3, 'seed_india')
			on conflict (h3_cell) do nothing`, cell, zoneID, resolution)
		if err != nil {
			return 0, err
		}
		created += int(tag.RowsAffected())
	}

	var owned []string
	if err := tx.QueryRow(ctx, `
		select coalesce(array_agg(h3_cell order by h3_cell), '{}'::text[])
		  from delivery.zone_h3_cells
		 where zone_id = $1`, zoneID).Scan(&owned); err != nil {
		return 0, err
	}
	lat, lng, area := centroidArea(owned, resolution)
	if _, err := tx.Exec(ctx, `
		update delivery.zones
		   set h3_cells = $2, updated_at = now(),
		       centroid_lat = coalesce($3, centroid_lat),
		       centroid_lng = coalesce($4, centroid_lng),
		       area_sq_km = coalesce($5, area_sq_km)
		 where zone_id = $1`, zoneID, owned, lat, lng, area); err != nil {
		return 0, err
	}
	if len(polygons) > 0 {
		encoded, err := json.Marshal(geometry)
		if err != nil {
			return 0, err
		}
		if _, err := tx.Exec(ctx, `
			update admins.district_master
			   set boundary_geojson = $2::jsonb
			 where district_code = $1`, row.Code, string(encoded)); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}
	return created, nil
}

// centroidArea averages the owned cell centres and estimates the zone area from the cell
// count, matching the console's own H3 centroid/area math.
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
