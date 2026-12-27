package weather

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/geo"
)

type fakeCache struct {
	values  map[string][]byte
	ints    map[string]int64
	lastTTL time.Duration
}

func newFakeCache() *fakeCache {
	return &fakeCache{values: map[string][]byte{}, ints: map[string]int64{}}
}

func (f *fakeCache) GetJSON(_ context.Context, key string, dst any) bool {
	b, ok := f.values[key]
	if !ok {
		return false
	}
	return json.Unmarshal(b, dst) == nil
}

func (f *fakeCache) SetJSON(_ context.Context, key string, v any, ttl time.Duration) {
	f.lastTTL = ttl
	b, err := json.Marshal(v)
	if err == nil {
		f.values[key] = b
	}
}

func (f *fakeCache) Incr(_ context.Context, key string, _ time.Duration) (int64, error) {
	f.ints[key]++
	return f.ints[key], nil
}

func (f *fakeCache) GetInt(_ context.Context, key string) (int64, bool) {
	v, ok := f.ints[key]
	return v, ok
}

type fakeAPI struct {
	raining bool
	err     error
	calls   int
}

func (f *fakeAPI) Enabled() bool { return true }
func (f *fakeAPI) Raining(context.Context, float64, float64) (bool, error) {
	f.calls++
	return f.raining, f.err
}

type fakeUsage struct {
	calls int
}

func (f *fakeUsage) AddCall(context.Context, time.Time, string) error { f.calls++; return nil }
func (f *fakeUsage) Daily(context.Context, int) ([]UsageRow, error)   { return nil, nil }

func TestCheckerCachesOneCallPerWindow(t *testing.T) {
	cache := newFakeCache()
	api := &fakeAPI{raining: true}
	usage := &fakeUsage{}
	c := NewChecker(cache, api, usage, AnnualCallLimit)
	c.now = func() time.Time { return time.Date(2026, 6, 1, 10, 0, 0, 0, IST) }

	cell := geo.GeoCell(17.3850, 78.4867)
	raining, err := c.IsRaining(context.Background(), cell)
	if err != nil || !raining {
		t.Fatalf("first check = %v, %v; want true, nil", raining, err)
	}
	if api.calls != 1 || usage.calls != 1 {
		t.Fatalf("first check api/usage = %d/%d, want 1/1", api.calls, usage.calls)
	}
	if got := cache.ints["faazio:v1:weather:calls:2026-27"]; got != 1 {
		t.Fatalf("counter = %d, want 1", got)
	}

	if _, err := c.IsRaining(context.Background(), cell); err != nil {
		t.Fatal(err)
	}
	if api.calls != 1 || usage.calls != 1 {
		t.Fatalf("cached check api/usage = %d/%d, want 1/1", api.calls, usage.calls)
	}
}

func TestCheckerProviderErrorFailsAndLogs(t *testing.T) {
	cache := newFakeCache()
	api := &fakeAPI{err: errors.New("provider down")}
	var logs bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logs, &slog.HandlerOptions{Level: slog.LevelWarn}))
	c := NewChecker(cache, api, nil, AnnualCallLimit, logger)
	c.now = func() time.Time { return time.Date(2026, 6, 1, 10, 0, 0, 0, IST) }

	cell := geo.GeoCell(17.3850, 78.4867)
	raining, err := c.IsRaining(context.Background(), cell)
	if err == nil || raining {
		t.Fatalf("first check = %v, %v; want degraded error, false", raining, err)
	}
	if !errors.Is(err, contracts.ErrWeatherProviderUnavailable) {
		t.Fatalf("first check error must wrap ErrWeatherProviderUnavailable, got: %v", err)
	}
	if api.calls != 1 {
		t.Fatalf("provider calls = %d, want 1", api.calls)
	}
	if got := cache.ints["faazio:v1:weather:calls:2026-27"]; got != 1 {
		t.Fatalf("failed call must count against the budget, counter = %d", got)
	}

	// A provider failure is never fabricated as a dry verdict, but it IS remembered as degraded: the
	// next check fast-fails on the marker without re-hitting Weather Union (protects the FY budget).
	raining, err = c.IsRaining(context.Background(), cell)
	if err == nil || raining {
		t.Fatalf("recheck = %v, %v; want degraded error, false", raining, err)
	}
	if !errors.Is(err, contracts.ErrWeatherProviderUnavailable) {
		t.Fatalf("recheck error must wrap ErrWeatherProviderUnavailable, got: %v", err)
	}
	if api.calls != 1 {
		t.Fatalf("recheck must fast-fail on the degraded marker (no provider call): calls=%d", api.calls)
	}
	if got := cache.ints["faazio:v1:weather:calls:2026-27"]; got != 1 {
		t.Fatalf("fast-failed recheck must not burn budget again, counter = %d", got)
	}
	logged := logs.String()
	if !strings.Contains(logged, "weather_degraded") || !strings.Contains(logged, "provider down") {
		t.Fatalf("failure must be logged in detail, got: %s", logged)
	}
}

