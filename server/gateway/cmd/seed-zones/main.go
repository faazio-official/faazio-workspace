// Command seed-zones tiles a real sub-district (taluk) boundary GeoJSON into H3
// resolution-8 delivery zones for the pilot states (Tamil Nadu + Puducherry by default) and
// retires the district placeholder zones migration 0245 seeded.
//
// Why this runs before the P1 dispatch work: 0245 seeded ONE zone per district
// (zone_code = district_code) holding that district's 19 resolution-7 hexes, so a district is
// a single ~1,500 km² box. P1's k-ring spillover, zone_id stamping and manual surge are all
// keyed on the zone, so they need town-sized zones first.
//
// The taluk boundary GeoJSON is one-time seed material, kept outside git (gitignored
// server/gateway/.seed/). GADM 4.1 level 3 is the reference shape — NAME_1 is the state,
// NAME_2 the district and NAME_3 the sub-district — and the DataMeet key spellings are
// accepted too:
//
//	curl -L -o server/gateway/.seed/taluks.geojson \
//	  https://raw.githubusercontent.com/Code-geass21/india-state-taluk-geojson_data/main/gadm41_IND_3.json
//	cd server/gateway
//	go run ./cmd/seed-zones -file .seed/taluks.geojson --dry-run   # inspect: nothing written
//	go run ./cmd/seed-zones -file .seed/taluks.geojson --apply     # write the taluk zones
//
// What the run does, one transaction per district:
//   - every taluk becomes its own zone at H3 resolution 8 (≈0.74 km² cells), named after the
//     taluk and coded zn_<district>_<taluk-slug>. It is inserted PAUSED / is_active = false,
//     so nothing resolves to it until an operator flips it LIVE in the Zones console.
//   - its cells are written to delivery.zone_h3_cells with ON CONFLICT (h3_cell) DO NOTHING —
//     a cell another zone already owns is never stolen. The owned set is mirrored into
//     delivery.zones.h3_cells with its centroid/area, plus a baseline history row.
//   - the district placeholder (zone_code = district_code, resolution 7) is ARCHIVED and its
//     res-7 cells released once the district has a taluk zone, and the riders stamped on it
//     are unstamped (delivery_boys.zone_id = null) so P1's zone stamping re-stamps them from
//     a real zone. Orders and booked shifts keep the zone they were dispatched under.
//
// The placeholder is archived, never deleted: its row, history and audit trail stay
// readable. A re-run is idempotent — an existing taluk zone that already owns cells keeps
// its cells, its status and its boundary version.
package main

