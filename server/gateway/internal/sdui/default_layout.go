package sdui

import (
	_ "embed"
	"encoding/json"
	"errors"

	"github.com/faazio/server/gateway/internal/contracts"
)

// defaultLayoutJSON is the shipped MAIN_HOME layout — the same document as
// server/supabase/seed/mongo/sdui_layouts.json. It is embedded so
// POST /admin/sdui/home/reset-default restores the 1:1 screen from the layout the apps were built
// against, instead of depending on the current Mongo document.
//
//go:embed default_layout.json
var defaultLayoutJSON []byte

// sectionMeta is the shipped headline/CTA/sort copy for one default MAIN_HOME block.
type sectionMeta struct {
	TitleTa     string
	SeeAllLabel string
	SeeAllRoute string
	Sort        string
}

// defaultSectionMeta carries the shipped Tamil headline, see-all CTA and sort rule for each default
// block. It lives here rather than in the JSON literal so validSections enforces every value and one
// place documents what the default screen says. Reset-default applies it to the embedded structure.
var defaultSectionMeta = map[string]sectionMeta{
	"adBanner":             {TitleTa: "சலுகைகள்"},
	"hotBrandDeals":        {TitleTa: "பிராண்ட் டீல்கள்", SeeAllLabel: "See all", SeeAllRoute: "faazio://mart/deals"},
	"coinsPromo":           {TitleTa: "காசின்ஸ் சேமிப்பு"},
	"dealsOfDay":           {TitleTa: "இன்றைய டீல்கள்", SeeAllLabel: "See all", SeeAllRoute: "faazio://mart/deals", Sort: "discount"},
	"diningSpecials":       {TitleTa: "டைனிங் ஸ்பெஷல்", SeeAllLabel: "See all", SeeAllRoute: "faazio://food/specials", Sort: "top_rated"},
	"sponsoredRail":        {TitleTa: "ஸ்பான்சர் செய்திகள்"},
	"mostRatedDining":      {TitleTa: "அதிக மதிப்பீட்டு உணவகங்கள்", SeeAllLabel: "See all", SeeAllRoute: "faazio://food/restaurants", Sort: "top_rated"},
	"nearbyOffers":         {TitleTa: "அருகிலுள்ள சலுகைகள்", SeeAllLabel: "See all", SeeAllRoute: "faazio://mart/nearby", Sort: "discount"},
	"mens":                 {TitleTa: "ஆண்கள்", SeeAllLabel: "See all", SeeAllRoute: "faazio://mart/category/mens", Sort: "newest"},
	"womens":               {TitleTa: "பெண்கள்", SeeAllLabel: "See all", SeeAllRoute: "faazio://mart/category/womens", Sort: "newest"},
	"childrens":            {TitleTa: "குழந்தைகள்", SeeAllLabel: "See all", SeeAllRoute: "faazio://mart/category/childrens", Sort: "newest"},
	"hairSkinCare":         {TitleTa: "முடி மற்றும் சரும பராமரிப்பு", SeeAllLabel: "See all", SeeAllRoute: "faazio://mart/category/hair-skin-care", Sort: "newest"},
	"filterFeed":           {TitleTa: "விரைவாக தேடு"},
	"recentlyViewedMart":   {TitleTa: "சமீபத்தில் பார்த்தவை", SeeAllRoute: "faazio://mart/recent", Sort: "newest"},
	"recentlyViewedFood":   {TitleTa: "சமீபத்தில் பார்த்தவை", SeeAllRoute: "faazio://food/recent", Sort: "newest"},
	"recentlyViewedPharma": {TitleTa: "சமீபத்தில் பார்த்தவை", SeeAllRoute: "faazio://pharma/recent", Sort: "newest"},
	"foodSpecials":         {TitleTa: "இன்றைய ஸ்பெஷல்", SeeAllLabel: "See all", SeeAllRoute: "faazio://food/specials", Sort: "top_rated"},
	"mostRatedVenues":      {TitleTa: "அதிக மதிப்பீட்டு இடங்கள்", SeeAllLabel: "See all", SeeAllRoute: "faazio://food/restaurants", Sort: "top_rated"},
	"pharmaPopular":        {TitleTa: "பிரபல மருந்துகள்", SeeAllLabel: "See all", SeeAllRoute: "faazio://pharma/popular", Sort: "newest"},
	"pharmaEssentials":     {TitleTa: "அத்தியாவசிய மருந்துகள்", SeeAllLabel: "See all", SeeAllRoute: "faazio://pharma/essentials", Sort: "price_asc"},
}

// applyDefaultMeta fills the shipped headline/CTA/sort copy on sections that leave it empty. An
// authored value always wins, so a layout that already sets a field keeps it.
func applyDefaultMeta(sections []contracts.SduiSection) {
	for i := range sections {
		meta, ok := defaultSectionMeta[sections[i].ID]
		if !ok {
			continue
		}
		if sections[i].TitleTa == "" {
			sections[i].TitleTa = meta.TitleTa
		}
		if sections[i].SeeAllLabel == "" {
			sections[i].SeeAllLabel = meta.SeeAllLabel
		}
		if sections[i].SeeAllRoute == "" {
			sections[i].SeeAllRoute = meta.SeeAllRoute
		}
		if sections[i].Sort == "" {
			sections[i].Sort = meta.Sort
		}
	}
}

// defaultHomeSections decodes and validates the embedded layout. A decode or validation failure is a
// release defect, not a runtime condition: the endpoint reports it instead of writing a broken layout.
func defaultHomeSections() ([]contracts.SduiSection, error) {
	var doc struct {
		Sections []contracts.SduiSection `json:"sections"`
	}
	if err := json.Unmarshal(defaultLayoutJSON, &doc); err != nil {
		return nil, err
	}
	applyDefaultMeta(doc.Sections)
	if !validSections(doc.Sections) {
		return nil, errors.New("sdui: default layout is invalid")
	}
	return doc.Sections, nil
}
