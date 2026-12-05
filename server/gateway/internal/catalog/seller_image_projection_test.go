package catalog

import (
	"reflect"
	"testing"
)

// fakeSellerRow satisfies sellerProductScanner without a database: it zeroes every destination and
// then fills only the two image columns the projection under test touches (image_url, image_key are
// the 12th and 13th destinations of scanSellerProduct).
type fakeSellerRow struct {
	imageURL string
	imageKey string
}

func (f fakeSellerRow) Scan(dest ...any) error {
	for _, d := range dest {
		reflect.ValueOf(d).Elem().Set(reflect.Zero(reflect.TypeOf(d).Elem()))
	}
	*(dest[11].(*string)) = f.imageURL
	*(dest[12].(*string)) = f.imageKey
	return nil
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
