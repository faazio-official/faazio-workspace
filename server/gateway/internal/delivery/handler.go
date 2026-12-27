package delivery

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/mapsbilling"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/platform/r2"
	"github.com/go-chi/chi/v5"
)

// Handler serves the delivery-partner API. Rider endpoints are gated by a verified phone identity
// (Firebase ID token) and resolve the rider by phone; admin endpoints are role + state scoped.
type Handler struct {
	repo                *Repo
	cache               *cache.Cache
	audit               contracts.AuditWriter
	notifier            contracts.Notifier
	matrix              RoadMatrix
	orders              contracts.OrderOwnership
	maxDispatchAttempts int
	// calls holds the server-side telephony config (0104). Zero value disables calling (503).
	calls CallConfig
	// nudger wakes the push worker so a ring is delivered immediately, not on the next 30s tick.
	nudger contracts.PushNudger
	// geofenceMaxMeters is how close the rider's live heartbeat must be to a stop before an
	// arrival/completion is accepted (DELIVERY_GEOFENCE_MAX_METERS). Zero disables the gate.
	geofenceMaxMeters float64
	// offerTTL is the rider offer window (DELIVERY_OFFER_TTL_SECONDS, default DefaultOfferTTL).
	// It is the expires_at the accept endpoint enforces, the re-offer window and the
	// acceptSeconds the rider push carries, so the server and the app's countdown agree.
	offerTTL time.Duration
	// readyRetry re-runs checkout's order-ready dispatch for a PACKED order the retry sweeper
	// picked back up (0255). nil disables the sweeper (the STALE_NO_RIDER bell still fires).
	readyRetry contracts.DeliveryReadyRetry
	// autoCancel is checkout's seller-ignore watchdog, run on the 30 s retry ticker.
	autoCancel func(context.Context) error
	// mapsUsage records the zero-cost seller_eta usage events through the shared Maps tracker.
	// nil disables the beacon (the ETA read still works).
	mapsUsage *mapsbilling.Tracker
	// photoSigner presigns the optional contactless drop proof (0258) against the private bucket.
	// nil disables the upload/read endpoints (a skip never blocks a delivery).
	photoSigner *r2.Signer
}

// WithDropPhotoSigner attaches the shared R2 presigner so the rider app can upload an optional
// drop proof photo and the Super Admin drawer can read it through a short-lived signed URL.
func (h *Handler) WithDropPhotoSigner(signer *r2.Signer) *Handler {
	h.photoSigner = signer
	return h
}

// WithAutoDispatchRetrier attaches checkout's order-ready dispatch so the 30 s retry sweeper can
// re-run a failed dispatch for a PACKED order (0255). nil disables the sweeper.
func (h *Handler) WithAutoDispatchRetrier(retrier contracts.DeliveryReadyRetry) *Handler {
	h.readyRetry = retrier
	return h
}

// WithAutoCancel attaches checkout's seller-ignore watchdog so it runs on the 30 s retry ticker.
func (h *Handler) WithAutoCancel(fn func(context.Context) error) *Handler {
	h.autoCancel = fn
	return h
}

// NewHandler builds the delivery handler. A nil matrix means the route matrix is not configured;
// every Travel call then fails loudly instead of fabricating straight-line estimates. notifier may be
// nil (the durable outbox is simply not written in non-Supabase dev environments); orders is the
// checkout ownership checker used by the customer rating path.
func NewHandler(repo *Repo, c *cache.Cache, audit contracts.AuditWriter, notifier contracts.Notifier, matrix RoadMatrix, orders contracts.OrderOwnership, maxDispatchAttempts int) *Handler {
	if c == nil {
		c = &cache.Cache{}
	}
	if maxDispatchAttempts < 1 {
		maxDispatchAttempts = 5
	}
	return &Handler{
		repo: repo, cache: c, audit: audit, notifier: notifier, matrix: matrix, orders: orders,
		maxDispatchAttempts: maxDispatchAttempts,
		offerTTL:            DefaultOfferTTL,
		geofenceMaxMeters:   DefaultGeofenceMaxMeters,
	}
}

// DefaultOfferTTL is the rider offer accept window when no configuration is supplied.
const DefaultOfferTTL = 30 * time.Second

// WithOfferTTL sets the rider offer accept window, clamped to 15–120 s. A zero/negative value
// keeps the default, so a missing config never makes an offer expire instantly.
func (h *Handler) WithOfferTTL(ttl time.Duration) *Handler {
	if ttl <= 0 {
		ttl = DefaultOfferTTL
	}
	if ttl < 15*time.Second {
		ttl = 15 * time.Second
	}
	if ttl > 120*time.Second {
		ttl = 120 * time.Second
	}
	h.offerTTL = ttl
	return h
}

// offerWindow is the accept window stamped on a new or re-offered job.
func (h *Handler) offerWindow() time.Duration {
	if h.offerTTL <= 0 {
		return DefaultOfferTTL
	}
	return h.offerTTL
}

// Register mounts the delivery routes.
func (h *Handler) Register(r chi.Router) {
	// Rider self-service.
	r.With(auth.Require).Post("/delivery/register", h.register)
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Get("/delivery/me", h.me)
		// Real H3 resolution-7 zone border for the rider map (delivery.zone_h3_cells,
		// 1-ring hysteresis buffer) — replaces a client-drawn synthetic hexagon.
		g.Get("/delivery/me/zone-boundary", h.zoneBoundary)
		// Live GPS -> delivery.zones (0245): the exact H3 cell match, or the nearest real DB
		// zones when the fix is outside every polygon. Never free text, never a geocoding API.
		g.Get("/delivery/geo/resolve-zone", h.resolveZone)
		g.Put("/delivery/me", h.updateMe)
		// 0239 enterprise controls: rider QR, incentives, referrals, blackmark history.
		g.Put("/delivery/me/upi-qr", h.updateUPIQR)
		g.Get("/delivery/me/incentives", h.riderIncentives)
		g.Get("/delivery/me/referral", h.riderReferral)
		g.Post("/delivery/me/referral/apply", h.applyReferral)
		g.Get("/delivery/me/blackmarks", h.riderBlackmarks)
		g.Get("/delivery/shift-summary", h.shiftSummary)
		g.Get("/delivery/active", h.activeOrders)
		g.Post("/delivery/heartbeat", h.heartbeat)
		g.Put("/delivery/availability", h.setAvailability)
		g.Post("/delivery/{orderId}/accept", h.acceptOrder)
		g.Post("/delivery/{orderId}/reject", h.rejectOrder)
		g.Put("/delivery/stop/{stopId}/status", h.updateStop)
		g.Post("/delivery/pickup/verify", h.verifyPickup)
		g.Post("/delivery/{orderId}/rto/returned", h.completeRTO)
		g.Post("/delivery/{orderId}/rto/initiate", h.initiateRTO)
		// Re-mint + re-send the customer handover code for an arrived DROP (the code is the
		// customer's secret: the rider triggers it, the customer receives it).
		g.Post("/delivery/{orderId}/otp/resend", h.resendHandoverOTP)
		g.Post("/delivery/{orderId}/stop/{stopId}/payment-received", h.markPaymentReceived)
		// Optional contactless drop photo proof (0258): store the private R2 key on the job.
		g.Post("/delivery/{orderId}/drop-photo/url", h.dropPhotoUploadURL)
		g.Put("/delivery/{orderId}/drop-photo", h.setDropPhoto)
		g.Get("/delivery/route/{deliveryId}", h.getRoute)
		g.Post("/delivery/otp/verify", h.verifyOTP)
		g.Get("/delivery/payouts", h.riderPayouts)
		g.Get("/delivery/payouts/summary", h.riderPayoutSummary)
		g.Get("/delivery/payouts/{orderId}", h.riderPayout)
		// Wave 2A: COD cash position, deposit claims, and weekly payout batches.
		g.Get("/delivery/cod/summary", h.riderCodSummary)
		g.Get("/delivery/cod/deposits", h.riderCodDeposits)
		g.Post("/delivery/cod/deposits", h.riderSubmitCodDeposit)
		g.Get("/delivery/payout-batches", h.riderPayoutBatches)
		// On-device face gate (0203/0241): challenge nonce + status/register/verify over
		// 192-float embeddings, never images.
		g.Get("/delivery/face/status", h.faceStatus)
		g.Post("/delivery/face/challenge", h.faceChallenge)
		g.Post("/delivery/face/register", h.registerFace)
		g.Post("/delivery/face/verify", h.verifyFace)
		// Hourly slot booking over the next 3 IST days (0204).
		g.Get("/delivery/slots", h.slotAvailability)
		g.Get("/delivery/slots/booked", h.bookedSlots)
		g.Post("/delivery/slots/book", h.bookSlots)
		g.Delete("/delivery/slots/book", h.cancelSlots)
		// Parity slice (0269): ordered go-online gate, earnings, pocket ledger, preferences and
		// config-driven partner content.
		g.Post("/delivery/go-online", h.goOnline)
		g.Get("/delivery/earnings", h.riderEarnings)
		g.Get("/delivery/pocket", h.riderPocket)
		g.Post("/delivery/pocket/withdraw", h.riderWithdraw)
		g.Get("/delivery/pocket/statement", h.pocketStatement)
		g.Get("/delivery/deduction-statement", h.deductionStatement)
		g.Get("/delivery/tips-statement", h.tipsStatement)
		g.Get("/delivery/gigs/history", h.gigsHistory)
		g.Get("/delivery/trips/history", h.tripsHistory)
		g.Get("/delivery/preferences", h.getPreferences)
		g.Put("/delivery/preferences", h.putPreferences)
		g.Get("/delivery/partner/content", h.partnerContent)
		g.Get("/delivery/partner/assets", h.partnerAssets)
		g.Get("/delivery/partner/agreements", h.partnerAgreements)
		g.Get("/delivery/incentives/progress", h.riderIncentiveProgress)
		// 0270: rider-scoped support tickets and profile avatar.
		g.Get("/delivery/support/tickets", h.riderSupportTickets)
		g.Post("/delivery/support/tickets", h.createRiderSupportTicket)
		g.Patch("/delivery/support/tickets/{ticketId}", h.updateRiderSupportTicket)
		g.Get("/delivery/me/avatar", h.getRiderAvatar)
		g.Put("/delivery/me/avatar", h.updateRiderAvatar)
		// Read-only live rate card for the rider earnings note (non-sensitive pence values).
		g.Get("/delivery/rate-card", h.payoutSettings)
		// Masked calling (0104): PARKED for future reference behind ENABLE_IN_APP_VOICE /
		// ENABLE_TOLL_FREE_MASKING (both default false). Direct native tel: calling is the shipped
		// path; every route here answers 501 FEATURE_DISABLED while the flags are off.
		calls := g.With(h.requireCalling)
		calls.Get("/delivery/calls/active", h.activeCall)
		calls.Post("/delivery/{orderId}/call", h.initiateCall)
		calls.Get("/calls/{callId}", h.getCall)
		calls.Post("/calls/{callId}/ringing-ack", h.ackCall)
		calls.Post("/calls/{callId}/accept", h.acceptCall)
		calls.Post("/calls/{callId}/join", h.joinCall)
		calls.Post("/calls/{callId}/reject", h.rejectCall)
		calls.Post("/calls/{callId}/end", h.endCall)
		calls.Post("/calls/{callId}/fallback", h.fallbackCall)
	})

	// Customer post-delivery rating (any authenticated shopper).
	r.With(auth.Require).Post("/delivery/{orderId}/rate", h.rate)

	// Seller live rider ETA (0257): one seller-scoped read of the assigned rider's ETA to the
	// next stop, projected from the rider's Valkey heartbeat at ₹0 (no Routes API call).
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSeller))
		g.Get("/delivery/seller/orders/{orderID}/rider-eta", h.sellerRiderETA)
	})

	// Customer-initiated masked calling (any authenticated shopper). Ownership of the order is the
	// authorisation; these live outside the rider group because the caller is the shopper, not a rider.
	// PARKED behind ENABLE_IN_APP_VOICE / ENABLE_TOLL_FREE_MASKING (default false): 501 FEATURE_DISABLED.
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Use(h.requireCalling)
		g.Get("/orders/{orderId}/delivery-call", h.activeCustomerCall)
		g.Post("/orders/{orderId}/delivery-call", h.initiateCustomerCall)
		g.Get("/delivery-calls/{callId}", h.getCustomerCall)
		g.Post("/delivery-calls/{callId}/ringing-ack", h.ackCustomerCall)
		g.Post("/delivery-calls/{callId}/join", h.joinCustomerCall)
		g.Post("/delivery-calls/{callId}/reject", h.rejectCustomerCall)
		g.Post("/delivery-calls/{callId}/end", h.endCustomerCall)
		g.Post("/delivery-calls/{callId}/fallback", h.fallbackCustomerCall)
	})

	// Telephony provider status callback for bridged PSTN calls. Unauthenticated: the provider calls
	// it and the shared URL token is the gate (verifyWebhookToken). Mounted only when masked calling
	// is parked-on AND a provider is configured, so an unconfigured deployment has no open surface.
	if h.calls.TollFreeMaskingEnabled && h.calls.CanReconcilePSTN() {
		r.Post("/delivery/calls/pstn-webhook", h.pstnWebhook)
	}

	// Admin / internal control plane. auth.Require enforces the route->capability map so a
	// legacy DISTRICT_ADMIN cannot skip riders.manage routes just by passing the role gate.
	r.Group(func(g chi.Router) {
		g.Use(auth.Require)
		g.Use(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin))
		g.Get("/delivery/register/pending", h.listApplications)
		g.Get("/delivery/register/{id}", h.getApplication)
		g.Put("/delivery/register/{id}/verify", h.verifyApplication)
		g.Put("/delivery/register/{id}/reject", h.rejectApplication)
		g.Put("/delivery/register/{id}/documents/{docType}/reupload", h.adminUploadDocumentReplacement)
		// 0249: send an application back for a fix-and-resubmit (CHANGES_REQUESTED).
		g.Put("/delivery/register/{id}/reupload-request", h.requestReupload)
		g.Get("/delivery/online-riders", h.onlineRiders)
		g.Get("/admin/delivery-boys", h.adminRiders)
		g.Get("/admin/delivery-boys/{id}/location", h.adminLocation)
		g.Put("/admin/delivery-boys/{id}/controls", h.adminRiderControls)
		g.Get("/admin/delivery/blackmarks", h.adminListBlackmarks)
		g.Post("/admin/delivery/blackmarks", h.adminCreateBlackmark)
		g.Post("/admin/delivery/blackmarks/{blackmarkId}/revoke", h.adminRevokeBlackmark)
		g.Get("/admin/delivery/incentive-rules", h.adminIncentiveRules)
		g.Post("/admin/delivery/incentive-rules", h.adminCreateIncentiveRule)
		g.Get("/admin/delivery/incentive-rules/{ruleId}", h.adminIncentiveRule)
		g.Put("/admin/delivery/incentive-rules/{ruleId}", h.adminUpdateIncentiveRule)
		g.Delete("/admin/delivery/incentive-rules/{ruleId}", h.adminArchiveIncentiveRule)
		g.Get("/admin/delivery/referrals", h.adminReferrals)
		g.Post("/dispatch/assign", h.assign)
		g.Get("/delivery/payout-settings", h.payoutSettings)
		// District-wise manual allocation + dual-mode payout settlement.
		g.Get("/admin/delivery/orders", h.adminOrders)
		g.Get("/admin/delivery/orders/{orderId}", h.adminOrder)
		// 0258 optional drop proof: a short-lived presigned GET of the private photo.
		g.Get("/admin/delivery/orders/{orderId}/drop-photo", h.adminDropPhoto)
		g.Get("/admin/delivery/orders/{orderId}/riders", h.adminOrderRiders)
		g.Post("/admin/delivery/orders/{orderId}/allocate", h.allocateOrder)
		g.Put("/admin/delivery/orders/{orderId}/payout-mode", h.updatePayoutMode)
		g.Post("/admin/delivery/orders/{orderId}/manual-fare", h.recordManualFare)
		g.Get("/admin/delivery/payouts", h.adminPayouts)
		g.Get("/admin/delivery/tips", h.adminTips)
		// Wave 2A: COD deposit review and manual payout batches (district-scoped).
		g.Get("/admin/delivery/cod-deposits", h.adminCodDeposits)
		g.Post("/admin/delivery/cod-deposits/{depositId}/{action}", h.adminReviewCodDeposit)
		g.Get("/admin/delivery/payout-batches", h.adminPayoutBatches)
		g.Post("/admin/delivery/payout-batches", h.adminCreatePayoutBatch)
		g.Post("/admin/delivery/payout-batches/{batchId}/mark-paid", h.adminMarkPayoutBatchPaid)
		g.Post("/admin/delivery/payout-batches/{batchId}/status", h.adminSetPayoutBatchStatus)
		// 0246 H3 zones: the Super Admin / District Admin zone console. Every handler checks
		// auth.CanActForDistrict before mutating a zone outside the caller's district.
		g.Get("/admin/zones", h.adminZones)
		g.Get("/admin/zones/unserved-hotspots", h.adminUnservedHotspots)
		g.Get("/admin/zones/{zoneId}", h.adminZone)
		g.Post("/admin/zones", h.adminCreateZone)
		g.Put("/admin/zones/{zoneId}/boundary", h.adminUpdateZoneBoundary)
		g.Post("/admin/zones/{zoneId}/split", h.adminSplitZone)
		g.Post("/admin/zones/merge", h.adminMergeZones)
		g.Post("/admin/zones/{zoneId}/rollback/{version}", h.adminRollbackZone)
		g.Patch("/admin/zones/{zoneId}/status", h.adminZonesStatus)
		g.Patch("/admin/zones/{zoneId}/controls", h.adminZoneControls)
		// Zone operations read: live counts, the four stage averages over the last two hours, the
		// cancellation trend and the zone's edit history. Guarded by districts.read OR
		// delivery.dispatch (authz either-of), so the Dispatch tab reads it with the same grant
		// that opens the board.
		g.Get("/admin/zones/{zoneId}/health", h.adminZoneHealth)
		// Zero-manual H3 zones: fill a district's zero-cell zone from its centroid (or an
		// optional boundary polygon), and the one-click Super Admin fill for every district.
		g.Post("/admin/districts/{code}/zones/auto-generate", h.adminAutoGenerateDistrictZones)
		g.Post("/admin/zones/auto-generate-active", h.adminAutoGenerateActiveZones)
	})
	// Money settlement: district admins are scoped to their own district; super admins may settle
	// anywhere. This is a recorded "Mark Paid" action, never an automatic Razorpay transfer.
	r.With(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin)).
		Post("/delivery/payouts/{orderId}/settle", h.settlePayout)
	r.With(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin)).
		Post("/admin/delivery/payouts/{orderId}/mark-paid", h.markDeliveryPayoutPaid)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).
		Put("/delivery/payout-settings", h.updatePayoutSettings)
	// Super-admin-only transitions.
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Put("/delivery/register/{id}/activate", h.activateApplication)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).Put("/delivery/boys/{id}/blacklist", h.blacklist)
	r.With(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin)).Put("/delivery/boys/{id}/suspend", h.suspend)
	// 0241 reversible lifecycle: a broken face enrollment, a temporary suspension and a
	// blacklist all have a documented way back, each with a required reason and an audit row.
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).
		Post("/admin/delivery/boys/{id}/reset-face", h.adminResetFace)
	r.With(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin)).
		Put("/admin/delivery/boys/{id}/unsuspend", h.adminUnsuspend)
	r.With(auth.RequireRole(auth.RoleSuperAdmin)).
		Put("/admin/delivery/boys/{id}/unblacklist", h.adminUnblacklist)
	r.With(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin)).
		Put("/admin/delivery/boys/{id}/approve-vehicle", h.adminApproveVehicle)
}

