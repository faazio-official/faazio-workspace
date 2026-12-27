// Package delivery owns the delivery-partner domain: rider onboarding/KYC, availability,
// road-aware dispatch, multi-stop execution, handover OTP and ratings.
//
// Future service: Go + Postgres (monolith-breakdown.md §1). Writes are service_role only and every
// partner mutation is audited. Live rider coordinates are authoritative in Valkey; Postgres holds
// the durable business state. Phase 5 (payout engine) is explicitly out of scope.
package delivery

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/contact"
)

// Vehicle types mirror the delivery_vehicle_type enum.
const (
	VehicleBicycle     = "BICYCLE"
	VehicleTwoWheeler  = "TWO_WHEELER"
	VehicleFourWheeler = "FOUR_WHEELER"
)

// CapacityByVehicle is the hard cap enforced at intake (register), on profile edit and on order
// accept: BICYCLE 2, TWO_WHEELER 3, FOUR_WHEELER 4 orders at once.
var CapacityByVehicle = map[string]int{
	VehicleBicycle:     2,
	VehicleTwoWheeler:  3,
	VehicleFourWheeler: 4,
}

// Rider statuses mirror delivery_partner_status.
const (
	StatusApplied       = "APPLIED"
	StatusPendingReview = "PENDING_REVIEW"
	StatusVerified      = "VERIFIED"
	StatusActive        = "ACTIVE"
	StatusSuspended     = "SUSPENDED"
	StatusBlacklisted   = "BLACKLISTED"
	StatusRejected      = "REJECTED"
	// StatusChangesRequested is the fix-and-resubmit loop (0249): an admin sent the application
	// back for one or more documents instead of rejecting it. It is neither a pending review nor a
	// hard rejection — the rider resubmits through POST /delivery/register and lands back in
	// PENDING_REVIEW.
	StatusChangesRequested = "CHANGES_REQUESTED"
)

// Document statuses mirror delivery_doc_status.
const (
	DocPending           = "PENDING"
	DocVerified          = "VERIFIED"
	DocRejected          = "REJECTED"
	DocReuploadRequested = "REUPLOAD_REQUESTED"
)

// Order statuses mirror delivery_order_status.
const (
	OrderAssigned      = "ASSIGNED"
	OrderAccepted      = "ACCEPTED"
	OrderRejected      = "REJECTED"
	OrderRouteComplete = "ROUTE_COMPLETE"
	OrderCancelled     = "CANCELLED"
	// OrderRTO is a job whose order was cancelled after pickup: the rider still holds the goods and
	// keeps the trip until they hand them back at the store (0194).
	OrderRTO = "RTO"
)

// Payout modes mirror delivery_payout_mode (0055). The mode is chosen by an admin at allocation
// and may change until the payout is marked PAID.
const (
	PayoutAutomated = "AUTOMATED"
	PayoutManual    = "MANUAL"
)

func payoutModeOrDefault(mode string) string {
	if strings.EqualFold(strings.TrimSpace(mode), PayoutManual) {
		return PayoutManual
	}
	return PayoutAutomated
}

func validPayoutMode(mode string) bool {
	switch strings.ToUpper(strings.TrimSpace(mode)) {
	case PayoutAutomated, PayoutManual:
		return true
	default:
		return false
	}
}

// Stop statuses mirror delivery_stop_status.
const (
	StopPending    = "PENDING"
	StopAtPickup   = "AT_PICKUP"
	StopPickedUp   = "PICKED_UP"
	StopAtCustomer = "AT_CUSTOMER"
	StopDelivered  = "DELIVERED"
	StopFailed     = "FAILED"
)

// validStopTransition enforces the forward-only route lifecycle documented in
// server-gateway-plan.md: pickup PENDING→AT_PICKUP→PICKED_UP, drop PENDING→AT_CUSTOMER→DELIVERED,
// with FAILED allowed before a stop reaches its terminal state. Repeating the current status is
// idempotent.
func validStopTransition(stopType, current, next string) error {
	if current == next {
		return nil
	}
	allowed := false
	switch stopType {
	case "PICKUP":
		allowed = (current == StopPending && next == StopAtPickup) ||
			(current == StopAtPickup && next == StopPickedUp) ||
			((current == StopPending || current == StopAtPickup) && next == StopFailed)
	case "DROP":
		allowed = (current == StopPending && next == StopAtCustomer) ||
			(current == StopAtCustomer && next == StopDelivered) ||
			((current == StopPending || current == StopAtCustomer) && next == StopFailed)
	}
	if !allowed {
		return fmt.Errorf("%w: invalid %s stop transition %s -> %s", ErrConflict, stopType, current, next)
	}
	return nil
}