func TestCheckerProviderRecoversAfterDegradedMarkerExpires(t *testing.T) {
	cache := newFakeCache()
	api := &fakeAPI{err: errors.New("provider down")}
	c := NewChecker(cache, api, nil, AnnualCallLimit)
	c.now = func() time.Time { return time.Date(2026, 6, 1, 10, 0, 0, 0, IST) }

	cell := geo.GeoCell(12.9716, 77.5946)
	if _, err := c.IsRaining(context.Background(), cell); err == nil {
		t.Fatal("first check must fail degraded")
	}
	marker := "faazio:v1:weather:degraded:" + cell
	if b, ok := cache.values[marker]; !ok || string(b) != "true" {
		t.Fatalf("degraded marker must be cached on error, got %q ok=%v", b, ok)
	}

	// Simulate the 5-minute marker expiring while the provider recovers.
	delete(cache.values, marker)
	api.err = nil
	api.raining = true
	raining, err := c.IsRaining(context.Background(), cell)
	if err != nil || !raining {
		t.Fatalf("after marker expiry + recovery = %v, %v; want true, nil", raining, err)
	}
	if api.calls != 2 {
		t.Fatalf("recovered check must call the provider again, calls=%d", api.calls)
	}
}

func TestCheckerDisabledProviderFails(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logs, &slog.HandlerOptions{Level: slog.LevelWarn}))
	c := NewChecker(newFakeCache(), nil, nil, AnnualCallLimit, logger)
	cell := geo.GeoCell(13.0827, 80.2707)
	raining, err := c.IsRaining(context.Background(), cell)
	if err == nil || raining {
		t.Fatalf("disabled provider = %v, %v; want fail-closed error, false", raining, err)
	}
	if !errors.Is(err, contracts.ErrWeatherProviderNotConfigured) {
		t.Fatalf("disabled provider must wrap ErrWeatherProviderNotConfigured, got: %v", err)
	}
	if !strings.Contains(logs.String(), "provider not configured") {
		t.Fatalf("disabled-provider failure must be logged, got: %s", logs.String())
	}
}

func TestCheckerOverrideSkipsProvider(t *testing.T) {
	api := &fakeAPI{}
	c := NewChecker(newFakeCache(), api, nil, AnnualCallLimit)
	cell := geo.GeoCell(19.0760, 72.8777)
	c.SetOverride(context.Background(), cell, true)
	raining, err := c.IsRaining(context.Background(), cell)
	if err != nil || !raining {
		t.Fatalf("override = %v, %v; want true, nil", raining, err)
	}
	if api.calls != 0 {
		t.Fatalf("override must not call the provider, calls=%d", api.calls)
	}
}

func TestCheckerBudgetExhausted(t *testing.T) {
	cache := newFakeCache()
	cache.ints["faazio:v1:weather:calls:2026-27"] = 10
	api := &fakeAPI{raining: true}
	c := NewChecker(cache, api, nil, 10)
	c.now = func() time.Time { return time.Date(2026, 6, 1, 10, 0, 0, 0, IST) }

	cell := geo.GeoCell(28.6139, 77.2090)
	raining, err := c.IsRaining(context.Background(), cell)
	if err == nil || raining {
		t.Fatalf("exhausted budget = %v, %v; want fail-closed error, false", raining, err)
	}
	if !errors.Is(err, contracts.ErrWeatherBudgetExhausted) {
		t.Fatalf("exhausted budget must wrap ErrWeatherBudgetExhausted, got: %v", err)
	}
	if api.calls != 0 {
		t.Fatalf("exhausted budget must not call the provider: calls=%d", api.calls)
	}
}

