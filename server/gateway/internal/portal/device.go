package portal

import (
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// Client kinds recorded on a portal session (0237). The Android/iOS seller shells and every admin
// browser are told apart so the devices board can render "Android App" vs "Web Browser".
const (
	ClientKindAndroidShell = "ANDROID_SHELL"
	ClientKindIOSShell     = "IOS_SHELL"
	ClientKindWebBrowser   = "WEB_BROWSER"
)

// Device is the telemetry a sign-in or rotation records on its session row. Every field is capped
// client-controlled text — no raw IP, no raw User-Agent, no hardware serial — so a malicious header
// can only ever pollute its own row's display label.
type Device struct {
	ClientKind   string
	DeviceModel  string
	OSInfo       string
	BrowserOrApp string
	Fingerprint  string
	IPMasked     string
	Label        string
}

// isShell reports whether the telemetry names one of the native shells.
func (d Device) isShell() bool {
	return d.ClientKind == ClientKindAndroidShell || d.ClientKind == ClientKindIOSShell
}

// deviceHeader is the client-collected telemetry header the Next.js portal proxy forwards
// (base64 of a JSON object, or the raw JSON). Values are length-capped in parseDeviceHeader.
const deviceHeader = "X-Faazio-Device"

// Caps bound every client-supplied string before it reaches the database.
const (
	maxModelLen = 120
	maxOSLen    = 60
	maxAppLen   = 80
	maxFPIDLen  = 64
	maxLabelLen = 160
)

// devicePayload is the JSON body of X-Faazio-Device.
type devicePayload struct {
	ClientKind   string `json:"clientKind"`
	DeviceModel  string `json:"deviceModel"`
	OSInfo       string `json:"osInfo"`
	BrowserOrApp string `json:"browserOrApp"`
	DeviceID     string `json:"deviceId"`
}

// CollectDevice merges the X-Faazio-Device header (native shell or browser collector) with the
// Sec-CH-UA client hints and the User-Agent, plus the masked client IP, into one Device.
func CollectDevice(r *http.Request) Device {
	d := Device{IPMasked: maskIP(clientIP(r))}
	if payload := parseDeviceHeader(r.Header.Get(deviceHeader)); payload != nil {
		d.ClientKind = payload.ClientKind
		d.DeviceModel = payload.DeviceModel
		d.OSInfo = payload.OSInfo
		d.BrowserOrApp = payload.BrowserOrApp
		d.Fingerprint = payload.DeviceID
	}
	switch d.ClientKind {
	case ClientKindAndroidShell, ClientKindIOSShell, ClientKindWebBrowser:
	default:
		// Missing or unknown kind: classify from the UA before falling back to a browser.
		d.ClientKind = clientKindFromUA(r.UserAgent())
	}

	// Fill gaps from the client hints / UA. Header values win; hints never overwrite them.
	ua := r.UserAgent()
	if d.DeviceModel == "" {
		d.DeviceModel = clean(hintModel(r), maxModelLen)
	}
	if d.OSInfo == "" {
		d.OSInfo = clean(hintOS(r, ua), maxOSLen)
	}
	if d.BrowserOrApp == "" {
		d.BrowserOrApp = clean(hintApp(ua, d.ClientKind), maxAppLen)
	}
	d.Label = buildLabel(d, ua)
	return d
}

// parseDeviceHeader decodes X-Faazio-Device: base64(JSON) or raw JSON. Anything malformed is
// ignored — the UA fallbacks then fill the row.
func parseDeviceHeader(value string) *devicePayload {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 2048 {
		return nil
	}
	raw := value
	if decoded, err := base64.StdEncoding.DecodeString(value); err == nil && looksJSON(decoded) {
		raw = string(decoded)
	}
	var payload devicePayload
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		return nil
	}
	payload.ClientKind = strings.ToUpper(strings.TrimSpace(payload.ClientKind))
	payload.DeviceModel = clean(payload.DeviceModel, maxModelLen)
	payload.OSInfo = clean(payload.OSInfo, maxOSLen)
	payload.BrowserOrApp = clean(payload.BrowserOrApp, maxAppLen)
	payload.DeviceID = clean(payload.DeviceID, maxFPIDLen)
	if payload.ClientKind == "" && (payload.DeviceModel != "" || payload.OSInfo != "" || payload.DeviceID != "") {
		payload.ClientKind = ClientKindWebBrowser
	}
	return &payload
}