// ErrNotFound is returned when a rider/order/stop does not exist.
var ErrNotFound = errors.New("delivery: not found")

// ErrConflict is returned when a mutation is invalid for the current state.
var ErrConflict = errors.New("delivery: state conflict")

// ErrAlreadyDispatched is returned when a live (or completed) job already exists for the
// customer order + store split — the partial unique index on delivery.delivery_orders (0255)
// raised a unique violation because a concurrent dispatch won the race. It wraps ErrConflict so
// the admin HTTP path still answers 409, and DispatchOrder treats it as idempotent success.
var ErrAlreadyDispatched = fmt.Errorf("delivery: order already has a live job: %w", ErrConflict)

// ErrPaymentRequired is returned when a COD drop is marked DELIVERED before the rider confirmed
// "Payment received" (migration 0077).
var ErrPaymentRequired = errors.New("delivery: payment not received")

// ErrPickupUnverified is returned when a PICKUP stop is advanced to PICKED_UP without a verified
// seller pickup OTP (0194; previously the 0088 QR scan).
var ErrPickupUnverified = errors.New("delivery: pickup OTP not verified")

// ErrOrderBlocked is returned when the rider has an active order_blocked_until (blackmark penalty
// or rejection cap). The message carries the block expiry as RFC3339.
type ErrOrderBlocked struct{ Until time.Time }

func (e *ErrOrderBlocked) Error() string {
	return "rider is blocked from accepting orders until " + e.Until.UTC().Format(time.RFC3339)
}

// ErrDuplicateCredential is returned when a driving licence, RC number or bank account already
// belongs to another non-rejected rider (0241 partial unique indexes on the SHA-256 hashes).
var ErrDuplicateCredential = errors.New("delivery: duplicate credential")

// ErrFaceCheckRequired means the rider must pass a face verification before going online or
// accepting the next offer. Reason is the server-owned gate reason (SHIFT_START,
// RANDOM_MID_SHIFT, ADMIN_RESET or PENALTY) so the app can say why the gate is up.
type ErrFaceCheckRequired struct{ Reason string }

func (e *ErrFaceCheckRequired) Error() string {
	if e.Reason == "" {
		return "a face verification is required before continuing"
	}
	return "a face verification is required before continuing (" + e.Reason + ")"
}

// Blackmark reasons stored in delivery.rider_blackmarks.
const (
	BlackmarkDelay         = "DELAY"
	BlackmarkFaceMismatch  = "FACE_MISMATCH"
	BlackmarkOverrideAbuse = "OVERRIDE_ABUSE"
	BlackmarkAdmin         = "ADMIN"
)

// DefaultBlackmarkPenalty is the health-score deduction per reason. FACE_MISMATCH also blocks
// orders for 24h; any blackmark that drops health to or below SevereHealthThreshold is "severe"
// and applies the same 24h block plus a 7-day incentive restriction.
var DefaultBlackmarkPenalty = map[string]int{
	BlackmarkDelay:         5,
	BlackmarkFaceMismatch:  40,
	BlackmarkOverrideAbuse: 25,
	BlackmarkAdmin:         10,
}

const (
	SevereHealthThreshold = 40
	IncentiveRestrictionDays = 7
	DailyRejectBlockLimit = 5
	FaceMismatchBlockHours = 24
)