// ---------------------------------------------------------------- rider registration

type documentInput = DocumentInput
type bankInput = BankInput

var validDocTypes = map[string]bool{
	// 0249: AADHAAR and PAN are the front slot (they keep their pre-0249 meaning, so every stored
	// row stays valid); the _BACK pair is the reverse of the same card.
	"AADHAAR": true, "AADHAAR_BACK": true, "PAN": true, "PAN_BACK": true, "SELFIE": true,
	"DL_FRONT": true, "DL_BACK": true,
	"RC_FRONT": true, "RC_BACK": true, "INSURANCE_FRONT": true, "INSURANCE_BACK": true,
}

var (
	ifscPattern    = regexp.MustCompile(`^[A-Z]{4}0[A-Z0-9]{6}$`)
	pincodePattern = regexp.MustCompile(`^[0-9]{6}$`)
	emailPattern   = regexp.MustCompile(`^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$`)
)

func (h *Handler) register(w http.ResponseWriter, r *http.Request) {
	var req ApplyRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid application payload")
		return
	}
	phoneRaw := auth.Phone(r.Context())
	if phoneRaw == "" {
		httpx.Fail(w, http.StatusUnauthorized, "phone_required", "a verified phone is required")
		return
	}
	phone, ok := NormalizePhone(phoneRaw)
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "invalid_phone", "a valid 10-digit mobile number is required")
		return
	}
	if msg, ok := validateApplication(&req); !ok {
		httpx.Fail(w, http.StatusBadRequest, "invalid_application", msg)
		return
	}
	// 0241: the district must be a real admins.district_master row inside the submitted state.
	// A made-up zone ("ZZ", "HUB", an unknown district) is a 400 instead of a stored fiction.
	district, ok, err := h.repo.ResolveDistrict(r.Context(), req.StateCode, req.DistrictCode, req.HubZone)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "invalid_application",
			"stateCode and hubZone/districtCode must name an active district in admins.district_master")
		return
	}
	req.DistrictCode = district
	// 0245: the state/zone pair must be a real active delivery.zones row. The app resolves the
	// zone from the live GPS fix, so an unknown code is a 400, never a stored free-text string.
	zoneOK, err := h.repo.ZoneActive(r.Context(), req.StateCode, req.HubZone)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !zoneOK {
		httpx.Fail(w, http.StatusBadRequest, "invalid_application", "unknown state/zone")
		return
	}
	// 0241: every submitted document key must exist in media.assets and belong to THIS rider.
	// Attaching another rider's upload is a 403, never a silent accept.
	owned, err := h.documentsOwnedByApplicant(r.Context(), phone, &req)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !owned {
		httpx.Fail(w, http.StatusForbidden, "foreign_document",
			"every document key must belong to this rider's own upload")
		return
	}
	// Only the SHA-256 hash and the masked tail of the DL / RC / bank account are stored.
	dlHash, dlMasked := credentialHash(req.DLNumber)
	rcHash, rcMasked := credentialHash(req.RCNumber)
	bankHash, bankMasked := credentialHash(digitsOnly(req.Bank.AccountNumber))
	cred := CredentialHashes{
		DlHash: dlHash, RcHash: rcHash, BankHash: bankHash,
		DlMasked: dlMasked, RcMasked: rcMasked, BankMasked: bankMasked,
	}
	rider, err := h.repo.CreateApplication(r.Context(), phone, auth.UserID(r.Context()), req, cred)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_APPLY", rider.RiderID, nil, map[string]any{
		"vehicleType": rider.VehicleType, "stateCode": rider.StateCode, "districtCode": district,
	})
	// 0249: a new submission or a resubmission rings the Super Admin review board. Best-effort: the
	// application is already stored and a notification hiccup must never fail the rider's submit.
	h.notifyApplicationSubmitted(r.Context(), rider)
	httpx.JSON(w, http.StatusAccepted, rider)
}

// adminAudience is the slice of the notifications repo the delivery handler needs to fan a rider
// application out to the admins who review it. It is asserted off the injected Notifier so the
// handler keeps working with a test double that only implements the base interface (mirrors
// internal/directory).
type adminAudience interface {
	ActiveSuperAdminIDs(ctx context.Context) ([]string, error)
	ActiveDistrictAdminIDs(ctx context.Context, districtCode string) ([]string, error)
}

// notifyApplicationSubmitted puts one inbox row per active Super Admin (plus the matching District
// Admin when the application carries a district) so the review board learns about a new or
// resubmitted rider. The payload carries ids only — no phone, no address, no document key. The bell
// opens the rider straight from `deepLink`.
func (h *Handler) notifyApplicationSubmitted(ctx context.Context, rider Rider) {
	if h.notifier == nil || rider.RiderID == "" {
		return
	}
	aud, ok := h.notifier.(adminAudience)
	if !ok {
		return
	}
	ids, err := aud.ActiveSuperAdminIDs(ctx)
	if err != nil {
		return
	}
	if rider.DistrictCode != "" {
		// A district admin sees the applications of their own district; a legacy rider row with no
		// district is Super Admin-only, the same rule canActForRider applies.
		if districtIDs, derr := aud.ActiveDistrictAdminIDs(ctx, rider.DistrictCode); derr == nil {
			ids = appendUnique(ids, districtIDs...)
		}
	}
	if len(ids) == 0 {
		return
	}
	zone := rider.HubZone
	if name, zerr := h.repo.ZoneName(ctx, rider.StateCode, rider.HubZone); zerr == nil && name != "" {
		zone = name
	}
	// EnqueueManyInbox, not EnqueueMany: an admin signs in to the web portal and holds no push
	// token, so EnqueueMany would drop every recipient before the row was ever written.
	_ = h.notifier.EnqueueManyInbox(ctx, ids, "RIDER_APPLICATION_SUBMITTED",
		"New rider application", rider.FullName+" · "+zone,
		map[string]any{
			"riderId":      rider.RiderID,
			"zoneId":       rider.HubZone,
			"districtCode": rider.DistrictCode,
			"deepLink":     "/admin/super/delivery-boys?riderId=" + rider.RiderID,
		})
}

// appendUnique appends the ids not already in list, preserving order and dropping empties.
func appendUnique(list []string, extra ...string) []string {
	seen := make(map[string]bool, len(list))
	for _, id := range list {
		seen[id] = true
	}
	for _, id := range extra {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		list = append(list, id)
	}
	return list
}

// applicantOwnerIDs are the owner ids a rider's own media upload can carry: the partner app
// uploads under delivery-{phone}, and a signed-in upload carries the user id.
func applicantOwnerIDs(ctx context.Context, phone string) []string {
	owners := []string{"delivery-" + phone}
	if digits := digitsOnly(phone); digits != "" && digits != phone {
		owners = append(owners, "delivery-"+digits, "delivery-+"+digits)
	}
	if uid := auth.UserID(ctx); uid != "" {
		owners = append(owners, uid, "delivery-"+uid)
	}
	return owners
}

// documentsOwnedByApplicant checks every submitted document key (and the cheque image) against
// media.assets. A key that does not exist, or exists under another owner, fails the check.
func (h *Handler) documentsOwnedByApplicant(ctx context.Context, phone string, req *ApplyRequest) (bool, error) {
	owners := applicantOwnerIDs(ctx, phone)
	allowed := func(owner string) bool {
		trimmed := strings.TrimSpace(owner)
		for _, o := range owners {
			if o != "" && strings.EqualFold(trimmed, strings.TrimSpace(o)) {
				return true
			}
		}
		return false
	}
	check := func(idOrKey string) (bool, error) {
		idOrKey = strings.TrimSpace(idOrKey)
		if idOrKey == "" {
			return true, nil
		}
		owner, found, err := h.repo.MediaAssetOwner(ctx, idOrKey)
		if err != nil {
			return false, err
		}
		if !found {
			return false, nil
		}
		return allowed(owner), nil
	}
	for i := range req.Documents {
		d := &req.Documents[i]
		for _, ref := range []string{d.AssetID, d.FileKey} {
			ok, err := check(ref)
			if err != nil {
				return false, err
			}
			if !ok {
				return false, nil
			}
		}
	}
	for _, ref := range []string{req.Bank.ChequeAssetID, req.Bank.ChequeKey} {
		ok, err := check(ref)
		if err != nil {
			return false, err
		}
		if !ok {
			return false, nil
		}
	}
	return true, nil
}

