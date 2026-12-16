package portal

import (
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// request builds a bare request whose client IP resolves through the proxy chain exactly as the
// gateway sees it on Render (Cloudflare in front).
func telemetryRequest(method, target string) *http.Request {
	r := httptest.NewRequest(method, target, nil)
	r.RemoteAddr = "10.0.0.5:1234"
	r.Header.Set("CF-Connecting-IP", "103.48.197.24")
	return r
}

// The Android seller shell sends its structured telemetry header; the gateway must record the
// shell kind, model, OS, app identity, install fingerprint and the masked IP.
func TestCollectDeviceFromShellHeader(t *testing.T) {
	payload := `{"clientKind":"ANDROID_SHELL","deviceModel":"Samsung SM-S918B","osInfo":"Android 15","browserOrApp":"Faazio Seller App","deviceId":"3f8a2b1c-9d4e-4f5a-8b7c-2d1e0f9a8b7c"}`
	r := telemetryRequest(http.MethodPost, "/auth/portal/login")
	r.Header.Set("X-Faazio-Device", base64.StdEncoding.EncodeToString([]byte(payload)))
	r.Header.Set("User-Agent", "Mozilla/5.0 (Linux; Android 15; SM-S918B; wv) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36 FaazioSellerShell/1.0")

	d := CollectDevice(r)
	if d.ClientKind != ClientKindAndroidShell {
		t.Fatalf("clientKind = %q, want ANDROID_SHELL", d.ClientKind)
	}
	if d.DeviceModel != "Samsung SM-S918B" || d.OSInfo != "Android 15" {
		t.Fatalf("model/os = %q/%q", d.DeviceModel, d.OSInfo)
	}
	if d.BrowserOrApp != "Faazio Seller App" {
		t.Fatalf("browserOrApp = %q", d.BrowserOrApp)
	}
	if d.Fingerprint != "3f8a2b1c-9d4e-4f5a-8b7c-2d1e0f9a8b7c" {
		t.Fatalf("fingerprint = %q", d.Fingerprint)
	}
	if d.IPMasked != "103.48.xx.xx" {
		t.Fatalf("ipMasked = %q", d.IPMasked)
	}
	if !strings.Contains(d.Label, "Samsung SM-S918B") || !strings.Contains(d.Label, "Android 15") || !strings.HasSuffix(d.Label, "(App)") {
		t.Fatalf("label = %q", d.Label)
	}
}

// A raw (non-base64) JSON header must work too, and a browser header + Chrome UA must produce the
// "Chrome 131 · Windows" form with the WEB_BROWSER kind.
func TestCollectDeviceBrowser(t *testing.T) {
	r := telemetryRequest(http.MethodPost, "/auth/portal/login")
	r.Header.Set("X-Faazio-Device", `{"clientKind":"WEB_BROWSER","deviceId":"a1b2c3d4"}`)
	r.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	r.Header.Set("Sec-CH-UA-Model", `"Desktop Chrome"`)

	d := CollectDevice(r)
	if d.ClientKind != ClientKindWebBrowser {
		t.Fatalf("clientKind = %q", d.ClientKind)
	}
	if d.DeviceModel != "Desktop Chrome" {
		t.Fatalf("model = %q", d.DeviceModel)
	}
	if d.BrowserOrApp != "Chrome 131" {
		t.Fatalf("browserOrApp = %q", d.BrowserOrApp)
	}
	if !strings.Contains(d.Label, "Chrome 131") || strings.HasSuffix(d.Label, "(App)") {
		t.Fatalf("label = %q", d.Label)
	}
}

// No header at all: the kind is classified from the UA, the OS and browser from its tokens. An
// Android WebView (in-app browser) is a browser surface — only the FaazioSellerShell token or the
// app's okhttp stack reads as the native shell.
func TestCollectDeviceFromUAOnly(t *testing.T) {
	r := telemetryRequest(http.MethodPost, "/auth/portal/login")
	r.Header.Set("User-Agent", "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.122 Mobile Safari/537.36")

	d := CollectDevice(r)
	if d.ClientKind != ClientKindWebBrowser {
		t.Fatalf("webview kind = %q, want WEB_BROWSER", d.ClientKind)
	}
	if d.OSInfo != "Android 14" || d.BrowserOrApp != "Chrome 126" {
		t.Fatalf("os/app = %q/%q", d.OSInfo, d.BrowserOrApp)
	}
}

// The iOS app's bare CFNetwork UA (no Mozilla token) is the IOS_SHELL signature; desktop Safari on
// a Mac, which also carries Darwin strings inside a Mozilla UA, stays a browser.
func TestCollectDeviceIOSAndMac(t *testing.T) {
	ios := telemetryRequest(http.MethodPost, "/auth/portal/login")
	ios.Header.Set("User-Agent", "Faazio/1.0 CFNetwork/1498.700.2 Darwin/23.6.0")
	if got := CollectDevice(ios).ClientKind; got != ClientKindIOSShell {
		t.Fatalf("ios kind = %q", got)
	}

	mac := telemetryRequest(http.MethodPost, "/auth/portal/login")
	mac.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15")
	d := CollectDevice(mac)
	if d.ClientKind != ClientKindWebBrowser {
		t.Fatalf("mac kind = %q", d.ClientKind)
	}
	if d.OSInfo != "macOS" || d.BrowserOrApp != "Safari 17" {
		t.Fatalf("mac os/app = %q/%q", d.OSInfo, d.BrowserOrApp)
	}
}

// A malicious or oversized header must never crash or overflow the columns.
func TestCollectDeviceHeaderGuardrails(t *testing.T) {
	r := telemetryRequest(http.MethodPost, "/auth/portal/login")
	r.Header.Set("User-Agent", "Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36")
	r.Header.Set("X-Faazio-Device", strings.Repeat("x", 3000))
	if got := CollectDevice(r); got.ClientKind != ClientKindWebBrowser {
		t.Fatalf("oversized header kind = %q", got.ClientKind)
	}

	r2 := telemetryRequest(http.MethodPost, "/auth/portal/login")
	r2.Header.Set("X-Faazio-Device", "not-json-at-all")
	if got := CollectDevice(r2); got.DeviceModel != "" || got.Fingerprint != "" {
		t.Fatalf("malformed header leaked values: %+v", got)
	}

	r3 := telemetryRequest(http.MethodPost, "/auth/portal/login")
	r3.Header.Set("X-Faazio-Device", `{"clientKind":"PWN_SHELL","deviceModel":"<script>alert(1)</script>"}`)
	d := CollectDevice(r3)
	if d.ClientKind != ClientKindWebBrowser { // unknown kind falls back to the UA verdict
		t.Fatalf("unknown kind = %q", d.ClientKind)
	}
	if d.DeviceModel != "<script>alert(1)</script>" {
		t.Fatalf("model must pass through capped, got %q", d.DeviceModel)
	}
}

func TestMaskIP(t *testing.T) {
	cases := []struct{ in, want string }{
		{"103.48.197.24", "103.48.xx.xx"},
		{" 198.51.100.7 ", "198.51.xx.xx"},
		{"2a03:2880:f101:83::1", "2a03:2880::xxxx"},
		{"", ""},
		{"not-an-ip", ""},
	}
	for _, tc := range cases {
		if got := maskIP(tc.in); got != tc.want {
			t.Fatalf("maskIP(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// The raw client IP must never appear in any recorded field.
func TestCollectDeviceNeverRecordsRawIP(t *testing.T) {
	r := telemetryRequest(http.MethodPost, "/auth/portal/login")
	r.Header.Set("User-Agent", "Mozilla/5.0 Chrome/131 Safari/537.36")
	d := CollectDevice(r)
	for _, field := range []string{d.Label, d.IPMasked, d.DeviceModel, d.OSInfo, d.BrowserOrApp} {
		if strings.Contains(field, "103.48.197") {
			t.Fatalf("raw IP leaked into %q", field)
		}
	}
}