func TestFinancialYear(t *testing.T) {
	cases := []struct {
		at   time.Time
		want string
	}{
		{time.Date(2026, 3, 31, 23, 0, 0, 0, IST), "2025-26"},
		{time.Date(2026, 4, 1, 0, 0, 0, 0, IST), "2026-27"},
		{time.Date(2027, 1, 15, 12, 0, 0, 0, IST), "2026-27"},
	}
	for _, c := range cases {
		if got := FinancialYear(c.at); got != c.want {
			t.Errorf("FinancialYear(%v) = %q, want %q", c.at, got, c.want)
		}
	}
}

func TestFinancialYearEndIsFuture(t *testing.T) {
	cases := []time.Time{
		time.Date(2026, 3, 31, 23, 0, 0, 0, IST),
		time.Date(2026, 4, 1, 0, 0, 0, 0, IST),
		time.Date(2027, 1, 15, 12, 0, 0, 0, IST),
	}
	for _, at := range cases {
		end := FinancialYearEnd(at)
		if !end.After(at) {
			t.Errorf("FinancialYearEnd(%v) = %v, want a future instant", at, end)
		}
		if end.Month() != time.April || end.Day() != 1 || end.Hour() != 0 {
			t.Errorf("FinancialYearEnd(%v) = %v, want Apr 1 00:00", at, end)
		}
	}
}

type fakeOverrideUsage struct {
	fakeUsage
	override Override
	found    bool
}

func (f *fakeOverrideUsage) ListOverrides(context.Context, bool) ([]Override, error) {
	if f.found {
		return []Override{f.override}, nil
	}
	return nil, nil
}
func (f *fakeOverrideUsage) CreateOverride(_ context.Context, o Override) (Override, error) {
	f.override = o
	f.found = true
	return o, nil
}
func (f *fakeOverrideUsage) RevertOverride(context.Context, string, string) error {
	f.found = false
	return nil
}
func (f *fakeOverrideUsage) ActiveOverride(_ context.Context, _ string, now time.Time) (Override, bool, error) {
	if !f.found {
		return Override{}, false, nil
	}
	if exp, err := time.Parse(time.RFC3339, f.override.ExpiresAt); err == nil && !now.Before(exp) {
		return Override{}, false, nil
	}
	return f.override, true, nil
}

func TestDBOverrideBeatsCacheAndKeepsLongTTL(t *testing.T) {
	now := time.Now().UTC()
	expires := now.Add(2 * time.Hour).UTC().Format(time.RFC3339)
	cache := newFakeCache()
	api := &fakeAPI{raining: false}
	usage := &fakeOverrideUsage{
		override: Override{ID: "wo-1", Mode: "MANUAL_OVERRIDE", ExpiresAt: expires, ActorID: "admin"},
		found:    true,
	}
	c := NewChecker(cache, api, usage, AnnualCallLimit)
	c.now = func() time.Time { return now }
	cell := geo.GeoCell(17.3850, 78.4867)
	raining, err := c.IsRaining(context.Background(), cell)
	if err != nil || !raining {
		t.Fatalf("DB override check = %v, %v; want true, nil", raining, err)
	}
	if api.calls != 0 {
		t.Fatalf("provider called %d times despite active DB override", api.calls)
	}
	if cache.lastTTL <= 30*time.Minute {
		t.Fatalf("cache TTL = %v, want > 30m for a 2h override", cache.lastTTL)
	}
}

func TestLegacyOverrideWritesDBAndCache(t *testing.T) {
	cache := newFakeCache()
	api := &fakeAPI{}
	usage := &fakeOverrideUsage{}
	c := NewChecker(cache, api, usage, AnnualCallLimit)
	c.now = func() time.Time { return time.Date(2026, 6, 1, 10, 0, 0, 0, IST) }
	c.SaveLegacyOverride(context.Background(), "cell-1", true, "admin")
	if !usage.found || usage.override.Mode != "MANUAL_OVERRIDE" {
		t.Fatalf("legacy override not persisted as MANUAL_OVERRIDE: %+v", usage.override)
	}
	var cached bool
	if !cache.GetJSON(context.Background(), "faazio:v1:weather:override:cell-1", &cached) || !cached {
		t.Fatal("legacy override did not update cache")
	}
}
