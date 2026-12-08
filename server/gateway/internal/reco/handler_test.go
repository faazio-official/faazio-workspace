package reco

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/storehours"
	"github.com/go-chi/chi/v5"
	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
)

func newTestRouter() http.Handler {
	r := chi.NewRouter()
	r.Use(authtest.Middleware())
	NewHandler(New(nil), NewService(New(nil), nil, nil)).Register(r) // nil Mongo: valid input reaches the repo and fails 500
	return r
}

func TestTrackValidatesInput(t *testing.T) {
	cases := []struct {
		name string
		body string
		want int
	}{
		{"missing productId", `{"event":"view"}`, http.StatusBadRequest},
		{"overlong productId", `{"productId":"` + strings.Repeat("x", 65) + `","event":"view"}`, http.StatusBadRequest},
		{"unsupported event", `{"productId":"md-1","event":"hack"}`, http.StatusBadRequest},
		{"valid input hits repo", `{"productId":"md-1","event":"cart_add"}`, http.StatusInternalServerError},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, "/events", strings.NewReader(tc.body))
			newTestRouter().ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d (body %s)", rec.Code, tc.want, rec.Body.String())
			}
		})
	}
}

// TestHomeLayoutDocumentRoundTrip pins what actually survives MongoDB. SaveHomeFor marshals
// sectionDoc/bannerDoc with bson and HomeFor decodes them back; any field a Studio publish writes
// but the document omits silently disappears on the next page load. This mirrors the driver's
// encode -> store -> decode path without needing a live Mongo.
func TestLayoutDistrictAliasesUseSameDocumentID(t *testing.T) {
	for _, alias := range []string{"", "global", " GLOBAL ", "all", "PAN_INDIA", "panindia", "india"} {
		if got := layoutID(alias); got != "home" {
			t.Errorf("layoutID(%q) = %q, want home", alias, got)
		}
	}
	if got := layoutID(" trichy "); got != "home:TRICHY" {
		t.Errorf("layoutID(trichy) = %q, want home:TRICHY", got)
	}
}

func TestHomeLayoutDocumentRoundTrip(t *testing.T) {
	keepVisible := false
	in := []contracts.SduiSection{{
		ID: "mainHero", Title: "Highlights", Subtitle: "Today", Accent: "#111827",
		Kind: "heroCarousel", TitleTa: "சிறப்பு", SeeAllLabel: "See all", SeeAllRoute: "/search",
		Sort: "newest", ActiveFrom: "00:00", ActiveTo: "23:59",
		ActiveWindows: []storehours.TimeSlot{{Start: "07:00", End: "10:00"}, {Start: "17:00", End: "21:00"}},
		MaxDistanceKm: 12.5, AllowSponsored: true, MaxAds: 2, SeeAllCategoryID: "sub_v3_fresh",
		DistrictIDs:   []string{"trichy", "chennai"},
		Preset:        map[string]any{"ratio": "7:2"},
		HideWhenEmpty: &keepVisible,
		ProductIDs:    []string{"p1"},
		StoreIDs:      []string{"s1"},
		Banners: []contracts.SduiBanner{{
			ID: "hb-1", Title: "Big Savings", Subtitle: "UP TO 50% OFF", Accent: "#FFF8D6",
			ImageURL: "https://img.example/new.jpg", Route: "faazio://mart",
			CouponCode: "SAVE50", ActiveFrom: "06:00", ActiveTo: "22:00",
		}},
		Chips:               []contracts.SduiChip{{ID: "chip-1", Label: "Snacks", Accent: "#1162D3", ProductIDs: []string{"p2"}}},
		TaxonomyCategoryIDs: []string{"sub_v3_fresh"},
	}}

	docs := sectionsToDoc(in)
	raw, err := bson.Marshal(bson.M{"sections": docs})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var stored layoutDoc
	if err := bson.Unmarshal(raw, &stored); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	out := sectionsFromDoc(stored)
	if len(out) != 1 {
		t.Fatalf("sections = %d, want 1", len(out))
	}
	got := out[0]
	if got.TitleTa != "சிறப்பு" || got.SeeAllLabel != "See all" || got.SeeAllRoute != "/search" {
		t.Errorf("copy fields lost: %+v", got)
	}
	if got.Sort != "newest" || got.ActiveFrom != "00:00" || got.ActiveTo != "23:59" {
		t.Errorf("schedule lost: sort %q window %q-%q", got.Sort, got.ActiveFrom, got.ActiveTo)
	}
	if len(got.ActiveWindows) != 2 || got.ActiveWindows[1].Start != "17:00" || got.ActiveWindows[1].End != "21:00" {
		t.Errorf("activeWindows lost: %+v", got.ActiveWindows)
	}
	if got.MaxDistanceKm != 12.5 || !got.AllowSponsored || got.MaxAds != 2 || got.SeeAllCategoryID != "sub_v3_fresh" {
		t.Errorf("rail knobs lost: distance %v sponsored %v ads %d category %q",
			got.MaxDistanceKm, got.AllowSponsored, got.MaxAds, got.SeeAllCategoryID)
	}
	if len(got.DistrictIDs) != 2 || got.DistrictIDs[0] != "trichy" {
		t.Errorf("districtIds lost: %v", got.DistrictIDs)
	}
	if got.Preset["ratio"] != "7:2" || got.Kind != "heroCarousel" {
		t.Errorf("kind/preset lost: %q %v", got.Kind, got.Preset)
	}
	if got.HideWhenEmpty == nil || *got.HideWhenEmpty {
		t.Errorf("hideWhenEmpty lost: %v", got.HideWhenEmpty)
	}
	if len(got.TaxonomyCategoryIDs) != 1 || got.TaxonomyCategoryIDs[0] != "sub_v3_fresh" {
		t.Errorf("taxonomyCategoryIds lost: %v", got.TaxonomyCategoryIDs)
	}
	if len(got.Banners) != 1 {
		t.Fatalf("banners = %d, want 1", len(got.Banners))
	}
	b := got.Banners[0]
	if b.ImageURL != "https://img.example/new.jpg" || b.Route != "faazio://mart" ||
		b.CouponCode != "SAVE50" || b.ActiveFrom != "06:00" || b.ActiveTo != "22:00" {
		t.Errorf("banner fields lost: %+v", b)
	}
	if len(got.Chips) != 1 || got.Chips[0].Label != "Snacks" {
		t.Errorf("chips lost: %+v", got.Chips)
	}
}

