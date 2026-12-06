// Command rider-qa drives the live gateway as real riders, a real customer, a real seller and a
// real admin to hunt bugs in the delivery flow: no emulator, no fixtures, no gateway bypass.
//
// It is a developer-terminal tool. It mints legacy-Supabase HS256 tokens with the gateway's own
// JWT secret (read from server/gateway/.env) so every request still passes the gateway's real
// verifier and touches the real database. Nothing here ships in a mobile bundle.
//
// Usage:
//
//	go run ./cmd/rider-qa --scenario=full-trip \
//	  --rider-phone=9876543210 --customer-phone=9123456780 \
//	  --seller-id=<uuid> --product-id=<uuid> --address-id=<uuid>
//
// See cmd/rider-qa/README.md.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

type appConfig struct {
	Gateway       string
	Scenario      string
	RiderPhone    string
	RiderPool     []string
	CustomerPhone string
	SellerID      string
	ProductID     string
	AddressID     string
	StoreID       string
	StoreLat      float64
	StoreLng      float64
	DropLat       float64
	DropLng       float64
	Timeout       time.Duration
	JSON          bool
	Verbose       bool
}

func (c appConfig) StorePoint() point { return point{Lat: c.StoreLat, Lng: c.StoreLng} }

type app struct {
	cfg    appConfig
	client *Client
	issuer *tokenIssuer
}

func main() {
	cfg, secretFlag, envFile, err := parseFlags()
	if err != nil {
		fatal(err)
	}
	secret, err := readEnvKey(secretFlag, envFile)
	if err != nil {
		fatal(fmt.Errorf("%w (set %s in %s)", err, secretFlag, envFile))
	}

	a := &app{
		cfg:    cfg,
		client: newClient(cfg.Gateway),
		issuer: newTokenIssuer([]byte(secret)),
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx, cancel := context.WithTimeout(ctx, cfg.Timeout)
	defer cancel()

	if err := a.preflight(ctx); err != nil {
		fatal(err)
	}

	rep := &Report{Scenario: cfg.Scenario, Gateway: cfg.Gateway}
	a.run(ctx, rep)

	if cfg.JSON {
		_ = rep.writeJSON(os.Stdout)
	} else {
		rep.writeText(os.Stdout)
	}
	if _, failed := rep.summary(); failed > 0 {
		os.Exit(1)
	}
}

func parseFlags() (appConfig, string, string, error) {
	var cfg appConfig
	var riderPool, secretEnv, envFile string

	fs := flag.NewFlagSet("rider-qa", flag.ContinueOnError)
	scenario := fs.String("scenario", "full-trip", "full-trip | fleet-cascade | stacked-orders | chaos-guards")
	gateway := fs.String("gateway", "http://127.0.0.1:8080", "gateway base URL")
	riderPhone := fs.String("rider-phone", "", "phone of the active rider logged in on the physical phone")
	fs.StringVar(&riderPool, "rider-pool", "", "comma-separated phones of further ACTIVE riders (fleet scenarios)")
	customerPhone := fs.String("customer-phone", "", "phone of the QA customer account")
	sellerID := fs.String("seller-id", "", "seller id that owns --product-id (portal seller id)")
	productID := fs.String("product-id", "", "in-stock product id used to build orders")
	addressID := fs.String("address-id", "", "saved address id of the QA customer")
	storeID := fs.String("store-id", "", "store id that fulfils --product-id")
	storeLat := fs.Float64("store-lat", 12.9716, "store latitude (dispatch origin)")
	storeLng := fs.Float64("store-lng", 77.5946, "store longitude (dispatch origin)")
	dropLat := fs.Float64("drop-lat", 12.9610, "customer drop latitude")
	dropLng := fs.Float64("drop-lng", 77.6046, "customer drop longitude")
	timeout := fs.Duration("timeout", 10*time.Minute, "whole-run timeout")
	asJSON := fs.Bool("json", false, "emit the report as JSON")
	verbose := fs.Bool("verbose", false, "log every gateway call")
	fs.StringVar(&secretEnv, "jwt-secret-env", "SUPABASE_JWT_SECRET", "env var holding the gateway JWT secret")
	fs.StringVar(&envFile, "env-file", defaultEnvFile(), "gateway .env file to read the JWT secret from")
	if err := fs.Parse(os.Args[1:]); err != nil {
		return cfg, "", "", err
	}

	cfg = appConfig{
		Gateway: strings.TrimRight(*gateway, "/"), Scenario: *scenario,
		RiderPhone: normalizePhone(*riderPhone), CustomerPhone: normalizePhone(*customerPhone),
		SellerID: *sellerID, ProductID: *productID, AddressID: *addressID, StoreID: *storeID,
		StoreLat: *storeLat, StoreLng: *storeLng, DropLat: *dropLat, DropLng: *dropLng,
		Timeout: *timeout, JSON: *asJSON, Verbose: *verbose,
	}
	for _, p := range strings.Split(riderPool, ",") {
		if v := normalizePhone(p); v != "" {
			cfg.RiderPool = append(cfg.RiderPool, v)
		}
	}

	if err := validate(cfg); err != nil {
		return cfg, "", "", err
	}
	return cfg, secretEnv, envFile, nil
}

func defaultEnvFile() string {
	for _, candidate := range []string{".env", "../../.env"} {
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return ".env"
}

func validate(cfg appConfig) error {
	switch cfg.Scenario {
	case "full-trip", "fleet-cascade", "stacked-orders", "chaos-guards":
	default:
		return fmt.Errorf("unknown --scenario %q", cfg.Scenario)
	}
	if cfg.RiderPhone == "" {
		return fmt.Errorf("--rider-phone is required")
	}
	if cfg.CustomerPhone == "" {
		return fmt.Errorf("--customer-phone is required")
	}
	if cfg.SellerID == "" || cfg.ProductID == "" || cfg.AddressID == "" {
		return fmt.Errorf("--seller-id, --product-id and --address-id are required (they must belong together)")
	}
	if cfg.Scenario == "fleet-cascade" && len(cfg.RiderPool) < 3 {
		return fmt.Errorf("--rider-pool needs at least 3 active rider phones for fleet-cascade")
	}
	return nil
}

// preflight proves the gateway is reachable before a scenario pretends to test anything.
func (a *app) preflight(ctx context.Context) error {
	if _, e := a.client.do(ctx, "GET", "/health", "", nil); e != nil {
		return fmt.Errorf("gateway %s is not usable: %w", a.cfg.Gateway, e)
	}
	return nil
}

func (a *app) run(ctx context.Context, rep *Report) {
	target, err := a.loadRider(ctx, a.cfg.RiderPhone)
	if err != nil {
		rep.fail("rider account is active", err.Error())
		return
	}
	rep.pass("rider account is active", fmt.Sprintf("%s (%s, capacity %d)", target.Rider.FullName, target.Rider.VehicleType, target.Rider.MaxCapacity))

	switch a.cfg.Scenario {
	case "full-trip":
		a.fullTrip(ctx, rep, &target)
	case "stacked-orders":
		a.stackedOrders(ctx, rep, &target)
	case "chaos-guards":
		a.chaosGuards(ctx, rep, &target)
	case "fleet-cascade":
		riders := []*riderSession{&target}
		for _, phone := range a.cfg.RiderPool {
			if phone == target.Phone {
				continue
			}
			r, err := a.loadRider(ctx, phone)
			if err != nil {
				rep.fail("pool rider is active: "+phone, err.Error())
				return
			}
			riders = append(riders, &r)
		}
		a.fleetCascade(ctx, rep, riders)
	}
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "rider-qa:", err)
	os.Exit(2)
}