func validateApplication(req *ApplyRequest) (string, bool) {
	req.FullName = strings.TrimSpace(req.FullName)
	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	req.StateCode = strings.ToUpper(strings.TrimSpace(req.StateCode))
	req.HubZone = strings.TrimSpace(req.HubZone)
	req.Address = strings.TrimSpace(req.Address)
	req.City = strings.TrimSpace(req.City)
	req.Pincode = strings.TrimSpace(req.Pincode)
	req.VehicleType = strings.ToUpper(strings.TrimSpace(req.VehicleType))
	if len(req.FullName) < 3 {
		return "full name is required", false
	}
	if !emailPattern.MatchString(req.Email) {
		return "a valid email address is required", false
	}
	if len(req.StateCode) != 2 {
		return "a 2-letter state code is required", false
	}
	if req.HubZone == "" {
		return "a hub zone is required", false
	}
	if len(req.Address) < 5 {
		return "a delivery address is required", false
	}
	if req.City == "" {
		return "a city is required", false
	}
	if !pincodePattern.MatchString(req.Pincode) {
		return "a 6-digit pincode is required", false
	}
	emergency, ok := NormalizePhone(req.EmergencyContact)
	if !ok {
		return "a valid 10-digit emergency contact is required", false
	}
	req.EmergencyContact = strings.TrimPrefix(emergency, "+91")
	cap, ok := CapacityForVehicle(req.VehicleType)
	if !ok {
		return "vehicle type must be BICYCLE, TWO_WHEELER or FOUR_WHEELER", false
	}
	if req.MaxCapacity == 0 {
		req.MaxCapacity = cap
	}
	if req.MaxCapacity < 1 || req.MaxCapacity > cap {
		return fmt.Sprintf("%s capacity is capped at %d orders", req.VehicleType, cap), false
	}
	// 0241: a motorized rider must supply the driving licence and RC numbers. Their length is
	// checked after the document set below, so a rider who has not captured the DL/RC photos is
	// told about the missing document first (the app can only read the numbers off them).
	// Only the SHA-256 hash and masked tail are stored; the district itself is validated
	// against admins.district_master by the handler.
	req.DistrictCode = strings.ToUpper(strings.TrimSpace(req.DistrictCode))
	req.DLNumber = normalizeCredential(req.DLNumber)
	req.RCNumber = normalizeCredential(req.RCNumber)
	if req.Bank.AccountName = strings.TrimSpace(req.Bank.AccountName); req.Bank.AccountName == "" {
		return "bank account name is required", false
	}
	digits := digitsOnly(req.Bank.AccountNumber)
	if len(digits) < 9 || len(digits) > 18 {
		return "a valid bank account number is required", false
	}
	req.Bank.IFSC = strings.ToUpper(strings.TrimSpace(req.Bank.IFSC))
	if !ifscPattern.MatchString(req.Bank.IFSC) {
		return "a valid IFSC is required", false
	}
	req.Bank.ChequeKey = strings.TrimSpace(req.Bank.ChequeKey)
	req.Bank.ChequeAssetID = strings.TrimSpace(req.Bank.ChequeAssetID)

	seen := map[string]bool{}
	for i := range req.Documents {
		d := &req.Documents[i]
		d.DocType = strings.ToUpper(strings.TrimSpace(d.DocType))
		d.FileKey = strings.TrimSpace(d.FileKey)
		d.AssetID = strings.TrimSpace(d.AssetID)
		if !validDocTypes[d.DocType] {
			return "unknown document type: " + d.DocType, false
		}
		if seen[d.DocType] {
			return "duplicate document: " + d.DocType, false
		}
		seen[d.DocType] = true
		if d.FileKey == "" {
			return "a private file key is required for " + d.DocType, false
		}
	}
	for _, required := range requiredDocsFor(req.VehicleType) {
		if !seen[required] {
			return "missing required document: " + required, false
		}
	}
	// 0241: the numbers themselves, once the DL/RC photographs are all captured. A motorized
	// rider without them cannot be matched to a licence or an RC at the RTO.
	if req.VehicleType != VehicleBicycle {
		if len(req.DLNumber) < 8 || len(req.DLNumber) > 24 {
			return "a valid driving licence number is required", false
		}
		if len(req.RCNumber) < 6 || len(req.RCNumber) > 24 {
			return "a valid RC number is required", false
		}
	}
	return "", true
}

func maskAccount(raw string) string {
	digits := digitsOnly(raw)
	if len(digits) <= 4 {
		return "••••" + digits
	}
	return "••••••••" + digits[len(digits)-4:]
}

func digitsOnly(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] >= '0' && s[i] <= '9' {
			b.WriteByte(s[i])
		}
	}
	return b.String()
}

// ---------------------------------------------------------------- admin review

func (h *Handler) listApplications(w http.ResponseWriter, r *http.Request) {
	f := ListFilter{
		StateCode: strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("state"))),
		Status:    strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status"))),
		Limit:     httpx.LimitParam(r, 100, 200),
	}
	if auth.Role(r.Context()) == auth.RoleDistrictAdmin {
		f.StateCode = auth.StateCode(r.Context())
	}
	if f.Status == "ALL" {
		f.Status = ""
	} else if f.Status == "" {
		f.Status = StatusPendingReview
	}
	if f.Status != "" && !validRiderStatus(f.Status) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_status", "unknown rider status")
		return
	}
	items, err := h.repo.List(r.Context(), f)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, items)
}

func (h *Handler) getApplication(w http.ResponseWriter, r *http.Request) {
	d, ok, err := h.repo.Detail(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok || !canActForRider(r.Context(), d.Rider) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "application not found")
		return
	}
	httpx.JSON(w, http.StatusOK, d)
}

type verifyRequest struct {
	DocType        string `json:"docType"`
	ApproveProfile bool   `json:"approveProfile"`
}

func (h *Handler) verifyApplication(w http.ResponseWriter, r *http.Request) {
	var req verifyRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid verify payload")
		return
	}
	id := chi.URLParam(r, "id")
	d, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok || !canActForRider(r.Context(), d.Rider) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "application not found")
		return
	}
	reviewer := auth.UserID(r.Context())
	if req.DocType != "" {
		dt := strings.ToUpper(strings.TrimSpace(req.DocType))
		// 0241: the payout account is verified through the same review call so the approval
		// gate (bank status == VERIFIED) is reachable from the admin board.
		if dt == "BANK" {
			if err := h.repo.SetBankStatus(r.Context(), id, DocVerified, "", reviewer); err != nil {
				h.writeErr(w, err)
				return
			}
			h.auditEvent(r.Context(), "DELIVERY_BOY_BANK_VERIFIED", id, nil, nil)
		} else {
			if !validDocTypes[dt] {
				httpx.Fail(w, http.StatusBadRequest, "invalid_doc_type", "unknown document type")
				return
			}
			if err := h.repo.SetDocumentStatus(r.Context(), id, dt, DocVerified, "", reviewer); err != nil {
				h.writeErr(w, err)
				return
			}
			h.auditEvent(r.Context(), "DELIVERY_BOY_DOC_VERIFIED", id, nil, map[string]any{"docType": dt})
		}
	}
	if req.ApproveProfile {
		if err := h.repo.ApproveProfile(r.Context(), id, reviewer); err != nil {
			h.writeErr(w, err)
			return
		}
		h.auditEvent(r.Context(), "DELIVERY_BOY_VERIFY", id, nil, map[string]any{"status": StatusVerified})
	}
	if req.DocType == "" && !req.ApproveProfile {
		httpx.Fail(w, http.StatusBadRequest, "nothing_to_do", "verify a document or approve the profile")
		return
	}
	h.respondDetail(w, r, id)
}

type reasonRequest struct {
	Reason string `json:"reason"`
}

func (h *Handler) rejectApplication(w http.ResponseWriter, r *http.Request) {
	var req reasonRequest
	if err := httpx.Decode(r, &req); err != nil || strings.TrimSpace(req.Reason) == "" {
		httpx.Fail(w, http.StatusBadRequest, "reason_required", "a rejection reason is required")
		return
	}
	id := chi.URLParam(r, "id")
	d, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok || !canActForRider(r.Context(), d.Rider) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "application not found")
		return
	}
	switch d.Status {
	case StatusApplied, StatusPendingReview, StatusChangesRequested, StatusVerified, StatusRejected:
	default:
		httpx.Fail(w, http.StatusConflict, "invalid_transition", "suspend or blacklist an active rider instead")
		return
	}
	if err := h.repo.SetStatus(r.Context(), id, StatusRejected, req.Reason); err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_REJECT", id, nil, map[string]any{"reason": req.Reason})
	h.respondDetail(w, r, id)
}

type documentReplacementRequest struct {
	FileKey string `json:"fileKey"`
	AssetID string `json:"assetId"`
	Notes   string `json:"notes"`
}

// adminUploadDocumentReplacement lets an admin upload the clear photo collected offline from the
// rider. The document returns to PENDING (rejection reason cleared) for normal per-document review.
func (h *Handler) adminUploadDocumentReplacement(w http.ResponseWriter, r *http.Request) {
	var req documentReplacementRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid document replacement payload")
		return
	}
	dt := strings.ToUpper(strings.TrimSpace(chi.URLParam(r, "docType")))
	if !validDocTypes[dt] {
		httpx.Fail(w, http.StatusBadRequest, "invalid_doc_type", "unknown document type")
		return
	}
	fileKey := strings.TrimSpace(req.FileKey)
	if fileKey == "" {
		httpx.Fail(w, http.StatusBadRequest, "file_key_required", "the replacement file key is required")
		return
	}
	id := chi.URLParam(r, "id")
	d, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok || !canActForRider(r.Context(), d.Rider) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "application not found")
		return
	}
	assetID := strings.TrimSpace(req.AssetID)
	if err := h.repo.AdminUploadDocumentReplacement(
		r.Context(), id, dt, fileKey, assetID, auth.UserID(r.Context())); err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_DOC_REUPLOAD_ADMIN", id, nil, map[string]any{
		"docType": dt, "assetId": assetID, "notes": strings.TrimSpace(req.Notes),
	})
	h.respondDetail(w, r, id)
}

// requestReupload sends an application back to the rider for a fix-and-resubmit (0249). It replaces
// the retired 410 stub: the admin names the documents the rider has to re-capture (or leaves the list
// empty to flag every document that is not VERIFIED yet) with one short reason, the rider's status
// becomes CHANGES_REQUESTED and the rider resubmits through POST /delivery/register. A permanent
// rejection stays on PUT /delivery/register/{id}/reject, and an admin-supplied replacement photo
// stays on PUT /delivery/register/{id}/documents/{docType}/reupload.
func (h *Handler) requestReupload(w http.ResponseWriter, r *http.Request) {
	var req reuploadRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid changes payload")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if len(req.Reason) < 4 {
		httpx.Fail(w, http.StatusBadRequest, "reason_required", "a reason for the changes is required")
		return
	}
	docTypes, bank, ok := changeTargets(req.DocTypes)
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "invalid_doc_type", "unknown document type")
		return
	}
	id := chi.URLParam(r, "id")
	d, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok || !canActForRider(r.Context(), d.Rider) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "application not found")
		return
	}
	switch d.Status {
	case StatusApplied, StatusPendingReview, StatusChangesRequested, StatusVerified, StatusRejected:
	default:
		httpx.Fail(w, http.StatusConflict, "invalid_transition",
			"suspend or blacklist an active rider instead")
		return
	}
	if err := h.repo.RequestChanges(r.Context(), id, docTypes, bank, req.Reason,
		auth.UserID(r.Context())); err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_CHANGES_REQUESTED", id, nil, map[string]any{
		"reason": req.Reason, "docTypes": docTypes, "bank": bank,
	})
	h.respondDetail(w, r, id)
}

// reuploadRequest is the admin "request changes" payload: the documents the rider has to re-capture
// (empty means every document not yet VERIFIED) plus the short note shown on the flagged tiles.
type reuploadRequest struct {
	Reason   string   `json:"reason"`
	DocTypes []string `json:"docTypes"`
}

// changeTargets normalizes the admin's flagged document list. "BANK" flags the payout account
// instead of a document (the same convention the per-document verify endpoint uses), an empty list
// flags nothing explicitly, and an unknown type is a 400 rather than a silent no-op.
func changeTargets(raw []string) (docTypes []string, bank bool, ok bool) {
	seen := map[string]bool{}
	out := []string{}
	for _, entry := range raw {
		dt := strings.ToUpper(strings.TrimSpace(entry))
		if dt == "" {
			continue
		}
		if dt == "BANK" {
			bank = true
			continue
		}
		if !validDocTypes[dt] {
			return nil, false, false
		}
		if seen[dt] {
			continue
		}
		seen[dt] = true
		out = append(out, dt)
	}
	if len(raw) > 0 && len(out) == 0 && !bank {
		// Every entry was blank: the payload named nothing at all.
		return nil, false, false
	}
	return out, bank, true
}

func (h *Handler) activateApplication(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	d, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "application not found")
		return
	}
	if d.Status != StatusVerified {
		httpx.Fail(w, http.StatusConflict, "not_verified", "the profile must be verified before activation")
		return
	}
	if err := h.repo.SetStatus(r.Context(), id, StatusActive, ""); err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_ACTIVATE", id, nil, map[string]any{"status": StatusActive})
	h.respondDetail(w, r, id)
}

func (h *Handler) suspend(w http.ResponseWriter, r *http.Request) {
	var req reasonRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid suspend payload")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if req.Reason == "" {
		httpx.Fail(w, http.StatusBadRequest, "reason_required", "a suspension reason is required")
		return
	}
	id := chi.URLParam(r, "id")
	d, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok || !canActForRider(r.Context(), d.Rider) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "rider not found")
		return
	}
	if d.Status != StatusActive && d.Status != StatusSuspended {
		httpx.Fail(w, http.StatusConflict, "not_active", "only an active or suspended rider can be suspended")
		return
	}
	if err := h.repo.SetStatus(r.Context(), id, StatusSuspended, req.Reason); err != nil {
		h.writeErr(w, err)
		return
	}
	h.cache.Del(r.Context(), cache.DeliveryRiderLocation(id))
	h.auditEvent(r.Context(), "DELIVERY_BOY_SUSPEND", id, nil, map[string]any{"reason": req.Reason})
	h.respondDetail(w, r, id)
}