import (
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
	"time"
	"unicode"

	"github.com/faazio/server/gateway/internal/geo"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ZoneResolution is the H3 resolution a seeded taluk zone uses: ≈0.74 km² cells, the
// resolution a town-sized zone needs (0246 allows only 7 or 8).
const ZoneResolution = 8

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

// talukPlan is one sub-district ready to seed: its parent district, the zone code/id it
// gets and the H3 cells its polygon covers.
type talukPlan struct {
	District districtRow
	Name     string
	ZoneCode string
	ZoneID   string
	Cells    []string
}

// seedResult counts what one district's transaction did, so the run prints a truthful total.
type seedResult struct {
	seeded          int
	skipped         int
	cells           int
	conflicts       int
	placeholder     string
	placeholderCell int
	ridersUnstamped int
}

func main() {
	file := flag.String("file", "", "sub-district (taluk) boundary GeoJSON — a GADM 4.1 level 3 file or a DataMeet-style taluk file")
	states := flag.String("states", "TN,PY", "comma-separated 2-letter state codes to seed")
	resolution := flag.Int("resolution", ZoneResolution, "H3 resolution for the new zones (7 or 8)")
	apply := flag.Bool("apply", false, "write the zones; without it the run is a dry run")
	dryRun := flag.Bool("dry-run", false, "print the plan and write nothing (the default when -apply is absent)")
	retire := flag.Bool("retire-placeholders", true, "with -apply: archive the legacy district placeholder of every district seeded with taluk zones")
	flag.Parse()

	if strings.TrimSpace(*file) == "" {
		fmt.Fprintln(os.Stderr, "seed-zones: -file is required (the taluk boundary GeoJSON)")
		os.Exit(2)
	}
	if *resolution != 7 && *resolution != 8 {
		fmt.Fprintln(os.Stderr, "seed-zones: -resolution must be 7 or 8")
		os.Exit(2)
	}
	if *apply && *dryRun {
		fmt.Fprintln(os.Stderr, "seed-zones: choose either --dry-run or --apply, not both")
		os.Exit(2)
	}
	stateCodes := parseStates(*states)
	if len(stateCodes) == 0 {
		fmt.Fprintln(os.Stderr, "seed-zones: -states must list at least one 2-letter state code (e.g. TN,PY)")
		os.Exit(2)
	}
	write := *apply

	raw, err := os.ReadFile(*file)
	if err != nil {
		fmt.Fprintln(os.Stderr, "seed-zones: read:", err)
		os.Exit(1)
	}
	var fc featureCollection
	if err := json.Unmarshal(raw, &fc); err != nil {
		fmt.Fprintln(os.Stderr, "seed-zones: parse:", err)
		os.Exit(1)
	}
	if len(fc.Features) == 0 {
		fmt.Fprintln(os.Stderr, "seed-zones: no features in", *file)
		os.Exit(1)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Minute)
	defer cancel()
	pool, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "seed-zones: connect:", err)
		os.Exit(1)
	}
	defer pool.Close()

	districts, err := loadDistricts(ctx, pool)
	if err != nil {
		fmt.Fprintln(os.Stderr, "seed-zones: districts:", err)
		os.Exit(1)
	}
	inScope := 0
	for _, d := range districts {
		if stateMatches(stateCodes, d.StateCode, d.StateName) {
			inScope++
		}
	}
	fmt.Printf("loaded %d active districts, %d in %s\n", len(districts), inScope, strings.Join(stateCodes, ","))
	fmt.Printf("parsed %d features from %s\n", len(fc.Features), filepath.Base(*file))

	plans, unmatched, skipped, ignored := planTaluks(fc, districts, stateCodes, *resolution)

	byDistrict := map[string][]talukPlan{}
	codes := []string{}
	totalCells := 0
	for _, plan := range plans {
		if _, seen := byDistrict[plan.District.Code]; !seen {
			codes = append(codes, plan.District.Code)
		}
		byDistrict[plan.District.Code] = append(byDistrict[plan.District.Code], plan)
		totalCells += len(plan.Cells)
	}
	sort.Strings(codes)

	fmt.Printf("\nplanned %d taluk zones across %d districts, %d cells at res %d\n",
		len(plans), len(codes), totalCells, *resolution)
	if len(codes) > 0 {
		fmt.Printf("%-8s %-28s %s\n", "district", "zone code", "cells")
		for _, code := range codes {
			for _, plan := range byDistrict[code] {
				line := fmt.Sprintf("%-8s %-28s %d", plan.District.Code, plan.ZoneCode, len(plan.Cells))
				if !write {
					conflicts, err := ownedElsewhere(ctx, pool, plan.Cells)
					if err != nil {
						fmt.Fprintln(os.Stderr, "seed-zones: cell ownership:", err)
						os.Exit(1)
					}
					if conflicts > 0 {
						line += fmt.Sprintf("  (%d cells already owned by another zone)", conflicts)
					}
				}
				fmt.Println(line)
			}
		}
	}

	if len(unmatched) > 0 {
		sort.Strings(unmatched)
		fmt.Printf("\nunmatched taluk features (%d) — their district is not in admins.district_master:\n", len(unmatched))
		for _, name := range unmatched {
			fmt.Println("  -", name)
		}
	}
	if len(skipped) > 0 {
		sort.Strings(skipped)
		fmt.Printf("\nskipped features (%d):\n", len(skipped))
		for _, name := range skipped {
			fmt.Println("  -", name)
		}
	}
	if ignored > 0 {
		fmt.Printf("\nignored %d features outside %s\n", ignored, strings.Join(stateCodes, ","))
	}

	if !write {
		fmt.Println("\ndry run — nothing was written. Re-run with --apply to seed.")
		if !*retire {
			fmt.Println("placeholder retirement is disabled by -retire-placeholders=false")
		}
		return
	}
	if len(codes) == 0 {
		fmt.Println("\nnothing to write: no taluk matched a district")
		os.Exit(1)
	}

	total := seedResult{}
	for _, code := range codes {
		res, err := seedDistrict(ctx, pool, code, byDistrict[code], *resolution, *retire, filepath.Base(*file))
		if err != nil {
			fmt.Fprintln(os.Stderr, "seed-zones:", code, err)
			os.Exit(1)
		}
		total.seeded += res.seeded
		total.skipped += res.skipped
		total.cells += res.cells
		total.conflicts += res.conflicts
		total.placeholderCell += res.placeholderCell
		total.ridersUnstamped += res.ridersUnstamped
		fmt.Printf("seeded %-8s %d zones (%d cells, %d skipped, %d cell conflicts)",
			code, res.seeded, res.cells, res.skipped, res.conflicts)
		if res.placeholder != "" {
			fmt.Printf(" — archived placeholder %s (%d cells released, %d riders unstamped)",
				res.placeholder, res.placeholderCell, res.ridersUnstamped)
		}
		fmt.Println()
	}
	fmt.Printf("\nseeded %d zones, %d cells, %d skipped (already had cells), %d cell conflicts, %d placeholder cells released, %d riders unstamped\n",
		total.seeded, total.cells, total.skipped, total.conflicts, total.placeholderCell, total.ridersUnstamped)
	fmt.Println("all new zones are PAUSED — flip one LIVE (or SOFT_LAUNCH) in the Zones console before dispatch resolves to it")
}

