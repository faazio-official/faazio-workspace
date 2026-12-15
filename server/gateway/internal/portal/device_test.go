package portal

import "testing"

// DeviceLabel is shown to a superadmin instead of the raw UA, so the coarse pair it produces is the
// contract: a browser and an OS where both are known, never an empty result for a real sign-in.
func TestDeviceLabel(t *testing.T) {
	cases := []struct{ name, ua, want string }{
		{
			name: "chrome on windows",
			ua:   "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
			want: "Chrome · Windows",
		},
		{
			name: "edge is not reported as chrome",
			ua:   "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
			want: "Edge · Windows",
		},
		{
			name: "safari on iphone",
			ua:   "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
			want: "Safari · iOS",
		},
		{
			name: "seller app on android",
			ua:   "okhttp/4.12.0",
			want: "Faazio app · Android",
		},
		{
			name: "seller app on android with platform token",
			ua:   "Faazio/1.0 (Android 14; Pixel 8)",
			want: "Faazio app · Android",
		},
		{
			name: "seller app on ios",
			ua:   "Faazio/1.0 CFNetwork/1498.700.2 Darwin/23.6.0",
			want: "Faazio app · iOS",
		},
		{
			name: "chrome in-app browser on iphone",
			ua:   "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1",
			want: "Chrome · iOS",
		},
		{
			name: "firefox on iphone",
			ua:   "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/126.0 Mobile/15E148 Safari/605.1.15",
			want: "Firefox · iOS",
		},
		{
			name: "edge on iphone",
			ua:   "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/126.0.2592.56 Mobile/15E148 Safari/605.1.15",
			want: "Edge · iOS",
		},
		{
			name: "android webview",
			ua:   "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.122 Mobile Safari/537.36",
			want: "WebView · Android",
		},
		{
			name: "blank stays blank so the console can label it",
			ua:   "",
			want: "",
		},
		{
			name: "opaque vendor UA still yields something readable",
			ua:   "curl/8.5.0",
			want: "Unknown device",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := DeviceLabel(tc.ua); got != tc.want {
				t.Fatalf("DeviceLabel(%q) = %q, want %q", tc.ua, got, tc.want)
			}
		})
	}
}