func (h *Handler) blacklist(w http.ResponseWriter, r *http.Request) {
	var req reasonRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid blacklist payload")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if req.Reason == "" {
		httpx.Fail(w, http.StatusBadRequest, "reason_required", "a blacklist reason is required")
		return
	}
	id := chi.URLParam(r, "id")
	d, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "rider not found")
		return
	}
	if d.Status == StatusBlacklisted {
		httpx.Fail(w, http.StatusConflict, "already_blacklisted", "this rider is already blacklisted")
		return
	}
	if err := h.repo.SetStatus(r.Context(), id, StatusBlacklisted, req.Reason); err != nil {
		h.writeErr(w, err)
		return
	}
	h.cache.Del(r.Context(), cache.DeliveryRiderLocation(id))
	h.auditEvent(r.Context(), "DELIVERY_BOY_BLACKLIST", id, nil, map[string]any{"reason": req.Reason})
	h.respondDetail(w, r, id)
}

func (h *Handler) respondDetail(w http.ResponseWriter, r *http.Request, id string) {
	d, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "application not found")
		return
	}
	httpx.JSON(w, http.StatusOK, d)
}

// me returns the authenticated rider's current application/active record (any status) so the
// partner app can render "under review", "verified", "suspended" etc. on cold start. 0249: the
// response also carries the rider's own document set and payout account (statuses, reviewer notes
// and the masked tails only — never a raw DL / RC / account number), so a CHANGES_REQUESTED or
// REJECTED rider reopens a prefilled form with only the flagged documents to re-capture.
func (h *Handler) me(w http.ResponseWriter, r *http.Request) {
	phone, ok := NormalizePhone(auth.Phone(r.Context()))
	if !ok {
		httpx.Fail(w, http.StatusUnauthorized, "phone_required", "a verified phone is required")
		return
	}
	rider, err := h.repo.RiderByPhone(r.Context(), phone)
	if errors.Is(err, ErrNotFound) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no rider application for this phone")
		return
	}
	if err != nil {
		h.writeErr(w, err)
		return
	}
	detail, found, err := h.repo.Detail(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no rider application for this phone")
		return
	}
	httpx.JSON(w, http.StatusOK, riderSelf{
		Rider:          detail.Rider,
		Documents:      detail.Documents,
		BankAccount:    detail.BankAccount,
		DlNumberMasked: detail.DlNumberMasked,
		RcNumberMasked: detail.RcNumberMasked,
	})
}

// riderSelf is the GET /delivery/me projection: the rider row plus their own KYC set, payout
// account and masked credential tails (the same shape the admin detail carries, minus the
// admin-only duplicate-face match).
type riderSelf struct {
	Rider
	Documents      []Document   `json:"documents"`
	BankAccount    *BankAccount `json:"bankAccount,omitempty"`
	DlNumberMasked string       `json:"dlNumberMasked,omitempty"`
	RcNumberMasked string       `json:"rcNumberMasked,omitempty"`
}

type updateMeRequest struct {
	Email       string `json:"email"`
	VehicleType string `json:"vehicleType"`
	MaxCapacity int    `json:"maxCapacity"`
	HubZone     string `json:"hubZone"`
}

// validateProfile normalizes and checks the rider-editable fields. Capacity is hard-capped by the
// chosen vehicle and may never drop below the rider's current load.
func validateProfile(req *updateMeRequest, currentLoad int) (string, bool) {
	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	req.VehicleType = strings.ToUpper(strings.TrimSpace(req.VehicleType))
	req.HubZone = strings.TrimSpace(req.HubZone)
	if !emailPattern.MatchString(req.Email) {
		return "a valid email address is required", false
	}
	cap, ok := CapacityForVehicle(req.VehicleType)
	if !ok {
		return "vehicle type must be BICYCLE, TWO_WHEELER or FOUR_WHEELER", false
	}
	if req.HubZone == "" {
		return "a hub zone is required", false
	}
	if req.MaxCapacity == 0 {
		req.MaxCapacity = cap
	}
	if req.MaxCapacity < 1 || req.MaxCapacity > cap {
		return fmt.Sprintf("%s capacity is capped at %d orders", req.VehicleType, cap), false
	}
	if req.MaxCapacity < currentLoad {
		return fmt.Sprintf("capacity cannot be below your current load of %d", currentLoad), false
	}
	return "", true
}

// updateMe lets an active rider change their own contact email and work preferences (vehicle,
// capacity, hub zone) without a new admin-reviewed application. Identity, KYC and bank fields stay
// admin-owned.
func (h *Handler) updateMe(w http.ResponseWriter, r *http.Request) {
	var req updateMeRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid profile payload")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if msg, ok := validateProfile(&req, rider.CurrentLoad); !ok {
		httpx.Fail(w, http.StatusBadRequest, "invalid_profile", msg)
		return
	}
	// 0245: a changed hub zone must be a real active delivery.zones row in the rider's state,
	// so a profile edit cannot persist a zone code the database does not know.
	if !strings.EqualFold(req.HubZone, rider.HubZone) {
		zoneOK, err := h.repo.ZoneActive(r.Context(), rider.StateCode, req.HubZone)
		if err != nil {
			h.writeErr(w, err)
			return
		}
		if !zoneOK {
			httpx.Fail(w, http.StatusBadRequest, "invalid_profile", "unknown state/zone")
			return
		}
	}
	before := map[string]any{
		"vehicleType": rider.VehicleType, "maxCapacity": rider.MaxCapacity, "hubZone": rider.HubZone,
		"emailChanged": rider.Email != req.Email,
	}
	updated, err := h.repo.UpdateProfile(
		r.Context(), rider.RiderID, req.Email, req.VehicleType, req.MaxCapacity, req.HubZone)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_UPDATE_PROFILE", rider.RiderID, before, map[string]any{
		"vehicleType": updated.VehicleType, "maxCapacity": updated.MaxCapacity, "hubZone": updated.HubZone,
		"emailChanged": updated.Email != rider.Email,
	})
	httpx.JSON(w, http.StatusOK, updated)
}

// ---------------------------------------------------------------- availability + location

// activeOrders returns every ASSIGNED/ACCEPTED job for the signed-in rider, including the ordered
// multi-stop sequence, so the partner app can render one combined route.
func (h *Handler) activeOrders(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	orders, err := h.repo.ActiveOrders(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, orders)
}

type heartbeatRequest struct {
	Latitude  *float64 `json:"latitude"`
	Longitude *float64 `json:"longitude"`
	Available *bool    `json:"available"`
}

func (h *Handler) heartbeat(w http.ResponseWriter, r *http.Request) {
	var req heartbeatRequest
	if err := httpx.Decode(r, &req); err != nil || req.Latitude == nil || req.Longitude == nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "latitude and longitude are required")
		return
	}
	if *req.Latitude < -90 || *req.Latitude > 90 || *req.Longitude < -180 || *req.Longitude > 180 {
		httpx.Fail(w, http.StatusBadRequest, "invalid_coordinates", "coordinates are out of range")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	now := time.Now().UTC().Format(time.RFC3339)
	hb := Heartbeat{RiderID: rider.RiderID, Latitude: *req.Latitude, Longitude: *req.Longitude, UpdatedAt: now}
	// High-frequency active-leg GPS lives exclusively in Valkey (0258): the location JSON is
	// the dispatch source of truth and the zone geo set backs spatial lookup. Postgres is
	// mirrored at most once per 2 minutes (TTLDeliveryRiderMirror), so a 5–10 s ping cadence
	// never writes a row per ping while shift-start/pickup/drop milestones still persist.
	h.cache.SetJSON(r.Context(), cache.DeliveryRiderLocation(rider.RiderID), hb, cache.TTLDeliveryRiderLocation)
	if err := h.cache.GeoAdd(r.Context(), cache.DeliveryRiderGeo(rider.HubZone),
		hb.Latitude, hb.Longitude, rider.RiderID); err != nil {
		slog.Debug("delivery: geo add failed", "rider", rider.RiderID, "err", err)
	}
	if err := h.cache.AcquireLock(r.Context(), cache.DeliveryRiderMirror(rider.RiderID), cache.TTLDeliveryRiderMirror); err == nil {
		_ = h.repo.Heartbeat(r.Context(), rider.RiderID, hb.Latitude, hb.Longitude)
	}
	w.WriteHeader(http.StatusNoContent)
}

type availabilityRequest struct {
	Available bool `json:"available"`
}

func (h *Handler) setAvailability(w http.ResponseWriter, r *http.Request) {
	var req availabilityRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid availability payload")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if req.Available {
		// Going online must clear every precedence gate in evalGoOnlineGate (status, booked
		// gig, geofence, store QR, face check). This legacy route only flips the flag, so
		// refuse it and point the caller at the gated endpoint.
		httpx.Fail(w, http.StatusConflict, "use_go_online_gate", "use POST /delivery/go-online to go online")
		return
	}
	if err := h.repo.SetAvailability(r.Context(), rider.RiderID, false); err != nil {
		h.writeErr(w, err)
		return
	}
	h.cache.Del(r.Context(), cache.DeliveryRiderLocation(rider.RiderID))
	h.markShiftOffline(r.Context(), rider.RiderID)
	httpx.JSON(w, http.StatusOK, map[string]any{"available": false})
}

func (h *Handler) onlineRiders(w http.ResponseWriter, r *http.Request) {
	f := ListFilter{
		StateCode:  strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("state"))),
		OnlyOnline: true,
		Limit:      httpx.LimitParam(r, 100, 200),
	}
	if auth.Role(r.Context()) == auth.RoleDistrictAdmin {
		f.StateCode = auth.StateCode(r.Context())
	}
	riders, err := h.repo.List(r.Context(), f)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	out := make([]RiderLocation, 0, len(riders))
	for _, rider := range riders {
		var hb Heartbeat
		if !h.cache.GetJSON(r.Context(), cache.DeliveryRiderLocation(rider.RiderID), &hb) {
			continue
		}
		out = append(out, RiderLocation{Rider: rider, Lat: hb.Latitude, Lng: hb.Longitude})
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (h *Handler) adminRiders(w http.ResponseWriter, r *http.Request) {
	f := ListFilter{
		StateCode: strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("state"))),
		Status:    strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status"))),
		Available: strings.EqualFold(r.URL.Query().Get("available"), "true"),
		Limit:     httpx.LimitParam(r, 100, 200),
	}
	if auth.Role(r.Context()) == auth.RoleDistrictAdmin {
		f.StateCode = auth.StateCode(r.Context())
	}
	if f.Status != "" && !validRiderStatus(f.Status) {
		httpx.Fail(w, http.StatusBadRequest, "invalid_status", "unknown rider status")
		return
	}
	riders, err := h.repo.List(r.Context(), f)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	ids := make([]string, 0, len(riders))
	for _, rider := range riders {
		ids = append(ids, rider.RiderID)
	}
	openStops, err := h.repo.RiderCurrentStopStatuses(r.Context(), ids)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	for i := range riders {
		riders[i].CurrentCategory = riderCategory(riders[i], openStops[riders[i].RiderID])
	}
	httpx.JSON(w, http.StatusOK, riders)
}

// riderCategory projects a rider's live state onto the admin board tabs. An open stop wins over the
// availability toggle (the rider is physically executing a leg), and a full rider is Busy even when
// they forgot to toggle off.
func riderCategory(rider Rider, openStop string) string {
	if rider.CurrentLoad >= rider.MaxCapacity && rider.MaxCapacity > 0 {
		return "BUSY"
	}
	switch openStop {
	case StopAtPickup:
		return "AT_PICKUP"
	case StopAtCustomer, StopPickedUp:
		return "AT_DELIVERY"
	case StopPending:
		return "BUSY"
	}
	if rider.CurrentLoad > 0 {
		return "BUSY"
	}
	if rider.IsAvailable {
		return "AVAILABLE"
	}
	return "OFFLINE"
}

func (h *Handler) adminLocation(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	rider, err := h.repo.RiderByID(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !canActForState(r.Context(), rider.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "rider not found")
		return
	}
	var hb Heartbeat
	if h.cache.GetJSON(r.Context(), cache.DeliveryRiderLocation(id), &hb) {
		httpx.JSON(w, http.StatusOK, map[string]any{
			"riderId": id, "latitude": hb.Latitude, "longitude": hb.Longitude,
			"updatedAt": hb.UpdatedAt, "source": "valkey",
		})
		return
	}
	lat, lng, seen, ok := h.repo.HeartbeatLocation(r.Context(), id)
	if !ok {
		httpx.JSON(w, http.StatusOK, map[string]any{"riderId": id, "source": "none"})
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"riderId": id, "latitude": lat, "longitude": lng, "updatedAt": seen, "source": "mirror",
	})
}

// ---------------------------------------------------------------- dispatch + execution

type dispatchRequest struct {
	CustomerOrderID string `json:"customerOrderId"`
	// CustomerUserID is set by the internal checkout dispatch path so the handover OTP can be
	// enqueued to the customer's notification inbox. Never accepted from the admin JSON body.
	CustomerUserID    string   `json:"-"`
	StoreID           string   `json:"storeId"`
	StoreLabel        string   `json:"storeLabel"`
	StoreAddress      string   `json:"storeAddress"`
	StoreLatitude     *float64 `json:"storeLatitude"`
	StoreLongitude    *float64 `json:"storeLongitude"`
	CustomerName      string   `json:"customerName"`
	CustomerPhone     string   `json:"customerPhone"`
	CustomerAddress   string   `json:"customerAddress"`
	DropLatitude      *float64 `json:"dropLatitude"`
	DropLongitude     *float64 `json:"dropLongitude"`
	RequireOTP        bool     `json:"requireOtp"`
	PayoutAmountPaisa int64    `json:"payoutAmountPaisa"`
}