// parseStates splits the -states list into upper-case 2-letter codes, dropping empties.
func parseStates(csv string) []string {
	out := []string{}
	for _, part := range strings.Split(csv, ",") {
		if code := strings.ToUpper(strings.TrimSpace(part)); code != "" {
			out = append(out, code)
		}
	}
	return out
}

// stateMatches reports whether a district's state is one of the seeded states: by 2-letter
// code, or by normalized name (GADM spells it "TamilNadu", the master "Tamil Nadu").
func stateMatches(states []string, code, name string) bool {
	for _, state := range states {
		if strings.EqualFold(code, state) || normalize(name) == normalize(state) {
			return true
		}
	}
	return false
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

// scopeStates collects the state codes and normalized names to seed: the -states entries
// plus every state of a district in admins.district_master whose code is listed. GADM names
// a state without a code ("TamilNadu") where the master writes "Tamil Nadu", so a feature is
// matched on the normalized name the master gives, never on a guessed abbreviation.
func scopeStates(states []string, districts []districtRow) (codes, names map[string]bool) {
	codes = map[string]bool{}
	names = map[string]bool{}
	for _, state := range states {
		codes[strings.ToUpper(strings.TrimSpace(state))] = true
		names[normalize(state)] = true
	}
	for _, d := range districts {
		if stateMatches(states, d.StateCode, d.StateName) {
			codes[strings.ToUpper(d.StateCode)] = true
			if n := normalize(d.StateName); n != "" {
				names[n] = true
			}
		}
	}
	return codes, names
}

// featureInScope reports whether a boundary feature belongs to a seeded state, by its state
// code when it has one and otherwise by its normalized state name.
func featureInScope(codes, names map[string]bool, stateCode, stateName string) bool {
	if stateCode != "" && codes[strings.ToUpper(strings.TrimSpace(stateCode))] {
		return true
	}
	return names[normalize(stateName)]
}

// planTaluks turns the GeoJSON features into taluk plans. It is pure (no database) so the
// matching, naming and tiling are unit-testable. A feature in another state is counted as
// ignored; a feature in scope whose district does not match is reported as unmatched, and a
// taluk without a usable name or polygon is reported as skipped. It returns the number of
// out-of-state features ignored.
func planTaluks(fc featureCollection, districts []districtRow, states []string, resolution int) (
	plans []talukPlan, unmatched, skipped []string, ignored int) {
	scopeCodes, scopeNames := scopeStates(states, districts)
	for _, feature := range fc.Features {
		props := lowerKeys(feature.Properties)
		stateName := firstString(props, "name_1", "st_nm", "state_name", "statename", "state", "st_name")
		stateCode := firstString(props, "st_code", "state_code", "statecode")
		districtName := firstString(props, "name_2", "district", "district_name", "districtname", "dtname", "district_nam")
		districtCode := firstString(props, "district_c", "district_code", "districtcode", "dtcode", "dt_code")
		talukName := firstString(props, "name_3", "taluk", "taluk_name", "subdistrict", "sub_district", "subdistrict_name", "tehsil", "name")
		if !featureInScope(scopeCodes, scopeNames, stateCode, stateName) {
			ignored++
			continue
		}
		row, ok := matchDistrict(districts, districtName, stateName, stateCode, districtCode, states)
		if !ok {
			unmatched = append(unmatched, fmt.Sprintf("%s / %s / %s", displayName(stateName, "?"),
				displayName(districtName, districtCode), displayName(talukName, "?")))
			continue
		}
		if isUnnamedTaluk(talukName) {
			skipped = append(skipped, fmt.Sprintf("%s / %s: unnamed sub-district %q", row.Name, row.Code, talukName))
			continue
		}
		polygons, err := polygonsOf(feature.Geometry)
		if err != nil || len(polygons) == 0 {
			skipped = append(skipped, fmt.Sprintf("%s / %s: unreadable geometry: %v", row.Name, talukName, err))
			continue
		}
		cells := cellsForPolygons(polygons, resolution)
		if len(cells) == 0 {
			skipped = append(skipped, fmt.Sprintf("%s / %s: polygon produced no H3 cells", row.Name, talukName))
			continue
		}
		code := zoneCodeFor(row.Code, talukName)
		plans = append(plans, talukPlan{
			District: row, Name: talukName, ZoneCode: code, ZoneID: code, Cells: cells,
		})
	}
	assignZoneCodes(plans)
	sort.SliceStable(plans, func(i, j int) bool {
		if plans[i].District.Code != plans[j].District.Code {
			return plans[i].District.Code < plans[j].District.Code
		}
		return plans[i].Name < plans[j].Name
	})
	return plans, unmatched, skipped, ignored
}

// assignZoneCodes makes duplicate slugs deterministic: two taluks of one district that slug
// to the same code are suffixed _2, _3 … in name (then first-cell) order, so a re-run picks
// the same code for the same taluk instead of depending on the GeoJSON feature order. A
// suffix that a real taluk name already uses is skipped, so no two plans share a code.
func assignZoneCodes(plans []talukPlan) {
	order := make([]int, len(plans))
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(a, b int) bool {
		pa, pb := plans[order[a]], plans[order[b]]
		if pa.ZoneCode != pb.ZoneCode {
			return pa.ZoneCode < pb.ZoneCode
		}
		if pa.Name != pb.Name {
			return pa.Name < pb.Name
		}
		return firstCell(pa.Cells) < firstCell(pb.Cells)
	})
	taken := make(map[string]bool, len(plans))
	for _, idx := range order {
		code := plans[idx].ZoneCode
		if !taken[code] {
			taken[code] = true
			continue
		}
		for n := 2; ; n++ {
			candidate := fmt.Sprintf("%s_%d", code, n)
			if !taken[candidate] {
				code = candidate
				break
			}
		}
		taken[code] = true
		plans[idx].ZoneCode = code
		plans[idx].ZoneID = code
	}
}