func looksJSON(b []byte) bool {
	for _, c := range b {
		if c == ' ' || c == '\t' || c == '\r' || c == '\n' {
			continue
		}
		return c == '{'
	}
	return false
}

// clean strips control characters and caps the length; an all-whitespace value is empty.
func clean(value string, max int) string {
	value = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, strings.TrimSpace(value))
	if value == "-" || value == `""` {
		return ""
	}
	if len(value) > max {
		return value[:max]
	}
	return value
}

// clientKindFromUA classifies a User-Agent the shell did not label. The native shells are detected
// by their applicationNameForUserAgent token ("FaazioSellerShell/1.0"), the seller app's okhttp
// stack, or the bare CFNetwork/Darwin signature of the iOS app. An Android WebView in-app browser
// ("; wv") is a browser surface, not the shell.
func clientKindFromUA(ua string) string {
	ua = strings.TrimSpace(ua)
	if ua == "" {
		return ClientKindWebBrowser
	}
	lower := strings.ToLower(ua)
	switch {
	case strings.Contains(ua, "FaazioSellerShell"), strings.Contains(lower, "okhttp"):
		return ClientKindAndroidShell
	case strings.Contains(ua, "CFNetwork"), strings.Contains(ua, "Darwin"):
		// Desktop Safari/Chrome on a Mac also build on Darwin, but only the bare app UA (no
		// "Mozilla" product token) carries CFNetwork first — that is the iOS app.
		if !strings.Contains(ua, "Mozilla") {
			return ClientKindIOSShell
		}
	}
	return ClientKindWebBrowser
}

// hintModel reads Sec-CH-UA-Model ("SM-S918B"). Chrome only sends it after an
// Accept-CH/Permissions-Policy opt-in, so an empty answer is the common case. The header quotes
// every value; strip them so the stored model is the bare string.
func hintModel(r *http.Request) string {
	model := strings.TrimSpace(strings.Trim(r.Header.Get("Sec-CH-UA-Model"), `"`))
	if model != "" && model != `""` {
		return model
	}
	return ""
}

// hintOS prefers the platform client hints (Sec-CH-UA-Platform + -Platform-Version) and falls
// back to parsing the UA's OS tokens.
func hintOS(r *http.Request, ua string) string {
	platform := strings.TrimSpace(strings.Trim(r.Header.Get("Sec-CH-UA-Platform"), `"`))
	version := strings.TrimSpace(r.Header.Get("Sec-CH-UA-Platform-Version"))
	if platform != "" {
		if version != "" {
			return platform + " " + version
		}
		return platform
	}
	return osFromUA(ua)
}

var (
	androidOSRe = regexp.MustCompile(`Android (\d+)`)
	iOSOSRe     = regexp.MustCompile(`(?:iPhone|iPad).*OS (\d+)_(\d+)`)
	macOSRe     = regexp.MustCompile(`Mac OS X ([\d_]+)`)
)

// osFromUA maps the UA's OS tokens to the display form ("Android 15", "iOS 18.1", "Windows",
// "macOS"). The Windows NT → 10/11 split is ambiguous, so the plain "Windows" is kept.
func osFromUA(ua string) string {
	if m := androidOSRe.FindStringSubmatch(ua); m != nil {
		return "Android " + m[1]
	}
	if m := iOSOSRe.FindStringSubmatch(ua); m != nil {
		return "iOS " + m[1] + "." + m[2]
	}
	if strings.Contains(ua, "Macintosh") || strings.Contains(ua, "Mac OS X") {
		if m := macOSRe.FindStringSubmatch(ua); m != nil {
			version := strings.ReplaceAll(m[1], "_", ".")
			major, _, _ := strings.Cut(version, ".")
			if n, err := strconv.Atoi(major); err == nil && n >= 11 {
				return "macOS " + strconv.Itoa(n-10) // Darwin 20 ≙ macOS 11 and onwards
			}
			return "macOS " + version
		}
		return "macOS"
	}
	if strings.Contains(ua, "Windows") {
		return "Windows"
	}
	if strings.Contains(ua, "CrOS") {
		return "ChromeOS"
	}
	if strings.Contains(ua, "Linux") {
		return "Linux"
	}
	return ""
}

