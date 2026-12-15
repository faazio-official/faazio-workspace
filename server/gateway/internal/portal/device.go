package portal

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/httpx"
)

// sellerDeviceDTO is one live sign-in shown to a superadmin. Timestamps are RFC 3339 so the console
// can render them in the viewer's zone.
type sellerDeviceDTO struct {
	SessionID   string `json:"sessionId"`
	Device      string `json:"device"`
	Email       string `json:"email"`
	Name        string `json:"name,omitempty"`
	Role        string `json:"role"`
	SubRole     string `json:"subRole,omitempty"`
	SignedInAt  string `json:"signedInAt"`
	LastSeenAt  string `json:"lastSeenAt"`
	ExpiresAt   string `json:"expiresAt"`
}

type sellerDevicesDTO struct {
	SellerID string            `json:"sellerId"`
	Total    int               `json:"total"`
	Devices  []sellerDeviceDTO `json:"devices"`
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
	out := sellerDevicesDTO{
		SellerID: sellerID,
		Total:    len(devices),
		Devices:  make([]sellerDeviceDTO, 0, len(devices)),
	}
	for _, d := range devices {
		label := d.DeviceLabel
		if label == "" {
			label = "Device not recorded"
		}
		out.Devices = append(out.Devices, sellerDeviceDTO{
			SessionID:  d.SessionID,
			Device:     label,
			Email:      d.Email,
			Name:       d.Name,
			Role:       d.Role,
			SubRole:    d.SubRole,
			SignedInAt: d.SignedInAt.UTC().Format(rfc3339),
			LastSeenAt: d.LastSeenAt.UTC().Format(rfc3339),
			ExpiresAt:  d.ExpiresAt.UTC().Format(rfc3339),
		})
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

const rfc3339 = "2006-01-02T15:04:05Z07:00"

// DeviceLabel turns a User-Agent into the short label stored on the session row. It is a coarse
// platform/browser pair, never the raw UA — the console shows "which device", not a fingerprint.
func DeviceLabel(ua string) string {
	ua = strings.TrimSpace(ua)
	if ua == "" {
		return ""
	}
	lower := strings.ToLower(ua)

	app := false
	var os string
	switch {
	case strings.Contains(ua, "Faazio/") || strings.Contains(lower, "okhttp"):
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