func firstCell(cells []string) string {
	if len(cells) == 0 {
		return ""
	}
	return cells[0]
}

// zoneCodeFor builds the stable code/id for a taluk zone: zn_<district>_<taluk-slug>. The
// console addresses a zone by either id or code (zones_admin.go AdminZoneByID), so both
// carry the same readable value.
func zoneCodeFor(districtCode, talukName string) string {
	district := slug(districtCode)
	if district == "" {
		district = "district"
	}
	taluk := slug(talukName)
	if taluk == "" {
		taluk = "taluk"
	}
	return "zn_" + district + "_" + taluk
}

// slug lowercases a name into a code-safe identifier: letters and digits kept, every run of
// other characters becomes one underscore, no leading or trailing underscore.
func slug(s string) string {
	var b strings.Builder
	lastSep := true
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			lastSep = false
			continue
		}
		if !lastSep {
			b.WriteRune('_')
			lastSep = true
		}
	}
	return strings.Trim(b.String(), "_")
}

// isUnnamedTaluk reports a placeholder sub-district name: GADM writes "n.a.(2304)" where it
// has no name for a polygon, and DataMeet leaves it empty or "NA". A real name that merely
// starts with "na" (Nagapattinam, Namakkal, Nagercoil) is not a placeholder.
func isUnnamedTaluk(name string) bool {
	n := normalize(name)
	if n == "" || n == "na" {
		return true
	}
	if !strings.HasPrefix(n, "na") {
		return false
	}
	return allDigits(n[2:])
}