// hintApp names the client: the native shell's app identity, otherwise the browser + major
// version ("Chrome 131").
func hintApp(ua, clientKind string) string {
	if clientKind == ClientKindAndroidShell || clientKind == ClientKindIOSShell {
		return "Faazio Seller App"
	}
	return browserVersion(ua)
}

var browserVersionRes = []struct {
	re  *regexp.Regexp
	fix func([]string) string
}{
	{regexp.MustCompile(`Edg(?:eOS|A)?/(\d+)`), func(m []string) string { return "Edge " + m[1] }},
	{regexp.MustCompile(`OPR/(\d+)`), func(m []string) string { return "Opera " + m[1] }},
	{regexp.MustCompile(`SamsungBrowser/(\d+)`), func(m []string) string { return "Samsung Internet " + m[1] }},
	{regexp.MustCompile(`Firefox/(\d+)`), func(m []string) string { return "Firefox " + m[1] }},
	{regexp.MustCompile(`FxiOS/(\d+)`), func(m []string) string { return "Firefox " + m[1] }},
	{regexp.MustCompile(`CriOS/(\d+)`), func(m []string) string { return "Chrome " + m[1] }},
	{regexp.MustCompile(`Chrome/(\d+)`), func(m []string) string { return "Chrome " + m[1] }},
	{regexp.MustCompile(`Version/(\d+)`), func(m []string) string { return "Safari " + m[1] }},
}

// browserVersion returns "Browser Major" for the first UA token that matches, preferring the
// iOS-variant tokens over the shared Chrome one (a CriOS UA also carries "Chrome/").
func browserVersion(ua string) string {
	if ua == "" {
		return ""
	}
	for _, entry := range browserVersionRes {
		if m := entry.re.FindStringSubmatch(ua); m != nil {
			return entry.fix(m)
		}
	}
	return ""
}

// buildLabel turns the telemetry into the one-line form the devices board shows: the model where
// the platform exposes one ("Samsung SM-S918B · Android 15 · Faazio Seller App"), else the browser
// pair ("Chrome 131 · Windows 11"), else the legacy coarse label.
func buildLabel(d Device, ua string) string {
	parts := make([]string, 0, 3)
	if d.DeviceModel != "" {
		parts = append(parts, d.DeviceModel)
	} else if d.isShell() {
		parts = append(parts, "Mobile")
	}
	if d.OSInfo != "" {
		parts = append(parts, d.OSInfo)
	}
	if d.BrowserOrApp != "" {
		parts = append(parts, d.BrowserOrApp)
	}
	label := strings.Join(parts, " · ")
	if label == "" {
		// No telemetry at all: keep the coarse UA pair so the row still reads as a device.
		label = DeviceLabel(ua)
	} else if d.isShell() {
		label += " (App)"
	}
	if len(label) > maxLabelLen {
		label = label[:maxLabelLen]
	}
	return label
}

// maskIP keeps only the network prefix of the client IP for display: IPv4 keeps its first two
// octets ("103.48.xx.xx"), IPv6 keeps the first two groups ("2a03:2880::xxxx"). No raw IP is
// stored beyond ip_hash (0032), and nothing here resolves back to a subscriber.
func maskIP(ip string) string {
	ip = strings.TrimSpace(ip)
	if ip == "" {
		return ""
	}
	parsed := net.ParseIP(ip)
	if parsed == nil {
		return ""
	}
	if v4 := parsed.To4(); v4 != nil {
		octets := strings.SplitN(v4.String(), ".", 4)
		return octets[0] + "." + octets[1] + ".xx.xx"
	}
	groups := strings.SplitN(parsed.String(), ":", 3)
	return groups[0] + ":" + groups[1] + "::xxxx"
}

// sellerDeviceDTO is one live sign-in shown on a devices board. Timestamps are RFC 3339 so the
// console can render them in the viewer's zone.
type sellerDeviceDTO struct {
	SessionID         string `json:"sessionId"`
	Device            string `json:"device"`
	ClientKind        string `json:"clientKind"`
	DeviceModel       string `json:"deviceModel"`
	OSInfo            string `json:"osInfo"`
	BrowserOrApp      string `json:"browserOrApp"`
	DeviceFingerprint string `json:"deviceFingerprint,omitempty"`
	IPMasked          string `json:"ipMasked"`
	Email             string `json:"email"`
	Name              string `json:"name,omitempty"`
	Role              string `json:"role"`
	SubRole           string `json:"subRole,omitempty"`
	SignedInAt        string `json:"signedInAt"`
	LastSeenAt        string `json:"lastSeenAt"`
	ExpiresAt         string `json:"expiresAt"`
	IsCurrentSession  bool   `json:"isCurrentSession"`
}