// candidateRiders returns ACTIVE/online/under-capacity riders in the scope with a fresh Valkey
// coordinate, excluding riders who have already declined this job and riders whose assigned
// hub_zone is a DRAFT / PAUSED / ARCHIVED delivery zone (only LIVE and SOFT_LAUNCH zones are
// dispatchable; a rider with no hub_zone or a free-text hub_zone that names no zone stays in
// the legacy pool).
func (h *Handler) candidateRiders(ctx context.Context, stateCode string, excluded map[string]bool) ([]RiderLocation, error) {
	f := ListFilter{OnlyOnline: true, Limit: 200, StateCode: stateCode}
	riders, err := h.repo.List(ctx, f)
	if err != nil {
		return nil, err
	}
	zones, err := h.repo.DispatchZoneFilter(ctx, stateCode)
	if err != nil {
		return nil, err
	}
	// A pending, unaccepted offer does not raise current_load. Skip those riders so one rider cannot
	// accumulate offers while other eligible riders stay idle; the offer is re-scored once accepted.
	riderIDs := make([]string, 0, len(riders))
	for _, rider := range riders {
		riderIDs = append(riderIDs, rider.RiderID)
	}
	pending, err := h.repo.PendingOfferRiderIDs(ctx, riderIDs, "")
	if err != nil {
		return nil, err
	}
	candidates := make([]RiderLocation, 0, len(riders))
	for _, rider := range riders {
		if excluded[rider.RiderID] || pending[rider.RiderID] || !zones.Allows(rider.HubZone) {
			continue
		}
		var hb Heartbeat
		if !h.cache.GetJSON(ctx, cache.DeliveryRiderLocation(rider.RiderID), &hb) {
			continue
		}
		loc := RiderLocation{Rider: rider, Lat: hb.Latitude, Lng: hb.Longitude}
		candidates = append(candidates, loc)
	}
	// Only riders already carrying work need a route lookup; load == 0 cannot have open stops.
	loaded := make([]string, 0, len(candidates))
	for _, c := range candidates {
		if c.Rider.CurrentLoad > 0 {
			loaded = append(loaded, c.Rider.RiderID)
		}
	}
	activeStops, err := h.repo.ActiveStopsByRider(ctx, loaded)
	if err != nil {
		return nil, err
	}
	for i := range candidates {
		candidates[i].ActiveStops = activeStops[candidates[i].Rider.RiderID]
	}
	return candidates, nil
}

func (h *Handler) assign(w http.ResponseWriter, r *http.Request) {
	var req dispatchRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid dispatch payload")
		return
	}
	if strings.TrimSpace(req.CustomerOrderID) == "" || strings.TrimSpace(req.StoreID) == "" ||
		req.StoreLatitude == nil || req.StoreLongitude == nil || req.DropLatitude == nil || req.DropLongitude == nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_dispatch", "order, store and coordinates are required")
		return
	}
	stateCode := ""
	if auth.Role(r.Context()) == auth.RoleDistrictAdmin {
		stateCode = auth.StateCode(r.Context())
	}
	created, otp, assigned, err := h.dispatch(r.Context(), req, stateCode)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !assigned {
		httpx.Fail(w, http.StatusServiceUnavailable, "no_rider_available", "no rider is currently available")
		return
	}
	resp := map[string]any{"order": created}
	if otp != "" {
		// Internal-only: the checkout context delivers this to the customer. Never logged.
		resp["customerOtp"] = otp
	}
	httpx.JSON(w, http.StatusCreated, resp)
}

// DispatchOrder is the internal order-ready entry used by checkout. It is idempotent per customer
// order (a repeated PACKED transition never double-assigns) and best-effort: assigned=false means
// no eligible rider, never an error.
func (h *Handler) DispatchOrder(ctx context.Context, req contracts.DeliveryDispatchRequest) (bool, error) {
	if strings.TrimSpace(req.CustomerOrderID) == "" || strings.TrimSpace(req.StoreID) == "" {
		return false, fmt.Errorf("%w: customer order and store are required", ErrConflict)
	}
	existing, err := h.repo.HasCustomerOrder(ctx, req.CustomerOrderID, req.StoreID)
	if err != nil {
		return false, err
	}
	if existing {
		return true, nil
	}
	storeLat, storeLng := req.StoreLatitude, req.StoreLongitude
	dropLat, dropLng := req.DropLatitude, req.DropLongitude
	_, _, assigned, err := h.dispatch(ctx, dispatchRequest{
		CustomerOrderID:   req.CustomerOrderID,
		CustomerUserID:    req.CustomerUserID,
		StoreID:           req.StoreID,
		StoreLabel:        req.StoreName,
		StoreAddress:      req.StoreAddress,
		StoreLatitude:     &storeLat,
		StoreLongitude:    &storeLng,
		CustomerName:      req.CustomerName,
		CustomerPhone:     req.CustomerPhone,
		CustomerAddress:   req.CustomerAddress,
		DropLatitude:      &dropLat,
		DropLongitude:     &dropLng,
		RequireOTP:        req.RequireOTP,
		PayoutAmountPaisa: req.PayoutAmountPaisa,
	}, req.StateCode)
	// 0255: a concurrent dispatch for the same order + store won the race between the
	// HasCustomerOrder read above and the insert, so the partial unique index rejected this
	// one. The job exists and the winner already pinged the rider: this call is idempotent.
	if errors.Is(err, ErrAlreadyDispatched) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	return assigned, nil
}

// dispatch picks the best candidate and creates the job + stops. It is shared by the admin assign
// endpoint and checkout auto-dispatch; stateCode scopes candidate riders.
func (h *Handler) dispatch(ctx context.Context, req dispatchRequest, stateCode string) (Order, string, bool, error) {
	// Zone-first dispatch (0258): resolve the store's home zone, then the spillover neighbour
	// ring. When the store sits inside a zone, riders are only matched inside that ring (home
	// zone first; paused neighbouring zones stay eligible); only a store outside every zone
	// keeps the legacy state-wide pool.
	zonePlanIDs := []string{}
	homeZone := DispatchZone{}
	haveZone := false
	if req.StoreLatitude != nil && req.StoreLongitude != nil {
		ids, home, ok, zerr := h.dispatchZonePlan(ctx, *req.StoreLatitude, *req.StoreLongitude)
		if zerr != nil {
			return Order{}, "", false, zerr
		}
		zonePlanIDs, homeZone, haveZone = ids, home, ok
	}
	var candidates []RiderLocation
	var err error
	if haveZone {
		zoneCodes := map[string]bool{
			strings.ToLower(strings.TrimSpace(homeZone.ZoneCode)): true,
			strings.ToLower(strings.TrimSpace(homeZone.ZoneID)):   true,
		}
		// Home zone first: only when no rider is free there does the spillover ring open.
		candidates, err = h.candidateRidersForZones(ctx, stateCode, nil, zonePlanIDs[:1], zoneCodes)
		if err == nil && len(candidates) == 0 && len(zonePlanIDs) > 1 {
			candidates, err = h.candidateRidersForZones(ctx, stateCode, nil, zonePlanIDs, zoneCodes)
		}
	} else {
		candidates, err = h.candidateRiders(ctx, stateCode, nil)
	}
	if err != nil {
		return Order{}, "", false, err
	}
	// Wave 2B: riders with a booked slot for the current IST hour are preferred, then the usual
	// distance/load scoring decides.
	if candidates, err = h.preferBookedSlotRiders(ctx, candidates, time.Now()); err != nil {
		return Order{}, "", false, err
	}
	// Wave 2A: skip riders whose cash cap is breached for a physical COD order; prepaid orders
	// keep the full candidate pool.
	if isCod, amount, cerr := h.repo.CheckoutOrderCOD(ctx, req.CustomerOrderID); cerr != nil {
		return Order{}, "", false, cerr
	} else if isCod && amount > 0 {
		candidates, err = h.filterCodEligible(ctx, candidates, amount)
		if err != nil {
			return Order{}, "", false, err
		}
	}
	best, err := PickRiderWithStops(candidates, *req.StoreLatitude, *req.StoreLongitude,
		*req.DropLatitude, *req.DropLongitude, h.matrix)
	if err != nil {
		return Order{}, "", false, err
	}
	if best == nil {
		return Order{}, "", false, nil
	}

	orderID := "dlv-" + shortID()
	pickupID := "stop-" + shortID()
	dropID := "stop-" + shortID()
	dropSeconds, dropMeters, err := h.matrix.Travel(*req.StoreLatitude, *req.StoreLongitude, *req.DropLatitude, *req.DropLongitude)
	if err != nil {
		return Order{}, "", false, err
	}
	approachSeconds, approachMeters, err := h.matrix.Travel(best.Lat, best.Lng, *req.StoreLatitude, *req.StoreLongitude)
	if err != nil {
		return Order{}, "", false, err
	}
	totalMeters := dropMeters + approachMeters
	etaSeconds := dropSeconds + approachSeconds
	// Kitchen Rush Mode (0213): while a Food shop is in a rush, new orders need its prep buffer on
	// top of the kitchen's estimate, so the offer's ETA is pushed out by the same minutes checkout
	// locked on the order. A rider is never asked to reach a shop before the food can exist, and the
	// number travels on the offer so the sheet can say why it is longer than usual.
	prepMins := h.repo.RushPrepBufferMins(ctx, req.StoreID)
	if prepMins > 0 {
		etaSeconds += int64(prepMins) * 60
	}
	expires := time.Now().Add(h.offerWindow())
	district, _ := h.repo.StoreDistrict(ctx, req.StoreID)
	order := Order{
		OrderID: orderID, CustomerOrderID: req.CustomerOrderID, StoreID: req.StoreID,
		RiderID: best.Rider.RiderID, Status: OrderAssigned,
		TotalDistanceMeters: totalMeters, EstimatedDurationSecs: etaSeconds,
		PayoutAmountPaisa: req.PayoutAmountPaisa, RequireOTP: req.RequireOTP,
		DistrictCode: district, EstimatedPrepMins: prepMins,
	}
	// Stamp the home zone exactly like the manual assign path so zone dashboards count every
	// auto-dispatched order, and freeze the zone's manual surge at offer time.
	if haveZone && strings.TrimSpace(homeZone.ZoneID) != "" {
		order.ZoneID = homeZone.ZoneID
		if surgePaisa, _ := zoneFeeSnapshot(ctx, h.repo, homeZone.ZoneID); surgePaisa > 0 {
			order.SurgeAmountPaisa = surgePaisa
		}
	}
	pickup := Stop{StopID: pickupID, Sequence: 1, StopType: "PICKUP", Label: req.StoreLabel, Address: req.StoreAddress,
		Latitude: req.StoreLatitude, Longitude: req.StoreLongitude}
	drop := Stop{StopID: dropID, Sequence: 2, StopType: "DROP", Label: req.CustomerName, Address: req.CustomerAddress,
		Latitude: req.DropLatitude, Longitude: req.DropLongitude, CustomerName: req.CustomerName,
		CustomerPhone: req.CustomerPhone}
	// The solver groups stops by order to enforce pickup-before-drop; new rows need the id before they
	// are inserted, while CreateOrder still binds them through its own order id.
	pickup.DeliveryOrderID = orderID
	drop.DeliveryOrderID = orderID
	stops := []Stop{pickup, drop}
	route, _ := json.Marshal([]string{pickupID, dropID})
	order.RouteSequence = route

	// Globally re-optimize the rider's whole open route (all accepted orders plus the new pair).
	// Started stops stay pinned; unstarted stops may be reordered. Fall back to the insertion
	// heuristic only if the exact solver cannot produce a valid sequence.
	if len(best.ActiveStops) > 0 {
		all := make([]Stop, 0, len(best.ActiveStops)+2)
		all = append(all, best.ActiveStops...)
		all = append(all, pickup, drop)
		combined, err := OptimizeGlobalRoute(all, best.Lat, best.Lng, h.matrix)
		if err != nil {
			combined, err = OptimizeStopSequence(best.ActiveStops, pickup, drop, h.matrix)
			if err != nil {
				return Order{}, "", false, err
			}
		}
		existing := make([]Stop, 0, len(best.ActiveStops))
		for _, s := range combined {
			if s.StopID == pickupID {
				pickup.Sequence = s.Sequence
			} else if s.StopID == dropID {
				drop.Sequence = s.Sequence
			} else {
				existing = append(existing, s)
			}
		}
		stops = []Stop{pickup, drop}
		if err := h.repo.ResequenceActiveStops(ctx, best.Rider.RiderID, existing, int64(len(combined)+1)); err != nil {
			return Order{}, "", false, err
		}
	}
	var otp string
	var otpHash string
	var otpExpires *time.Time
	if req.RequireOTP {
		otp = newOTP()
		otpHash = hashOTP(otp, dropID)
		// Issue with the full handover window; Repo.UpdateStop re-arms it when the rider reaches
		// the door, so the code is always live at the moment the customer is asked for it.
		exp := time.Now().Add(handoverOTPTTL)
		otpExpires = &exp
	}
	created, err := h.repo.CreateOrder(ctx, order, stops, otpHash, otpExpires, &expires, false)
	if err != nil {
		return Order{}, "", false, err
	}
	h.auditEvent(ctx, "DELIVERY_BOY_ASSIGN", created.OrderID, nil, map[string]any{
		"riderId": best.Rider.RiderID, "customerOrderId": req.CustomerOrderID,
	})
	h.notifyRider(ctx, best.Rider, created)
	h.notifySellerSLARisk(ctx, req.StoreID, req.CustomerOrderID, etaSeconds)
	if otp != "" && req.CustomerUserID != "" {
		h.notifyCustomerOTP(ctx, req.CustomerUserID, req.CustomerOrderID, otp)
	}
	return created, otp, true, nil
}

// sellerSLABreachSeconds is the projected end-to-end delivery time at/above which a fresh assignment
// is treated as an at-risk pickup for the seller. Evaluated only when an order is dispatched, so no
// scheduler is involved.
const sellerSLABreachSeconds int64 = 30 * 60

// notifySellerSLARisk warns the seller when a new assignment's projected end-to-end ETA is already at
// or over the delivery-risk threshold. Best-effort: the dispatch result never depends on the alert.
func (h *Handler) notifySellerSLARisk(ctx context.Context, storeID, customerOrderID string, etaSeconds int64) {
	if h.notifier == nil || storeID == "" || etaSeconds < sellerSLABreachSeconds {
		return
	}
	minutes := (etaSeconds + 59) / 60
	_ = h.notifier.EnqueueSeller(ctx, []string{storeID}, "SELLER_SLA_BREACH",
		"Delivery SLA at risk",
		fmt.Sprintf("A delivery for order %s is projected to take about %d minutes.", customerOrderID, minutes),
		map[string]any{
			"orderId": customerOrderID,
			"kind":    "SELLER_SLA_BREACH",
			"url":     "/seller/orders/" + customerOrderID,
		})
}

// notifyCustomerOTP enqueues the handover OTP to the customer's durable notification inbox so the
// rider's "Verify & deliver" step is reachable end-to-end. The code is user-facing copy; the data
// payload carries only the order id (no PII) and the OTP is never logged.
func (h *Handler) notifyCustomerOTP(ctx context.Context, userID, customerOrderID, otp string) {
	if h.notifier == nil || userID == "" {
		return
	}
	_ = h.notifier.Enqueue(ctx, userID, "DELIVERY_OTP",
		"Delivery OTP",
		"Your delivery OTP is "+otp+". Share it with the rider only when your order arrives.",
		map[string]any{"orderId": customerOrderID})
}