// Rider is one delivery.delivery_boys row. Phone is PII and only projected to auth-scoped callers.
type Rider struct {
	RiderID string `json:"riderId"`
	// UserID is the checkout.users identity linked at registration. It is the notification-outbox
	// target and is never projected to a client.
	UserID           string  `json:"-"`
	Phone            string  `json:"phone,omitempty"`
	Email            string  `json:"email,omitempty"`
	FullName         string  `json:"fullName"`
	StateCode        string  `json:"stateCode"`
	HubZone          string  `json:"hubZone"`
	// DistrictCode is the admins.district_master code resolved at registration (0241). It is the
	// authoritative admin scope; a legacy row without one falls back to state_code.
	DistrictCode string `json:"districtCode,omitempty"`
	Address          string  `json:"address,omitempty"`
	City             string  `json:"city"`
	Pincode          string  `json:"pincode"`
	EmergencyContact string  `json:"emergencyContact,omitempty"`
	VehicleType      string  `json:"vehicleType"`
	MaxCapacity      int     `json:"maxCapacity"`
	Status           string  `json:"status"`
	IsAvailable      bool    `json:"isAvailable"`
	CurrentLoad      int     `json:"currentLoad"`
	Rating           float64 `json:"rating"`
	CompletedOrders  int     `json:"completedOrders"`
	// Today's shift aggregates. Not projected through GET /delivery/me (json:"-"); the dedicated
	// shift-summary endpoint owns their shape.
	ShiftEarningsPaisa int        `json:"-"`
	ShiftResetAt       *time.Time `json:"-"`
	LastHeartbeatAt    string     `json:"lastHeartbeatAt,omitempty"`
	// CurrentCategory is an admin projection derived from the rider's open stop state. It is never
	// persisted; empty means no category was computed (rider endpoints).
	CurrentCategory string `json:"currentCategory,omitempty"`
	RejectionReason string `json:"rejectionReason,omitempty"`
	// FaceRegistered tells the app-open gate whether a reference embedding exists (0203).
	FaceRegistered bool `json:"faceRegistered"`
	// 0241 face hardening: the server owns the gate state, so a device never decides for itself
	// whether a check is due.
	FaceCheckRequired bool   `json:"faceCheckRequired"`
	FaceCheckReason   string `json:"faceCheckReason,omitempty"`
	DuplicateFaceFlag bool   `json:"duplicateFaceFlag"`
	// DuplicateFaceMatchRiderID is the other rider a duplicate face matched. It is admin-only:
	// never projected to /delivery/me, because the applicant must not learn who they matched.
	DuplicateFaceMatchRiderID string `json:"-"`
	// 0241 lifecycle: a higher vehicle tier requested by an ACTIVE rider is staged until an admin
	// reviews the new documents; the old capacity stays active meanwhile.
	PendingVehicleType   string `json:"pendingVehicleType,omitempty"`
	PendingVehicleReview bool   `json:"pendingVehicleReview"`
	CreatedAt            string `json:"createdAt"`

	// 0239 enterprise controls. Effective flags are derived from the timestamps so the client never
	// has to trust its own clock.
	UPIQRURL                string  `json:"upiQrUrl"`
	UPIQRAssetID            string  `json:"upiQrAssetId"`
	HealthScore             int     `json:"healthScore"`
	OrderBlockedUntil       string  `json:"orderBlockedUntil,omitempty"`
	OrderBlocked            bool    `json:"orderBlocked"`
	IncentiveRestrictedUntil string `json:"incentiveRestrictedUntil,omitempty"`
	IncentiveRestricted     bool    `json:"incentiveRestricted"`
	DailyRejectCount        int     `json:"dailyRejectCount"`
	ReferralCode            string  `json:"referralCode,omitempty"`
	ReferredByRiderID       string  `json:"referredByRiderId,omitempty"`
	ZoneHeadID              string  `json:"zoneHeadId,omitempty"`
}

// Document is one delivery_documents row. FileKey is a private R2 object key, never a URL.
type Document struct {
	DocID           string `json:"docId"`
	RiderID         string `json:"riderId"`
	DocType         string `json:"docType"`
	FileKey         string `json:"fileKey"`
	AssetID         string `json:"assetId,omitempty"`
	Status          string `json:"status"`
	RejectionReason string `json:"rejectionReason,omitempty"`
	UploadedAt      string `json:"uploadedAt"`
}

// BankAccount is one delivery_bank_accounts row (masked tail only).
type BankAccount struct {
	BankAccountID       string `json:"bankAccountId"`
	RiderID             string `json:"riderId"`
	AccountName         string `json:"accountName"`
	AccountNumberMasked string `json:"accountNumberMasked"`
	IFSC                string `json:"ifsc"`
	ChequeKey           string `json:"chequeKey,omitempty"`
	ChequeAssetID       string `json:"chequeAssetId,omitempty"`
	Status              string `json:"status"`
	RejectionReason     string `json:"rejectionReason,omitempty"`
	CreatedAt           string `json:"createdAt"`
}