type sellerDevicesDTO struct {
	SellerID string            `json:"sellerId"`
	Total    int               `json:"total"`
	Devices  []sellerDeviceDTO `json:"devices"`
}

// toDeviceDTO fills the shared device fields of either board's rows. currentFamily is the caller's
// own refresh family (the session-family claim of their access token); a row matching it is the
// session the viewer is using right now.
func toDeviceDTO(d SellerDevice, currentFamily string) sellerDeviceDTO {
	label := d.DeviceLabel
	if label == "" {
		label = "Device not recorded"
	}
	kind := d.ClientKind
	if kind == "" {
		kind = ClientKindWebBrowser
	}
	return sellerDeviceDTO{
		SessionID:         d.SessionID,
		Device:            label,
		ClientKind:        kind,
		DeviceModel:       d.DeviceModel,
		OSInfo:            d.OSInfo,
		BrowserOrApp:      d.BrowserOrApp,
		DeviceFingerprint: d.Fingerprint,
		IPMasked:          d.IPMasked,
		Email:             d.Email,
		Name:              d.Name,
		Role:              d.Role,
		SubRole:           d.SubRole,
		SignedInAt:        d.SignedInAt.UTC().Format(rfc3339),
		LastSeenAt:        d.LastSeenAt.UTC().Format(rfc3339),
		ExpiresAt:         d.ExpiresAt.UTC().Format(rfc3339),
		IsCurrentSession:  currentFamily != "" && d.SessionID == currentFamily,
	}
}

// sellerDevices answers `GET /admin/sellers/{id}/devices` — the devices this seller is signed in on
// and how many there are. One entry per refresh-token family; trashed logins are not counted.
func (h *Handler) sellerDevices(w http.ResponseWriter, r *http.Request) {
	sellerID := strings.TrimSpace(chi.URLParam(r, "id"))
	if sellerID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "seller id is required")
		return
	}
	if !auth.CanActForSeller(r.Context(), sellerID, "") && auth.Role(r.Context()) != auth.RoleSuperAdmin {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "not allowed")
		return
	}
	devices, err := h.repo.SellerDevices(r.Context(), sellerID)
	if err != nil {
		failUnavailable(w, "seller_devices", "signed-in devices unavailable", err)
		return
	}
	currentFamily := auth.SessionFamily(r.Context())
	out := sellerDevicesDTO{
		SellerID: sellerID,
		Total:    len(devices),
		Devices:  make([]sellerDeviceDTO, 0, len(devices)),
	}
	for _, d := range devices {
		out.Devices = append(out.Devices, toDeviceDTO(d, currentFamily))
	}
	httpx.ConditionalJSON(w, r, http.StatusOK, out)
}

// sellerDeviceRevoke answers `DELETE /admin/sellers/{id}/devices/{sessionId}` and
// `DELETE /sellers/{id}/devices/{sessionId}` — remote sign-out of one device. The seller themself
// and a SUPER_ADMIN may call it; any other caller is 403 without leaking whether the session exists.
func (h *Handler) sellerDeviceRevoke(w http.ResponseWriter, r *http.Request) {
	sellerID := strings.TrimSpace(chi.URLParam(r, "id"))
	sessionID := strings.TrimSpace(chi.URLParam(r, "sessionId"))
	if sellerID == "" || sessionID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "seller id and session id are required")
		return
	}
	if !auth.CanActForSeller(r.Context(), sellerID, "") && auth.Role(r.Context()) != auth.RoleSuperAdmin {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "not allowed")
		return
	}
	ok, err := h.repo.RevokeDeviceSession(r.Context(), sellerID, sessionID)
	if err != nil {
		failUnavailable(w, "seller_device_revoke", "device sign-out unavailable", err)
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "session_not_found", "no active session for that device")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// adminUserDevices answers `GET /admin/portal-users/{userId}/devices` — the active sign-ins of any
// admin tier (SUPER_ADMIN through ZONAL_SUB_ADMIN). Callers need portalUsers.read (the authz map
// enforces it); a non-SUPER_ADMIN never sees a SUPER_ADMIN's sessions.
func (h *Handler) adminUserDevices(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(chi.URLParam(r, "userId"))
	if userID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "user id is required")
		return
	}
	target, found, err := h.repo.ByID(r.Context(), userID)
	if err != nil {
		failUnavailable(w, "admin_user_devices", "devices unavailable", err)
		return
	}
	if !found || target.DeletedAt != nil {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no such admin login")
		return
	}
	if !maySeeAdminDevices(r, target) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "not allowed")
		return
	}
	devices, err := h.repo.AdminUserDevices(r.Context(), userID)
	if err != nil {
		failUnavailable(w, "admin_user_devices", "devices unavailable", err)
		return
	}
	currentFamily := auth.SessionFamily(r.Context())
	out := adminUserDevicesDTO{
		UserId:  userID,
		Email:   target.Email,
		Name:    target.DisplayName,
		Role:    target.Role,
		Total:   len(devices),
		Devices: make([]sellerDeviceDTO, 0, len(devices)),
	}
	for _, d := range devices {
		out.Devices = append(out.Devices, toDeviceDTO(d, currentFamily))
	}
	httpx.JSON(w, http.StatusOK, out)
}