func allDigits(s string) bool {
	for _, r := range s {
		if !unicode.IsDigit(r) {
			return false
		}
	}
	return len(s) > 0
}

// matchDistrict resolves one feature to admins.district_master: the normalized
// (state, district) name first, then the district name when it is unique in that state, then
// the district code. No fuzzy matching — an unmatched feature is reported for a manual map.
func matchDistrict(districts []districtRow, districtName, stateName, stateCode, districtCode string, states []string) (districtRow, bool) {
	nName := normalize(districtName)
	nState := normalize(stateName)
	nCode := normalize(districtCode)
	stateOK := func(d districtRow) bool {
		if !stateMatches(states, d.StateCode, d.StateName) {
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
		// No state-name match (the open data spells the state differently): accept the
		// district name only when it is unique across the seeded states.
		var only districtRow
		matches := 0
		for _, d := range districts {
			if normalize(d.Name) == nName && stateMatches(states, d.StateCode, d.StateName) {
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
			if normalize(d.Code) == nCode && stateMatches(states, d.StateCode, d.StateName) {
				return d, true
			}
		}
	}
	return districtRow{}, false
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

// cellsForPolygons polyfills every polygon (outer ring minus its holes) and unions the
// cells, so a taluk split by an enclave still gets one deduplicated cell set.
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

// ownedElsewhere counts how many of a taluk's cells another zone already owns, so the dry
// run shows an overlapping boundary before anything is written (the write itself never
// steals a cell — ON CONFLICT DO NOTHING).
func ownedElsewhere(ctx context.Context, pool *pgxpool.Pool, cells []string) (int, error) {
	if len(cells) == 0 {
		return 0, nil
	}
	var n int
	err := pool.QueryRow(ctx, `
		select count(*) from delivery.zone_h3_cells
		 where h3_cell = any($1::text[])`, cells).Scan(&n)
	return n, err
}

// seedDistrict writes one district's taluk zones in a single transaction, then retires the
// district placeholder. Each step is idempotent: an existing zone keeps its cells, status
// and boundary version, and a cell another zone owns is left with its owner.
func seedDistrict(ctx context.Context, pool *pgxpool.Pool, districtCode string, plans []talukPlan,
	resolution int, retire bool, source string) (seedResult, error) {
	var res seedResult
	tx, err := pool.Begin(ctx)
	if err != nil {
		return res, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	for _, plan := range plans {
		zoneID := plan.ZoneID
		var existingID string
		var owned int
		err := tx.QueryRow(ctx, `
			select z.zone_id,
			       (select count(*) from delivery.zone_h3_cells c where c.zone_id = z.zone_id)
			  from delivery.zones z
			 where z.zone_code = $1`, plan.ZoneCode).Scan(&existingID, &owned)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			if _, err := tx.Exec(ctx, `
				insert into delivery.zones
				  (zone_id, zone_code, zone_name, district_code, state_code, h3_cells, is_active,
				   status, resolution, boundary_version)
				values ($1, $2, $3, $4, $5, '{}'::text[], false, 'PAUSED', $6, 1)`,
				zoneID, plan.ZoneCode, truncateName(plan.Name), plan.District.Code,
				plan.District.StateCode, resolution); err != nil {
				return res, fmt.Errorf("insert zone %s: %w", plan.ZoneCode, err)
			}
		case err != nil:
			return res, fmt.Errorf("look up zone %s: %w", plan.ZoneCode, err)
		default:
			zoneID = existingID
			if owned > 0 {
				// The zone already owns cells: an operator may have edited it, so its
				// boundary, status and version are left exactly as they are.
				res.skipped++
				continue
			}
		}

		tag, err := tx.Exec(ctx, `
			insert into delivery.zone_h3_cells (h3_cell, zone_id, resolution, assigned_by)
			select cell, $2, $3, 'seed_zones'
			  from unnest($1::text[]) as cell
			on conflict (h3_cell) do nothing`, plan.Cells, zoneID, resolution)
		if err != nil {
			return res, fmt.Errorf("insert cells for %s: %w", plan.ZoneCode, err)
		}
		inserted := int(tag.RowsAffected())
		res.cells += inserted
		res.conflicts += len(plan.Cells) - inserted

		var cells []string
		if err := tx.QueryRow(ctx, `
			select coalesce(array_agg(h3_cell order by h3_cell), '{}'::text[])
			  from delivery.zone_h3_cells
			 where zone_id = $1`, zoneID).Scan(&cells); err != nil {
			return res, fmt.Errorf("read owned cells for %s: %w", plan.ZoneCode, err)
		}
		lat, lng, area := centroidArea(cells, resolution)
		if _, err := tx.Exec(ctx, `
			update delivery.zones
			   set h3_cells = $2, updated_at = now(),
			       centroid_lat = coalesce($3, centroid_lat),
			       centroid_lng = coalesce($4, centroid_lng),
			       area_sq_km = coalesce($5, area_sq_km)
			 where zone_id = $1`, zoneID, cells, lat, lng, area); err != nil {
			return res, fmt.Errorf("update zone %s: %w", plan.ZoneCode, err)
		}
		if _, err := tx.Exec(ctx, `
			insert into delivery.zone_boundary_history
			  (history_id, zone_id, boundary_version, h3_cells, changed_by, reason)
			values ($1, $2, 1, $3, 'seed_zones', $4)
			on conflict (zone_id, boundary_version) do nothing`,
			"zbh_"+zoneID+"_1", zoneID, cells, "Seeded from "+source+" sub-district boundary"); err != nil {
			return res, fmt.Errorf("history for %s: %w", plan.ZoneCode, err)
		}
		res.seeded++
	}

	if retire && res.seeded+res.skipped > 0 {
		placeholderID, found, err := findPlaceholder(ctx, tx, districtCode)
		if err != nil {
			return res, err
		}
		if found {
			tag, err := tx.Exec(ctx, `delete from delivery.zone_h3_cells where zone_id = $1`, placeholderID)
			if err != nil {
				return res, err
			}
			res.placeholderCell = int(tag.RowsAffected())
			if _, err := tx.Exec(ctx, `
				update delivery.zones
				   set status = 'ARCHIVED', is_active = false, h3_cells = '{}'::text[], updated_at = now()
				 where zone_id = $1`, placeholderID); err != nil {
				return res, err
			}
			// Riders are re-stamped from a real zone by the zone stamping step; a stamp on
			// the archived box would otherwise read as an ARCHIVED zone forever.
			tag, err = tx.Exec(ctx, `
				update delivery.delivery_boys
				   set zone_id = null, zone_boundary_version = null
				 where zone_id = $1`, placeholderID)
			if err != nil {
				return res, err
			}
			res.ridersUnstamped = int(tag.RowsAffected())
			res.placeholder = placeholderID
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return res, err
	}
	return res, nil
}

// findPlaceholder returns the district's 0245 placeholder zone: one zone per district whose
// zone code is the district code, at the old resolution 7. Nothing is returned once it is
// archived, so a re-run never re-retires it.
func findPlaceholder(ctx context.Context, tx pgx.Tx, districtCode string) (string, bool, error) {
	var zoneID string
	err := tx.QueryRow(ctx, `
		select zone_id from delivery.zones
		 where district_code = $1 and zone_code = $1 and resolution = 7
		   and status <> 'ARCHIVED'
		 order by created_at asc
		 limit 1`, districtCode).Scan(&zoneID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return zoneID, true, nil
}

// centroidArea averages the owned cell centres and estimates the zone area from the cell
// count, matching the console's own H3 centroid/area math (zones_admin.go zoneCentroidArea).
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

// truncateName keeps a zone name inside the 80-character check on delivery.zones.zone_name.
func truncateName(name string) string {
	runes := []rune(strings.TrimSpace(name))
	if len(runes) > 80 {
		runes = runes[:80]
	}
	return string(runes)
}