// TestHomeLayoutMongoPersistence runs the real SaveHomeFor -> HomeFor path against a live MongoDB.
// Set MONGO_TEST_URI (for example mongodb://127.0.0.1:27029) to run it; it creates and drops only
// its own throwaway database, so it can never touch a shared one.
func TestHomeLayoutMongoPersistence(t *testing.T) {
	uri := os.Getenv("MONGO_TEST_URI")
	if uri == "" {
		t.Skip("MONGO_TEST_URI not set")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	client, err := mongo.Connect(ctx, options.Client().ApplyURI(uri))
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	defer func() { _ = client.Disconnect(context.Background()) }()
	dbName := fmt.Sprintf("faazio_sdui_test_%d", time.Now().UnixNano())
	db := client.Database(dbName)
	defer func() { _ = db.Drop(context.Background()) }()
	repo := New(db)

	hero := func(img, title string) contracts.SduiSection {
		keepVisible := false
		return contracts.SduiSection{
			ID: "mainHero", Title: title, TitleTa: "சிறப்பு", Kind: "heroCarousel",
			Accent: "#111827", SeeAllLabel: "See all", SeeAllRoute: "/search",
			Sort: "newest", ActiveFrom: "00:00", ActiveTo: "23:59",
			DistrictIDs: []string{"trichy"}, Preset: map[string]any{"ratio": "7:2"},
			HideWhenEmpty:       &keepVisible,
			TaxonomyCategoryIDs: []string{"sub_v3_fresh"},
			ProductIDs:          []string{}, StoreIDs: []string{},
			Banners: []contracts.SduiBanner{{
				ID: "hb-1", Title: "Big Savings", ImageURL: img, Route: "faazio://mart",
				CouponCode: "SAVE50", ActiveFrom: "06:00", ActiveTo: "22:00",
			}},
		}
	}

	if _, err := repo.SaveHomeFor(ctx, "trichy", []contracts.SduiSection{hero("https://img.example/old.jpg", "Old")}); err != nil {
		t.Fatalf("first save: %v", err)
	}
	if _, err := repo.SaveHomeFor(ctx, "trichy", []contracts.SduiSection{hero("https://img.example/new.jpg", "New")}); err != nil {
		t.Fatalf("second save: %v", err)
	}

	got, _, err := repo.HomeFor(ctx, "trichy")
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if len(got) != 1 || len(got[0].Banners) != 1 {
		t.Fatalf("stored sections = %+v", got)
	}
	s := got[0]
	b := s.Banners[0]
	if b.ImageURL != "https://img.example/new.jpg" || s.Title != "New" {
		t.Fatalf("reloaded poster = %q / %q, want the second publish", b.ImageURL, s.Title)
	}
	if s.TitleTa != "சிறப்பு" || s.SeeAllLabel != "See all" || s.SeeAllRoute != "/search" ||
		s.Sort != "newest" || s.ActiveFrom != "00:00" || s.ActiveTo != "23:59" {
		t.Errorf("copy/schedule lost through Mongo: %+v", s)
	}
	if len(s.DistrictIDs) != 1 || s.DistrictIDs[0] != "trichy" {
		t.Errorf("districtIds lost through Mongo: %v", s.DistrictIDs)
	}
	if s.Preset["ratio"] != "7:2" || len(s.TaxonomyCategoryIDs) != 1 {
		t.Errorf("preset/taxonomy lost through Mongo: %v %v", s.Preset, s.TaxonomyCategoryIDs)
	}
	if b.Route != "faazio://mart" || b.CouponCode != "SAVE50" || b.ActiveTo != "22:00" {
		t.Errorf("banner fields lost through Mongo: %+v", b)
	}

	// The scope isolation the studio relies on: the global document is untouched by a district save.
	if global, _, err := repo.Home(ctx); err != nil || len(global) != 0 {
		t.Errorf("global home changed by a district save: %d, %v", len(global), err)
	}
}

// TestLayoutIDIsCaseFolded pins the document id a Home layout resolves to: Mongo ids are
// case-sensitive, so a lowercase caller must not read a different document than the one the
// uppercase admin scope wrote.
func TestLayoutIDIsCaseFolded(t *testing.T) {
	cases := map[string]string{
		"":         "home",
		"  ":       "home",
		"TRICHY":   "home:TRICHY",
		"trichy":   "home:TRICHY",
		" trichy ": "home:TRICHY",
	}
	for in, want := range cases {
		if got := layoutID(in); got != want {
			t.Errorf("layoutID(%q) = %q, want %q", in, got, want)
		}
	}
}