// adminUserDevicesDTO is the `GET /admin/portal-users/{userId}/devices` answer.
type adminUserDevicesDTO struct {
	UserId  string            `json:"userId"`
	Email   string            `json:"email"`
	Name    string            `json:"name,omitempty"`
	Role    string            `json:"role"`
	Total   int               `json:"total"`
	Devices []sellerDeviceDTO `json:"devices"`
}

// maySeeAdminDevices guards the admin devices board: a SUPER_ADMIN sees every tier; every other
// caller must hold the portalUsers.read capability and must not be looking at a SUPER_ADMIN.
func maySeeAdminDevices(r *http.Request, target PortalUser) bool {
	if auth.Role(r.Context()) == auth.RoleSuperAdmin {
		return true
	}
	if target.Role == auth.RoleSuperAdmin {
		return false
	}
	return auth.Can(r.Context(), "portalUsers.read")
}

// mayRevokeAdminDevices is the write-side guard: portalUsers.manage is required (the authz map
// refuses the request before this runs), and a non-SUPER_ADMIN can never end a SUPER_ADMIN's
// session — the owner of the super console is out of every delegated admin's reach.
func mayRevokeAdminDevices(r *http.Request, target PortalUser) bool {
	if auth.Role(r.Context()) == auth.RoleSuperAdmin {
		return true
	}
	if target.Role == auth.RoleSuperAdmin {
		return false
	}
	return auth.Can(r.Context(), "portalUsers.manage")
}

// adminUserDeviceRevoke answers `DELETE /admin/portal-users/{userId}/devices/{sessionId}` — remote
// sign-out of one admin device. The family is revoked immediately and the user's access-token
// cutoff is bumped, so the revoked device's bearer token dies at once; the user's other devices
// recover on their next silent rotation because their refresh cookies were untouched.
func (h *Handler) adminUserDeviceRevoke(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(chi.URLParam(r, "userId"))
	sessionID := strings.TrimSpace(chi.URLParam(r, "sessionId"))
	if userID == "" || sessionID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "user id and session id are required")
		return
	}
	target, found, err := h.repo.ByID(r.Context(), userID)
	if err != nil {
		failUnavailable(w, "admin_user_device_revoke", "device sign-out unavailable", err)
		return
	}
	if !found || target.DeletedAt != nil {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no such admin login")
		return
	}
	if !mayRevokeAdminDevices(r, target) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "not allowed")
		return
	}
	ok, err := h.repo.RevokeDeviceSessionByUser(r.Context(), userID, sessionID)
	if err != nil {
		failUnavailable(w, "admin_user_device_revoke", "device sign-out unavailable", err)
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "session_not_found", "no active session for that device")
		return
	}
	// The revoked device's still-live access token (≤15 min) dies now; the other devices mint fresh
	// tokens on their next rotation and stay signed in.
	h.markSessionCutoff(r, userID)
	h.record(r, "PORTAL_DEVICE_REVOKE", userID, target.Role, shortHash(clientIP(r)), "success")
	w.WriteHeader(http.StatusNoContent)
}