// Detail is the admin review projection. DuplicateFaceMatchRiderID is admin-only: the applicant's
// /delivery/me response never carries the other rider's identity.
type Detail struct {
	Rider
	Documents   []Document   `json:"documents"`
	BankAccount *BankAccount `json:"bankAccount,omitempty"`
	// DuplicateFaceMatchRiderID is the rider whose enrolled face matched this applicant's at
	// enrolment (0241 pgvector search, cosine >= 0.82). Rendered only on the admin board.
	DuplicateFaceMatchRiderID string `json:"duplicateFaceMatchRiderId,omitempty"`
	// DlNumberMasked is the masked tail of the driving licence number. The raw number is never
	// stored or returned.
	DlNumberMasked string `json:"dlNumberMasked,omitempty"`
	RcNumberMasked string `json:"rcNumberMasked,omitempty"`
}

// Stop is one delivery_stops row. customer_otp_hash is never projected.
type Stop struct {
	StopID          string   `json:"stopId"`
	DeliveryOrderID string   `json:"deliveryOrderId"`
	Sequence        int      `json:"sequence"`
	StopType        string   `json:"stopType"`
	Status          string   `json:"status"`
	Label           string   `json:"label"`
	Address         string   `json:"address"`
	Latitude        *float64 `json:"latitude,omitempty"`
	Longitude       *float64 `json:"longitude,omitempty"`
	CustomerName    string   `json:"customerName,omitempty"`
	// CustomerPhone is projected only on a rider's accepted, active DROP stop (see orderByID) so the
	// rider can tap-to-call the customer; blank everywhere else (offer/ASSIGNED, history, internal).
	CustomerPhone string `json:"customerPhone,omitempty"`
	RequiresOTP   bool   `json:"requiresOtp"`
	FailureReason string `json:"failureReason,omitempty"`
	// ShopPhone is the pickup store's contact phone (directory.stores.phone, never the owner's
	// personal number and never a fallback): set only on PICKUP stops of the assigned rider's
	// ACCEPTED job (and RTO hand-back), null otherwise. Used for direct tel: calling the seller.
	ShopPhone string `json:"shopPhone,omitempty"`
	// ShopContact is the structured direct-call view of ShopPhone on the PICKUP stop of an active
	// ACCEPTED/RTO job; present (available or honestly unavailable) only for that window.
	ShopContact *contact.ContactView `json:"shopContact,omitempty"`
	// CustomerContact is the structured direct-call view of CustomerPhone (per stop, never shared
	// across stacked orders). Present only for the assigned rider's accepted DROP stop.
	CustomerContact *contact.ContactView `json:"customerContact,omitempty"`
	ArrivedAt     string `json:"arrivedAt,omitempty"`
	CompletedAt   string `json:"completedAt,omitempty"`
	// PickupVerifiedAt is set by the seller-QR scan (0088). A PICKUP stop may not transition to
	// PICKED_UP through the plain status endpoint until this is non-empty.
	PickupVerifiedAt string `json:"pickupVerifiedAt,omitempty"`
}