// notifyOrderDelivered enqueues ORDER_DELIVERED to the customer once a completed delivery route (no
// failed drop) closes. Best-effort: the delivery state is already committed, and a notification
// hiccup must never fail the rider's completion. The customer user is resolved from the checkout
// order (cross-context by id) so the inbox row lands on the right account.
func (h *Handler) notifyOrderDelivered(ctx context.Context, order Order) {
	if h.notifier == nil || h.orders == nil || order.CustomerOrderID == "" {
		return
	}
	if order.Status != OrderRouteComplete {
		return
	}
	for i := range order.Stops {
		if order.Stops[i].StopType == "DROP" && order.Stops[i].Status == StopFailed {
			return // a failed drop is terminal but not a completed delivery — say nothing
		}
	}
	userID, err := h.orders.CustomerUserID(ctx, order.CustomerOrderID)
	if err != nil || userID == "" {
		return
	}
	_ = h.notifier.Enqueue(ctx, userID, "ORDER_DELIVERED",
		"Your order has been delivered",
		"Your order "+order.CustomerOrderID+" has been delivered. Tap to view it.",
		map[string]any{"orderId": order.CustomerOrderID, "status": "DELIVERED"})
}

// notifyDeliveryFailed fans a failed PICKUP/DROP terminal state out to both sides of the order: the
// shopper (their delivery will not arrive) and the seller (their parcel did not leave the store or did
// not land). Best-effort: the stop state is already committed and a notification hiccup must never
// fail the rider's action.
func (h *Handler) notifyDeliveryFailed(ctx context.Context, order Order) {
	if h.notifier == nil || order.CustomerOrderID == "" {
		return
	}
	failedPickup := order.Status == OrderCancelled
	failedDrop := false
	reason := ""
	for i := range order.Stops {
		if order.Stops[i].Status != StopFailed {
			continue
		}
		if order.Stops[i].StopType == "DROP" && order.Status == OrderRouteComplete {
			failedDrop = true
		}
		if reason == "" && order.Stops[i].FailureReason != "" {
			reason = order.Stops[i].FailureReason
		}
	}
	if !failedPickup && !failedDrop {
		return
	}
	data := map[string]any{"orderId": order.CustomerOrderID, "status": order.Status}
	customerTitle := "Your delivery could not be completed"
	if failedPickup {
		customerTitle = "Your delivery was cancelled"
	}
	customerBody := "Order " + order.CustomerOrderID + " was not delivered"
	if reason != "" {
		customerBody += " (" + reason + ")"
	}
	customerBody += ". We are arranging your refund or a replacement with the store."
	if h.orders != nil {
		if userID, err := h.orders.CustomerUserID(ctx, order.CustomerOrderID); err == nil && userID != "" {
			_ = h.notifier.Enqueue(ctx, userID, "ORDER_DELIVERY_FAILED", customerTitle, customerBody, data)
		}
	}
	if order.StoreID != "" {
		sellerTitle := "Delivery failed"
		if failedPickup {
			sellerTitle = "Pickup failed — delivery cancelled"
		}
		sellerBody := "Order " + order.CustomerOrderID + " "
		if failedPickup {
			sellerBody += "was not picked up and has been cancelled."
		} else {
			sellerBody += "could not be handed over at the door; the parcel is on its way back."
		}
		if reason != "" {
			sellerBody += " Reason: " + reason
		}
		_ = h.notifier.EnqueueSeller(ctx, []string{order.StoreID}, "SELLER_DELIVERY_FAILED", sellerTitle, sellerBody, data)
	}
}

// handoverResendRequest names the arrived DROP stop whose customer code should be re-minted.
type handoverResendRequest struct {
	StopID string `json:"stopId"`
}

// handoverResendResponse confirms a fresh handover code was minted. The digits are never returned to
// the rider — they are pushed to the customer's inbox/push channel.
type handoverResendResponse struct {
	OrderID   string `json:"orderId"`
	StopID    string `json:"stopId"`
	ExpiresAt string `json:"expiresAt"`
	// Notified is true when the customer inbox accepted the new code.
	Notified bool `json:"notified"`
}

// resendHandoverOTP mints a new customer handover code for an arrived DROP stop, resets the attempt
// counter and delivers the digits to the customer. It is the rider's escape hatch when the customer
// lost the SMS/inbox entry or the previous code expired/locked.
func (h *Handler) resendHandoverOTP(w http.ResponseWriter, r *http.Request) {
	var req handoverResendRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid resend payload")
		return
	}
	req.StopID = strings.TrimSpace(req.StopID)
	if req.StopID == "" {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "stop id is required")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	order, err := h.repo.orderByID(r.Context(), rider.RiderID, chi.URLParam(r, "orderId"))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	var target *Stop
	for i := range order.Stops {
		if order.Stops[i].StopID == req.StopID {
			target = &order.Stops[i]
			break
		}
	}
	if target == nil || target.StopType != "DROP" {
		httpx.Fail(w, http.StatusNotFound, "not_found", "that drop stop is not on this order")
		return
	}
	if target.Status != StopAtCustomer {
		httpx.Fail(w, http.StatusConflict, "not_at_customer", "mark the drop as arrived before resending the OTP")
		return
	}
	otp := newOTP()
	expires := time.Now().Add(handoverOTPTTL)
	updated, err := h.repo.IssueHandoverOTP(r.Context(), rider.RiderID, req.StopID, hashOTP(otp, req.StopID), expires)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	notified := false
	if h.orders != nil && updated.CustomerOrderID != "" {
		if userID, err := h.orders.CustomerUserID(r.Context(), updated.CustomerOrderID); err == nil && userID != "" {
			h.notifyCustomerOTP(r.Context(), userID, updated.CustomerOrderID, otp)
			notified = true
		}
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_OTP_RESEND", updated.OrderID, nil, map[string]any{"stopId": req.StopID})
	httpx.JSON(w, http.StatusOK, handoverResendResponse{
		OrderID:   updated.OrderID,
		StopID:    req.StopID,
		ExpiresAt: expires.UTC().Format(time.RFC3339),
		Notified:  notified,
	})
}

func (h *Handler) acceptOrder(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !rider.IsAvailable {
		httpx.Fail(w, http.StatusConflict, "not_available", "go online before accepting an order")
		return
	}
	// A rider at their vehicle cap (2 / 3 / 4 orders at once) cannot take another job; the
	// repository repeats the same predicate as an atomic guard on the update.
	if !HasCapacity(rider) {
		httpx.Fail(w, http.StatusConflict, "at_capacity",
			fmt.Sprintf("you are already at your %s cap of %d orders", rider.VehicleType, rider.MaxCapacity))
		return
	}
	if rider.OrderBlocked {
		httpx.JSON(w, http.StatusForbidden, map[string]any{
			"error": map[string]any{
				"code":    "ORDER_BLOCKED",
				"message": "you are temporarily blocked from accepting orders",
				"details": map[string]any{"orderBlockedUntil": rider.OrderBlockedUntil},
			},
		})
		return
	}
	// 0241: the server-enforced between-order check. A rider whose gate is armed must verify
	// before accepting the NEXT offer; an already-accepted trip keeps running, so food already in
	// hand is never stranded.
	if rider.FaceCheckRequired {
		httpx.JSON(w, http.StatusForbidden, map[string]any{
			"error": map[string]any{
				"code":    FaceCodeCheckRequired,
				"message": "verify your face before accepting the next order",
				"details": map[string]any{"reason": rider.FaceCheckReason},
			},
			"code":              FaceCodeCheckRequired,
			"reason":            rider.FaceCheckReason,
			"faceCheckRequired": true,
		})
		return
	}
	order, err := h.repo.AcceptOrder(r.Context(), rider.RiderID, chi.URLParam(r, "orderId"))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	// Accepting ends a run of explicit declines: the gentle cooldown resets (0258).
	_ = h.repo.ResetExplicitRejectStreak(r.Context(), rider.RiderID)
	h.auditEvent(r.Context(), "DELIVERY_BOY_ACCEPT", order.OrderID, nil, map[string]any{"riderId": rider.RiderID})
	httpx.JSON(w, http.StatusOK, order)
}

// dispatchLegs returns the pickup/drop coordinates of a released job.
func dispatchLegs(order Order) (pickup, drop *Stop, ok bool) {
	for i := range order.Stops {
		s := &order.Stops[i]
		if s.StopType == "PICKUP" && pickup == nil {
			pickup = s
		}
		if s.StopType == "DROP" && drop == nil {
			drop = s
		}
	}
	if pickup == nil || drop == nil ||
		pickup.Latitude == nil || pickup.Longitude == nil ||
		drop.Latitude == nil || drop.Longitude == nil {
		return nil, nil, false
	}
	return pickup, drop, true
}

func (h *Handler) rejectOrder(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	id := chi.URLParam(r, "orderId")
	order, err := h.repo.RejectOrder(r.Context(), rider.RiderID, id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	rejectCount, blockedUntil, err := h.repo.IncrementDailyReject(r.Context(), rider.RiderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	// Gentle cooldown (0258): three consecutive EXPLICIT declines pause new offers for 5
	// minutes — no rupee deduction. A lone free rider is auto-lifted so work never stalls.
	streak, pauseUntil, streakErr := h.repo.IncrementExplicitRejectStreak(r.Context(), rider.RiderID)
	if streakErr == nil && streak >= RejectPauseAfterCount {
		_ = h.repo.LiftOfferPauseIfNoOtherFree(r.Context(), rider.RiderID)
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_REJECT_ORDER", id, nil, map[string]any{
		"riderId": rider.RiderID, "attempt": order.DispatchAttempts,
		"dailyRejectCount": rejectCount, "explicitRejectStreak": streak,
	})

	reassigned, err := h.retryReleasedOrder(r.Context(), order, rider.StateCode)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	resp := map[string]any{
		"reassigned":       reassigned,
		"exhausted":        !reassigned && order.DispatchAttempts >= h.maxDispatchAttempts,
		"dailyRejectCount": rejectCount,
	}
	if blockedUntil != nil {
		resp["orderBlockedUntil"] = blockedUntil.UTC().Format(time.RFC3339)
	}
	if pauseUntil != nil {
		// Calm cooldown banner: no fine, offers resume at this time.
		resp["offerPauseUntil"] = pauseUntil.UTC().Format(time.RFC3339)
		resp["offerPauseSeconds"] = int(RejectPauseWindow.Seconds())
		resp["offerPauseReason"] = "three active skips in a row — offers resume shortly"
		resp["finePaisa"] = 0
	}
	httpx.JSON(w, http.StatusOK, resp)
}

// retryReleasedOrder re-scores the remaining candidates for a released job and re-offers it. It
// leaves the order REJECTED when the attempt cap is reached or no eligible rider remains.
func (h *Handler) retryReleasedOrder(ctx context.Context, order Order, stateCode string) (bool, error) {
	if order.DispatchAttempts >= h.maxDispatchAttempts {
		return false, nil
	}
	excluded := map[string]bool{}
	for _, riderID := range order.ExcludedRiderIDs {
		excluded[riderID] = true
	}
	pickup, drop, ok := dispatchLegs(order)
	if !ok {
		return false, nil
	}
	candidates, err := h.candidateRiders(ctx, stateCode, excluded)
	if err != nil {
		return false, err
	}
	next, err := PickRiderWithStops(candidates, *pickup.Latitude, *pickup.Longitude,
		*drop.Latitude, *drop.Longitude, h.matrix)
	if err != nil {
		return false, err
	}
	if next == nil {
		return false, nil
	}
	// The fallback chain uses the same global solver as the first offer: the released job's pair is
	// merged into the next rider's complete open route, not appended blindly. The combined order is
	// computed before the claim; it is persisted after ReassignOrder so the stop updates are scoped to
	// the rider who now owns the job.
	var combined []Stop
	if len(next.ActiveStops) > 0 {
		all := make([]Stop, 0, len(next.ActiveStops)+2)
		all = append(all, next.ActiveStops...)
		all = append(all, *pickup, *drop)
		combined, err = OptimizeGlobalRoute(all, next.Lat, next.Lng, h.matrix)
		if err != nil {
			combined, err = OptimizeStopSequence(next.ActiveStops, *pickup, *drop, h.matrix)
			if err != nil {
				return false, err
			}
		}
	}
	approachSeconds, approachMeters, err := h.matrix.Travel(
		next.Lat, next.Lng, *pickup.Latitude, *pickup.Longitude,
	)
	if err != nil {
		return false, err
	}
	dropSeconds, dropMeters, err := h.matrix.Travel(
		*pickup.Latitude, *pickup.Longitude, *drop.Latitude, *drop.Longitude,
	)
	if err != nil {
		return false, err
	}
	updated, err := h.repo.ReassignOrder(
		ctx, order.OrderID, next.Rider.RiderID,
		time.Now().Add(h.offerWindow()),
		approachMeters+dropMeters, approachSeconds+dropSeconds,
	)
	if err != nil {
		return false, err
	}
	if combined != nil {
		if err := h.repo.ResequenceAssignedRoute(ctx, next.Rider.RiderID, updated.OrderID,
			combined, int64(len(combined)+1)); err != nil {
			// The offer is already claimed and still valid; a failed re-sequence only means the
			// stops keep their previous order, so keep the offer and leave an audit trail.
			h.auditEvent(ctx, "DELIVERY_BOY_REASSIGN_RESEQUENCE_FAILED", updated.OrderID, nil,
				map[string]any{"riderId": next.Rider.RiderID})
		}
	}
	h.auditEvent(ctx, "DELIVERY_BOY_REASSIGN", updated.OrderID, nil, map[string]any{
		"riderId": next.Rider.RiderID, "attempt": updated.DispatchAttempts,
	})
	h.notifyRider(ctx, next.Rider, updated)
	return true, nil
}

// ExpireOffers releases ASSIGNED jobs whose accept window (DELIVERY_OFFER_TTL_SECONDS) elapsed
// and re-offers them to the next candidate. It is safe to run on multiple gateway instances: the
// conditional reject makes exactly one worker win a given order, and an accepted order is never
// touched.
func (h *Handler) ExpireOffers(ctx context.Context) (int, error) {
	ids, err := h.repo.ExpiredAssignments(ctx, 25)
	if err != nil {
		return 0, err
	}
	expired := 0
	for _, id := range ids {
		if err := ctx.Err(); err != nil {
			return expired, err
		}
		order, err := h.repo.OrderByID(ctx, id)
		if err != nil || order.Status != OrderAssigned {
			continue
		}
		origin, err := h.repo.RiderByID(ctx, order.RiderID)
		if err != nil {
			continue
		}
		released, err := h.repo.RejectOrder(ctx, order.RiderID, id)
		if err != nil {
			continue
		}
		expired++
		h.auditEvent(ctx, "DELIVERY_BOY_OFFER_EXPIRED", id, nil, map[string]any{
			"riderId": order.RiderID, "attempt": released.DispatchAttempts,
		})
		if _, err := h.retryReleasedOrder(ctx, released, origin.StateCode); err != nil {
			slog.Warn("delivery: expired offer reassign failed", "order", id, "err", err)
		}
	}
	return expired, nil
}

// Call rows are swept so a killed app / lost push can never hold the one-open-call index forever.
const (
	deliveryCallRingTTL   = 45 * time.Second
	deliveryCallActiveTTL = 2 * time.Hour
)

// RetryAwaitingDispatch re-offers PACKED orders that have no live delivery job. It is the durable
// recovery path for a background auto-dispatch that failed (checkout raises STALE_AUTO_DISPATCH)
// or ran before any rider was online. Orders whose store already exhausted the dispatch-attempt
// cap are skipped; each retry re-runs checkout's order-ready dispatch through the wired retrier,
// so the retry takes the same payment gate, split and handover-OTP path as pack time.
func (h *Handler) RetryAwaitingDispatch(ctx context.Context) (int, error) {
	if h.repo == nil || h.readyRetry == nil {
		return 0, nil
	}
	ids, err := h.repo.PackedOrdersAwaitingDispatch(ctx, 60*time.Second, h.maxDispatchAttempts, 50)
	if err != nil {
		return 0, err
	}
	retried := 0
	for _, id := range ids {
		if err := ctx.Err(); err != nil {
			return retried, err
		}
		if err := h.readyRetry.RetryOrderDispatch(ctx, id); err != nil {
			slog.Warn("delivery: awaiting-dispatch retry failed",
				"customerOrderId", id, "err", err)
			continue
		}
		retried++
	}
	return retried, nil
}

// RunExpiry sweeps elapsed offers until ctx is cancelled. Started by the composition root when a
// database is configured.
func (h *Handler) RunExpiry(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	retryTicker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	defer retryTicker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			n, err := h.ExpireOffers(ctx)
			if err != nil {
				slog.Warn("delivery: offer expiry sweep failed", "err", err)
			} else if n > 0 {
				slog.Info("delivery: expired offers re-offered", "count", n)
			}
			calls, err := h.repo.SweepOpenCalls(ctx, deliveryCallRingTTL, deliveryCallActiveTTL)
			if err != nil {
				slog.Warn("delivery: call expiry sweep failed", "err", err)
			} else if calls > 0 {
				slog.Info("delivery: stale calls closed", "count", calls)
			}
		case <-retryTicker.C:
			retried, err := h.RetryAwaitingDispatch(ctx)
			if err != nil {
				slog.Warn("delivery: awaiting-dispatch retry failed", "err", err)
			} else if retried > 0 {
				slog.Info("delivery: awaiting orders re-dispatched", "count", retried)
			}
			if h.autoCancel != nil {
				if err := h.autoCancel(ctx); err != nil {
					slog.Warn("delivery: seller-ignore auto-cancel failed", "err", err)
				}
			}
			ghosts, err := h.repo.SweepGhostRiders(ctx, cache.TTLDeliveryRiderLocation)
			if err != nil {
				slog.Warn("delivery: ghost rider sweep failed", "err", err)
			}
			for _, g := range ghosts {
				h.cache.Del(ctx, cache.DeliveryRiderLocation(g.RiderID))
				h.cache.GeoRemove(ctx, cache.DeliveryRiderGeo(g.HubZone), g.RiderID)
				h.markShiftOffline(ctx, g.RiderID)
			}
			if len(ghosts) > 0 {
				slog.Info("delivery: stale riders swept offline", "count", len(ghosts))
			}
		}
	}
}

