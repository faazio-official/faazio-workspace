package catalog

import (
	"reflect"
	"testing"
)

// fakeSellerRow satisfies sellerProductScanner without a database: it zeroes every destination and
// then fills only the two image columns the projection under test touches (image_url, image_key are
// the 12th and 13th destinations of scanSellerProduct).
type fakeSellerRow struct {
	imageURL   string
	imageKey   string
	pricePaisa int64
	mrpPaisa   *int64
	storeName  string
	sellerName string
}

func (f fakeSellerRow) Scan(dest ...any) error {
	for _, d := range dest {
		reflect.ValueOf(d).Elem().Set(reflect.Zero(reflect.TypeOf(d).Elem()))
	}
	*(dest[7].(*int64)) = f.pricePaisa
	*(dest[11].(*string)) = f.imageURL
	*(dest[12].(*string)) = f.imageKey
	*(dest[26].(**int64)) = f.mrpPaisa
	*(dest[43].(*string)) = f.storeName
	*(dest[44].(*string)) = f.sellerName
	return nil
}

func TestScanSellerProductKeepsExactPaisaAndPartyNames(t *testing.T) {
	mrp := int64(24950)
	got, err := scanSellerProduct(fakeSellerRow{
		pricePaisa: 19950,
		mrpPaisa:   &mrp,
		storeName:  "Anna Nagar Mart",
		sellerName: "Ravi Kumar",
	}, "")
	if err != nil {
		t.Fatalf("scanSellerProduct: %v", err)
	}
	if got.PricePaisa != 19950 || got.Price != 199 {
		t.Errorf("price = %d paisa / %d rupees, want 19950 / 199", got.PricePaisa, got.Price)
	}
	if got.MrpPaisa != 24950 || got.Mrp != 249 {
		t.Errorf("mrp = %d paisa / %d rupees, want 24950 / 249", got.MrpPaisa, got.Mrp)
	}
	if got.StoreName != "Anna Nagar Mart" || got.SellerName != "Ravi Kumar" {
		t.Errorf("party = %q / %q, want store and seller names", got.StoreName, got.SellerName)
	}
}

func TestScanSellerProductResolvesImageKeyToCDN(t *testing.T) {
	const cdn = "https://img.example.test"
	cases := []struct {
		name     string
		imageURL string
		imageKey string
		cdnBase  string
		wantURL  string
		wantKey  string
	}{
		{
			name:     "key with empty url becomes a displayable CDN url",
			imageKey: "media/46/photo.webp",
			cdnBase:  cdn,
			wantURL:  cdn + "/media/46/photo.webp",
			wantKey:  "media/46/photo.webp",
		},
		{
			name:     "legacy absolute url is left untouched",
			imageURL: "https://legacy.example.test/p.jpg",
			imageKey: "media/46/photo.webp",
			cdnBase:  cdn,
			wantURL:  "https://legacy.example.test/p.jpg",
			wantKey:  "media/46/photo.webp",
		},
		{
			name:     "no cdn base leaves the projection as stored",
			imageKey: "media/46/photo.webp",
			wantURL:  "",
			wantKey:  "media/46/photo.webp",
		},
		{
			name:    "no key and no url stays empty",
			cdnBase: cdn,
			wantURL: "",
			wantKey: "",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := scanSellerProduct(fakeSellerRow{imageURL: tc.imageURL, imageKey: tc.imageKey}, tc.cdnBase)
			if err != nil {
				t.Fatalf("scanSellerProduct: %v", err)
			}
			if got.ImageURL != tc.wantURL {
				t.Errorf("ImageURL = %q, want %q", got.ImageURL, tc.wantURL)
			}
			if got.ImageKey != tc.wantKey {
				t.Errorf("ImageKey = %q, want %q", got.ImageKey, tc.wantKey)
			}
		})
	}
}