// Order is one delivery_orders row plus its ordered stops.
type Order struct {
	OrderID               string          `json:"orderId"`
	CustomerOrderID       string          `json:"customerOrderId"`
	StoreID               string          `json:"storeId"`
	RiderID               string          `json:"riderId"`
	Status                string          `json:"status"`
	RouteSequence         json.RawMessage `json:"routeSequence"`
	TotalDistanceMeters   int64           `json:"totalDistanceMeters"`
	EstimatedDurationSecs int64           `json:"estimatedDurationSeconds"`
	PayoutAmountPaisa     int64           `json:"payoutAmountPaisa"`
	DistrictCode          string          `json:"districtCode,omitempty"`
	ZoneID                string          `json:"zoneId,omitempty"`
	PayoutMode            string          `json:"payoutMode"`
	ManualDistanceKm      *float64        `json:"manualDistanceKm,omitempty"`
	ManualFarePaisa       *int64          `json:"manualFarePaisa,omitempty"`
	CalculatedFarePaisa   *int64          `json:"calculatedFarePaisa,omitempty"`
	FareOverrideReason    string          `json:"fareOverrideReason,omitempty"`
	RequireOTP            bool            `json:"requireOtp"`
	AssignedAt            string          `json:"assignedAt"`
	AcceptedAt            string          `json:"acceptedAt,omitempty"`
	ExpiresAt             string          `json:"expiresAt,omitempty"`
	CompletedAt           string          `json:"completedAt,omitempty"`
	CreatedAt             string          `json:"createdAt"`
	// Payment method + collection state (migration 0077). Mirrors the checkout payment at creation;
	// PaymentRequired is true for COD orders (cash or QR-UPI at the door). The DROP stop may not be
	// marked DELIVERED until PaymentReceived is set.
	PaymentMethod     string `json:"paymentMethod,omitempty"`
	PaymentStatus     string `json:"paymentStatus,omitempty"`
	PaymentRequired   bool   `json:"paymentRequired"`
	PaymentReceived   bool   `json:"paymentReceived"`
	PaymentReceivedAt string `json:"paymentReceivedAt,omitempty"`
	// TipPaisa is the customer tip attached at checkout (0204). 100% rider money, shown explicitly
	// on the offer sheet, active/completed cards and the pocket breakdown.
	TipPaisa int64 `json:"tipPaisa"`
	// SplitID links this job to its seller sub-order (checkout.order_splits, migration 0221), so a
	// multi-store customer order yields one job per store and each seller sees only their share.
	SplitID string `json:"splitId,omitempty"`
	// COD collection mode (migration 0221): CASH or UPI_QR recorded by the rider at the door.
	CollectedMode        string `json:"collectedMode,omitempty"`
	CollectedAmountPaisa int64  `json:"collectedAmountPaisa,omitempty"`
	// RTO is the Return-to-Origin marker (0194): set when the order was cancelled after pickup and
	// the rider still has to hand the goods back at the store.
	RTOAt     string `json:"rtoAt,omitempty"`
	RTOReason string `json:"rtoReason,omitempty"`
	// ShopContact is the pickup store's direct phone (directory.stores.phone) for the assigned
	// rider's ACCEPTED/RTO job. Honest unavailable view when the store has no phone on file.
	ShopContact *contact.ContactView `json:"shopContact,omitempty"`
	Stops       []Stop               `json:"stops"`
	// Polyline is the Google-encoded line through the ordered stop coordinates. The rider route
	// endpoint computes it on read; it is not persisted.
	Polyline string `json:"polyline,omitempty"`
	// DispatchAttempts counts offers (initial + fallbacks); ExcludedRiderIDs keeps riders who
	// already declined this job from being selected again. Internal-only (never in JSON).
	DispatchAttempts int      `json:"-"`
	ExcludedRiderIDs []string `json:"-"`
	// EstimatedPrepMins is the prep time promised on this offer (0213): the kitchen's published
	// estimate plus any active Food rush buffer. The rider's ETA already carries it, so nobody is
	// asked to reach a shop before the food can exist.
	EstimatedPrepMins int `json:"estimatedPrepMins,omitempty"`
	// SurgeAmountPaisa is the zone's manual surge frozen at offer/accept time (0258), so a later
	// admin edit never rewrites this job's payout.
	SurgeAmountPaisa int64 `json:"surgeAmountPaisa,omitempty"`
	// DropPhotoKey is the private R2 object key of the optional contactless drop photo proof.
	DropPhotoKey string `json:"dropPhotoKey,omitempty"`
}