type stopStatusRequest struct {
	Status        string `json:"status"`
	FailureReason string `json:"failureReason"`
}

func (h *Handler) updateStop(w http.ResponseWriter, r *http.Request) {
	var req stopStatusRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid stop status payload")
		return
	}
	status := strings.ToUpper(strings.TrimSpace(req.Status))
	switch status {
	case StopAtPickup, StopPickedUp, StopAtCustomer, StopDelivered, StopFailed:
	default:
		httpx.Fail(w, http.StatusBadRequest, "invalid_status", "unknown stop status")
		return
	}
	req.FailureReason = strings.TrimSpace(req.FailureReason)
	if status == StopFailed && len(req.FailureReason) < 3 {
		httpx.Fail(w, http.StatusBadRequest, "reason_required", "a failure reason is required")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	stopID := chi.URLParam(r, "stopId")
	// Marking a DROP AT_CUSTOMER re-arms its handover OTP window inside Repo.UpdateStop, so the code
	// is always live at the door no matter how slow the trip was.
	if status == StopAtPickup || status == StopDelivered {
		if err := h.checkGeofence(r.Context(), rider.RiderID, stopID); err != nil {
			h.writeErr(w, err)
			return
		}
	}
	if status == StopDelivered {
		_, hash, _, err := h.repo.OTPTarget(r.Context(), rider.RiderID, chi.URLParam(r, "stopId"))
		if err != nil {
			h.writeErr(w, err)
			return
		}
		if hash != "" {
			httpx.Fail(w, http.StatusConflict, "otp_required", "verify the customer OTP to complete this stop")
			return
		}
	}
	order, err := h.repo.UpdateStop(r.Context(), rider.RiderID, chi.URLParam(r, "stopId"), status, req.FailureReason)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	action := "DELIVERY_BOY_STOP_" + status
	if status == StopDelivered {
		action = "DELIVERY_BOY_DELIVERED"
	}
	if status == StopPickedUp {
		action = "DELIVERY_BOY_PICKUP"
	}
	h.auditEvent(r.Context(), action, order.OrderID, nil, map[string]any{"stopId": chi.URLParam(r, "stopId")})
	if status == StopDelivered {
		h.notifyOrderDelivered(r.Context(), order)
	}
	if status == StopFailed {
		h.notifyDeliveryFailed(r.Context(), order)
	}
	httpx.JSON(w, http.StatusOK, order)
}

type pickupVerifyRequest struct {
	StopID string `json:"stopId"`
	OTP    string `json:"otp"`
	// Token is the retired legacy handover capability (0088). It is decoded only so a stale rider
	// build reaches the pickup_otp_required answer instead of a body error; it is never accepted.
	Token string `json:"token,omitempty"`
}

// verifyPickup validates the seller's 4-digit pickup OTP and advances the PICKUP stop to PICKED_UP.
// Same shape as verifyOTP: geofence, then issue/expiry, then one consumed attempt, then the compare,
// so a wrong code burns an attempt and the sixth guess is locked out.
func (h *Handler) verifyPickup(w http.ResponseWriter, r *http.Request) {
	var req pickupVerifyRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid pickup payload")
		return
	}
	req.StopID = strings.TrimSpace(req.StopID)
	otp := digitsOnly(req.OTP)
	if req.StopID == "" || len(otp) != 4 {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "stop id and a 4-digit pickup OTP are required")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if err := h.checkGeofence(r.Context(), rider.RiderID, req.StopID); err != nil {
		h.writeErr(w, err)
		return
	}
	if err := h.repo.PickupStopExists(r.Context(), rider.RiderID, req.StopID); err != nil {
		h.writeErr(w, err)
		return
	}
	attempts, err := h.cache.PickupOTPAttempts(r.Context(), req.StopID)
	if err != nil {
		if errors.Is(err, cache.ErrPickupOTPStoreUnavailable) {
			h.writeErr(w, ErrPickupOTPUnavailable)
			return
		}
		h.writeErr(w, err)
		return
	}
	if attempts >= cache.PickupOTPMaxAttempts {
		h.writeErr(w, ErrPickupOTPLocked)
		return
	}
	verdict, err := h.cache.VerifyPickupOTP(r.Context(), req.StopID, hashOTP(otp, req.StopID))
	if err != nil {
		if errors.Is(err, cache.ErrPickupOTPStoreUnavailable) {
			h.writeErr(w, ErrPickupOTPUnavailable)
			return
		}
		h.writeErr(w, err)
		return
	}
	switch verdict {
	case cache.PickupOTPVerifyOK:
	case cache.PickupOTPVerifyInvalid, cache.PickupOTPVerifyLocked:
		// The guess that reaches the cap is still an invalid code; the next call is locked.
		h.writeErr(w, ErrInvalidPickupOTP)
		return
	case cache.PickupOTPVerifyExpired:
		h.writeErr(w, ErrPickupOTPExpired)
		return
	default:
		h.writeErr(w, ErrPickupOTPRequired)
		return
	}
	order, err := h.repo.VerifyPickup(r.Context(), rider.RiderID, req.StopID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_PICKUP", order.OrderID, nil, map[string]any{
		"stopId": req.StopID, "pickupOtp": true,
	})
	httpx.JSON(w, http.StatusOK, order)
}

// CancelForCustomerOrder implements contracts.DeliveryCanceller. Checkout calls it after an order is
// cancelled or rejected so the delivery job follows immediately (0194): before pickup the job is
// cancelled and the rider freed; after pickup it becomes RTO and the rider is told to bring the goods
// back to the store. Idempotent — a repeated cancellation finds no live job and does nothing.
func (h *Handler) CancelForCustomerOrder(ctx context.Context, customerOrderID, reason string) error {
	outcome, err := h.repo.CancelForCustomerOrder(ctx, customerOrderID, reason)
	if err != nil {
		return err
	}
	if !outcome.Found {
		return nil
	}
	h.auditEvent(ctx, "DELIVERY_JOB_"+outcome.Mode, outcome.OrderID, nil, map[string]any{
		"customerOrderId": customerOrderID,
		"reason":          reason,
	})
	if h.notifier == nil || outcome.RiderUserID == "" {
		return nil
	}
	title, body := "Order cancelled",
		"This order was cancelled. You do not need to pick it up."
	if outcome.Mode == CancelModeRTO {
		title = "Return to store"
		body = "This order was cancelled after pickup. Bring the items back to " +
			storeLabel(outcome.Store) + "."
	}
	_ = h.notifier.Enqueue(ctx, outcome.RiderUserID, "ORDER_CANCELLED", title, body,
		map[string]any{"orderId": outcome.OrderID, "customerOrderId": customerOrderID, "mode": outcome.Mode})
	return nil
}

// completeRTO closes an RTO job once the rider has handed the parcel back at the store.
// initiateRTO is the rider's "Customer unreachable" action at the door: the trip becomes a return
// to the store, checkout.orders closes as Cancelled in the same transaction, and no uncollected COD
// is credited to the rider's cash balance.
func (h *Handler) initiateRTO(w http.ResponseWriter, r *http.Request) {
	var req stopStatusRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid RTO payload")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	order, err := h.repo.InitiateRTO(r.Context(), rider.RiderID, chi.URLParam(r, "orderId"), req.FailureReason)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_RTO_INITIATED", order.OrderID, nil, map[string]any{
		"riderId": rider.RiderID,
		"reason":  req.FailureReason,
	})
	httpx.JSON(w, http.StatusOK, order)
}

func (h *Handler) completeRTO(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	orderID := chi.URLParam(r, "orderId")
	order, err := h.repo.CompleteRTO(r.Context(), rider.RiderID, orderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_RTO_RETURN", orderID, nil, map[string]any{
		"riderId": rider.RiderID,
	})
	httpx.JSON(w, http.StatusOK, order)
}

// markPaymentReceived is the rider's "Payment received" confirmation for a COD DROP stop (cash or
// the delivery UPI QR). Once set, the DROP may be marked DELIVERED (UpdateStop gate, 0077).
func (h *Handler) markPaymentReceived(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	// Body is optional (prepaid orders have nothing to collect): {mode: "CASH"|"UPI_QR",
	// amountPaisa: n} records how the doorstep COD was paid.
	var collection struct {
		Mode        string `json:"mode"`
		AmountPaisa int64  `json:"amountPaisa"`
	}
	if r.ContentLength > 0 {
		if err := httpx.Decode(r, &collection); err != nil {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
			return
		}
	}
	order, err := h.repo.MarkPaymentReceived(r.Context(), rider.RiderID,
		chi.URLParam(r, "stopId"), chi.URLParam(r, "orderId"), collection.Mode, collection.AmountPaisa)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_PAYMENT_RECEIVED", order.OrderID, nil, map[string]any{
		"stopId": chi.URLParam(r, "stopId"), "riderId": rider.RiderID,
	})
	h.notifyCodCap(r.Context(), rider.RiderID)
	httpx.JSON(w, http.StatusOK, order)
}

func (h *Handler) getRoute(w http.ResponseWriter, r *http.Request) {
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	order, err := h.repo.Route(r.Context(), rider.RiderID, chi.URLParam(r, "deliveryId"))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	order.Polyline = EncodePolyline(order.Stops)
	httpx.JSON(w, http.StatusOK, order)
}

type otpRequest struct {
	StopID string `json:"stopId"`
	OTP    string `json:"otp"`
}