// adminUserDeviceRevokeAll answers `DELETE /admin/portal-users/{userId}/devices` — sign every
// device of one admin out at once (the incident response for a compromised credential). Same guard
// as the single-device revoke; every refresh family is revoked and the token cutoff is bumped.
func (h *Handler) adminUserDeviceRevokeAll(w http.ResponseWriter, r *http.Request) {
	userID := strings.TrimSpace(chi.URLParam(r, "userId"))
	if userID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "user id is required")
		return
	}
	target, found, err := h.repo.ByID(r.Context(), userID)
	if err != nil {
		failUnavailable(w, "admin_user_device_revoke_all", "sign-out unavailable", err)
		return
	}
	if !found || target.DeletedAt != nil {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no such admin login")
		return
	}
	if !mayRevokeAdminDevices(r, target) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "not allowed")
		return
	}
	if err := h.repo.RevokeUserSessions(r.Context(), userID); err != nil {
		failUnavailable(w, "admin_user_device_revoke_all", "sign-out unavailable", err)
		return
	}
	h.markSessionCutoff(r, userID)
	h.record(r, "PORTAL_DEVICE_REVOKE_ALL", userID, target.Role, shortHash(clientIP(r)), "success")
	w.WriteHeader(http.StatusNoContent)
}

const rfc3339 = "2006-01-02T15:04:05Z07:00"

// DeviceLabel turns a User-Agent into the short label stored on the session row. It is a coarse
// platform/browser pair, never the raw UA — the console shows "which device", not a fingerprint.
// Rows with richer telemetry (0237) build their label in buildLabel instead; this stays as the
// fallback for sign-ins that carry no X-Faazio-Device and no client hints.
func DeviceLabel(ua string) string {
	ua = strings.TrimSpace(ua)
	if ua == "" {
		return ""
	}
	lower := strings.ToLower(ua)

	app := false
	var os string
	switch {
	case strings.Contains(ua, "Faazio/") || strings.Contains(ua, "FaazioSellerShell") || strings.Contains(lower, "okhttp"):
		app = true
	case strings.Contains(ua, "CFNetwork") || strings.Contains(ua, "Darwin"):
		app = true
	}

	switch {
	case strings.Contains(ua, "iPhone"):
		os = "iOS"
	case strings.Contains(ua, "iPad"):
		os = "iPadOS"
	case strings.Contains(lower, "android"):
		os = "Android"
	case strings.Contains(lower, "okhttp"):
		// The seller app on Android sends only "okhttp/4.x": that is React Native's Android stack.
		os = "Android"
	case strings.Contains(ua, "Windows"):
		os = "Windows"
	case strings.Contains(ua, "CFNetwork") || strings.Contains(ua, "Darwin"):
		// The seller app on iOS sends no "iPhone" token: "Faazio/1 CFNetwork/… Darwin/…". Desktop
		// Safari/Chrome on a Mac send "Macintosh; Intel Mac OS X", never Darwin.
		os = "iOS"
	case strings.Contains(ua, "Mac OS X") || strings.Contains(ua, "Macintosh"):
		os = "macOS"
	case strings.Contains(ua, "CrOS"):
		os = "ChromeOS"
	case strings.Contains(ua, "Linux"):
		os = "Linux"
	}

	var client string
	if app {
		client = "Faazio app"
		if os == "" {
			os = "mobile"
		}
	} else {
		switch {
		case strings.Contains(ua, "Edg/") || strings.Contains(ua, "EdgiOS/"):
			client = "Edge"
		case strings.Contains(ua, "OPR/") || strings.Contains(ua, "Opera"):
			client = "Opera"
		case strings.Contains(ua, "SamsungBrowser"):
			client = "Samsung Internet"
		case strings.Contains(ua, "Firefox/") || strings.Contains(ua, "FxiOS/"):
			client = "Firefox"
		case strings.Contains(lower, "; wv"):
			// An Android WebView (in-app browser) carries the "; wv" token beside Chrome's UA.
			client = "WebView"
		case strings.Contains(ua, "Chrome/") || strings.Contains(ua, "Chromium") || strings.Contains(ua, "CriOS/"):
			client = "Chrome"
		case strings.Contains(ua, "Safari/"):
			client = "Safari"
		}
	}

	switch {
	case client != "" && os != "":
		return client + " · " + os
	case client != "":
		return client
	case os != "":
		return os
	}
	return "Unknown device"
}