// AdminOrder is the district-scoped allocation-board projection. OrderID is the delivery job id
// when one exists; a PACKED order that was never auto-dispatched has an empty OrderID and is keyed
// by CustomerOrderID. The handler accepts either id for detail/allocation routes.
type AdminOrder struct {
	OrderID             string   `json:"orderId"`
	CustomerOrderID     string   `json:"customerOrderId"`
	StoreID             string   `json:"storeId"`
	StoreName           string   `json:"storeName"`
	StoreAddress        string   `json:"storeAddress"`
	StoreLatitude       *float64 `json:"storeLatitude,omitempty"`
	StoreLongitude      *float64 `json:"storeLongitude,omitempty"`
	DistrictCode        string   `json:"districtCode,omitempty"`
	StateCode           string   `json:"stateCode,omitempty"`
	RiderID             string   `json:"riderId,omitempty"`
	RiderName           string   `json:"riderName,omitempty"`
	RiderPhone          string   `json:"riderPhone,omitempty"`
	Status              string   `json:"status"`
	CustomerName        string   `json:"customerName,omitempty"`
	CustomerPhone       string   `json:"customerPhone,omitempty"`
	DropAddress         string   `json:"dropAddress,omitempty"`
	DropLatitude        *float64 `json:"dropLatitude,omitempty"`
	DropLongitude       *float64 `json:"dropLongitude,omitempty"`
	OrderValuePaisa     int64    `json:"orderValuePaisa"`
	DistanceMeters      int64    `json:"distanceMeters"`
	PayoutMode          string   `json:"payoutMode"`
	CalculatedFarePaisa *int64   `json:"calculatedFarePaisa,omitempty"`
	ManualDistanceKm    *float64 `json:"manualDistanceKm,omitempty"`
	ManualFarePaisa     *int64   `json:"manualFarePaisa,omitempty"`
	FareOverrideReason  string   `json:"fareOverrideReason,omitempty"`
	ReadyAt             string   `json:"readyAt,omitempty"`
	AssignedAt          string   `json:"assignedAt,omitempty"`
	ExpiresAt           string   `json:"expiresAt,omitempty"`
	CompletedAt         string   `json:"completedAt,omitempty"`
	CreatedAt           string   `json:"createdAt,omitempty"`
	Stops               []Stop   `json:"stops,omitempty"`
	ZoneID              string   `json:"zoneId,omitempty"`
	ZoneCode            string   `json:"zoneCode,omitempty"`
}

// RiderCandidate is one rider in the manual-allocation picker, sorted by road distance from the
// store. Riders are not district-restricted: any eligible rider may serve any order in scope.
type RiderCandidate struct {
	Rider
	DistanceMeters int64 `json:"distanceMeters"`
	Online         bool  `json:"online"`
	ZoneID         string `json:"zoneId,omitempty"`
	ZoneCode       string `json:"zoneCode,omitempty"`
	ZoneStatus     string `json:"zoneStatus,omitempty"`
}

// AdminPayout is one row on the settlement board. A completed order with no payout row yet is
// projected as PENDING using the order's calculated/manual fare.
type AdminPayout struct {
	PayoutID            string   `json:"payoutId,omitempty"`
	OrderID             string   `json:"orderId"`
	CustomerOrderID     string   `json:"customerOrderId"`
	RiderID             string   `json:"riderId"`
	RiderName           string   `json:"riderName"`
	DistrictCode        string   `json:"districtCode,omitempty"`
	DistanceKm          float64  `json:"distanceKm"`
	PayoutMode          string   `json:"payoutMode"`
	CalculatedFarePaisa int64    `json:"calculatedFarePaisa"`
	TotalPaisa          int64    `json:"totalPaisa"`
	Status              string   `json:"status"`
	ManualDistanceKm    *float64 `json:"manualDistanceKm,omitempty"`
	ManualFarePaisa     *int64   `json:"manualFarePaisa,omitempty"`
	FareOverrideReason  string   `json:"fareOverrideReason,omitempty"`
	PaidAt              string   `json:"paidAt,omitempty"`
	PaidBy              string   `json:"paidBy,omitempty"`
	CompletedAt         string   `json:"completedAt,omitempty"`
	CreatedAt           string   `json:"createdAt,omitempty"`
}

// Heartbeat is the Valkey coordinate payload.
type Heartbeat struct {
	RiderID   string  `json:"riderId"`
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
	UpdatedAt string  `json:"updatedAt"`
}