func (h *Handler) verifyOTP(w http.ResponseWriter, r *http.Request) {
	var req otpRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid OTP payload")
		return
	}
	if len(digitsOnly(req.OTP)) != 4 || strings.TrimSpace(req.StopID) == "" {
		httpx.Fail(w, http.StatusBadRequest, "invalid_otp", "a 4-digit OTP and stop id are required")
		return
	}
	rider, err := h.currentRider(r.Context())
	if err != nil {
		h.writeErr(w, err)
		return
	}
	// Idempotent replay: the stop is already delivered (same code, retried on a flaky network, or a
	// double tap), so answer with the terminal order instead of burning an attempt or 404ing on an
	// order that has left ACCEPTED.
	if order, done, err := h.repo.HandoverDelivered(r.Context(), rider.RiderID, req.StopID); err != nil {
		h.writeErr(w, err)
		return
	} else if done {
		httpx.JSON(w, http.StatusOK, order)
		return
	}
	if err := h.checkGeofence(r.Context(), rider.RiderID, req.StopID); err != nil {
		h.writeErr(w, err)
		return
	}
	_, hash, expires, err := h.repo.OTPTarget(r.Context(), rider.RiderID, req.StopID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if hash == "" {
		httpx.Fail(w, http.StatusConflict, "otp_not_required", "this stop does not require an OTP")
		return
	}
	if expires == nil || time.Now().After(*expires) {
		httpx.Fail(w, http.StatusConflict, "otp_expired", "the OTP has expired")
		return
	}
	allowed, err := h.repo.ConsumeOTPAttempt(r.Context(), rider.RiderID, req.StopID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !allowed {
		httpx.Fail(w, http.StatusTooManyRequests, "otp_locked", "too many incorrect OTP attempts")
		return
	}
	want := hashOTP(digitsOnly(req.OTP), req.StopID)
	if subtle.ConstantTimeCompare([]byte(hash), []byte(want)) != 1 {
		httpx.Fail(w, http.StatusUnauthorized, "otp_incorrect", "incorrect OTP")
		return
	}
	order, err := h.repo.UpdateStop(r.Context(), rider.RiderID, req.StopID, StopDelivered, "")
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_DELIVERED", order.OrderID, nil, map[string]any{"stopId": req.StopID, "otp": true})
	h.notifyOrderDelivered(r.Context(), order)
	httpx.JSON(w, http.StatusOK, order)
}

type ratingRequest struct {
	Rating  int    `json:"rating"`
	Comment string `json:"comment"`
}

func (h *Handler) rate(w http.ResponseWriter, r *http.Request) {
	var req ratingRequest
	if err := httpx.Decode(r, &req); err != nil || req.Rating < 1 || req.Rating > 5 {
		httpx.Fail(w, http.StatusBadRequest, "invalid_rating", "rating must be between 1 and 5")
		return
	}
	orderID := chi.URLParam(r, "orderId")
	riderID, customerOrderID, status, err := h.repo.OrderForRating(r.Context(), orderID)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if status != OrderRouteComplete {
		httpx.Fail(w, http.StatusConflict, "not_completed", "only a completed delivery can be rated")
		return
	}
	userID := auth.UserID(r.Context())
	if h.orders != nil {
		owned, oerr := h.orders.OrderOwnedBy(r.Context(), customerOrderID, userID)
		if oerr != nil {
			httpx.Fail(w, http.StatusInternalServerError, "delivery_unavailable", "delivery service unavailable")
			return
		}
		if !owned {
			httpx.Fail(w, http.StatusForbidden, "not_order_owner", "only the customer can rate this delivery")
			return
		}
	}
	if err := h.repo.Rate(r.Context(), orderID, riderID, userID, req.Rating, req.Comment); err != nil {
		h.writeErr(w, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{"ok": true})
}

// ---------------------------------------------------------------- helpers

func (h *Handler) currentRider(ctx context.Context) (Rider, error) {
	phone, ok := NormalizePhone(auth.Phone(ctx))
	if !ok {
		return Rider{}, fmt.Errorf("%w: a verified phone is required", ErrConflict)
	}
	rider, err := h.repo.RiderByPhone(ctx, phone)
	if errors.Is(err, ErrNotFound) {
		return Rider{}, fmt.Errorf("%w: no rider application for this phone", ErrNotFound)
	}
	if err != nil {
		return Rider{}, err
	}
	if rider.Status != StatusActive {
		return Rider{}, fmt.Errorf("%w: rider is not active", ErrConflict)
	}
	return rider, nil
}

// canEnrolFace reports whether a rider may enroll or inspect their face biometric anchor.
// Enrollment is post-approval only: an applicant awaiting review, requested to resubmit or
// rejected gets 409, so the anchor is never captured from an unapproved identity. VERIFIED is the
// approved application state; ACTIVE is an already-approved rider.
func canEnrolFace(status string) bool {
	switch status {
	case StatusVerified, StatusActive:
		return true
	}
	return false
}

// currentFaceEnroller resolves the caller's rider for face status/challenge/register, accepting
// approved riders (VERIFIED or ACTIVE) instead of currentRider's ACTIVE-only gate.
func (h *Handler) currentFaceEnroller(ctx context.Context) (Rider, error) {
	phone, ok := NormalizePhone(auth.Phone(ctx))
	if !ok {
		return Rider{}, fmt.Errorf("%w: a verified phone is required", ErrConflict)
	}
	rider, err := h.repo.RiderByPhone(ctx, phone)
	if errors.Is(err, ErrNotFound) {
		return Rider{}, fmt.Errorf("%w: no rider application for this phone", ErrNotFound)
	}
	if err != nil {
		return Rider{}, err
	}
	if !canEnrolFace(rider.Status) {
		return Rider{}, fmt.Errorf("%w: rider is not eligible for face enrollment", ErrConflict)
	}
	return rider, nil
}

// canActForState authorizes an admin action on a rider row that carries only its parent state. A
// district admin is matched on the state it belongs to; a row with a district_code (0241) is
// checked district-first, so a district admin can never act on another district's rider.
func canActForState(ctx context.Context, state string) bool {
	switch auth.Role(ctx) {
	case auth.RoleSuperAdmin:
		return true
	case auth.RoleDistrictAdmin:
		return auth.StateCode(ctx) != "" && auth.StateCode(ctx) == strings.ToUpper(state)
	default:
		return false
	}
}

// canActForRider is canActForState with the 0241 district scope: when the rider row carries a
// district_code the caller must hold that district, and only a legacy row with no district falls
// back to the state comparison.
func canActForRider(ctx context.Context, rider Rider) bool {
	switch auth.Role(ctx) {
	case auth.RoleSuperAdmin:
		return true
	case auth.RoleDistrictAdmin:
		if rider.DistrictCode != "" && auth.DistrictCode(ctx) != "" {
			return auth.CanActForDistrict(ctx, rider.DistrictCode, rider.StateCode)
		}
		return canActForState(ctx, rider.StateCode)
	default:
		return false
	}
}

// notifyRider enqueues the durable order-ping into the shared notifications outbox (FCM/webhook
// drain is owned by internal/notifications). The payload is PII-free: only the job id and TTL.
func (h *Handler) notifyRider(ctx context.Context, rider Rider, order Order) {
	if h.notifier == nil || rider.UserID == "" {
		return
	}
	ttl := int(h.offerWindow() / time.Second)
	if err := h.notifier.Enqueue(ctx, rider.UserID, "delivery_assigned",
		"New delivery assigned",
		"Open Faazio Delivery Partner to accept before the offer expires.",
		map[string]any{"orderId": order.OrderID, "acceptSeconds": ttl, "stops": len(order.Stops)}); err != nil {
		slog.Warn("delivery: rider assignment push enqueue failed",
			"order_id", order.OrderID, "rider_id", rider.RiderID, "err", err)
	}
}

func (h *Handler) auditEvent(ctx context.Context, action, entityID string, before, after any) {
	if h.audit == nil {
		return
	}
	b, _ := json.Marshal(before)
	a, _ := json.Marshal(after)
	_ = h.audit.Audit(ctx, contracts.AuditEntry{
		ActorID:   auth.UserID(ctx),
		ActorRole: auth.Role(ctx),
		Action:    action,
		Entity:    "delivery.delivery_boys",
		EntityID:  entityID,
		Before:    b,
		After:     a,
	})
}

func (h *Handler) writeErr(w http.ResponseWriter, err error) {
	var geofence *GeofenceError
	var faceCheck *ErrFaceCheckRequired
	switch {
	case errors.Is(err, ErrNotFound):
		httpx.Fail(w, http.StatusNotFound, "not_found", "not found")
	case errors.Is(err, ErrConflict):
		httpx.Fail(w, http.StatusConflict, "conflict", err.Error())
	case errors.Is(err, ErrDuplicateCredential):
		httpx.Fail(w, http.StatusConflict, "DUPLICATE_CREDENTIAL",
			"this driving licence, RC number or bank account is already registered to another rider")
	case errors.As(err, &faceCheck):
		httpx.JSON(w, http.StatusForbidden, map[string]any{
			"error": map[string]any{
				"code":    FaceCodeCheckRequired,
				"message": faceCheck.Error(),
				"details": map[string]any{"reason": faceCheck.Reason},
			},
			"code":              FaceCodeCheckRequired,
			"reason":            faceCheck.Reason,
			"faceCheckRequired": true,
		})
	case errors.As(err, &geofence):
		httpx.Fail(w, http.StatusUnprocessableEntity, "geofence_too_far", geofence.Error())
	case errors.Is(err, ErrPaymentRequired):
		httpx.Fail(w, http.StatusConflict, "payment_not_received",
			"confirm 'Payment received' before marking this order delivered")
	case errors.Is(err, ErrPickupUnverified):
		httpx.Fail(w, http.StatusConflict, "pickup_otp_required",
			"enter the seller's pickup OTP to complete this pickup")
	case errors.Is(err, ErrPickupOTPRequired):
		httpx.Fail(w, http.StatusConflict, "pickup_otp_required",
			"ask the seller to open the pickup OTP for this order")
	case errors.Is(err, ErrInvalidPickupOTP):
		httpx.Fail(w, http.StatusUnauthorized, "invalid_pickup_otp",
			"that pickup OTP is not correct for this stop")
	case errors.Is(err, ErrPickupOTPExpired):
		httpx.Fail(w, http.StatusConflict, "pickup_otp_expired",
			"this pickup OTP has expired; ask the seller to refresh it")
	case errors.Is(err, ErrPickupOTPUnavailable):
		httpx.Fail(w, http.StatusServiceUnavailable, "pickup_otp_unavailable",
			"pickup verification is temporarily unavailable, try again")
	case errors.Is(err, ErrPickupOTPLocked):
		httpx.Fail(w, http.StatusTooManyRequests, "pickup_otp_locked",
			"too many incorrect pickup OTP attempts; ask the seller to refresh the code")
	case errors.Is(err, ErrCallingUnavailable):
		httpx.Fail(w, http.StatusServiceUnavailable, "calling_unavailable", "delivery calling is not configured")
	default:
		httpx.Fail(w, http.StatusInternalServerError, "delivery_unavailable", "delivery service unavailable")
	}
}

func newOTP() string {
	n, err := rand.Int(rand.Reader, big.NewInt(10000))
	if err != nil {
		return "0000"
	}
	return fmt.Sprintf("%04d", n.Int64())
}

func hashOTP(otp, stopID string) string {
	sum := sha256.Sum256([]byte(otp + ":" + stopID))
	return fmt.Sprintf("%x", sum[:])
}

// ---------------------------------------------------------------- 0241 lifecycle

// adminResetFace clears a rider's enrolled face (Super Admin only, reason required). It is the
// only way a registration can be replaced: the rider re-enrols three poses and must pass a real
// verification before the gate opens again.
func (h *Handler) adminResetFace(w http.ResponseWriter, r *http.Request) {
	var req reasonRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid reset payload")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if len(req.Reason) < 4 {
		httpx.Fail(w, http.StatusBadRequest, "reason_required", "a reset reason is required")
		return
	}
	id := chi.URLParam(r, "id")
	before, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok || !canActForRider(r.Context(), before.Rider) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "rider not found")
		return
	}
	if _, err := h.repo.ResetFace(r.Context(), id); err != nil {
		h.writeErr(w, err)
		return
	}
	h.cache.Del(r.Context(), cache.DeliveryRiderLocation(id))
	h.auditEvent(r.Context(), "DELIVERY_FACE_RESET", id, before, map[string]any{
		"reason": req.Reason, "actor": auth.UserID(r.Context()),
	})
	h.respondDetail(w, r, id)
}

// adminUnsuspend returns a SUSPENDED rider to ACTIVE (District or Super Admin, reason required)
// and clears an expired temporary order block.
func (h *Handler) adminUnsuspend(w http.ResponseWriter, r *http.Request) {
	var req reasonRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid unsuspend payload")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if len(req.Reason) < 4 {
		httpx.Fail(w, http.StatusBadRequest, "reason_required", "an unsuspend reason is required")
		return
	}
	id := chi.URLParam(r, "id")
	before, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok || !canActForRider(r.Context(), before.Rider) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "rider not found")
		return
	}
	if _, err := h.repo.UnsuspendRider(r.Context(), id); err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_UNSUSPEND", id, before, map[string]any{
		"reason": req.Reason, "status": StatusActive,
	})
	h.respondDetail(w, r, id)
}

// adminUnblacklist returns a BLACKLISTED rider to VERIFIED (Super Admin only, reason required)
// so they re-enter the activation path instead of jumping straight onto a live shift.
func (h *Handler) adminUnblacklist(w http.ResponseWriter, r *http.Request) {
	var req reasonRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "invalid_body", "invalid unblacklist payload")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if len(req.Reason) < 4 {
		httpx.Fail(w, http.StatusBadRequest, "reason_required", "an unblacklist reason is required")
		return
	}
	id := chi.URLParam(r, "id")
	before, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok || !canActForRider(r.Context(), before.Rider) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "rider not found")
		return
	}
	if _, err := h.repo.UnblacklistRider(r.Context(), id); err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_UNBLACKLIST", id, before, map[string]any{
		"reason": req.Reason, "status": StatusVerified,
	})
	h.respondDetail(w, r, id)
}

// adminApproveVehicle applies a staged vehicle upgrade once the admin has reviewed the new
// documents. A district admin may only act inside their own state/district scope.
func (h *Handler) adminApproveVehicle(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	before, ok, err := h.repo.Detail(r.Context(), id)
	if err != nil {
		h.writeErr(w, err)
		return
	}
	if !ok || !canActForRider(r.Context(), before.Rider) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "rider not found")
		return
	}
	updated, err := h.repo.ApproveVehicleUpgrade(r.Context(), id, auth.UserID(r.Context()))
	if err != nil {
		h.writeErr(w, err)
		return
	}
	h.auditEvent(r.Context(), "DELIVERY_BOY_VEHICLE_UPGRADE", id, before, map[string]any{
		"vehicleType": updated.VehicleType, "maxCapacity": updated.MaxCapacity,
	})
	h.respondDetail(w, r, id)
}