// ApplyRequest is the rider registration payload. Phone is always taken from the verified ID token;
// the body value is never trusted as identity.
type ApplyRequest struct {
	FullName         string          `json:"fullName"`
	Email            string          `json:"email"`
	StateCode        string          `json:"stateCode"`
	HubZone          string          `json:"hubZone"`
	Address          string          `json:"address"`
	City             string          `json:"city"`
	Pincode          string          `json:"pincode"`
	EmergencyContact string          `json:"emergencyContact"`
	VehicleType      string          `json:"vehicleType"`
	MaxCapacity      int             `json:"maxCapacity"`
	Phone            string          `json:"phone,omitempty"`
	// DistrictCode is the admins.district_master code the rider works in (0241). When omitted the
	// gateway resolves the district from hubZone, and a hub zone that names no district is a 400.
	DistrictCode string `json:"districtCode,omitempty"`
	// DLNumber is the driving licence number (motorized vehicles only) and RCNumber the
	// registration certificate number. Both are transient: only their SHA-256 hash and masked tail
	// are stored.
	DLNumber string          `json:"dlNumber,omitempty"`
	RCNumber string          `json:"rcNumber,omitempty"`
	Documents []DocumentInput `json:"documents"`
	Bank     BankInput       `json:"bank"`
}

// CredentialHashes is the SHA-256 hex of the normalized identity documents plus the masked tails
// for display. The raw DL / RC / bank account number never reaches the database.
type CredentialHashes struct {
	DlHash       string
	RcHash       string
	BankHash     string
	DlMasked     string
	RcMasked     string
	BankMasked   string
}

// DocumentInput is one captured document key.
type DocumentInput struct {
	DocType string `json:"docType"`
	FileKey string `json:"fileKey"`
	AssetID string `json:"assetId,omitempty"`
}

// BankInput carries the full account number transiently; only the masked tail is persisted.
type BankInput struct {
	AccountName   string `json:"accountName"`
	AccountNumber string `json:"accountNumber"`
	IFSC          string `json:"ifsc"`
	ChequeKey     string `json:"chequeKey,omitempty"`
	ChequeAssetID string `json:"chequeAssetId,omitempty"`
}

// ListFilter scopes the rider directory.
type ListFilter struct {
	StateCode  string
	Status     string
	Available  bool
	OnlyOnline bool
	Limit      int
}

// CapacityForVehicle returns the hard capacity cap for a vehicle type.
func CapacityForVehicle(vehicle string) (int, bool) {
	cap, ok := CapacityByVehicle[strings.ToUpper(strings.TrimSpace(vehicle))]
	return cap, ok
}

// HasCapacity reports whether a rider can take another order: their current load must stay
// strictly below the stored max_capacity (the vehicle's 2 / 3 / 4 cap). It mirrors the
// `current_load < max_capacity` predicate AcceptOrder enforces in SQL.
func HasCapacity(rider Rider) bool {
	return rider.CurrentLoad < rider.MaxCapacity
}

// validRiderStatus reports whether status is one of the delivery_partner_status enum values.
func validRiderStatus(status string) bool {
	switch status {
	case StatusApplied, StatusPendingReview, StatusChangesRequested, StatusVerified, StatusActive,
		StatusSuspended, StatusBlacklisted, StatusRejected:
		return true
	default:
		return false
	}
}

// NormalizePhone returns the E.164 form used as the rider identity (+91XXXXXXXXXX) and ok=false
// when the input is not a valid 10-digit Indian mobile.
func NormalizePhone(raw string) (string, bool) {
	digits := make([]byte, 0, 12)
	for i := 0; i < len(raw); i++ {
		if raw[i] >= '0' && raw[i] <= '9' {
			digits = append(digits, raw[i])
		}
	}
	s := string(digits)
	switch {
	case len(s) == 12 && strings.HasPrefix(s, "91"):
		s = s[2:]
	case len(s) == 10:
	default:
		return "", false
	}
	if s[0] < '6' || s[0] > '9' {
		return "", false
	}
	return "+91" + s, true
}

// requiredDocsFor returns the mandatory document set for a vehicle type. 0249: Aadhaar and PAN are
// captured front and back (the reverse carries the address / signature an admin has to check), so
// both sides of each are required while AADHAAR and PAN keep their meaning as the front slot.
func requiredDocsFor(vehicle string) []string {
	base := []string{"AADHAAR", "AADHAAR_BACK", "PAN", "PAN_BACK", "SELFIE"}
	if strings.EqualFold(vehicle, VehicleBicycle) {
		return base
	}
	return append(base,
		"DL_FRONT", "DL_BACK", "RC_FRONT", "RC_BACK", "INSURANCE_FRONT", "INSURANCE_BACK")
}

func iso(t *time.Time) string {
	if t == nil || t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}
