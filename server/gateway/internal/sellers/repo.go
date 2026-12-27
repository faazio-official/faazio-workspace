// Package sellers owns the seller directory + onboarding (sellers.sellers), KYC documents
// (sellers.kyc_documents, private R2 object keys only) and payout accounts (sellers.bank_accounts).
// Future service: Go + Postgres (monolith-breakdown.md §1). Every mutation is audited by the
// handler via contracts.AuditWriter. Writes are service_role only.
package sellers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ErrNotEditable is returned when a seller tries to edit an application that is not REJECTED.
var ErrNotEditable = errors.New("sellers: application is not editable")

// ErrEmailTaken is returned when the contact email already belongs to another application
// (migration 0068 enforces one application per lower-cased contact email).
var ErrEmailTaken = errors.New("sellers: contact email already registered")

// ErrShopPhoneTaken is returned when the shop phone already belongs to another account's shop
// (stores_phone_active_uniq, 0232). One shop phone maps to one seller account, so a second shop —
// on this account or any other — cannot claim the number. Since 0233 an owner phone may own many
// accounts, each with its own shop phone.
var ErrShopPhoneTaken = errors.New("sellers: shop phone already registered")

// EmailBelongsToOtherRoleCode is the 409 a seller contact-email change answers when the address
// already belongs to any other account: a portal login (any admin tier or another seller), a pending
// district-admin invite, or another seller application.
const EmailBelongsToOtherRoleCode = "email_belongs_to_other_role"

// EmailConflict is the other account that already owns an email: the portal role (SUPER_ADMIN,
// DISTRICT_ADMIN, SELLER, …), the display/owner name the console can show, and its id.
type EmailConflict struct {
	Role string
	Name string
	ID   string
}

// EmailTakenByRoleError is returned by UpdateProfile when a seller's new contact email already
// belongs to another account. The handler maps it onto the structured 409 the console shows inline.
type EmailTakenByRoleError struct{ Conflict EmailConflict }

func (e *EmailTakenByRoleError) Error() string {
	return "sellers: contact email already belongs to another " + e.Conflict.Role + " account"
}

type sellerPersistenceError struct {
	stage string
	err   error
}

func (e *sellerPersistenceError) Error() string            { return e.err.Error() }
func (e *sellerPersistenceError) Unwrap() error            { return e.err }
func (e *sellerPersistenceError) PersistenceStage() string { return e.stage }

// Seller is one sellers.sellers row (contact_phone is PII — auth/role-scoped only).
// Seller is one sellers.sellers row: the ACCOUNT (brand-agnostic business identity). App brand,
// platform fee, taxonomy category and FSSAI are properties of each vendor (directory.stores), not
// of this row. contact_phone is PII — auth/role-scoped only.
type Seller struct {
	SellerID        string  `json:"sellerId"`
	ShopName        string  `json:"shopName,omitempty"`
	OwnerName       string  `json:"ownerName"`
	GSTIN           string  `json:"gstin"`
	PAN             string  `json:"pan"`
	BusinessAddress string  `json:"businessAddress"`
	ContactPhone    string  `json:"contactPhone,omitempty"`
	ContactEmail    string  `json:"contactEmail,omitempty"`
	StateCode       string  `json:"stateCode"`
	DistrictCode    string  `json:"districtCode,omitempty"`
	Status          string  `json:"status"`
	Rating          float64 `json:"rating"`
	// ActiveOrderCount is set on list reads for a PENDING_DELETION seller: live orders still holding
	// the purge back (0193 drain phase). Zero elsewhere.
	ActiveOrderCount int `json:"activeOrderCount,omitempty"`
	// Shop pin captured during onboarding (public business location, not customer PII).
	Latitude  *float64 `json:"latitude,omitempty"`
	Longitude *float64 `json:"longitude,omitempty"`
	// OTPVerified is tri-state (migration 0158): nil = not recorded, which is what an app submission
	// leaves behind; true/false record an actual verification outcome.
	OTPVerified      *bool           `json:"otpVerified"`
	OTPVerifiedAt    string          `json:"otpVerifiedAt,omitempty"`
	RejectionReason  string          `json:"rejectionReason,omitempty"`
	RejectionHistory json.RawMessage `json:"rejectionHistory,omitempty"`
	CreatedAt        string          `json:"createdAt"`
	// Contract acceptance audit (migration 0100). IP fields are short SHA-256 hashes, never the
	// plaintext address. The timestamps prove who accepted which agreement and when.
	TermsAcceptedAt              string `json:"termsAcceptedAt,omitempty"`
	TermsAcceptedIP              string `json:"termsAcceptedIp,omitempty"`
	TermsAcceptedAccountID       string `json:"termsAcceptedAccountId,omitempty"`
	PartnerAgreementAcceptedAt   string `json:"partnerAgreementAcceptedAt,omitempty"`
	PartnerAgreementAcceptedIP   string `json:"partnerAgreementAcceptedIp,omitempty"`
	PartnerAgreementAcceptedAcct string `json:"partnerAgreementAcceptedAccountId,omitempty"`
	IPLicenseGrantedAt           string `json:"ipLicenseGrantedAt,omitempty"`
	IPLicenseGrantedIP           string `json:"ipLicenseGrantedIp,omitempty"`
	IPLicenseGrantedAccountID    string `json:"ipLicenseGrantedAccountId,omitempty"`
	ContractTier                 string `json:"contractTier,omitempty"`
	RateCardVersion              string `json:"rateCardVersion,omitempty"`
	CommissionPct                int    `json:"commissionPct,omitempty"`
	SettlementTerms              string `json:"settlementTerms,omitempty"`
	ComplianceStatus             string `json:"complianceStatus,omitempty"`
	ComplianceNote               string `json:"complianceNote,omitempty"`
	ValidatedAt                  string `json:"validatedAt,omitempty"`
	ValidatedBy                  string `json:"validatedBy,omitempty"`
	// Source is where the row originated: 'web' for the landing-page application, 'app' for the
	// customer-app application (0129).
	Source string `json:"source,omitempty"`
	// Inquiry* are shop facts recorded by the retired landing-page enquiry intake. They are
	// null/empty on a current application, where each vendor carries its own category and fee.
	InquiryCategory    string      `json:"inquiryCategory,omitempty"`
	InquiryPlatformFee *int        `json:"inquiryPlatformFeePct,omitempty"`
	InquiryNotes       string      `json:"inquiryNotes,omitempty"`
	ShopPhotos         []ShopPhoto `json:"shopPhotos,omitempty"`
	// InquiryStage/InquiryAssigned* track the operator call-back on an open enquiry (0129).
	InquiryStage      string `json:"inquiryStage,omitempty"`
	InquiryAssignedTo string `json:"inquiryAssignedTo,omitempty"`
	InquiryAssignedAt string `json:"inquiryAssignedAt,omitempty"`
	// VendorCount/VendorApps are populated by List (one account can own shops in several apps).
	VendorCount int      `json:"vendorCount,omitempty"`
	VendorApps  []string `json:"vendorApps,omitempty"`
	// StoreID + the customer-visibility flags (0169) let the superadmin seller list show the
	// per-seller toggle without a second round-trip. No store (an enquiry) defaults both flags true.
	StoreID        string `json:"storeId,omitempty"`
	ShowSellerName bool   `json:"showSellerName"`
	ShowAddress    bool   `json:"showAddress"`
	// ShopPhone is the first shop's own phone number (directory.stores.phone, the account's shop
	// identifier since 0233). The owner phone is ContactPhone: one owner number may own many accounts,
	// each with its own shop phone.
	ShopPhone string `json:"shopPhone,omitempty"`
	// StoreApprovalStatus + StoreIsLive are the first shop's own verdict and listing switch (0201).
	// An account can be ACTIVE while the shop it just registered still waits as PENDING_REVIEW, and
	// that mismatch is exactly what read as "Your shop / Not live yet" on the seller console: the
	// Super Admin list now carries both, so the two states are never confused again.
	StoreApprovalStatus string `json:"storeApprovalStatus,omitempty"`
	StoreIsLive         bool   `json:"storeIsLive"`
	// The first shop's Mart binding (0192), so the admin seller list can show the one root category
	// and sub-category a seller is registered under without opening the detail page.
	VendorCategoryName    string `json:"vendorCategoryName,omitempty"`
	VendorSubCategoryName string `json:"vendorSubCategoryName,omitempty"`
	// 0211: the first shop's whole leaf set + Food diet, alongside the single sub-category name
	// above (kept for the admin list's one-line summary).
	VendorSubCategoryIDs []string `json:"vendorSubCategoryIds,omitempty"`
	VendorDietaryMode    string   `json:"vendorDietaryMode,omitempty"`
	// 0229: the first shop's restaurant types (a FOOD shop sells under several roots) and their
	// names, resolved on read like the leaf names below. Empty for Mart/Pharma, whose summary keeps
	// the one VendorCategoryName.
	VendorCategoryIDs   []string `json:"vendorCategoryIds,omitempty"`
	VendorCategoryNames []string `json:"vendorCategoryNames,omitempty"`
	// LoginState is the portal-login provisioning verdict (0209): PENDING_APPROVAL until an approval
	// runs the provisioner, then PROVISIONED, or SKIPPED/FAILED with LoginBlockReason saying why.
	// It is what tells the credentials board that this seller still has no login to sign in with.
	LoginState       string `json:"loginState,omitempty"`
	LoginBlockReason string `json:"loginBlockReason,omitempty"`
	// UserID is the customer-app account that filed the application (sellers.user_id, 0084). It is
	// empty on a landing-page submission, which the app later claims by phone (0197), so the review
	// page can say which of the two routes created the row. No PII beyond the account id.
	UserID string `json:"userId,omitempty"`
	// ApprovedAt/ApprovedBy record the ACTIVE transition (0228): when the application was first
	// approved and the admin whose action did it. Empty for a row that never reached ACTIVE, and never
	// cleared by a later suspension — the approval happened even if the account then stopped selling.
	ApprovedAt string `json:"approvedAt,omitempty"`
	ApprovedBy string `json:"approvedBy,omitempty"`
	// DeletionRequestedAt/DeletionRequestedBy record the Super Admin drain request (0193) that parked
	// the account in PENDING_DELETION, so the purge card can say who asked for the removal and when.
	DeletionRequestedAt string `json:"deletionRequestedAt,omitempty"`
	DeletionRequestedBy string `json:"deletionRequestedBy,omitempty"`
	// LegalVersionsAccepted is the slug → version map the seller last signed (0232). A version that
	// lags the active admins.legal_documents row re-opens signing.
	LegalVersionsAccepted map[string]int `json:"legalVersionsAccepted,omitempty"`
	// SetupCompletedAt is when "Set up your shop" first held in full (0232). Readiness itself is
	// recomputed on every read; this records the moment it happened.
	SetupCompletedAt string `json:"setupCompletedAt,omitempty"`
	// Readiness is the computed "Set up your shop" state, filled on the reads that answer a seller
	// (GET /sellers/me, GET /sellers/{id}). nil on list/write rows that do not compute it.
	Readiness *SellerReadiness `json:"readiness,omitempty"`
}

// SellerReadiness is the computed setup state one seller account answers with. The type lives in
// contracts so the catalogue and directory contexts can read it without importing this package; the
// alias keeps the sellers-facing name the HTTP DTO uses.
type SellerReadiness = contracts.SellerReadiness

// ContractTier is one sellers.contract_tiers row: the server-owned commission + settlement terms a
// seller accepts at registration. The client reads this catalogue; it is never hardcoded.
type ContractTier struct {
	TierCode        string `json:"tierCode"`
	Name            string `json:"name"`
	Description     string `json:"description"`
	CommissionPct   int    `json:"commissionPct"`
	SettlementDays  int    `json:"settlementDays"`
	SettlementTerms string `json:"settlementTerms"`
	RateCardVersion string `json:"rateCardVersion"`
}

// VendorSeed is one VENDOR created alongside an onboarding account. Commercial fields belong to the
// shop and are written to directory.stores.
type VendorSeed struct {
	Name                string
	App                 string
	StateCode           string
	Address             string
	Phone               string
	Hours               string
	OpenTime            string
	CloseTime           string
	Latitude            *float64
	Longitude           *float64
	PlatformFeePct      int
	SellerCategoryID    string
	SellerSubCategoryID string
	// 0211: every leaf the merchant picked under SellerCategoryID. When it is non-empty the first
	// element is written to seller_subcategory_id as well (the catalogue binding older reads use).
	SellerSubCategoryIDs []string
	// 0229: every restaurant type (root) a FOOD shop picked. When it is non-empty the first element
	// is written to seller_category_id as well — the single binding the Food feed and every older read
	// use. A Mart/Pharma shop leaves it empty and sells under SellerCategoryID alone.
	SellerCategoryIDs []string
	// DietaryMode is a FOOD shop's diet (VEG / NON_VEG / BOTH). Empty writes BOTH; other verticals
	// stay BOTH.
	DietaryMode            string
	FSSAINumber            string
	FSSAICertKey           string
	FSSAICertAssetID       string
	DrugLicenseNumber      string
	DrugLicenseCertKey     string
	DrugLicenseCertAssetID string
	PharmacistName         string
	PharmacistRegNo        string
	// ShopPhotos are the public shop-front gallery attached to this vendor. At least one is required:
	// a shop with no picture is not reviewable. Asset IDs are DRAFT media rows the caller uploaded;
	// the create transaction claims them (contracts.PhotoClaimer) and stores the resulting keys.
	ShopPhotos []ShopPhoto
	// Per-shop payout override (masked account tail only); empty means use the account bank.
	BankName          string
	BankAccountNumber string
	BankIFSC          string
	BankBeneficiary   string
}

// KycDocument is one sellers.kyc_documents row; file_key is a private R2 object key, never a URL.
type KycDocument struct {
	KycID      string `json:"kycId"`
	SellerID   string `json:"sellerId"`
	DocType    string `json:"docType"`
	FileKey    string `json:"fileKey"`
	AssetID    string `json:"assetId,omitempty"`
	Verified   bool   `json:"verified"`
	UploadedAt string `json:"uploadedAt"`
}

// DocumentRequest is one sellers.document_requests row: an admin asking the applicant to (re)upload a
// KYC document. It is PENDING until the applicant uploads the file, then FULFILLED.
type DocumentRequest struct {
	RequestID   string `json:"requestId"`
	SellerID    string `json:"sellerId"`
	DocType     string `json:"docType"`
	Status      string `json:"status"`
	Note        string `json:"note,omitempty"`
	RequestedBy string `json:"requestedBy,omitempty"`
	RequestedAt string `json:"requestedAt"`
	FulfilledAt string `json:"fulfilledAt,omitempty"`
	// StoreID is the shop a SHOP_PHOTO request targets; empty for KYC document requests.
	StoreID string `json:"storeId,omitempty"`
}

// SellerActivity is one operator-facing event derived from the seller tables (registration, document
// upload, requested-document fulfilment). These are not push-outbox rows — the admin console reads
// them straight from the source of truth so seller onboarding events always appear there.
type SellerActivity struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	Body      string `json:"body"`
	SellerID  string `json:"sellerId"`
	Status    string `json:"status,omitempty"`
	CreatedAt string `json:"createdAt"`
}

// BankAccount is one sellers.bank_accounts row (masked tail only — the full number is never stored).
type BankAccount struct {
	BankAccountID       string `json:"bankAccountId"`
	SellerID            string `json:"sellerId"`
	BankName            string `json:"bankName"`
	AccountNumberMasked string `json:"accountNumberMasked"`
	IFSC                string `json:"ifsc"`
	BeneficiaryName     string `json:"beneficiaryName"`
	UPIID               string `json:"upiId"`
}

// VerificationLog is one manual PAN/GSTIN/FSSAI/passbook verification decision.
type VerificationLog struct {
	LogID      string `json:"logId"`
	SellerID   string `json:"sellerId"`
	DocType    string `json:"docType"`
	VerifiedBy string `json:"verifiedBy"`
	VerifiedAt string `json:"verifiedAt"`
	Notes      string `json:"notes,omitempty"`
}

// Detail is the admin review projection: the seller plus payout account, documents and log.
// Vendor is one directory.stores row owned by the account. Commercial fields (app brand, platform
// fee, taxonomy category, FSSAI) live here, never on the account.
type Vendor struct {
	StoreID          string `json:"storeId"`
	Name             string `json:"name"`
	App              string `json:"app"`
	IsLive           bool   `json:"isLive"`
	PlatformFeePct   int    `json:"platformFeePct"`
	SellerCategoryID string `json:"sellerCategoryId,omitempty"`
	// SellerSubCategoryID is the finer taxonomy row picked in the app under SellerCategoryID;
	// SellerCategoryName/SellerSubCategoryName are resolved on read (taxonomy.categories join).
	SellerSubCategoryID   string `json:"sellerSubCategoryId,omitempty"`
	SellerCategoryName    string `json:"sellerCategoryName,omitempty"`
	SellerSubCategoryName string `json:"sellerSubCategoryName,omitempty"`
	// 0211: every leaf the shop registered under (seller_subcategory_id is still the first one) and
	// its Food diet (VEG / NON_VEG / BOTH).
	SellerSubCategoryIDs []string `json:"sellerSubCategoryIds,omitempty"`
	DietaryMode          string   `json:"dietaryMode,omitempty"`
	// SellerSubCategoryNames are the leaves' names in the shop's own order, resolved on read
	// (taxonomy.categories). The ids alone cannot be shown to a reviewer, and one name only names the
	// first leaf — so a shop bound to several sub-categories would read as if it had one.
	SellerSubCategoryNames []string `json:"sellerSubCategoryNames,omitempty"`
	// 0229: every restaurant type the shop registered under (a FOOD shop picks several roots, and
	// seller_category_id is still the first one), plus their names in the shop's own order. Empty for
	// a Mart/Pharma shop, which sells under its one SellerCategoryID.
	SellerCategoryIDs   []string `json:"sellerCategoryIds,omitempty"`
	SellerCategoryNames []string `json:"sellerCategoryNames,omitempty"`
	// ApprovalStatus is this shop's OWN verdict (0192): a second shop on an approved account waits as
	// PENDING_REVIEW, so the review page reads the verdict from the shop it belongs to instead of the
	// account-level rollup, which only ever carries the first shop's state.
	ApprovalStatus string `json:"approvalStatus,omitempty"`
	// OpenTime/CloseTime are the shop's IST selling window (0155); Hours is the display copy of it.
	OpenTime  string `json:"openTime,omitempty"`
	CloseTime string `json:"closeTime,omitempty"`
	// ShowSellerName/ShowAddress are this shop's own customer-visibility flags (0169). The account
	// rollup is the AND over its shops, so one hidden shop cannot be read from the account value.
	ShowSellerName         bool   `json:"showSellerName"`
	ShowAddress            bool   `json:"showAddress"`
	FSSAINumber            string `json:"fssaiNumber,omitempty"`
	FSSAICertKey           string `json:"fssaiCertKey,omitempty"`
	FSSAICertAssetID       string `json:"fssaiCertAssetId,omitempty"`
	DrugLicenseNumber      string `json:"drugLicenseNumber,omitempty"`
	DrugLicenseCertKey     string `json:"drugLicenseCertKey,omitempty"`
	DrugLicenseCertAssetID string `json:"drugLicenseCertAssetId,omitempty"`
	PharmacistName         string `json:"pharmacistName,omitempty"`
	PharmacistRegNo        string `json:"pharmacistRegNo,omitempty"`
	StateCode              string `json:"stateCode,omitempty"`
	DistrictCode           string `json:"districtCode,omitempty"`
	// The shop's own identity + location, as captured during onboarding (directory.stores).
	Address   string   `json:"address,omitempty"`
	Phone     string   `json:"phone,omitempty"`
	Hours     string   `json:"hours,omitempty"`
	Latitude  *float64 `json:"latitude,omitempty"`
	Longitude *float64 `json:"longitude,omitempty"`
	// PhotoKeys/PhotoAssetIDs are the public shop-front gallery (AVIF), parallel arrays.
	PhotoKeys     []string `json:"photoKeys,omitempty"`
	PhotoAssetIDs []string `json:"photoAssetIds,omitempty"`
	// PhotoURLs are the browser-usable CDN URLs resolved from PhotoKeys (never persisted).
	PhotoURLs []string `json:"photoUrls,omitempty"`
}

type Detail struct {
	Seller
	BankAccount     *BankAccount      `json:"bankAccount,omitempty"`
	KYCDocuments    []KycDocument     `json:"kycDocuments"`
	VerificationLog []VerificationLog `json:"verificationLog"`
	Vendors         []Vendor          `json:"vendors"`
	// DocumentRequests are the admin "please re-upload" asks for this application, newest first.
	DocumentRequests []DocumentRequest `json:"documentRequests"`
}

// RequestHistoryEntry is one changed field on a rejected application resubmission.
type RequestHistoryEntry struct {
	HistoryID string `json:"historyId"`
	SellerID  string `json:"sellerId"`
	FieldName string `json:"fieldName"`
	OldValue  string `json:"oldValue"`
	NewValue  string `json:"newValue"`
	ChangedBy string `json:"changedBy"`
	ChangedAt string `json:"changedAt"`
}

// ListFilter narrows List / ListPage.
type ListFilter struct {
	SellerID     string
	StateCode    string
	DistrictCode string
	Status       string
	// Query is the free-text search of the Super Admin Sellers board (0233): it matches the owner name,
	// shop name, contact email, owner phone, shop phone, district code and state code server-side.
	Query string
	// Limit bounds one page of the roster, newest first. 0 reads the whole (filtered) roster — the
	// callers that predate the board's batches (the mobile console, the portal's store hydration).
	Limit int
	// Cursor is the opaque keyset position (created_at, seller_id) the page starts after.
	Cursor string
}

// SellerPage is one page of the roster with the counters the board's batch UI reads: Total is every
// row the filters match (X-Total-Count) and NextCursor is where the next batch starts (X-Next-Cursor,
// empty when this is the last page).
type SellerPage struct {
	Items      []Seller `json:"items"`
	Total      int      `json:"total"`
	NextCursor string   `json:"nextCursor,omitempty"`
}

// Repo reads/writes the sellers schema.
type Repo struct {
	pool *db.Pool
}

// New returns a sellers repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

// FirstStoreApp returns the app brand of the seller's first vendor. Linked-account provisioning is
// vendor-scoped: an account with no vendor cannot be provisioned.
func (r *Repo) FirstStoreApp(ctx context.Context, sellerID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("sellers: database not configured")
	}
	var app string
	err := r.pool.QueryRow(ctx, `
		select app::text from directory.stores
		 where seller_id = $1 order by id limit 1`, sellerID).Scan(&app)
	return app, err
}

// ValidCategoryID reports whether id is an active taxonomy.categories row for the given app brand.
func (r *Repo) ValidCategoryID(ctx context.Context, app, id string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	var exists bool
	err := r.pool.QueryRow(ctx, `
		select exists(select 1 from taxonomy.categories
		               where id = $1 and app::text = $2 and is_active)`, id, app).Scan(&exists)
	return exists, err
}

// ValidRootCategoryID reports whether id is an active root of the given app (parent_id IS NULL).
// A Mart shop binds to exactly one root: that binding is what the catalog enforces on every product
// write, so a leaf can never stand in for the root.
func (r *Repo) ValidRootCategoryID(ctx context.Context, app, id string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	if id == "" {
		return false, nil
	}
	var exists bool
	err := r.pool.QueryRow(ctx, `
		select exists(select 1 from taxonomy.categories
		               where id = $1 and app::text = $2 and is_active and parent_id is null)`, id, app).Scan(&exists)
	return exists, err
}

// ValidSubCategoryID reports whether id is an active taxonomy.categories row of the given app whose
// parent is the already-validated category, so a sub-category can never orphan its parent.
func (r *Repo) ValidSubCategoryID(ctx context.Context, app, id, parentID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	var exists bool
	err := r.pool.QueryRow(ctx, `
		select exists(select 1 from taxonomy.categories
		               where id = $1 and app::text = $2 and is_active and parent_id = $3)`,
		id, app, parentID).Scan(&exists)
	return exists, err
}

// ValidCategoryIDs reports whether every id is an active ROOT of the given app (0229). A FOOD shop
// sells under several restaurant types, but a leaf can never stand in for one: the Food feed drills in
// under roots, and the platform's own "Add shop" keeps sending one of them.
func (r *Repo) ValidCategoryIDs(ctx context.Context, app string, ids []string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	if len(ids) == 0 {
		return true, nil
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select count(*) = cardinality($2::text[])
		  from taxonomy.categories
		 where id = any($2::text[]) and app::text = $1 and is_active and parent_id is null`,
		app, ids).Scan(&ok)
	return ok, err
}

// ValidSubCategoryIDs reports whether every id is an active child of parentID in the app's pool
// (0211). A shop may register under several leaves of one root, but never across roots.
func (r *Repo) ValidSubCategoryIDs(ctx context.Context, app, parentID string, ids []string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	if len(ids) == 0 {
		return true, nil
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select count(*) = cardinality($3::text[])
		  from taxonomy.categories
		 where id = any($3::text[]) and app::text = $1 and is_active and parent_id = $2`,
		app, parentID, ids).Scan(&ok)
	return ok, err
}

// ValidStateCode reports whether code is an active ISO 3166-2:IN state/UT (admins.states, 0073).
// The gateway is the write authority: an out-of-master code (e.g. "ZZ") is rejected rather than
// silently persisted to sellers.sellers.state_code and directory.stores.state_code.
func (r *Repo) ValidStateCode(ctx context.Context, code string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	var exists bool
	err := r.pool.QueryRow(ctx, `
		select exists(select 1 from admins.states
		               where state_code::text = $1 and is_active)`, code).Scan(&exists)
	return exists, err
}

// ContractTiers returns the active server-owned rate cards, cheapest commitment first.
func (r *Repo) ContractTiers(ctx context.Context) ([]ContractTier, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select tier_code, name, description, commission_pct, settlement_days,
		       settlement_terms, rate_card_version
		  from sellers.contract_tiers
		 where is_active
		 order by commission_pct desc, tier_code`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ContractTier{}
	for rows.Next() {
		var t ContractTier
		if err := rows.Scan(&t.TierCode, &t.Name, &t.Description, &t.CommissionPct,
			&t.SettlementDays, &t.SettlementTerms, &t.RateCardVersion); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// ContractTier returns one active tier by code, used to resolve the rate card at submission so the
// client cannot inject a commission or rate-card version.
func (r *Repo) ContractTier(ctx context.Context, code string) (ContractTier, bool, error) {
	if r.pool == nil {
		return ContractTier{}, false, fmt.Errorf("sellers: database not configured")
	}
	var t ContractTier
	err := r.pool.QueryRow(ctx, `
		select tier_code, name, description, commission_pct, settlement_days,
		       settlement_terms, rate_card_version
		  from sellers.contract_tiers
		 where tier_code = $1 and is_active`, strings.ToUpper(strings.TrimSpace(code))).
		Scan(&t.TierCode, &t.Name, &t.Description, &t.CommissionPct,
			&t.SettlementDays, &t.SettlementTerms, &t.RateCardVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		return ContractTier{}, false, nil
	}
	if err != nil {
		return ContractTier{}, false, err
	}
	return t, true, nil
}

const sellerColumns = `seller_id, owner_name, gstin, pan, address,
	coalesce(phone,''), coalesce(contact_email,''), state_code, coalesce(district_code,''), status::text, rating,
	otp_verified, otp_verified_at, coalesce(rejection_reason,''), rejection_history, created_at,
	latitude, longitude,
	terms_accepted_at, coalesce(terms_accepted_ip,''), coalesce(terms_accepted_account_id,''),
	partner_agreement_accepted_at, coalesce(partner_agreement_accepted_ip,''),
	coalesce(partner_agreement_accepted_account_id,''),
	ip_license_granted_at, coalesce(ip_license_granted_ip,''), coalesce(ip_license_granted_account_id,''),
	coalesce(contract_tier,''), coalesce(rate_card_version,''), coalesce(commission_pct,0),
	coalesce(settlement_terms,''), coalesce(compliance_status,'PENDING'), coalesce(compliance_note,''),
	validated_at, coalesce(validated_by,''),
	coalesce(source,'app'), coalesce(inquiry_category::text,''), inquiry_platform_fee_pct,
	coalesce(inquiry_notes,''), shop_photos,
	coalesce(inquiry_stage,'NEW'), coalesce(inquiry_assigned_to,''), inquiry_assigned_at,
	login_state, coalesce(login_block_reason,''),
	coalesce(user_id,''), approved_at, coalesce(approved_by,''),
	deletion_requested_at, coalesce(deletion_requested_by,''),
	coalesce(legal_versions_accepted,'{}'::jsonb)::text, setup_completed_at`

const sellerSelect = `select ` + sellerColumns + ` from sellers.sellers`

// sellerColumnsOnS is sellerColumns qualified with the `s` alias. The rollup read joins
// directory.stores and taxonomy.categories, which also carry seller_id / created_at, so an
// unqualified column list there is ambiguous ("column reference seller_id is ambiguous").
// Keep this byte-identical to sellerColumns apart from the `s.` qualifiers.
const sellerColumnsOnS = `s.seller_id, s.owner_name, s.gstin, s.pan, s.address,
	coalesce(s.phone,''), coalesce(s.contact_email,''), s.state_code, coalesce(s.district_code,''), s.status::text, s.rating,
	s.otp_verified, s.otp_verified_at, coalesce(s.rejection_reason,''), s.rejection_history, s.created_at,
	s.latitude, s.longitude,
	s.terms_accepted_at, coalesce(s.terms_accepted_ip,''), coalesce(s.terms_accepted_account_id,''),
	s.partner_agreement_accepted_at, coalesce(s.partner_agreement_accepted_ip,''),
	coalesce(s.partner_agreement_accepted_account_id,''),
	s.ip_license_granted_at, coalesce(s.ip_license_granted_ip,''), coalesce(s.ip_license_granted_account_id,''),
	coalesce(s.contract_tier,''), coalesce(s.rate_card_version,''), coalesce(s.commission_pct,0),
	coalesce(s.settlement_terms,''), coalesce(s.compliance_status,'PENDING'), coalesce(s.compliance_note,''),
	s.validated_at, coalesce(s.validated_by,''),
	coalesce(s.source,'app'), coalesce(s.inquiry_category::text,''), s.inquiry_platform_fee_pct,
	coalesce(s.inquiry_notes,''), s.shop_photos,
	coalesce(s.inquiry_stage,'NEW'), coalesce(s.inquiry_assigned_to,''), s.inquiry_assigned_at,
	s.login_state, coalesce(s.login_block_reason,''),
	coalesce(s.user_id,''), s.approved_at, coalesce(s.approved_by,''),
	s.deletion_requested_at, coalesce(s.deletion_requested_by,''),
	coalesce(s.legal_versions_accepted,'{}'::jsonb)::text, s.setup_completed_at`

// vendorRollup aggregates each account's shops (directory.stores) so a seller read can carry the
// vendor count and the distinct app brands it operates — one account may own shops in several apps.
// directory.stores.seller_id is indexed (0015 stores_seller_idx, 0070 stores_seller_live_idx).
// The derived table is joined onto the alias `s` in sellerSelectWithVendors.
const vendorRollup = `
	left join (
	  select seller_id as vendor_seller_id, count(*)::int as vendor_count,
	         array_agg(distinct app::text) as vendor_apps,
	         (array_agg(id order by created_at))[1] as vendor_store_id,
	         (array_agg(approval_status::text order by created_at))[1] as vendor_approval_status,
	         (array_agg(is_live order by created_at))[1] as vendor_is_live,
	         bool_and(show_seller_name) as show_seller_name,
	         bool_and(show_address) as show_address
	    from directory.stores group by seller_id
	) v on v.vendor_seller_id = s.seller_id
	left join directory.stores vst on vst.id = v.vendor_store_id
	left join taxonomy.categories vcat on vcat.id = vst.seller_category_id
	left join taxonomy.categories vsub on vsub.id = vst.seller_subcategory_id`

// vendorRollupColumns are the aggregate columns appended after sellerColumns. Order matters:
// scanSellerWithVendors decodes them last: count, apps, store id, name flag, address flag, shop name,
// then the first shop's Mart root + sub-category names (0192), its leaf set + diet (0211), its
// restaurant types with their names (0229) and its own shop phone (0233).
// The trailing shop-name column is the account's display name: the first shop it registered
// (directory.stores), falling back to the owner's name. Business name was a separate column until 0149.
const vendorRollupColumns = `, coalesce(v.vendor_count, 0), coalesce(v.vendor_apps, '{}'),
	coalesce(v.vendor_store_id, ''),
	coalesce(v.show_seller_name, true), coalesce(v.show_address, true),
	coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
	           order by st.created_at limit 1), s.owner_name),
	coalesce(vcat.name, ''), coalesce(vsub.name, ''),
	coalesce(vst.seller_subcategory_ids, '{}'::text[]), coalesce(vst.dietary_mode, 'BOTH'),
	coalesce(vst.seller_category_ids, '{}'::text[]),
	coalesce((select array_agg(c.name order by sid.ord)
	            from unnest(vst.seller_category_ids) with ordinality as sid(id, ord)
	            join taxonomy.categories c on c.id = sid.id), '{}'),
	coalesce(v.vendor_approval_status, ''), coalesce(v.vendor_is_live, false),
	coalesce(vst.phone, '')`

// sellerSelectWithVendors is the shared rollup read used by GET /sellers/me, the create response
// and the admin detail so every seller read exposes vendorCount/vendorApps consistently. The base
// sellerSelect stays rollup-free for the INSERT/UPDATE ... RETURNING write paths, which cannot join.
const sellerSelectWithVendors = `select ` + sellerColumnsOnS + vendorRollupColumns + ` from sellers.sellers s` + vendorRollup

const bankColumns = `bank_account_id, seller_id, bank_name, account_number_masked, ifsc, beneficiary_name, upi_id`

// List returns the whole (filtered) roster, newest first. The paged read is ListPage; List keeps the
// callers that predate the board's batches (the mobile console, the portal's store hydration).
func (r *Repo) List(ctx context.Context, f ListFilter) ([]Seller, error) {
	f.Limit = 0
	f.Cursor = ""
	page, err := r.ListPage(ctx, f)
	if err != nil {
		return nil, err
	}
	return page.Items, nil
}

// ListPage returns sellers, newest first, optionally scoped and searched, with the total match count
// (X-Total-Count) and the keyset cursor of the next batch (X-Next-Cursor). The sort is
// (created_at desc, seller_id desc), a total order, so two applications that share a timestamp never
// drop or repeat a row between batches.
func (r *Repo) ListPage(ctx context.Context, f ListFilter) (SellerPage, error) {
	if r.pool == nil {
		return SellerPage{}, fmt.Errorf("sellers: database not configured")
	}
	args := []any{f.StateCode, f.Status, f.SellerID, f.DistrictCode}
	where := `
		 where ($1 = '' or s.state_code = $1)
		   and ($2 = '' or s.status::text = $2)
		   and ($3 = '' or s.seller_id = $3)
		   and ($4 = '' or s.district_code = $4)`
	if q := strings.TrimSpace(f.Query); q != "" {
		// 0233: owner phone and shop phone are compared on their trailing ten digits, so
		// "+91 98765 43210", "098765-43210", "9876543210" and a partial "98765" all narrow the board.
		args = append(args, likeContains(q), searchDigits(q), strings.ToLower(q))
		pat, dig, low := len(args)-2, len(args)-1, len(args)
		where += fmt.Sprintf(`
		   and (s.owner_name ilike $%[1]d
		     or lower(coalesce(s.contact_email,'')) like lower($%[1]d)
		     or lower(coalesce(s.district_code,'')) = $%[3]d
		     or lower(s.state_code) = $%[3]d
		     or exists(select 1 from directory.stores sw
		                where sw.seller_id = s.seller_id and sw.name ilike $%[1]d)
		     or ($%[2]d <> '' and right(regexp_replace(coalesce(s.phone,''), '\D', '', 'g'), 10) like '%%' || $%[2]d || '%%')
		     or ($%[2]d <> '' and exists(select 1 from directory.stores sp
		                  where sp.seller_id = s.seller_id
		                    and right(regexp_replace(coalesce(sp.phone,''), '\D', '', 'g'), 10) like '%%' || $%[2]d || '%%')))`,
			pat, dig, low)
	}
	total := 0
	if f.Limit > 0 {
		if err := r.pool.QueryRow(ctx, `select count(*)::int from sellers.sellers s`+where, args...).Scan(&total); err != nil {
			return SellerPage{}, err
		}
	}
	query := sellerSelectWithVendors + where
	if f.Limit > 0 {
		if parts, ok := httpx.DecodeCursor(f.Cursor, 2); ok {
			if at, perr := time.Parse(time.RFC3339Nano, parts[0]); perr == nil {
				args = append(args, at, parts[1])
				query += fmt.Sprintf(` and (s.created_at, s.seller_id) < ($%d::timestamptz, $%d)`,
					len(args)-1, len(args))
			}
		}
	}
	query += `
		 order by s.created_at desc, s.seller_id desc`
	if f.Limit > 0 {
		args = append(args, f.Limit+1)
		query += fmt.Sprintf(` limit $%d`, len(args))
	}
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return SellerPage{}, err
	}
	defer rows.Close()
	items := []Seller{}
	stamps := []time.Time{}
	for rows.Next() {
		s, at, err := scanSellerWithVendorsAt(rows)
		if err != nil {
			return SellerPage{}, err
		}
		items = append(items, s)
		stamps = append(stamps, at)
	}
	if err := rows.Err(); err != nil {
		return SellerPage{}, err
	}
	page := SellerPage{Items: items}
	if f.Limit > 0 {
		page.Total = total
		if len(items) > f.Limit {
			page.Items = items[:f.Limit]
			last := f.Limit - 1
			page.NextCursor = httpx.EncodeCursor(
				stamps[last].UTC().Format(time.RFC3339Nano), page.Items[last].SellerID)
		}
	} else {
		page.Total = len(items)
	}
	if err := r.attachActiveOrderCounts(ctx, page.Items); err != nil {
		return SellerPage{}, err
	}
	return page, nil
}

// attachActiveOrderCounts fills ActiveOrderCount for sellers parked in PENDING_DELETION, so the Super
// Admin list can say how many live orders still hold each purge back. One grouped read for the page.
func (r *Repo) attachActiveOrderCounts(ctx context.Context, sellers []Seller) error {
	ids := make([]string, 0, len(sellers))
	for i := range sellers {
		if sellers[i].Status == "PENDING_DELETION" {
			ids = append(ids, sellers[i].SellerID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := r.pool.Query(ctx, `
		select st.seller_id, count(distinct o.order_id)
		  from directory.stores st
		  join checkout.order_items oi on oi.store_id = st.id
		  join checkout.orders o on o.order_id = oi.order_id
		 where st.seller_id = any($1)
		   and o.status::text = any($2)
		 group by 1`, ids, activeOrderStatuses)
	if err != nil {
		return err
	}
	defer rows.Close()
	counts := map[string]int{}
	for rows.Next() {
		var id string
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			return err
		}
		counts[id] = n
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range sellers {
		sellers[i].ActiveOrderCount = counts[sellers[i].SellerID]
	}
	return nil
}

// GetByUserID returns the latest seller application linked to an authenticated shopper.
// A shopper can submit more than once, so the newest row wins for the "my application" read.
func (r *Repo) GetByUserID(ctx context.Context, userID string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	if userID == "" {
		return Seller{}, false, nil
	}
	s, err := scanSellerWithVendors(r.pool.QueryRow(ctx, sellerSelectWithVendors+` where s.user_id = $1 order by s.created_at desc limit 1`, userID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	return s, true, nil
}

// GetBySellerID returns the seller the caller is signed in as, by `seller_id`. It is the read a
// portal SELLER credential uses: its token carries `seller_id` (`admins.portal_users.seller_id`),
// while `sellers.user_id` holds the customer-app identity instead — NULL for a landing-page
// submission, a `checkout.users.id` for an app applicant — so the user_id lookup can never answer
// for a portal login, whichever route created the seller.
func (r *Repo) GetBySellerID(ctx context.Context, sellerID string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	if sellerID == "" {
		return Seller{}, false, nil
	}
	s, err := scanSellerWithVendors(r.pool.QueryRow(ctx, sellerSelectWithVendors+` where s.seller_id = $1 limit 1`, sellerID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	return s, true, nil
}

// GetByPhone returns the application whose owner phone matches the normalised number, preferring a
// live application over a rejected one. It is the phone-side twin of GetByUserID: a landing-page
// submission is written with user_id NULL, so the number is the only handle on it until the merchant
// signs in with that phone and ClaimByPhone binds the row.
func (r *Repo) GetByPhone(ctx context.Context, q contracts.Querier, phone string) (Seller, bool, error) {
	key := phoneMatchKey(phone)
	if key == "" {
		return Seller{}, false, nil
	}
	s, err := scanSellerWithVendors(q.QueryRow(ctx, sellerSelectWithVendors+`
		where right(regexp_replace(coalesce(s.phone,''), '\D', '', 'g'), 10) = $1
		order by case s.status
		           when 'ACTIVE' then 0
		           when 'PENDING_REVIEW' then 1
		           when 'SUSPENDED' then 2
		           when 'REJECTED' then 3
		           else 4
		         end,
		         s.updated_at desc nulls last
		limit 1`, key))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	return s, true, nil
}

// GetByEmail returns the application whose lower-cased contact email matches, preferring a live
// application over a rejected one. It is the email-side twin of GetByPhone: a landing-page submission
// is written with user_id NULL, so the address is a second handle on it (the phone is the first)
// until the merchant signs in and ClaimByPhone / ClaimByEmail bind the row.
func (r *Repo) GetByEmail(ctx context.Context, q contracts.Querier, email string) (Seller, bool, error) {
	mail := strings.ToLower(strings.TrimSpace(email))
	if mail == "" {
		return Seller{}, false, nil
	}
	s, err := scanSellerWithVendors(q.QueryRow(ctx, sellerSelectWithVendors+`
		where lower(coalesce(s.contact_email,'')) = $1
		order by case s.status
		           when 'ACTIVE' then 0
		           when 'PENDING_REVIEW' then 1
		           when 'SUSPENDED' then 2
		           when 'REJECTED' then 3
		           else 4
		         end,
		         s.updated_at desc nulls last
		limit 1`, mail))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	return s, true, nil
}

// ClaimByPhone binds an application that was filed without an account (a landing-page submission, or
// a legacy enquiry) to the authenticated shopper, when the stored owner phone and the phone verified
// on the caller's token are the same number. It only ever touches a row with user_id NULL, so a
// second account can never take over an application that already belongs to someone; otp_verified is
// set because the claim itself proves the phone. Returns ok=false when there is nothing to claim.
func (r *Repo) ClaimByPhone(ctx context.Context, userID, phone string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	if userID == "" || phoneMatchKey(phone) == "" {
		return Seller{}, false, nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	candidate, ok, err := r.GetByPhone(ctx, tx, phone)
	if err != nil || !ok {
		return Seller{}, false, err
	}
	return r.claimSeller(ctx, tx, userID, candidate, true)
}

// ClaimByEmail is the email-side twin of ClaimByPhone: an unclaimed web application whose contact
// email is the address the signed-in shopper proved is bound to them. Without it a merchant who
// signed in on the Customer App with an email instead of a phone could not see the application they
// had just filed from the landing page, and filed a second seller row.
func (r *Repo) ClaimByEmail(ctx context.Context, userID, email string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	if userID == "" || strings.TrimSpace(email) == "" {
		return Seller{}, false, nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	candidate, ok, err := r.GetByEmail(ctx, tx, email)
	if err != nil || !ok {
		return Seller{}, false, err
	}
	return r.claimSeller(ctx, tx, userID, candidate, false)
}

// claimSeller binds one unclaimed row to the authenticated shopper inside the caller's transaction.
// It locks the row and reads its owner first: the binding below must only ever fill an empty
// user_id, so an application that already belongs to an account is never taken over by a second
// sign-in. provenPhone is true for a claim by phone (the claim proves the number, so otp_verified is
// set) and false for a claim by email, which proves the login identity and never the phone number.
// The user_id IS NULL guard makes the claim atomic: a concurrent sign-in from a second device
// updates the row first and this statement reports no rows instead of stealing the binding.
func (r *Repo) claimSeller(ctx context.Context, tx pgx.Tx, userID string, candidate Seller, provenPhone bool) (Seller, bool, error) {
	var owner string
	if err := tx.QueryRow(ctx, `
		select coalesce(user_id,'') from sellers.sellers where seller_id = $1 for update`,
		candidate.SellerID).Scan(&owner); err != nil {
		return Seller{}, false, err
	}
	if owner != "" {
		return Seller{}, false, nil
	}
	tag, err := tx.Exec(ctx, `
		update sellers.sellers
		   set user_id = $2,
		       otp_verified = case when $3 then true else otp_verified end,
		       otp_verified_at = case when $3 then coalesce(otp_verified_at, now()) else otp_verified_at end,
		       updated_at = now()
		 where seller_id = $1
		   and user_id is null
		   and status::text <> 'PENDING_DELETION'`, candidate.SellerID, userID, provenPhone)
	if err != nil {
		return Seller{}, false, err
	}
	if tag.RowsAffected() == 0 {
		return Seller{}, false, nil
	}
	s, err := scanSellerWithVendors(tx.QueryRow(ctx, sellerSelectWithVendors+` where s.seller_id = $1`, candidate.SellerID))
	if err != nil {
		return Seller{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, false, err
	}
	return s, true, nil
}

// ExistingApplication is the application a merchant already holds, as needed by the duplicate guard:
// enough to tell the applicant where to look without exposing the account behind it.
type ExistingApplication struct {
	SellerID  string
	UserID    string
	OwnerName string
	// BusinessName is the account's display name — its first shop, falling back to the owner's name —
	// so the duplicate response can say "your application for <shop>" rather than naming a form field.
	BusinessName string
	Phone        string
	Status       string
	// MatchedField names the submitted identifier this row matched: "shop_phone", "email",
	// "login_email" or "both" (shop phone + email). The guard matches every column in one query, so
	// only these booleans know which one collided — and the 409 says it. The owner phone is never a
	// match since 0233: one owner number may own many shops.
	MatchedField string
	// PortalLoginExists is true when the conflict is a live portal login already holding the email
	// (matchedField "login_email"): the answer is login_email_in_use, and SellerID / UserID name the
	// account and the credential that hold it.
	PortalLoginExists bool
}

// matchedFieldName turns the duplicate guard's match booleans into the field name the 409 carries.
// The submitted shop phone and the contact email are the two identifiers a new account may not reuse:
// each one belongs to one shop account, and the 409 has to name the one that collided so the form can
// point at it. When both match, "both" keeps the shop phone + email pair the landing page renders.
// Since 0233 the owner phone is never a collision: one owner number may own many shops, each with its
// own shop phone and login email.
func matchedFieldName(shopPhoneMatch, emailMatch bool) string {
	switch {
	case shopPhoneMatch && emailMatch:
		return "both"
	case shopPhoneMatch:
		return "shop_phone"
	case emailMatch:
		return "email"
	default:
		return ""
	}
}

// LoginEmailTakenCode / LoginEmailTakenMessage are the 409 the submission answers when the email
// already owns a portal login: the merchant already has a sign-in, so no seller row nobody could
// ever sign in to may be filed — they sign in to the console or use another address.
const (
	LoginEmailTakenCode    = "login_email_in_use"
	LoginEmailTakenMessage = "This email is already registered to another shop. Sign in or use a different email for a new shop."
)

// FindActiveConflict returns the account a new submission collides with. The identity lock matches
// TWO identifiers against the live applications (PENDING_REVIEW, ACTIVE or SUSPENDED):
//
//  1. the normalised ten-digit SHOP phone (a non-rejected directory.stores.phone),
//  2. the lower-cased contact email (sellers.sellers.contact_email).
//
// matchedField names which one collided ("shop_phone", "email", or "both" for the shop phone +
// email), and the handler answers 409 application_already_exists instead of inserting a second row for
// a shop phone or login email that already belongs to a shop. Both comparisons are the normalised
// trailing ten digits, exactly like the unique indexes, because a row written before 0197 may still
// hold the digits as typed while the submitter sends "+91 …".
//
// 0233: the OWNER phone (sellers.sellers.phone) is deliberately NOT matched here — one owner number
// may own many independent shops, each with its own shop phone, login email, KYC and payouts. A
// second account under the same owner phone with a fresh shop phone and email is a new shop.
//
// The same email is then matched against admins.portal_users: a live portal login on the address
// means the merchant already has a sign-in, so no seller row nobody could log in to may be created
// (matchedField "login_email", code login_email_in_use). Two states are deliberately NOT a login
// conflict: a login whose seller row is REJECTED (that merchant is resubmitting the same account,
// which CreateExtended promotes in place) and a login pointing only at an EMPTY account shell with
// 0 directory.stores rows (the approval re-links it to the newly approved seller).
//
// REJECTED and PENDING_DELETION seller rows are excluded from the seller-row lookup: those are
// resubmitted through the normal promote path.
func (r *Repo) FindActiveConflict(ctx context.Context, shopPhone, email string) (ExistingApplication, bool, error) {
	if r.pool == nil {
		return ExistingApplication{}, false, fmt.Errorf("sellers: database not configured")
	}
	shopKey := phoneMatchKey(shopPhone)
	mail := strings.ToLower(strings.TrimSpace(email))
	if shopKey == "" && mail == "" {
		return ExistingApplication{}, false, nil
	}
	var out ExistingApplication
	var shopPhoneMatch, emailMatch bool
	err := r.pool.QueryRow(ctx, `
		select seller_id, coalesce(user_id,''), owner_name, coalesce(phone,''), status::text,
		       coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
		                  order by st.created_at limit 1), owner_name),
		       ($1 <> '' and exists(select 1 from directory.stores st
		                             where st.seller_id = s.seller_id
		                               and st.approval_status <> 'REJECTED'::seller_status
		                               and right(regexp_replace(coalesce(st.phone, ''), '\D', '', 'g'), 10) = $1)),
		       ($2 <> '' and lower(coalesce(contact_email,'')) = $2)
		  from sellers.sellers s
		 where status::text in ('PENDING_REVIEW', 'ACTIVE', 'SUSPENDED')
		   and (($1 <> '' and exists(select 1 from directory.stores st
		                              where st.seller_id = s.seller_id
		                                and st.approval_status <> 'REJECTED'::seller_status
		                                and right(regexp_replace(coalesce(st.phone, ''), '\D', '', 'g'), 10) = $1))
		     or ($2 <> '' and lower(coalesce(contact_email,'')) = $2))
		 order by updated_at desc nulls last
		 limit 1`, shopKey, mail).
		Scan(&out.SellerID, &out.UserID, &out.OwnerName, &out.Phone, &out.Status,
			&out.BusinessName, &shopPhoneMatch, &emailMatch)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return r.findLoginEmailConflict(ctx, mail)
		}
		return ExistingApplication{}, false, err
	}
	out.MatchedField = matchedFieldName(shopPhoneMatch, emailMatch)
	return out, true, nil
}

// findLoginEmailConflict reports the live portal login that already owns email as a conflict on
// "login_email", so a submission can never create a seller row nobody could sign in to. It reads the
// login and the seller it points at:
//
//   - an admin login (no seller_id) is always a conflict — a seller can never take over a sign-in;
//   - a login pointing at a REJECTED seller is that merchant resubmitting in place (no conflict);
//   - a login pointing only at an EMPTY account shell (0 shops) is re-linked by the approval
//     (no conflict), so the merchant keeps their sign-in and lands on the approved shop;
//   - anything else — a working account that owns shops — is a conflict the admin resolves at
//     approval by merging this shop into it or transferring the login.
func (r *Repo) findLoginEmailConflict(ctx context.Context, email string) (ExistingApplication, bool, error) {
	if email == "" {
		return ExistingApplication{}, false, nil
	}
	var (
		out        ExistingApplication
		sellerID   string
		ownerName  string
		status     string
		business   string
		storeCount int
	)
	err := r.pool.QueryRow(ctx, `
		select pu.user_id, coalesce(pu.seller_id,''), coalesce(s.owner_name,''),
		       coalesce(s.status::text,''),
		       coalesce((select st.name from directory.stores st where st.seller_id = pu.seller_id
		                  order by st.created_at limit 1), coalesce(s.owner_name,'')),
		       (select count(*)::int from directory.stores st where st.seller_id = pu.seller_id)
		  from admins.portal_users pu
		  left join sellers.sellers s on s.seller_id = pu.seller_id
		 where lower(pu.email) = $1
		   and pu.deleted_at is null
		 order by pu.created_at
		 limit 1`, email).
		Scan(&out.UserID, &sellerID, &ownerName, &status, &business, &storeCount)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ExistingApplication{}, false, nil
		}
		return ExistingApplication{}, false, err
	}
	if sellerID == "" || status == "REJECTED" || storeCount == 0 {
		// An admin login, a rejection being resubmitted in place, or an empty shell the approval
		// re-links: none of them blocks the submission.
		return ExistingApplication{}, false, nil
	}
	out.SellerID = sellerID
	out.OwnerName = ownerName
	out.Status = status
	out.BusinessName = business
	out.MatchedField = "login_email"
	out.PortalLoginExists = true
	return out, true, nil
}

// conflictColumns is the projection every conflict lookup scans, in ExistingApplication order. The
// business name is the account's first shop (the same fallback the duplicate guard reads), so the
// card can name the shop the merchant recognises.
const conflictColumns = `seller_id, owner_name, coalesce(phone,''), status::text,
	coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
	           order by st.created_at limit 1), owner_name)`

// FindConflictByEmail returns the row that owns a lower-cased contact email in ANY status, for the
// 409 sellers_contact_email_lower_uniq (0068) raises after the guard answered "no":
// sellers_contact_email_lower_uniq is a full index, so it also covers PENDING_DELETION and REJECTED,
// which the duplicate guard and the two promote matchers never read.
func (r *Repo) FindConflictByEmail(ctx context.Context, email string) (ExistingApplication, bool, error) {
	mail := strings.ToLower(strings.TrimSpace(email))
	if mail == "" {
		return ExistingApplication{}, false, nil
	}
	return r.findConflict(ctx, `lower(contact_email) = $1`, mail, "email")
}

// findConflict runs the conflict lookup below. where is a package-level predicate constant chosen by
// the caller above (never caller data, so nothing is interpolated into the statement) and field is
// the column it matched, which the 409 carries as matchedField.
func (r *Repo) findConflict(ctx context.Context, where, value, field string) (ExistingApplication, bool, error) {
	if r.pool == nil {
		return ExistingApplication{}, false, fmt.Errorf("sellers: database not configured")
	}
	var out ExistingApplication
	err := r.pool.QueryRow(ctx, `select `+conflictColumns+` from sellers.sellers s
		 where `+where+`
		 order by updated_at desc nulls last limit 1`, value).
		Scan(&out.SellerID, &out.OwnerName, &out.Phone, &out.Status, &out.BusinessName)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ExistingApplication{}, false, nil
		}
		return ExistingApplication{}, false, err
	}
	out.MatchedField = field
	return out, true, nil
}

// findEmailConflict returns the FIRST live account that already owns email, across every role, so a
// seller's contact_email can never be pointed at an address another account signs in with:
//
//  1. admins.portal_users — every live login (SUPER_ADMIN and its delegated tiers, a DISTRICT_ADMIN,
//     another seller's owner login) whose seller_id is not this seller,
//  2. admins.district_admins — a pending district-admin invite that has no portal login yet,
//  3. sellers.sellers — any other seller application/account holding the address.
//
// One query, one row: an admin login is checked before a roster row and a roster row before another
// seller's application, so a single address names the most privileged account that owns it.
func (r *Repo) findEmailConflict(ctx context.Context, tx pgx.Tx, email, sellerID string) (EmailConflict, bool, error) {
	if email == "" {
		return EmailConflict{}, false, nil
	}
	var out EmailConflict
	err := tx.QueryRow(ctx, `
		select role, name, id from (
		  select pu.role as role, coalesce(nullif(pu.display_name,''), pu.email) as name,
		         pu.user_id as id, 0 as rank
		    from admins.portal_users pu
		   where lower(pu.email) = $1
		     and pu.deleted_at is null
		     and coalesce(pu.seller_id,'') <> $2
		  union all
		  select 'DISTRICT_ADMIN', coalesce(nullif(a.name,''), a.email), a.admin_id, 1
		    from admins.district_admins a
		   where lower(a.email) = $1 and a.active
		  union all
		  select 'SELLER', coalesce(nullif(s.owner_name,''), s.contact_email, ''), s.seller_id, 2
		    from sellers.sellers s
		   where lower(coalesce(s.contact_email,'')) = $1 and s.seller_id <> $2
		) c
		order by rank, name
		limit 1`, email, sellerID).Scan(&out.Role, &out.Name, &out.ID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return EmailConflict{}, false, nil
		}
		return EmailConflict{}, false, err
	}
	return out, true, nil
}

// UserID returns the auth user_id that owns this seller application (the applicant's identity), or
// "" when unlinked. Used to target an onboarding status notification at the applicant.
func (r *Repo) UserID(ctx context.Context, sellerID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("sellers: database not configured")
	}
	var userID string
	err := r.pool.QueryRow(ctx,
		`select coalesce(user_id,'') from sellers.sellers where seller_id = $1`, sellerID).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return userID, nil
}

// StoreIDs returns the ids of the shops this seller owns. Used to fan an onboarding status
// notification out to the seller's portal owner logins (EnqueueSeller targets by store).
func (r *Repo) StoreIDs(ctx context.Context, sellerID string) ([]string, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx,
		`select id from directory.stores where seller_id = $1`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// ByID returns one seller.
func (r *Repo) ByID(ctx context.Context, id string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	s, err := scanSellerWithVendors(r.pool.QueryRow(ctx, sellerSelectWithVendors+` where s.seller_id = $1`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	return s, true, nil
}

// DetailByID returns the seller plus its payout account, KYC documents and verification log.
func (r *Repo) DetailByID(ctx context.Context, id string) (Detail, bool, error) {
	s, ok, err := r.ByID(ctx, id)
	if err != nil || !ok {
		return Detail{}, ok, err
	}
	d := Detail{Seller: s, KYCDocuments: []KycDocument{}, VerificationLog: []VerificationLog{}, Vendors: []Vendor{}, DocumentRequests: []DocumentRequest{}}
	if vendors, verr := r.Vendors(ctx, id); verr != nil {
		return Detail{}, false, verr
	} else {
		d.Vendors = vendors
	}
	if b, found, berr := r.BankAccount(ctx, id); berr != nil {
		return Detail{}, false, berr
	} else if found {
		d.BankAccount = &b
	}
	if docs, kerr := r.KYC(ctx, id); kerr != nil {
		return Detail{}, false, kerr
	} else {
		d.KYCDocuments = docs
	}
	if logs, lerr := r.VerificationHistory(ctx, id); lerr != nil {
		return Detail{}, false, lerr
	} else {
		d.VerificationLog = logs
	}
	if reqs, rerr := r.DocumentRequests(ctx, id); rerr != nil {
		return Detail{}, false, rerr
	} else {
		d.DocumentRequests = reqs
	}
	return d, true, nil
}

// Vendors returns every vendor (directory.stores row) owned by the account. Each row carries its OWN
// approval verdict and IST selling window (0192/0155): a second shop added to an approved account
// waits as PENDING_REVIEW, so the verdict has to be read per shop rather than from the account's
// first-shop rollup. A FOOD shop also carries its whole restaurant-type set, with the names in the
// order it picked them (0229) — seller_category_id stays the first one.
func (r *Repo) Vendors(ctx context.Context, sellerID string) ([]Vendor, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select st.id, st.name, st.app::text, st.is_live, st.platform_fee_pct,
		       coalesce(st.seller_category_id,''), coalesce(st.seller_subcategory_id,''),
		       coalesce(c1.name,''), coalesce(c2.name,''), coalesce(st.fssai_number,''),
		       coalesce(st.fssai_cert_key,''), coalesce(st.fssai_cert_asset_id,''),
		       coalesce(st.drug_license_number,''), coalesce(st.drug_license_cert_key,''),
		       coalesce(st.drug_license_cert_asset_id,''),
		       coalesce(st.pharmacist_name,''), coalesce(st.pharmacist_reg_no,''),
		       coalesce(st.state_code,''), coalesce(s.district_code,''),
		       coalesce(st.address,''), coalesce(st.phone,''), coalesce(st.hours,''),
		       st.latitude, st.longitude,
		       coalesce(st.photo_keys,'{}'), coalesce(st.photo_asset_ids,'{}'),
		       coalesce(st.seller_subcategory_ids,'{}'), coalesce(st.dietary_mode,'BOTH'),
		       coalesce(st.approval_status::text,'PENDING_REVIEW'),
		       coalesce(st.open_time,''), coalesce(st.close_time,''),
		       coalesce(st.show_seller_name, true), coalesce(st.show_address, true),
		       coalesce((select array_agg(c.name order by sid.ord)
		                   from unnest(st.seller_subcategory_ids) with ordinality as sid(id, ord)
		                   join taxonomy.categories c on c.id = sid.id), '{}'),
		       coalesce(st.seller_category_ids,'{}'::text[]),
		       coalesce((select array_agg(c.name order by sid.ord)
		                   from unnest(st.seller_category_ids) with ordinality as sid(id, ord)
		                   join taxonomy.categories c on c.id = sid.id), '{}')
		  from directory.stores st
		  join sellers.sellers s on s.seller_id = st.seller_id
		  left join taxonomy.categories c1 on c1.id = st.seller_category_id
		  left join taxonomy.categories c2 on c2.id = st.seller_subcategory_id
		 where st.seller_id = $1
		 order by st.name`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Vendor{}
	for rows.Next() {
		var v Vendor
		if err := rows.Scan(&v.StoreID, &v.Name, &v.App, &v.IsLive, &v.PlatformFeePct,
			&v.SellerCategoryID, &v.SellerSubCategoryID, &v.SellerCategoryName, &v.SellerSubCategoryName,
			&v.FSSAINumber, &v.FSSAICertKey, &v.FSSAICertAssetID,
			&v.DrugLicenseNumber, &v.DrugLicenseCertKey, &v.DrugLicenseCertAssetID,
			&v.PharmacistName, &v.PharmacistRegNo,
			&v.StateCode, &v.DistrictCode, &v.Address, &v.Phone, &v.Hours,
			&v.Latitude, &v.Longitude, &v.PhotoKeys, &v.PhotoAssetIDs,
			&v.SellerSubCategoryIDs, &v.DietaryMode,
			&v.ApprovalStatus, &v.OpenTime, &v.CloseTime,
			&v.ShowSellerName, &v.ShowAddress,
			&v.SellerSubCategoryNames, &v.SellerCategoryIDs, &v.SellerCategoryNames); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// SaveCompliance persists a fresh compliance verdict on the account and appends each check to the
// append-only validation log. Used to revalidate after a payout/profile correction or at activation,
// so a stale FAILED cannot permanently block an application whose offending field was fixed.
func (r *Repo) SaveCompliance(ctx context.Context, sellerID string, report ComplianceReport) error {
	if r.pool == nil {
		return fmt.Errorf("sellers: database not configured")
	}
	status := report.Status
	if status == "" {
		status = CompliancePending
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `
		update sellers.sellers
		   set compliance_status = $2, compliance_note = nullif($3,''), updated_at = now()
		 where seller_id = $1`, sellerID, status, report.Note); err != nil {
		return err
	}
	for _, c := range report.Checks {
		if _, err := tx.Exec(ctx, `
			insert into sellers.compliance_validations
			  (log_id, seller_id, check_type, subject_masked, status, source, reason)
			values ($1,$2,$3,$4,$5,$6,$7)`,
			"cvl-"+shortID(), sellerID, c.CheckType, c.SubjectMasked, c.Status, c.Source, c.Reason); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// Create inserts an onboarding seller (status PENDING_REVIEW) and returns the new row.
func (r *Repo) Create(ctx context.Context, userID string, s Seller) (Seller, error) {
	return r.CreateExtended(ctx, userID, s, nil, nil, nil, nil, nil)
}

// CreateExtended inserts (or promotes) the account, payout account, KYC documents, its vendors and the
// compliance checks in one transaction. The account row carries no brand/fee/FSSAI: those live on each
// vendor row. userID links the application to the authenticated shopper for GET /sellers/me.
//
// Promotion, not duplication (0129): when an INQUIRY row already exists for the same contact phone or
// email — a merchant who enquired on the landing page and is now completing onboarding in the app —
// that SAME row becomes the application (status PENDING_REVIEW, source 'app'). The operator's
// call-back history (stage, claim) and the enquiry's shop photos survive, and the merchant does not
// appear twice in the seller list.
//
// photos claims the DRAFT shop-photo assets inside this transaction (nil disables claiming, e.g. in
// tests that pass no photos).
func (r *Repo) CreateExtended(ctx context.Context, userID string, s Seller, bank *BankAccount, docs []KycDocument, vendors []VendorSeed, checks []ComplianceCheck, photos contracts.PhotoClaimer) (result Seller, err error) {
	stage := "begin"
	defer func() {
		if err != nil {
			err = &sellerPersistenceError{stage: stage, err: err}
		}
	}()
	if r.pool == nil {
		return Seller{}, fmt.Errorf("sellers: database not configured")
	}
	// Every application write stores the canonical merchant identity, so the landing page, the app and
	// the phone lookups below all compare the same value (0197).
	s.ContactPhone = normalizeIndianPhone(s.ContactPhone)
	stage = "begin"
	var otpAt any
	if s.OTPVerified != nil && *s.OTPVerified {
		if s.OTPVerifiedAt == "" {
			otpAt = time.Now().UTC()
		} else if t, err := time.Parse(time.RFC3339, s.OTPVerifiedAt); err == nil {
			otpAt = t
		}
	}
	if s.ComplianceStatus == "" {
		s.ComplianceStatus = CompliancePending
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	stage = "match_inquiry"

	// Is this merchant already an open web enquiry, or an application this account is resubmitting
	// after a rejection? The contact email is matched first (the portal-login identity), with the
	// owner phone only as a fallback for a legacy row with no email on file (0233): one owner phone
	// may own many accounts, so a phone alone never folds a new account into an old row.
	existingID, inheritedPhotos, err := r.matchOpenInquiry(ctx, tx, s.ContactPhone, s.ContactEmail)
	if err != nil {
		return Seller{}, err
	}
	resuming := false
	if existingID == "" {
		// The shop phone is the account identifier a shop owns, so a rejected submission matches the
		// earlier attempt on it as well as on the account, the contact email and the owner phone.
		shopPhone := s.ContactPhone
		if len(vendors) > 0 && strings.TrimSpace(vendors[0].Phone) != "" {
			shopPhone = vendors[0].Phone
		}
		existingID, inheritedPhotos, err = r.matchRejectedApplication(ctx, tx, userID, s.ContactPhone, shopPhone, s.ContactEmail)
		if err != nil {
			return Seller{}, err
		}
		resuming = existingID != ""
	}
	if s.Source == "" {
		s.Source = "app"
	}
	s.Status = "PENDING_REVIEW"

	stage = "write_seller"
	var created Seller
	if resuming {
		// The corrected application replaces the shops and documents that were under review before,
		// so the reviewer never sees a duplicate shop. A shop that already went live (a seller
		// rejected after activation) keeps its row and listings; only pending shops are replaced.
		// Past compliance checks stay in sellers.compliance_validations as history.
		for _, q := range []string{
			`delete from directory.stores where seller_id = $1 and is_live = false`,
			`delete from sellers.kyc_documents where seller_id = $1`,
		} {
			if _, derr := tx.Exec(ctx, q, existingID); derr != nil {
				return Seller{}, derr
			}
		}
		created, err = scanSeller(tx.QueryRow(ctx, `
			update sellers.sellers set
			  user_id = coalesce(nullif($2,''), user_id),
			  owner_name = $3, gstin = $4, pan = $5, address = $6,
			  phone = nullif($7,''), contact_email = $8, state_code = $9,
			  district_code = nullif($10,''), latitude = $11, longitude = $12,
			  otp_verified = $13, otp_verified_at = $14, status = 'PENDING_REVIEW'::seller_status,
			  source = $32, rejection_reason = null,
			  terms_accepted_at = $15, terms_accepted_ip = $16, terms_accepted_account_id = $17,
			  partner_agreement_accepted_at = $18, partner_agreement_accepted_ip = $19,
			  partner_agreement_accepted_account_id = $20,
			  ip_license_granted_at = $21, ip_license_granted_ip = $22,
			  ip_license_granted_account_id = $23,
			  contract_tier = nullif($24,''), rate_card_version = nullif($25,''),
			  commission_pct = nullif($26,0), settlement_terms = nullif($27,''),
			  compliance_status = $28, compliance_note = nullif($29,''),
			  validated_at = $30, validated_by = nullif($31,''),
			  updated_at = now()
			 where seller_id = $1
			 returning `+sellerColumns,
			existingID, userID, s.OwnerName, s.GSTIN, s.PAN, s.BusinessAddress,
			s.ContactPhone, s.ContactEmail, s.StateCode, s.DistrictCode, s.Latitude, s.Longitude,
			s.OTPVerified, otpAt,
			timeOrNil(s.TermsAcceptedAt), nullIfEmpty(s.TermsAcceptedIP), nullIfEmpty(s.TermsAcceptedAccountID),
			timeOrNil(s.PartnerAgreementAcceptedAt), nullIfEmpty(s.PartnerAgreementAcceptedIP),
			nullIfEmpty(s.PartnerAgreementAcceptedAcct),
			timeOrNil(s.IPLicenseGrantedAt), nullIfEmpty(s.IPLicenseGrantedIP), nullIfEmpty(s.IPLicenseGrantedAccountID),
			s.ContractTier, s.RateCardVersion, s.CommissionPct, s.SettlementTerms,
			s.ComplianceStatus, s.ComplianceNote, timeOrNil(s.ValidatedAt), s.ValidatedBy, s.Source))
	} else if existingID != "" {
		created, err = scanSeller(tx.QueryRow(ctx, `
			update sellers.sellers set
			  user_id = coalesce(nullif($2,''), user_id),
			  owner_name = $3, gstin = $4, pan = $5, address = $6,
			  phone = nullif($7,''), contact_email = $8, state_code = $9,
			  district_code = nullif($10,''), latitude = $11, longitude = $12,
			  otp_verified = $13, otp_verified_at = $14, status = 'PENDING_REVIEW'::seller_status,
			  source = $32, rejection_reason = null, rejection_history = '[]'::jsonb,
			  terms_accepted_at = $15, terms_accepted_ip = $16, terms_accepted_account_id = $17,
			  partner_agreement_accepted_at = $18, partner_agreement_accepted_ip = $19,
			  partner_agreement_accepted_account_id = $20,
			  ip_license_granted_at = $21, ip_license_granted_ip = $22,
			  ip_license_granted_account_id = $23,
			  contract_tier = nullif($24,''), rate_card_version = nullif($25,''),
			  commission_pct = nullif($26,0), settlement_terms = nullif($27,''),
			  compliance_status = $28, compliance_note = nullif($29,''),
			  validated_at = $30, validated_by = nullif($31,''),
			  updated_at = now()
			 where seller_id = $1
			 returning `+sellerColumns,
			existingID, userID, s.OwnerName, s.GSTIN, s.PAN, s.BusinessAddress,
			s.ContactPhone, s.ContactEmail, s.StateCode, s.DistrictCode, s.Latitude, s.Longitude,
			s.OTPVerified, otpAt,
			timeOrNil(s.TermsAcceptedAt), nullIfEmpty(s.TermsAcceptedIP), nullIfEmpty(s.TermsAcceptedAccountID),
			timeOrNil(s.PartnerAgreementAcceptedAt), nullIfEmpty(s.PartnerAgreementAcceptedIP),
			nullIfEmpty(s.PartnerAgreementAcceptedAcct),
			timeOrNil(s.IPLicenseGrantedAt), nullIfEmpty(s.IPLicenseGrantedIP), nullIfEmpty(s.IPLicenseGrantedAccountID),
			s.ContractTier, s.RateCardVersion, s.CommissionPct, s.SettlementTerms,
			s.ComplianceStatus, s.ComplianceNote, timeOrNil(s.ValidatedAt), s.ValidatedBy, s.Source))
	} else {
		s.SellerID = "sel-" + shortID()
		created, err = scanSeller(tx.QueryRow(ctx, `
			insert into sellers.sellers
			  (seller_id, user_id, owner_name, gstin, pan, address, phone, contact_email,
			   state_code, district_code,
			   otp_verified, otp_verified_at, latitude, longitude,
			   terms_accepted_at, terms_accepted_ip, terms_accepted_account_id,
			   partner_agreement_accepted_at, partner_agreement_accepted_ip,
			   partner_agreement_accepted_account_id,
			   ip_license_granted_at, ip_license_granted_ip, ip_license_granted_account_id,
			   contract_tier, rate_card_version, commission_pct, settlement_terms,
			   compliance_status, compliance_note, validated_at, validated_by, status, source)
			values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
			        $16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,
			        'PENDING_REVIEW'::seller_status, $32)
			returning `+sellerColumns,
			s.SellerID, nullIfEmpty(userID), s.OwnerName, s.GSTIN, s.PAN, s.BusinessAddress,
			nullIfEmpty(s.ContactPhone), s.ContactEmail, s.StateCode, nullIfEmpty(s.DistrictCode),
			s.OTPVerified, otpAt, s.Latitude, s.Longitude,
			timeOrNil(s.TermsAcceptedAt), nullIfEmpty(s.TermsAcceptedIP), nullIfEmpty(s.TermsAcceptedAccountID),
			timeOrNil(s.PartnerAgreementAcceptedAt), nullIfEmpty(s.PartnerAgreementAcceptedIP),
			nullIfEmpty(s.PartnerAgreementAcceptedAcct),
			timeOrNil(s.IPLicenseGrantedAt), nullIfEmpty(s.IPLicenseGrantedIP), nullIfEmpty(s.IPLicenseGrantedAccountID),
			nullIfEmpty(s.ContractTier), nullIfEmpty(s.RateCardVersion), nullIfZero(s.CommissionPct),
			nullIfEmpty(s.SettlementTerms), s.ComplianceStatus, nullIfEmpty(s.ComplianceNote),
			timeOrNil(s.ValidatedAt), nullIfEmpty(s.ValidatedBy), s.Source))
	}
	if err != nil {
		// Only one unique index can refuse this write on sellers.sellers (seller_id is a random
		// slug): the contact-email index. 0233 dropped the one-active-application-per-owner-phone
		// index — an owner phone may own many accounts — so the only phone collision left is the
		// shop phone (stores_phone_active_uniq), checked in the vendor loop below. The constraint
		// name is the only thing that says which field the merchant must change, so a shop-phone
		// collision is never surfaced as an email one.
		if conflict := conflictErr(err); conflict != nil {
			return Seller{}, conflict
		}
		return Seller{}, err
	}
	stage = "write_compliance"
	for _, c := range checks {
		if _, err := tx.Exec(ctx, `
			insert into sellers.compliance_validations
			  (log_id, seller_id, check_type, subject_masked, status, source, reason)
			values ($1,$2,$3,$4,$5,$6,$7)`,
			"cvl-"+shortID(), created.SellerID, c.CheckType, c.SubjectMasked, c.Status, c.Source, c.Reason); err != nil {
			return Seller{}, err
		}
	}
	if bank != nil {
		stage = "write_bank"
		bank.SellerID = created.SellerID
		if _, err := upsertBank(ctx, tx, *bank); err != nil {
			return Seller{}, err
		}
	}
	stage = "write_kyc"
	for i := range docs {
		docs[i].SellerID = created.SellerID
		if _, err := insertKYC(ctx, tx, docs[i]); err != nil {
			return Seller{}, err
		}
	}
	for _, v := range vendors {
		// One shop phone, one account (0232): the number must not already belong to another seller's
		// shop. The owner phone (0233) may own many accounts, so it is not checked here. Checked
		// before the insert so the merchant gets a 409 naming the field instead of a database
		// constraint error, and the same statement the stores_phone_active_uniq index enforces is
		// what the check reads.
		stage = "check_shop_phone"
		if err := ensureShopPhoneFree(ctx, tx, created.SellerID, v.Phone); err != nil {
			return Seller{}, err
		}
		stage = "claim_shop_photos"
		fee := v.PlatformFeePct
		if fee == 0 {
			fee = 10
		}
		// Shop-front gallery: the vendor's own photos win; a merchant who enquired first and now
		// applies without re-attaching keeps the photos the enquiry already had.
		photoIDs := make([]string, 0, len(v.ShopPhotos))
		for _, p := range v.ShopPhotos {
			photoIDs = append(photoIDs, p.AssetID)
		}
		var photoKeys = make([]string, 0, len(v.ShopPhotos))
		if len(photoIDs) > 0 {
			photoKeys, err = claimShopPhotos(ctx, tx, photos, photoIDs, created.SellerID)
			if err != nil {
				return Seller{}, err
			}
		} else if len(inheritedPhotos) > 0 && len(vendors) == 1 {
			// Only a single-vendor application can inherit the enquiry gallery unambiguously.
			for _, p := range inheritedPhotos {
				photoIDs = append(photoIDs, p.AssetID)
				photoKeys = append(photoKeys, p.Key)
			}
		}
		stage = "write_store"
		if _, err := tx.Exec(ctx, `
			insert into directory.stores
			  (id, app, name, seller_id, state_code, district_code, address, phone, hours, open_time, close_time, latitude, longitude,
			   platform_fee_pct, seller_category_id, seller_subcategory_id, fssai_number, fssai_cert_key, fssai_cert_asset_id,
			   drug_license_number, drug_license_cert_key, drug_license_cert_asset_id,
			   bank_name, bank_account_number, bank_ifsc, bank_beneficiary_name, is_live,
			   photo_keys, photo_asset_ids, seller_subcategory_ids, dietary_mode, seller_category_ids,
			   pharmacist_name, pharmacist_reg_no)
			values ($1, $2::app_brand, $3, $4, nullif($5,''), nullif($33,''), nullif($6,''), nullif($7,''), nullif($8,''), $9, $10,
			        $11, $12, $13, nullif($14,''), nullif($15,''), $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, false,
			        $26, $27, coalesce($28, '{}'::text[]), coalesce(nullif($29, ''), 'BOTH'),
			        coalesce($30, '{}'::text[]), $31, $32)`,
			"store-"+shortID(), v.App, v.Name, created.SellerID, v.StateCode, v.Address, v.Phone, v.Hours,
			defaultClock(v.OpenTime, "09:00"), defaultClock(v.CloseTime, "21:00"),
			v.Latitude, v.Longitude, fee, v.SellerCategoryID, v.SellerSubCategoryID, v.FSSAINumber, v.FSSAICertKey, v.FSSAICertAssetID,
			v.DrugLicenseNumber, v.DrugLicenseCertKey, v.DrugLicenseCertAssetID,
			v.BankName, v.BankAccountNumber, v.BankIFSC, v.BankBeneficiary,
			photoKeys, photoIDs, v.SellerSubCategoryIDs, v.DietaryMode, v.SellerCategoryIDs,
			v.PharmacistName, v.PharmacistRegNo, created.DistrictCode); err != nil {
			if conflict := conflictErr(err); conflict != nil {
				return Seller{}, conflict
			}
			return Seller{}, err
		}
	}
	// The create response carries the same vendor rollup as GET /sellers/me. The INSERT ... RETURNING
	// above has no join, so re-read once the vendor stores exist (inside the same tx, so they are
	// visible). A re-read failure is non-fatal: the application was already written and the base row
	// is a valid response, so we keep it rather than rolling back a successful submission.
	if enriched, rerr := scanSellerWithVendors(tx.QueryRow(ctx, sellerSelectWithVendors+` where s.seller_id = $1`, created.SellerID)); rerr == nil {
		created = enriched
	}
	// The submitted application replaces the merchant's mirrored draft (0163). Dropping the row inside
	// this transaction means a successful submit can never leave a half-filled draft on the superadmin
	// board, even when the client's own best-effort DELETE /seller-drafts/me never arrives. A public
	// landing-page submit has no account to match, so there is no row to clear.
	if userID != "" {
		if _, derr := tx.Exec(ctx, `delete from sellers.drafts where user_id = $1`, userID); derr != nil {
			return Seller{}, derr
		}
	}
	stage = "commit"
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, err
	}
	return created, nil
}

// defaultClock keeps a collected shop clock, falling back to the schema default when the caller
// sent none (older app builds do not collect hours).
func defaultClock(clock, fallback string) string {
	if clock == "" {
		return fallback
	}
	return clock
}

// matchOpenInquiry finds a legacy INQUIRY row this merchant already owns, by contact email, so an
// app application promotes the enquiry instead of duplicating it (0129). No match is the normal case.
//
// 0233: the email is matched first because it is the identity a portal login keeps. The owner phone
// is only a fallback for a legacy row that carries no email at all — one owner phone may own many
// accounts now, so a matching phone alone must never fold a new account application into an old row.
func (r *Repo) matchOpenInquiry(ctx context.Context, q contracts.Querier, phone, email string) (string, []ShopPhoto, error) {
	key := phoneMatchKey(phone)
	mail := strings.ToLower(strings.TrimSpace(email))
	if key == "" && mail == "" {
		return "", nil, nil
	}
	var (
		id     string
		photos []byte
	)
	err := q.QueryRow(ctx, `
		select seller_id, shop_photos from sellers.sellers
		 where status = 'INQUIRY'
		   and (($1 <> '' and lower(coalesce(contact_email,'')) = $1)
		     or ($2 <> '' and coalesce(contact_email,'') = ''
		         and right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) = $2))
		 order by created_at desc limit 1`, mail, key).Scan(&id, &photos)
	if err != nil {
		if isNoRows(err) {
			return "", nil, nil
		}
		return "", nil, err
	}
	return id, decodeShopPhotos(photos), nil
}

// matchRejectedApplication finds a rejected application this account is resubmitting, by owner
// account (the customer-app user), by contact email, or by the normalised ten-digit owner phone /
// shop phone. A resubmission of a rejected application always rewrites that row in place instead of
// inserting a second seller row — which the contact-email unique index would refuse, and which left
// the first attempt behind as a duplicate account nobody could reach.
//
// The phone match no longer stops at a row with no email on file: a rejected attempt that carries
// its contact email AND the merchant's owner/shop number is still the same merchant resubmitting
// when they correct the email, so matching by phone is what keeps the row single.
func (r *Repo) matchRejectedApplication(ctx context.Context, q contracts.Querier, userID, phone, shopPhone, email string) (string, []ShopPhoto, error) {
	ownerKey := phoneMatchKey(phone)
	shopKey := phoneMatchKey(shopPhone)
	mail := strings.ToLower(strings.TrimSpace(email))
	if userID == "" && ownerKey == "" && shopKey == "" && mail == "" {
		return "", nil, nil
	}
	var (
		id     string
		photos []byte
	)
	err := q.QueryRow(ctx, `
		select seller_id, shop_photos from sellers.sellers
		 where status = 'REJECTED'
		   and ((nullif($1,'') is not null and user_id = $1)
		     or ($2 <> '' and lower(coalesce(contact_email,'')) = $2)
		     or ($3 <> '' and right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) = $3)
		     or ($4 <> '' and exists(select 1 from directory.stores st
		                              where st.seller_id = sellers.sellers.seller_id
		                                and right(regexp_replace(coalesce(st.phone, ''), '\D', '', 'g'), 10) = $4)))
		 order by updated_at desc limit 1`, userID, mail, ownerKey, shopKey).Scan(&id, &photos)
	if err != nil {
		if isNoRows(err) {
			return "", nil, nil
		}
		return "", nil, err
	}
	return id, decodeShopPhotos(photos), nil
}

// SetStatus changes a seller's moderation status. Returns ok=false when the seller is absent.
// Approving clears the rejection trail (clean state), per the product rule.
// SetStatus changes a seller's moderation status. A non-empty reason is persisted only for a
// REJECTED transition (reason + rejection-history entry, mirroring Reject); ACTIVE clears the
// rejection trail. The reason is always carried into the handler's audit entry.
func (r *Repo) SetStatus(ctx context.Context, id, status, reason, actorID string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	s, err := scanSeller(tx.QueryRow(ctx, `
		update sellers.sellers set status = $2::seller_status,
		       rejection_reason = case
		         when $2::seller_status = 'ACTIVE'::seller_status then null
		         when $2::seller_status = 'REJECTED'::seller_status and $3::text <> '' then $3::text
		         else rejection_reason end,
		       rejection_history = case
		         when $2::seller_status = 'ACTIVE'::seller_status then '[]'::jsonb
		         when $2::seller_status = 'REJECTED'::seller_status and $3::text <> '' then
		           rejection_history || jsonb_build_object('reason', $3::text, 'adminId', $4::text, 'createdAt', now())
		         else rejection_history end,
		       -- 0228: the first ACTIVE transition is the approval, so the moment is stamped once
		       -- (coalesce keeps it through a suspend → reactivate round trip) and the admin whose
		       -- action landed it is recorded. Both are read back by the admin seller detail.
		       approved_at = case
		         when $2::seller_status = 'ACTIVE'::seller_status then coalesce(approved_at, now())
		         else approved_at end,
		       approved_by = case
		         when $2::seller_status = 'ACTIVE'::seller_status and $4::text <> '' then $4::text
		         else approved_by end
		 where seller_id = $1
		 returning `+sellerColumns, id, status, reason, actorID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	if status == "ACTIVE" {
		if _, err := tx.Exec(ctx, `delete from sellers.seller_request_history where seller_id=$1`, id); err != nil {
			return Seller{}, false, err
		}
	}
	// The verdict cascades to the account's shops (0192): approving publishes every shop at once (no
	// dead manual toggle between "seller approved" and "shop live"), and suspending/rejecting stops
	// selling without losing the approval trail. A shop added later keeps PENDING_REVIEW until the
	// Super Admin approves that shop on its own.
	switch status {
	case "ACTIVE":
		if _, err := tx.Exec(ctx, `
			update directory.stores set approval_status = 'ACTIVE'::seller_status, is_live = true, updated_at = now(),
			       district_code = coalesce(district_code, nullif((select s.district_code from sellers.sellers s where s.seller_id = $1), ''))
			 where seller_id = $1`, id); err != nil {
			return Seller{}, false, err
		}
	case "SUSPENDED", "REJECTED":
		if _, err := tx.Exec(ctx, `
			update directory.stores set approval_status = $2::seller_status, is_live = false, updated_at = now()
			 where seller_id = $1`, id, status); err != nil {
			return Seller{}, false, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, false, err
	}
	return s, true, nil
}

// Login provisioning verdicts recorded on sellers.sellers.login_state (0209). PENDING_APPROVAL is the
// column default: no approval has run the provisioner for this account yet.
const (
	LoginStatePendingApproval = "PENDING_APPROVAL"
	LoginStateProvisioned     = "PROVISIONED"
	LoginStateSkipped         = "SKIPPED"
	LoginStateFailed          = "FAILED"
)

// SaveLoginProvision records the provisioner's verdict on the account. Approval is best-effort about the
// login (a skipped/failed provisioning never rolls back the activation), so without this recorded
// verdict a landing-page or app seller could be ACTIVE with no login and no trace on the credentials
// board — stranded, with the operator never told to issue one. reason is the exact verdict (e.g.
// "contact email already has a portal login") and is cleared on a successful provisioning.
func (r *Repo) SaveLoginProvision(ctx context.Context, sellerID, state, reason string) error {
	if r.pool == nil {
		return fmt.Errorf("sellers: database not configured")
	}
	switch state {
	case LoginStatePendingApproval, LoginStateProvisioned, LoginStateSkipped, LoginStateFailed:
	default:
		return fmt.Errorf("sellers: unknown login state %q", state)
	}
	blockReason := ""
	if state != LoginStateProvisioned {
		blockReason = strings.TrimSpace(reason)
	}
	tag, err := r.pool.Exec(ctx, `
		update sellers.sellers
		   set login_state = $2, login_block_reason = $3, updated_at = now()
		 where seller_id = $1`, sellerID, state, blockReason)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

// SellerIdentity is how the login-collision conflict names the account that already owns an address:
// its customer-facing business name (the first shop, falling back to the owner's name) and how many
// shops it already runs — the number that tells the admin "this is the account with N shops" before
// they merge into it or take its login away.
type SellerIdentity struct {
	BusinessName string
	StoreCount   int
}

// Identity returns the account's business name and shop count. ok=false when the seller is absent.
func (r *Repo) Identity(ctx context.Context, sellerID string) (SellerIdentity, bool, error) {
	if r.pool == nil {
		return SellerIdentity{}, false, fmt.Errorf("sellers: database not configured")
	}
	var out SellerIdentity
	err := r.pool.QueryRow(ctx, `
		select coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
		                  order by st.created_at limit 1), s.owner_name),
		       (select count(*) from directory.stores st where st.seller_id = s.seller_id)
		  from sellers.sellers s
		 where s.seller_id = $1`, sellerID).Scan(&out.BusinessName, &out.StoreCount)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerIdentity{}, false, nil
		}
		return SellerIdentity{}, false, err
	}
	return out, true, nil
}

// MergeResult is what a store merge moved: the account it retired and the shops the target login now
// owns. StoreIDs are the shops whose seller_id changed, so the caller purges their cached rows.
type MergeResult struct {
	SourceSellerID string   `json:"sourceSellerId"`
	TargetSellerID string   `json:"targetSellerId"`
	StoreIDs       []string `json:"storeIds"`
	// TargetBusinessName / TargetStoreCount are the target account AFTER the move, so the console can
	// say on the very same response which login the new shops appear under.
	TargetBusinessName string `json:"targetBusinessName,omitempty"`
	TargetStoreCount   int    `json:"targetStoreCount"`
}

// MergeSellerInto moves every shop of sourceID onto targetID in one transaction and retires the source
// account, so a merchant whose second application collided on the login email keeps ONE sign-in that
// already sees the new shop in its Store Switcher. It is the fix the login-collision conflict offers
// instead of a force override; the hidden alternatives are a second login nobody can reach (SKIPPED) or
// a takeover that strands the existing account.
//
// ok=false when either account is absent, both ids are the same, the target cannot hold shops (it must
// be ACTIVE or PENDING_REVIEW) or the source is already retired or being purged. The shops move
// published (an approved verdict on the target account publishes them), except a FOOD shop without a
// valid 14-digit FSSAI — 0207 already keeps that one offline and the constraint would refuse it.
func (r *Repo) MergeSellerInto(ctx context.Context, sourceID, targetID string) (MergeResult, bool, error) {
	if r.pool == nil {
		return MergeResult{}, false, fmt.Errorf("sellers: database not configured")
	}
	sourceID, targetID = strings.TrimSpace(sourceID), strings.TrimSpace(targetID)
	if sourceID == "" || targetID == "" || sourceID == targetID {
		return MergeResult{}, false, nil
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return MergeResult{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Both rows are locked in one ordered statement: a concurrent merge in the opposite direction waits
	// here instead of deadlocking on the second row.
	statuses := map[string]string{}
	rows, err := tx.Query(ctx, `
		select seller_id, status::text from sellers.sellers
		 where seller_id = any($1::text[]) order by seller_id for update`,
		[]string{sourceID, targetID})
	if err != nil {
		return MergeResult{}, false, err
	}
	for rows.Next() {
		var id, status string
		if err := rows.Scan(&id, &status); err != nil {
			rows.Close()
			return MergeResult{}, false, err
		}
		statuses[id] = status
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return MergeResult{}, false, err
	}
	source, sourceOK := statuses[sourceID]
	target, targetOK := statuses[targetID]
	if !sourceOK || !targetOK {
		return MergeResult{}, false, nil
	}
	if target != "ACTIVE" && target != "PENDING_REVIEW" {
		return MergeResult{}, false, nil
	}
	if source == "PENDING_DELETION" {
		return MergeResult{}, false, nil
	}

	storeIDs := []string{}
	moved, err := tx.Query(ctx, `
		update directory.stores st
		   set seller_id = $2,
		       approval_status = 'ACTIVE'::seller_status,
		       is_live = not (st.app = 'FOOD'::app_brand
		                      and coalesce(st.fssai_number, '') !~ '^[0-9]{14}$'),
		       updated_at = now()
		 where st.seller_id = $1
		 returning st.id`, sourceID, targetID)
	if err != nil {
		// 0207's stores_live_food_requires_fssai is the authority for "live needs a licence"; the
		// case above already leaves such a shop offline, so a violation here means the constraint
		// and this statement disagree and the merge stops instead of publishing a broken row.
		return MergeResult{}, false, err
	}
	for moved.Next() {
		var id string
		if err := moved.Scan(&id); err != nil {
			moved.Close()
			return MergeResult{}, false, err
		}
		storeIDs = append(storeIDs, id)
	}
	moved.Close()
	if err := moved.Err(); err != nil {
		return MergeResult{}, false, err
	}

	// The source account is retired, not deleted: its ledger, orders and audit trail stay readable and
	// the merge stays explainable. login_state SKIPPED is the truth (it has no sign-in of its own any
	// more) and the reason names the account that took its shops, so the credentials board does not
	// report it as a second seller that still needs a login.
	note := "Merged store(s) into " + targetID
	if _, err := tx.Exec(ctx, `
		update sellers.sellers
		   set status = 'REJECTED'::seller_status,
		       rejection_reason = $2,
		       login_state = 'SKIPPED',
		       login_block_reason = $2,
		       updated_at = now()
		 where seller_id = $1`, sourceID, note); err != nil {
		return MergeResult{}, false, err
	}

	out := MergeResult{SourceSellerID: sourceID, TargetSellerID: targetID, StoreIDs: storeIDs}
	if err := tx.QueryRow(ctx, `
		select coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
		                  order by st.created_at limit 1), s.owner_name),
		       (select count(*) from directory.stores st where st.seller_id = s.seller_id)
		  from sellers.sellers s
		 where s.seller_id = $1`, targetID).Scan(&out.TargetBusinessName, &out.TargetStoreCount); err != nil {
		return MergeResult{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return MergeResult{}, false, err
	}
	return out, true, nil
}

// StoreApplicationUpdate is the Super Admin adjustment of one shop's review (0192): the Mart category
// binding it was submitted with, and/or the per-shop verdict. The shop's licence (0207) is corrected
// on the same write — an empty field keeps the stored value, so a verdict-only adjustment never
// clears it. MART's registration certificate lives in the FSSAI pair (0068), a PHARMA drug licence in
// the drug pair, so both use the same keep-what-was-not-sent rule.
type StoreApplicationUpdate struct {
	SellerCategoryID    *string
	SellerSubCategoryID *string
	ApprovalStatus      string
	FSSAINumber         string
	FSSAIFileKey        string
	FSSAIAssetID        string
	DrugLicenseNumber   string
	DrugLicenseFileKey  string
	DrugLicenseAssetID  string
	PharmacistName      string
	PharmacistRegNo     string
	// Address/Latitude/Longitude are what a seller fills in on "Set up your shop" when the shop row
	// carries no address or map pin yet (0232). Empty/nil leaves the stored value alone.
	Address   string
	Latitude  *float64
	Longitude *float64
}

// StoreApp returns the app brand of one shop owned by sellerID, so an admin review validates the
// category binding against the shop's own brand. ok=false when the shop is not the seller's.
func (r *Repo) StoreApp(ctx context.Context, sellerID, storeID string) (string, bool, error) {
	if r.pool == nil {
		return "", false, fmt.Errorf("sellers: database not configured")
	}
	var app string
	err := r.pool.QueryRow(ctx,
		`select app::text from directory.stores where id = $1 and seller_id = $2`, storeID, sellerID).Scan(&app)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return app, true, nil
}

// UpdateStoreApplication lets Super Admin fix or approve one shop of a seller account without touching
// the account or its other shops. Approving sets is_live so the shop sells immediately; a pending or
// rejected verdict unpublishes it. The store's licence is corrected on the same write, whichever pair
// its brand keeps it in. Returns ok=false when the shop does not belong to the seller.
func (r *Repo) UpdateStoreApplication(ctx context.Context, sellerID, storeID string, in StoreApplicationUpdate) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `
		update directory.stores set
		       seller_category_id = coalesce($3, seller_category_id),
		       seller_subcategory_id = case when $3 is not null then $4 else seller_subcategory_id end,
		       -- 0211: the console still adjusts one leaf, so the set follows it instead of going stale.
		       seller_subcategory_ids = case when $3 is not null and $4 is not null
		                                     then array[$4::text] else seller_subcategory_ids end,
		       approval_status = coalesce(nullif($5,'')::seller_status, approval_status),
		       is_live = case when nullif($5,'') = 'ACTIVE' then true
		                      when nullif($5,'') is not null then false
		                      else is_live end,
		       fssai_number = coalesce(nullif($6,''), fssai_number),
		       fssai_cert_key = coalesce(nullif($7,''), fssai_cert_key),
		       fssai_cert_asset_id = coalesce(nullif($8,''), fssai_cert_asset_id),
		       drug_license_number = coalesce(nullif($9,''), drug_license_number),
		       drug_license_cert_key = coalesce(nullif($10,''), drug_license_cert_key),
		       drug_license_cert_asset_id = coalesce(nullif($11,''), drug_license_cert_asset_id),
		       address = coalesce(nullif($12,''), address),
		       latitude = coalesce($13, latitude),
		       longitude = coalesce($14, longitude),
		       pharmacist_name = coalesce(nullif($15,''), pharmacist_name),
		       pharmacist_reg_no = coalesce(nullif($16,''), pharmacist_reg_no),
		       updated_at = now()
		 where id = $1 and seller_id = $2`, storeID, sellerID, in.SellerCategoryID, in.SellerSubCategoryID,
		in.ApprovalStatus, in.FSSAINumber, in.FSSAIFileKey, in.FSSAIAssetID,
		in.DrugLicenseNumber, in.DrugLicenseFileKey, in.DrugLicenseAssetID,
		in.Address, in.Latitude, in.Longitude, in.PharmacistName, in.PharmacistRegNo)
	if err != nil {
		return Seller{}, false, err
	}
	if tag.RowsAffected() == 0 {
		return Seller{}, false, nil
	}
	s, err := scanSellerWithVendors(tx.QueryRow(ctx, sellerSelectWithVendors+` where s.seller_id = $1`, sellerID))
	if err != nil {
		return Seller{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, false, err
	}
	return s, true, nil
}

// UpdateStorePlatformFee applies a fee to one vendor shop owned by sellerID.
func (r *Repo) UpdateStorePlatformFee(ctx context.Context, sellerID, storeID string, pct int) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update directory.stores set platform_fee_pct = $3, updated_at = now()
		 where id = $1 and seller_id = $2`, storeID, sellerID, pct)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

// VerifyDoc marks one KYC document verified and appends an immutable verification log row.
func (r *Repo) VerifyDoc(ctx context.Context, id, docType, verifiedBy, notes string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `
		update sellers.kyc_documents set verified = true
		 where seller_id = $1 and doc_type = $2::kyc_doc_type`, id, docType)
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() == 0 {
		return false, nil
	}
	if _, err := tx.Exec(ctx, `
		insert into sellers.kyc_verification_log (log_id, seller_id, doc_type, verified_by, notes)
		values ($1,$2,$3::kyc_doc_type,$4,$5)`,
		"kyclog-"+shortID(), id, docType, verifiedBy, notes); err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

// Reject marks an application REJECTED and appends the reason to its rejection history.
func (r *Repo) Reject(ctx context.Context, id, reason, adminID string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	s, err := scanSeller(r.pool.QueryRow(ctx, `
		update sellers.sellers set
		  status = 'REJECTED',
		  rejection_reason = $2,
		  rejection_history = rejection_history || jsonb_build_array(
		    jsonb_build_object('reason', $2::text, 'adminId', $3::text, 'createdAt', now()))
		 where seller_id = $1
		 returning `+sellerColumns, id, reason, adminID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	return s, true, nil
}

// EditRequest updates a REJECTED application, records changed fields and resets it to PENDING_REVIEW.
func (r *Repo) EditRequest(ctx context.Context, id string, next Seller, bank *BankAccount, docs []KycDocument, actorID string) (Seller, []RequestHistoryEntry, error) {
	if r.pool == nil {
		return Seller{}, nil, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	before, err := scanSeller(tx.QueryRow(ctx, sellerSelect+` where seller_id=$1 for update`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, nil, ErrNotEditable
		}
		return Seller{}, nil, err
	}
	if before.Status != "REJECTED" {
		return Seller{}, nil, ErrNotEditable
	}

	after, err := scanSeller(tx.QueryRow(ctx, `
		update sellers.sellers set
		  owner_name=$2, gstin=$3, pan=$4,
		  address=$5, phone=$6, contact_email=$7, state_code=$8, district_code=$9,
		  latitude=coalesce($10, latitude), longitude=coalesce($11, longitude),
		  status='PENDING_REVIEW', rejection_reason=null
		 where seller_id=$1
		 returning `+sellerColumns,
		id, next.OwnerName, next.GSTIN, next.PAN,
		next.BusinessAddress, nullIfEmpty(next.ContactPhone), next.ContactEmail, next.StateCode,
		nullIfEmpty(next.DistrictCode), next.Latitude, next.Longitude))
	if err != nil {
		if conflict := conflictErr(err); conflict != nil {
			return Seller{}, nil, conflict
		}
		return Seller{}, nil, err
	}
	if bank != nil {
		bank.SellerID = id
		if _, err := upsertBank(ctx, tx, *bank); err != nil {
			return Seller{}, nil, err
		}
	}
	for i := range docs {
		docs[i].SellerID = id
		tag, err := tx.Exec(ctx, `
			update sellers.kyc_documents
			   set file_key = $3, asset_id = nullif($4,''), verified = false
			 where seller_id = $1 and doc_type = $2::kyc_doc_type`,
			id, docs[i].DocType, docs[i].FileKey, docs[i].AssetID)
		if err != nil {
			return Seller{}, nil, err
		}
		if tag.RowsAffected() == 0 {
			if _, err := insertKYC(ctx, tx, docs[i]); err != nil {
				return Seller{}, nil, err
			}
		}
	}

	changes := diffFields(before, after)
	entries := make([]RequestHistoryEntry, 0, len(changes))
	for _, c := range changes {
		h := RequestHistoryEntry{
			HistoryID: "reqhist-" + shortID(), SellerID: id, FieldName: c.field,
			OldValue: c.oldValue, NewValue: c.newValue, ChangedBy: actorID,
		}
		var changedAt time.Time
		if err := tx.QueryRow(ctx, `
			insert into sellers.seller_request_history
			  (history_id, seller_id, field_name, old_value, new_value, changed_by)
			values ($1,$2,$3,$4,$5,$6)
			returning changed_at`,
			h.HistoryID, h.SellerID, h.FieldName, h.OldValue, h.NewValue, h.ChangedBy).
			Scan(&changedAt); err != nil {
			return Seller{}, nil, err
		}
		h.ChangedAt = changedAt.UTC().Format(time.RFC3339)
		entries = append(entries, h)
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, nil, err
	}
	return after, entries, nil
}

type fieldChange struct {
	field    string
	oldValue string
	newValue string
}

func diffFields(before, after Seller) []fieldChange {
	pairs := []struct {
		name string
		old  string
		new  string
	}{
		{"ownerName", before.OwnerName, after.OwnerName},
		{"gstin", before.GSTIN, after.GSTIN},
		{"pan", before.PAN, after.PAN},
		{"businessAddress", before.BusinessAddress, after.BusinessAddress},
		{"contactPhone", before.ContactPhone, after.ContactPhone},
		{"contactEmail", before.ContactEmail, after.ContactEmail},
		{"stateCode", before.StateCode, after.StateCode},
		{"districtCode", before.DistrictCode, after.DistrictCode},
	}
	out := []fieldChange{}
	for _, p := range pairs {
		if p.old != p.new {
			out = append(out, fieldChange{field: p.name, oldValue: p.old, newValue: p.new})
		}
	}
	return out
}

// KYC returns a seller's documents, newest first.
func (r *Repo) KYC(ctx context.Context, sellerID string) ([]KycDocument, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select kyc_id, seller_id, doc_type::text, file_key, coalesce(asset_id,''), verified, uploaded_at
		  from sellers.kyc_documents where seller_id = $1 order by uploaded_at desc`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []KycDocument{}
	for rows.Next() {
		var (
			d          KycDocument
			uploadedAt time.Time
		)
		if err := rows.Scan(&d.KycID, &d.SellerID, &d.DocType, &d.FileKey, &d.AssetID, &d.Verified, &uploadedAt); err != nil {
			return nil, err
		}
		d.UploadedAt = uploadedAt.UTC().Format(time.RFC3339)
		out = append(out, d)
	}
	return out, rows.Err()
}

// VerificationHistory returns the manual verification log, newest first.
func (r *Repo) VerificationHistory(ctx context.Context, sellerID string) ([]VerificationLog, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select log_id, seller_id, doc_type::text, verified_by, verified_at, notes
		  from sellers.kyc_verification_log where seller_id=$1 order by verified_at desc`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []VerificationLog{}
	for rows.Next() {
		var (
			l  VerificationLog
			at time.Time
		)
		if err := rows.Scan(&l.LogID, &l.SellerID, &l.DocType, &l.VerifiedBy, &at, &l.Notes); err != nil {
			return nil, err
		}
		l.VerifiedAt = at.UTC().Format(time.RFC3339)
		out = append(out, l)
	}
	return out, rows.Err()
}

// AddKYC records a KYC document (a private R2 object key, never a URL). It is insert-only: the
// document trail keeps every upload, so replacing a document is a new row plus a verify of the new
// one. Use ReplaceKYC for the "re-upload over the current document" admin action.
func (r *Repo) AddKYC(ctx context.Context, d KycDocument) (KycDocument, error) {
	if r.pool == nil {
		return KycDocument{}, fmt.Errorf("sellers: database not configured")
	}
	return insertKYC(ctx, r.pool, d)
}

// ReplaceKYC overwrites the seller's current document of docType with a new upload and clears its
// verification: a replaced document must be re-verified, never silently inherit the old approval.
// The previous row is deleted (one row per seller+doc type) and the replacement is written; both
// happen in one transaction so a failure leaves the old document in place.
func (r *Repo) ReplaceKYC(ctx context.Context, d KycDocument) (KycDocument, error) {
	if r.pool == nil {
		return KycDocument{}, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return KycDocument{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `
		delete from sellers.kyc_documents where seller_id = $1 and doc_type = $2::kyc_doc_type`,
		d.SellerID, d.DocType); err != nil {
		return KycDocument{}, err
	}
	doc, err := insertKYC(ctx, tx, d)
	if err != nil {
		return KycDocument{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return KycDocument{}, err
	}
	return doc, nil
}

type execQuerier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func insertKYC(ctx context.Context, q execQuerier, d KycDocument) (KycDocument, error) {
	d.KycID = "kyc-" + shortID()
	var uploadedAt time.Time
	err := q.QueryRow(ctx, `
		insert into sellers.kyc_documents (kyc_id, seller_id, doc_type, file_key, asset_id)
		values ($1,$2,$3::kyc_doc_type,$4,$5)
		returning verified, uploaded_at`, d.KycID, d.SellerID, d.DocType, d.FileKey, nullIfEmpty(d.AssetID)).
		Scan(&d.Verified, &uploadedAt)
	if err != nil {
		return KycDocument{}, err
	}
	d.UploadedAt = uploadedAt.UTC().Format(time.RFC3339)
	return d, nil
}

// documentRequestColumns is the shared projection for sellers.document_requests reads.
const documentRequestColumns = `request_id, seller_id, doc_type::text, status, note, requested_by, requested_at, fulfilled_at, coalesce(store_id,'')`

// scanDocumentRequest fills one row from documentRequestColumns.
func scanDocumentRequest(row pgx.Row) (DocumentRequest, error) {
	var (
		d           DocumentRequest
		requestedAt time.Time
		fulfilledAt *time.Time
	)
	if err := row.Scan(&d.RequestID, &d.SellerID, &d.DocType, &d.Status, &d.Note, &d.RequestedBy,
		&requestedAt, &fulfilledAt, &d.StoreID); err != nil {
		return DocumentRequest{}, err
	}
	d.RequestedAt = requestedAt.UTC().Format(time.RFC3339)
	if fulfilledAt != nil {
		d.FulfilledAt = fulfilledAt.UTC().Format(time.RFC3339)
	}
	return d, nil
}

// DocumentRequests returns every document request for a seller, newest first (all statuses).
func (r *Repo) DocumentRequests(ctx context.Context, sellerID string) ([]DocumentRequest, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+documentRequestColumns+`
		  from sellers.document_requests where seller_id = $1
		 order by requested_at desc`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DocumentRequest{}
	for rows.Next() {
		d, err := scanDocumentRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// PendingDocumentRequests returns the seller's still-open asks (what the applicant must upload).
func (r *Repo) PendingDocumentRequests(ctx context.Context, sellerID string) ([]DocumentRequest, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+documentRequestColumns+`
		  from sellers.document_requests
		 where seller_id = $1 and status = 'PENDING'
		 order by requested_at desc`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DocumentRequest{}
	for rows.Next() {
		d, err := scanDocumentRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// CreateDocumentRequest records (or refreshes) the admin ask for one KYC document. The partial unique
// index means a second request for the same seller+doc_type updates the open row instead of queuing a
// duplicate, so repeated taps are idempotent. storeID is only meaningful for SHOP_PHOTO requests
// (which shop the photos belong to).
func (r *Repo) CreateDocumentRequest(ctx context.Context, sellerID, docType, note, requestedBy, storeID string) (DocumentRequest, error) {
	if r.pool == nil {
		return DocumentRequest{}, fmt.Errorf("sellers: database not configured")
	}
	id := "dreq-" + shortID()
	return scanDocumentRequest(r.pool.QueryRow(ctx, `
		insert into sellers.document_requests (request_id, seller_id, doc_type, note, requested_by, store_id)
		values ($1,$2,$3::kyc_doc_type,$4,$5,$6)
		on conflict (seller_id, doc_type) where status = 'PENDING'
		do update set note = excluded.note, requested_by = excluded.requested_by,
		              requested_at = now(), store_id = excluded.store_id
		returning `+documentRequestColumns,
		id, sellerID, docType, note, requestedBy, storeID))
}

// FulfillDocumentRequest consumes a PENDING request: the seller-supplied upload replaces (or adds) the
// KYC document of that type, unverified so it re-enters review, and the request is marked FULFILLED in
// the same transaction. Returns pgx.ErrNoRows when the request does not belong to this seller or is no
// longer pending.
func (r *Repo) FulfillDocumentRequest(ctx context.Context, requestID, sellerID, fileKey, assetID string) (DocumentRequest, error) {
	if r.pool == nil {
		return DocumentRequest{}, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return DocumentRequest{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	d, err := scanDocumentRequest(tx.QueryRow(ctx, `
		select `+documentRequestColumns+`
		  from sellers.document_requests
		 where request_id = $1 and seller_id = $2 and status = 'PENDING'
		 for update`, requestID, sellerID))
	if err != nil {
		return DocumentRequest{}, err
	}
	var fulfilledKycID any
	if d.DocType == "SHOP_PHOTO" {
		// A shop-photo ask appends the new upload to the target shop's gallery, not the KYC set.
		storeID := d.StoreID
		if storeID == "" {
			if err := tx.QueryRow(ctx, `
				select id from directory.stores where seller_id = $1
				 order by created_at limit 1`, sellerID).Scan(&storeID); err != nil {
				return DocumentRequest{}, err
			}
		}
		tag, err := tx.Exec(ctx, `
			update directory.stores
			   set photo_keys = array_append(photo_keys, $2),
			       photo_asset_ids = array_append(photo_asset_ids, $3)
			 where id = $1 and seller_id = $4`, storeID, fileKey, assetID, sellerID)
		if err != nil {
			return DocumentRequest{}, err
		}
		if tag.RowsAffected() == 0 {
			return DocumentRequest{}, pgx.ErrNoRows
		}
	} else {
		if _, err := tx.Exec(ctx, `
			delete from sellers.kyc_documents where seller_id = $1 and doc_type = $2::kyc_doc_type`,
			sellerID, d.DocType); err != nil {
			return DocumentRequest{}, err
		}
		doc, err := insertKYC(ctx, tx, KycDocument{
			SellerID: sellerID, DocType: d.DocType, FileKey: fileKey, AssetID: assetID,
		})
		if err != nil {
			return DocumentRequest{}, err
		}
		fulfilledKycID = doc.KycID
		// A licence lives on two rows: sellers.kyc_documents is the audit/KYC history, while the admin
		// review card renders the file from the shop row (directory.stores.*_cert_*). Writing only the
		// KYC row made a fulfilled re-upload invisible — the card kept saying no certificate was
		// uploaded. Both writes share this transaction so they can never diverge.
		if err := syncLicenceStore(ctx, tx, sellerID, d.StoreID, d.DocType, fileKey, assetID); err != nil {
			return DocumentRequest{}, err
		}
	}
	if _, err := tx.Exec(ctx, `
		update sellers.document_requests
		   set status = 'FULFILLED', fulfilled_at = now(), fulfilled_kyc_id = $2
		 where request_id = $1`, requestID, fulfilledKycID); err != nil {
		return DocumentRequest{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return DocumentRequest{}, err
	}
	d.Status = "FULFILLED"
	d.FulfilledAt = time.Now().UTC().Format(time.RFC3339)
	return d, nil
}

// licenceDocApp is the shop brand a per-shop licence document class belongs to. MART's registration
// certificate is stored in the fssai_* pair (0068 keeps its number in fssai_number), so SHOP_LICENSE
// targets a MART shop; the empty result means the document is not a shop licence.
func licenceDocApp(docType string) string {
	switch docType {
	case "FSSAI":
		return "FOOD"
	case "SHOP_LICENSE":
		return "MART"
	case "DRUG_LICENSE":
		return "PHARMA"
	}
	return ""
}

// syncLicenceStore copies a fulfilled licence onto the shop row the review card reads. When the request
// named no shop (an account-level KYC ask), it falls back to the seller's first shop of the document's
// brand; a shop id that belongs to another seller matches no row and returns pgx.ErrNoRows so the whole
// fulfilment rolls back instead of leaving KYC history that the reviewer cannot see.
func syncLicenceStore(ctx context.Context, tx pgx.Tx, sellerID, storeID, docType, fileKey, assetID string) error {
	app := licenceDocApp(docType)
	if app == "" {
		return nil
	}
	if storeID == "" {
		if err := tx.QueryRow(ctx, `
			select id from directory.stores
			 where seller_id = $1 and app = $2
			 order by created_at limit 1`, sellerID, app).Scan(&storeID); err != nil {
			return err
		}
	}
	var tag pgconn.CommandTag
	var err error
	if docType == "DRUG_LICENSE" {
		tag, err = tx.Exec(ctx, `
			update directory.stores
			   set drug_license_cert_key = $2, drug_license_cert_asset_id = $3
			 where id = $1 and seller_id = $4`, storeID, fileKey, assetID, sellerID)
	} else {
		tag, err = tx.Exec(ctx, `
			update directory.stores
			   set fssai_cert_key = $2, fssai_cert_asset_id = $3
			 where id = $1 and seller_id = $4`, storeID, fileKey, assetID, sellerID)
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

// SellerActivity returns recent seller-onboarding events (new applications, uploaded KYC documents,
// fulfilled document requests), newest first, scoped to one district or (when districtCode is empty)
// one state. Pass both empty for the super admin's cross-platform view.
func (r *Repo) SellerActivity(ctx context.Context, districtCode, stateCode string, limit int) ([]SellerActivity, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	districtCode = strings.ToUpper(strings.TrimSpace(districtCode))
	stateCode = strings.ToUpper(strings.TrimSpace(stateCode))
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := r.pool.Query(ctx, `
		with events as (
		  select 'SELLER_REGISTERED' as kind, s.seller_id, s.seller_id as entity_id,
		         coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
		                    order by st.created_at limit 1), s.owner_name) as name,
		         coalesce(s.status::text,'') as detail, s.created_at as at,
		         coalesce(s.district_code,'') as district_code, coalesce(s.state_code,'') as state_code
		    from sellers.sellers s
		  union all
		  select 'SELLER_DOCUMENT_UPLOADED', s.seller_id, k.kyc_id,
		         coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
		                    order by st.created_at limit 1), s.owner_name), k.doc_type::text, k.uploaded_at,
		         coalesce(s.district_code,''), coalesce(s.state_code,'')
		    from sellers.kyc_documents k
		    join sellers.sellers s on s.seller_id = k.seller_id
		  union all
		  select 'SELLER_DOCUMENT_FULFILLED', s.seller_id, d.request_id,
		         coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
		                    order by st.created_at limit 1), s.owner_name), d.doc_type::text, d.fulfilled_at,
		         coalesce(s.district_code,''), coalesce(s.state_code,'')
		    from sellers.document_requests d
		    join sellers.sellers s on s.seller_id = d.seller_id
		   where d.fulfilled_at is not null
		)
		select kind, seller_id, entity_id, name, detail, at
		  from events
		 where ($1 = '' or district_code = $1)
		   and ($2 = '' or state_code = $2)
		 order by at desc
		 limit $3`, districtCode, stateCode, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SellerActivity{}
	for rows.Next() {
		var (
			kind, sellerID, entityID, name, detail string
			at                                     time.Time
		)
		if err := rows.Scan(&kind, &sellerID, &entityID, &name, &detail, &at); err != nil {
			return nil, err
		}
		a := SellerActivity{
			ID:        kind + ":" + entityID,
			Kind:      kind,
			SellerID:  sellerID,
			CreatedAt: at.UTC().Format(time.RFC3339),
		}
		switch kind {
		case "SELLER_REGISTERED":
			a.Title = "New seller registration"
			a.Body = name
			a.Status = detail
		case "SELLER_DOCUMENT_UPLOADED":
			a.Title = "Document uploaded"
			a.Body = name + " uploaded " + documentLabel(detail)
			a.Status = detail
		case "SELLER_DOCUMENT_FULFILLED":
			a.Title = "Requested document received"
			a.Body = name + " uploaded " + documentLabel(detail)
			a.Status = detail
		default:
			a.Title = kind
			a.Body = name
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// BankAccount returns the seller's current payout account.
func (r *Repo) BankAccount(ctx context.Context, sellerID string) (BankAccount, bool, error) {
	if r.pool == nil {
		return BankAccount{}, false, fmt.Errorf("sellers: database not configured")
	}
	var b BankAccount
	err := r.pool.QueryRow(ctx, `
		select `+bankColumns+` from sellers.bank_accounts where seller_id = $1`, sellerID).
		Scan(&b.BankAccountID, &b.SellerID, &b.BankName, &b.AccountNumberMasked, &b.IFSC, &b.BeneficiaryName, &b.UPIID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return BankAccount{}, false, nil
		}
		return BankAccount{}, false, err
	}
	return b, true, nil
}

// UpsertBankAccount inserts or replaces the seller's payout account (one per seller).
func (r *Repo) UpsertBankAccount(ctx context.Context, b BankAccount) (BankAccount, error) {
	if r.pool == nil {
		return BankAccount{}, fmt.Errorf("sellers: database not configured")
	}
	return upsertBank(ctx, r.pool, b)
}

func upsertBank(ctx context.Context, q execQuerier, b BankAccount) (BankAccount, error) {
	b.BankAccountID = "bank-" + shortID()
	err := q.QueryRow(ctx, `
		insert into sellers.bank_accounts
		  (bank_account_id, seller_id, bank_name, account_number_masked, ifsc, beneficiary_name, upi_id)
		values ($1,$2,$3,$4,$5,$6,$7)
		on conflict (seller_id) do update
		  set bank_name = excluded.bank_name,
		      account_number_masked = excluded.account_number_masked,
		      ifsc = excluded.ifsc,
		      beneficiary_name = excluded.beneficiary_name,
		      upi_id = excluded.upi_id
		returning `+bankColumns,
		b.BankAccountID, b.SellerID, b.BankName, b.AccountNumberMasked, b.IFSC, b.BeneficiaryName, b.UPIID).
		Scan(&b.BankAccountID, &b.SellerID, &b.BankName, &b.AccountNumberMasked, &b.IFSC, &b.BeneficiaryName, &b.UPIID)
	if err != nil {
		return BankAccount{}, err
	}
	return b, nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

type sellerScan struct {
	s           Seller
	otp         *bool
	otpAt       *time.Time
	termsAt     *time.Time
	partnerAt   *time.Time
	ipAt        *time.Time
	validatedAt *time.Time
	history     []byte
	createdAt   time.Time
	lat, lng    *float64
	fee         *int
	photos      []byte
	assignedAt  *time.Time
	approvedAt  *time.Time
	deletionAt  *time.Time
	legalRaw    []byte
	setupAt     *time.Time
}

// dest returns the scan targets in sellerColumns order. Both seller readers share it so a new
// column only has to be added once.
func (sc *sellerScan) dest() []any {
	return []any{
		&sc.s.SellerID, &sc.s.OwnerName, &sc.s.GSTIN, &sc.s.PAN,
		&sc.s.BusinessAddress, &sc.s.ContactPhone, &sc.s.ContactEmail, &sc.s.StateCode, &sc.s.DistrictCode, &sc.s.Status, &sc.s.Rating,
		&sc.otp, &sc.otpAt, &sc.s.RejectionReason, &sc.history, &sc.createdAt,
		&sc.lat, &sc.lng,
		&sc.termsAt, &sc.s.TermsAcceptedIP, &sc.s.TermsAcceptedAccountID,
		&sc.partnerAt, &sc.s.PartnerAgreementAcceptedIP, &sc.s.PartnerAgreementAcceptedAcct,
		&sc.ipAt, &sc.s.IPLicenseGrantedIP, &sc.s.IPLicenseGrantedAccountID,
		&sc.s.ContractTier, &sc.s.RateCardVersion, &sc.s.CommissionPct, &sc.s.SettlementTerms,
		&sc.s.ComplianceStatus, &sc.s.ComplianceNote, &sc.validatedAt, &sc.s.ValidatedBy,
		&sc.s.Source, &sc.s.InquiryCategory, &sc.fee, &sc.s.InquiryNotes, &sc.photos,
		&sc.s.InquiryStage, &sc.s.InquiryAssignedTo, &sc.assignedAt,
		&sc.s.LoginState, &sc.s.LoginBlockReason,
		&sc.s.UserID, &sc.approvedAt, &sc.s.ApprovedBy,
		&sc.deletionAt, &sc.s.DeletionRequestedBy,
		&sc.legalRaw, &sc.setupAt,
	}
}

func (sc *sellerScan) seller() Seller {
	s := sc.s
	s.OTPVerified = sc.otp
	if sc.otpAt != nil {
		s.OTPVerifiedAt = sc.otpAt.UTC().Format(time.RFC3339)
	}
	if sc.termsAt != nil {
		s.TermsAcceptedAt = sc.termsAt.UTC().Format(time.RFC3339)
	}
	if sc.partnerAt != nil {
		s.PartnerAgreementAcceptedAt = sc.partnerAt.UTC().Format(time.RFC3339)
	}
	if sc.ipAt != nil {
		s.IPLicenseGrantedAt = sc.ipAt.UTC().Format(time.RFC3339)
	}
	if sc.validatedAt != nil {
		s.ValidatedAt = sc.validatedAt.UTC().Format(time.RFC3339)
	}
	if sc.assignedAt != nil {
		s.InquiryAssignedAt = sc.assignedAt.UTC().Format(time.RFC3339)
	}
	if sc.approvedAt != nil {
		s.ApprovedAt = sc.approvedAt.UTC().Format(time.RFC3339)
	}
	if sc.deletionAt != nil {
		s.DeletionRequestedAt = sc.deletionAt.UTC().Format(time.RFC3339)
	}
	if sc.setupAt != nil {
		s.SetupCompletedAt = sc.setupAt.UTC().Format(time.RFC3339)
	}
	if len(sc.legalRaw) > 0 {
		versions := map[string]int{}
		if json.Unmarshal(sc.legalRaw, &versions) == nil && len(versions) > 0 {
			s.LegalVersionsAccepted = versions
		}
	}
	if len(sc.history) > 0 {
		s.RejectionHistory = json.RawMessage(sc.history)
	} else {
		s.RejectionHistory = json.RawMessage("[]")
	}
	s.InquiryPlatformFee = sc.fee
	s.ShopPhotos = decodeShopPhotos(sc.photos)
	s.CreatedAt = sc.createdAt.UTC().Format(time.RFC3339)
	s.Latitude = sc.lat
	s.Longitude = sc.lng
	return s
}

func scanSeller(row rowScanner) (Seller, error) {
	sc := &sellerScan{}
	if err := row.Scan(sc.dest()...); err != nil {
		return Seller{}, err
	}
	return sc.seller(), nil
}

// scanSellerWithVendors decodes the base seller columns plus the aggregated vendor rollup
// (count, apps, store id, visibility flags, display name — the trailing vendorRollupColumns).
// Used by every rollup read via sellerSelectWithVendors.
func scanSellerWithVendors(row rowScanner) (Seller, error) {
	s, _, err := scanSellerWithVendorsAt(row)
	return s, err
}

// scanSellerWithVendorsAt is scanSellerWithVendors plus the row's raw created_at, which the keyset
// cursor of ListPage needs: Seller.CreatedAt is rounded to the second, so a cursor built from it
// could skip or repeat rows that share a second.
func scanSellerWithVendorsAt(row rowScanner) (Seller, time.Time, error) {
	sc := &sellerScan{}
	dest := append(sc.dest(), &sc.s.VendorCount)
	var apps []string
	dest = append(dest, &apps, &sc.s.StoreID, &sc.s.ShowSellerName, &sc.s.ShowAddress, &sc.s.ShopName,
		&sc.s.VendorCategoryName, &sc.s.VendorSubCategoryName,
		&sc.s.VendorSubCategoryIDs, &sc.s.VendorDietaryMode,
		&sc.s.VendorCategoryIDs, &sc.s.VendorCategoryNames,
		&sc.s.StoreApprovalStatus, &sc.s.StoreIsLive, &sc.s.ShopPhone)
	if err := row.Scan(dest...); err != nil {
		return Seller{}, time.Time{}, err
	}
	s := sc.seller()
	s.VendorApps = apps
	return s, sc.createdAt, nil
}

// FeeChangeRequest is one sellers.seller_fee_change_requests row (joined with the seller's name).
type FeeChangeRequest struct {
	RequestID       string `json:"requestId"`
	SellerID        string `json:"sellerId"`
	StoreID         string `json:"storeId,omitempty"`
	ShopName        string `json:"shopName,omitempty"`
	DistrictCode    string `json:"districtCode,omitempty"`
	CurrentFeePct   int    `json:"currentFeePct"`
	RequestedFeePct int    `json:"requestedFeePct"`
	Status          string `json:"status"`
	AdminNote       string `json:"adminNote,omitempty"`
	SellerNote      string `json:"sellerNote,omitempty"`
	RequestedAt     string `json:"requestedAt"`
	ReviewedBy      string `json:"reviewedBy,omitempty"`
	ReviewedAt      string `json:"reviewedAt,omitempty"`
	ReviewReason    string `json:"reviewReason,omitempty"`
}

const feeRequestColumns = `r.request_id, r.seller_id, coalesce(r.store_id,''),
	coalesce((select st.name from directory.stores st where st.seller_id = s.seller_id
	           order by st.created_at limit 1), s.owner_name, ''),
	coalesce(r.district_code, coalesce(s.district_code,'')), r.current_fee_pct, r.requested_fee_pct,
	r.status, r.admin_note, coalesce(r.seller_note,''), r.requested_at, coalesce(r.reviewed_by,''),
	r.reviewed_at, r.review_reason`

func scanFeeRequest(row rowScanner) (FeeChangeRequest, error) {
	var (
		f          FeeChangeRequest
		requested  time.Time
		reviewedAt *time.Time
	)
	if err := row.Scan(&f.RequestID, &f.SellerID, &f.StoreID, &f.ShopName, &f.DistrictCode,
		&f.CurrentFeePct, &f.RequestedFeePct, &f.Status, &f.AdminNote, &f.SellerNote, &requested,
		&f.ReviewedBy, &reviewedAt, &f.ReviewReason); err != nil {
		return FeeChangeRequest{}, err
	}
	f.RequestedAt = requested.UTC().Format(time.RFC3339)
	if reviewedAt != nil {
		f.ReviewedAt = reviewedAt.UTC().Format(time.RFC3339)
	}
	return f, nil
}

// StoreFeeForSeller returns a vendor store's current platform fee and app brand, only when the store
// is owned by sellerID. ok=false means the store does not exist or is not owned by the caller.
func (r *Repo) StoreFeeForSeller(ctx context.Context, storeID, sellerID string) (feePct int, app string, ok bool, err error) {
	if r.pool == nil {
		return 0, "", false, fmt.Errorf("sellers: database not configured")
	}
	err = r.pool.QueryRow(ctx, `
		select platform_fee_pct, app::text from directory.stores
		 where id = $1 and seller_id = $2`, storeID, sellerID).Scan(&feePct, &app)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, "", false, nil
		}
		return 0, "", false, err
	}
	return feePct, app, true, nil
}

// ListFeeChangeRequests returns requests newest first, optionally scoped to a district/state and
// status. The state filter exists for legacy state-scoped admins without a district claim.
func (r *Repo) ListFeeChangeRequests(ctx context.Context, districtCode, stateCode, status string) ([]FeeChangeRequest, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+feeRequestColumns+`
		  from sellers.seller_fee_change_requests r
		  join sellers.sellers s on s.seller_id = r.seller_id
		 where ($1 = '' or coalesce(r.district_code, s.district_code) = $1)
		   and ($2 = '' or coalesce(s.state_code,'') = $2)
		   and ($3 = '' or r.status = $3)
		 order by r.requested_at desc
		 limit 200`, districtCode, stateCode, status)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []FeeChangeRequest{}
	for rows.Next() {
		f, err := scanFeeRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// ListSellerFeeChangeRequests returns one seller's own request history, newest first.
func (r *Repo) ListSellerFeeChangeRequests(ctx context.Context, sellerID string) ([]FeeChangeRequest, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+feeRequestColumns+`
		  from sellers.seller_fee_change_requests r
		  join sellers.sellers s on s.seller_id = r.seller_id
		 where r.seller_id = $1
		 order by r.requested_at desc
		 limit 50`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []FeeChangeRequest{}
	for rows.Next() {
		f, err := scanFeeRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// FeeChangeRequestByID returns one request (used to enforce the admin's district scope).
func (r *Repo) FeeChangeRequestByID(ctx context.Context, requestID string) (FeeChangeRequest, bool, error) {
	if r.pool == nil {
		return FeeChangeRequest{}, false, fmt.Errorf("sellers: database not configured")
	}
	f, err := scanFeeRequest(r.pool.QueryRow(ctx, `
		select `+feeRequestColumns+`
		  from sellers.seller_fee_change_requests r
		  join sellers.sellers s on s.seller_id = r.seller_id
		 where r.request_id = $1`, requestID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return FeeChangeRequest{}, false, nil
		}
		return FeeChangeRequest{}, false, err
	}
	return f, true, nil
}

// ApproveFeeChangeRequest applies the requested fee and marks the request APPROVED in one tx.
func (r *Repo) ApproveFeeChangeRequest(ctx context.Context, requestID, reviewer, note string) (Seller, FeeChangeRequest, bool, error) {
	if r.pool == nil {
		return Seller{}, FeeChangeRequest{}, false, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var sellerID string
	var storeID *string
	var requested int
	err = tx.QueryRow(ctx, `
		select seller_id, store_id, requested_fee_pct
		  from sellers.seller_fee_change_requests
		 where request_id = $1 and status = 'PENDING'
		 for update`, requestID).Scan(&sellerID, &storeID, &requested)
	if errors.Is(err, pgx.ErrNoRows) {
		return Seller{}, FeeChangeRequest{}, false, nil
	}
	if err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	// The fee lives on the VENDOR (directory.stores, 0069/0072). Legacy account-level rows carry no
	// store and cannot be applied to a single shop; they are left PENDING for an explicit review.
	if storeID == nil || *storeID == "" {
		return Seller{}, FeeChangeRequest{}, false, nil
	}
	if _, err := tx.Exec(ctx, `update directory.stores set platform_fee_pct = $2, updated_at = now() where id = $1`, *storeID, requested); err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	seller, err := scanSeller(tx.QueryRow(ctx, `
		select `+sellerColumns+` from sellers.sellers where seller_id=$1`, sellerID))
	if err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	req, err := scanFeeRequest(tx.QueryRow(ctx, `
		update sellers.seller_fee_change_requests
		   set status = 'APPROVED', reviewed_by = $2, reviewed_at = now(), review_reason = $3,
		       admin_note = case when $3 = '' then admin_note else $3 end
		 where request_id = $1
		 returning request_id, seller_id, coalesce(store_id,''), '', coalesce(district_code,''), current_fee_pct,
		           requested_fee_pct, status, admin_note, coalesce(seller_note,''), requested_at,
		           coalesce(reviewed_by,''), reviewed_at, review_reason`, requestID, reviewer, note))
	if err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, FeeChangeRequest{}, false, err
	}
	return seller, req, true, nil
}

// RejectFeeChangeRequest marks a pending request REJECTED with a reason.
func (r *Repo) RejectFeeChangeRequest(ctx context.Context, requestID, reviewer, reason string) (FeeChangeRequest, bool, error) {
	if r.pool == nil {
		return FeeChangeRequest{}, false, fmt.Errorf("sellers: database not configured")
	}
	req, err := scanFeeRequest(r.pool.QueryRow(ctx, `
		update sellers.seller_fee_change_requests
		   set status = 'REJECTED', reviewed_by = $2, reviewed_at = now(), review_reason = $3
		 where request_id = $1 and status = 'PENDING'
		 returning request_id, seller_id, coalesce(store_id,''), '', coalesce(district_code,''), current_fee_pct,
		           requested_fee_pct, status, admin_note, coalesce(seller_note,''), requested_at,
		           coalesce(reviewed_by,''), reviewed_at, review_reason`, requestID, reviewer, reason))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return FeeChangeRequest{}, false, nil
		}
		return FeeChangeRequest{}, false, err
	}
	return req, true, nil
}

/* ------------------- detail change requests (0212) ------------------------ */

// ErrDetailRequestPending reports a second PENDING request for the same field group. The database's
// partial unique index (0212) is the authority; this is what the handler turns into a 409.
var ErrDetailRequestPending = errors.New("sellers: a change request for this field is already pending")

// ErrStoreNotOwned reports a request naming a shop this seller does not own.
var ErrStoreNotOwned = errors.New("sellers: store is not owned by this seller")

// SellerDetailChangeRequest is one sellers.seller_detail_change_requests row, joined with the
// account and the shop so the review console renders a decision without a second read.
type SellerDetailChangeRequest struct {
	RequestID   string `json:"requestId"`
	SellerID    string `json:"sellerId"`
	StoreID     string `json:"storeId,omitempty"`
	RequestType string `json:"requestType"`
	// CurrentSnapshot is the value in force when the request was filed, captured server-side.
	CurrentSnapshot json.RawMessage `json:"currentSnapshot,omitempty"`
	// RequestedPayload carries only the fields the seller asked to change.
	RequestedPayload json.RawMessage `json:"requestedPayload,omitempty"`
	SellerNote       string          `json:"sellerNote,omitempty"`
	Status           string          `json:"status"`
	OwnerName        string          `json:"ownerName,omitempty"`
	SellerPhone      string          `json:"sellerPhone,omitempty"`
	ShopName         string          `json:"shopName,omitempty"`
	ReviewedBy       string          `json:"reviewedBy,omitempty"`
	ReviewedAt       string          `json:"reviewedAt,omitempty"`
	ReviewReason     string          `json:"reviewReason,omitempty"`
	CreatedAt        string          `json:"createdAt"`
	UpdatedAt        string          `json:"updatedAt"`
}

// detailRequestColumns + detailRequestJoin are one definition of the review projection: every read,
// insert-then-read and approve/reject answer goes through `scanDetailRequest`, so a request can never
// be shaped one way on the seller's screen and another on the admin's.
const detailRequestColumns = `r.request_id, r.seller_id, coalesce(r.store_id,''), r.request_type,
	coalesce(r.current_snapshot,'{}'::jsonb)::text, coalesce(r.requested_payload,'{}'::jsonb)::text,
	coalesce(r.seller_note,''), r.status, coalesce(s.owner_name,''), coalesce(s.phone,''),
	coalesce(st.name,''), coalesce(r.reviewed_by,''), r.reviewed_at, coalesce(r.review_reason,''),
	r.created_at, r.updated_at`

const detailRequestJoin = ` from sellers.seller_detail_change_requests r
	 join sellers.sellers s on s.seller_id = r.seller_id
	 left join directory.stores st on st.id = r.store_id`

// rawJSON keeps a stored jsonb snapshot as the object the console diffs; "{}" is no snapshot.
func rawJSON(value string) json.RawMessage {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" || trimmed == "{}" {
		return nil
	}
	return json.RawMessage(trimmed)
}

func scanDetailRequest(row rowScanner) (SellerDetailChangeRequest, error) {
	var (
		d                    SellerDetailChangeRequest
		current, requested   string
		reviewedAt           *time.Time
		createdAt, updatedAt time.Time
	)
	if err := row.Scan(&d.RequestID, &d.SellerID, &d.StoreID, &d.RequestType, &current, &requested,
		&d.SellerNote, &d.Status, &d.OwnerName, &d.SellerPhone, &d.ShopName, &d.ReviewedBy,
		&reviewedAt, &d.ReviewReason, &createdAt, &updatedAt); err != nil {
		return SellerDetailChangeRequest{}, err
	}
	d.CurrentSnapshot = rawJSON(current)
	d.RequestedPayload = rawJSON(requested)
	d.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	d.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	if reviewedAt != nil {
		d.ReviewedAt = reviewedAt.UTC().Format(time.RFC3339)
	}
	return d, nil
}

// DetailChangeRequestInput is one seller-filed change: the type, the shop it targets (COD/SHOP) and
// the payload the reviewer applies. The current value is read from the database, never supplied.
type DetailChangeRequestInput struct {
	SellerID         string
	StoreID          string
	RequestType      string
	CurrentSnapshot  map[string]any
	RequestedPayload map[string]any
	SellerNote       string
}

// CreateDetailChangeRequest records one PENDING request and returns it as the queue will read it.
func (r *Repo) CreateDetailChangeRequest(ctx context.Context, in DetailChangeRequestInput) (SellerDetailChangeRequest, error) {
	if r.pool == nil {
		return SellerDetailChangeRequest{}, fmt.Errorf("sellers: database not configured")
	}
	note := in.SellerNote
	if len(note) > 500 {
		note = note[:500]
	}
	current, err := json.Marshal(in.CurrentSnapshot)
	if err != nil {
		return SellerDetailChangeRequest{}, err
	}
	requested, err := json.Marshal(in.RequestedPayload)
	if err != nil {
		return SellerDetailChangeRequest{}, err
	}
	var requestID string
	err = r.pool.QueryRow(ctx, `
		insert into sellers.seller_detail_change_requests
		  (request_id, seller_id, store_id, request_type, current_snapshot, requested_payload, seller_note)
		values ($1, $2, nullif($3,''), $4, $5::jsonb, $6::jsonb, $7)
		returning request_id`,
		"dreq-"+shortID(), in.SellerID, in.StoreID, in.RequestType, string(current), string(requested), note).
		Scan(&requestID)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return SellerDetailChangeRequest{}, ErrDetailRequestPending
		}
		return SellerDetailChangeRequest{}, err
	}
	return r.DetailChangeRequestByID(ctx, requestID)
}

// DetailChangeRequestByID returns one request with the seller/store names the queue shows.
func (r *Repo) DetailChangeRequestByID(ctx context.Context, requestID string) (SellerDetailChangeRequest, error) {
	if r.pool == nil {
		return SellerDetailChangeRequest{}, fmt.Errorf("sellers: database not configured")
	}
	return scanDetailRequest(r.pool.QueryRow(ctx, `
		select `+detailRequestColumns+detailRequestJoin+`
		 where r.request_id = $1`, requestID))
}

// ListSellerDetailChangeRequests returns one seller's own change requests, newest first.
func (r *Repo) ListSellerDetailChangeRequests(ctx context.Context, sellerID string) ([]SellerDetailChangeRequest, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+detailRequestColumns+detailRequestJoin+`
		 where r.seller_id = $1
		 order by r.created_at desc
		 limit 50`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SellerDetailChangeRequest{}
	for rows.Next() {
		d, err := scanDetailRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// ListDetailChangeRequests returns the Super Admin review queue newest first, optionally by status.
func (r *Repo) ListDetailChangeRequests(ctx context.Context, status string) ([]SellerDetailChangeRequest, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+detailRequestColumns+detailRequestJoin+`
		 where ($1 = '' or r.status = $1)
		 order by r.created_at desc
		 limit 200`, strings.ToUpper(strings.TrimSpace(status)))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SellerDetailChangeRequest{}
	for rows.Next() {
		d, err := scanDetailRequest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// StoreOwnedBy reports whether the shop exists and belongs to the seller (an owner may only ask to
// change their own shop, and a SUPER_ADMIN-scoped request never names another account's shop).
func (r *Repo) StoreOwnedBy(ctx context.Context, storeID, sellerID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `
		select exists(select 1 from directory.stores where id = $1 and seller_id = $2)`,
		storeID, sellerID).Scan(&ok)
	return ok, err
}

// CurrentDetailSnapshot reads the value in force for one change type. It is captured when the
// request is filed so the reviewer sees a real before/after and the seller cannot type the "before".
func (r *Repo) CurrentDetailSnapshot(ctx context.Context, sellerID, storeID, requestType string) (map[string]any, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	switch requestType {
	case "BANK_ACCOUNT":
		b, found, err := r.BankAccount(ctx, sellerID)
		if err != nil {
			return nil, err
		}
		if !found {
			return map[string]any{}, nil
		}
		return map[string]any{
			"bankName": b.BankName, "accountNumberMasked": b.AccountNumberMasked,
			"ifsc": b.IFSC, "beneficiaryName": b.BeneficiaryName, "upiId": b.UPIID,
		}, nil
	case "COD_SETTINGS":
		var accepts bool
		err := r.pool.QueryRow(ctx, `
			select coalesce(accepts_cod, true) from directory.stores where id = $1 and seller_id = $2`,
			storeID, sellerID).Scan(&accepts)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, ErrStoreNotOwned
			}
			return nil, err
		}
		return map[string]any{"acceptsCod": accepts, "storeId": storeID}, nil
	case "SHOP_DETAILS":
		var (
			shopName, address, phone, openTime, closeTime, ownerName, contactEmail string
		)
		err := r.pool.QueryRow(ctx, `
			select coalesce(st.name,''), coalesce(st.address,''), coalesce(st.phone,''),
			       coalesce(st.open_time,''), coalesce(st.close_time,''),
			       coalesce(s.owner_name,''), coalesce(s.contact_email,'')
			  from directory.stores st
			  join sellers.sellers s on s.seller_id = st.seller_id
			 where st.id = $1 and st.seller_id = $2`, storeID, sellerID).
			Scan(&shopName, &address, &phone, &openTime, &closeTime, &ownerName, &contactEmail)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, ErrStoreNotOwned
			}
			return nil, err
		}
		return map[string]any{
			"storeId": storeID, "shopName": shopName, "shopAddress": address, "shopPhone": phone,
			"openTime": openTime, "closeTime": closeTime, "ownerName": ownerName,
			"contactEmail": contactEmail,
		}, nil
	default:
		return nil, fmt.Errorf("sellers: unknown change request type %q", requestType)
	}
}

// detailBankPayload / detailCODPayload / detailShopPayload are the stored requested_payload shapes.
type detailBankPayload struct {
	BankName            string `json:"bankName"`
	AccountNumberMasked string `json:"accountNumberMasked"`
	IFSC                string `json:"ifsc"`
	BeneficiaryName     string `json:"beneficiaryName"`
	UPIID               string `json:"upiId"`
}

type detailCODPayload struct {
	AcceptsCOD bool `json:"acceptsCod"`
}

type detailShopPayload struct {
	ShopName     string `json:"shopName"`
	ShopAddress  string `json:"shopAddress"`
	ShopPhone    string `json:"shopPhone"`
	OpenTime     string `json:"openTime"`
	CloseTime    string `json:"closeTime"`
	OwnerName    string `json:"ownerName"`
	ContactEmail string `json:"contactEmail"`
}

// ApproveDetailChangeRequest applies the requested value and marks the row APPROVED in one
// transaction: a half-applied change (a bank written, the request still PENDING) is impossible.
func (r *Repo) ApproveDetailChangeRequest(ctx context.Context, requestID, reviewer, note string) (SellerDetailChangeRequest, bool, error) {
	if r.pool == nil {
		return SellerDetailChangeRequest{}, false, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return SellerDetailChangeRequest{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var (
		sellerID    string
		storeID     *string
		requestType string
		payload     []byte
	)
	err = tx.QueryRow(ctx, `
		select seller_id, store_id, request_type, requested_payload
		  from sellers.seller_detail_change_requests
		 where request_id = $1 and status = 'PENDING'
		 for update`, requestID).Scan(&sellerID, &storeID, &requestType, &payload)
	if errors.Is(err, pgx.ErrNoRows) {
		return SellerDetailChangeRequest{}, false, nil
	}
	if err != nil {
		return SellerDetailChangeRequest{}, false, err
	}
	store := ""
	if storeID != nil {
		store = *storeID
	}
	switch requestType {
	case "BANK_ACCOUNT":
		var p detailBankPayload
		if err := json.Unmarshal(payload, &p); err != nil {
			return SellerDetailChangeRequest{}, false, err
		}
		if _, err := upsertBank(ctx, tx, BankAccount{
			SellerID: sellerID, BankName: p.BankName, AccountNumberMasked: p.AccountNumberMasked,
			IFSC: p.IFSC, BeneficiaryName: p.BeneficiaryName, UPIID: p.UPIID,
		}); err != nil {
			return SellerDetailChangeRequest{}, false, err
		}
	case "COD_SETTINGS":
		var p detailCODPayload
		if err := json.Unmarshal(payload, &p); err != nil {
			return SellerDetailChangeRequest{}, false, err
		}
		if store == "" {
			return SellerDetailChangeRequest{}, false, ErrStoreNotOwned
		}
		tag, err := tx.Exec(ctx, `
			update directory.stores set accepts_cod = $2, updated_at = now()
			 where id = $1 and seller_id = $3`, store, p.AcceptsCOD, sellerID)
		if err != nil {
			return SellerDetailChangeRequest{}, false, err
		}
		if tag.RowsAffected() == 0 {
			return SellerDetailChangeRequest{}, false, ErrStoreNotOwned
		}
	case "SHOP_DETAILS":
		var p detailShopPayload
		if err := json.Unmarshal(payload, &p); err != nil {
			return SellerDetailChangeRequest{}, false, err
		}
		if store == "" {
			return SellerDetailChangeRequest{}, false, ErrStoreNotOwned
		}
		tag, err := tx.Exec(ctx, `
			update directory.stores set
			  name = coalesce(nullif($2,''), name),
			  address = coalesce(nullif($3,''), address),
			  phone = coalesce(nullif($4,''), phone),
			  open_time = coalesce(nullif($5,''), open_time),
			  close_time = coalesce(nullif($6,''), close_time),
			  hours = coalesce(nullif($5,''), open_time) || ' – ' || coalesce(nullif($6,''), close_time),
			  updated_at = now()
			 where id = $1 and seller_id = $7`,
			store, p.ShopName, p.ShopAddress, p.ShopPhone, p.OpenTime, p.CloseTime, sellerID)
		if err != nil {
			return SellerDetailChangeRequest{}, false, err
		}
		if tag.RowsAffected() == 0 {
			return SellerDetailChangeRequest{}, false, ErrStoreNotOwned
		}
		if _, err := tx.Exec(ctx, `
			update sellers.sellers set
			  owner_name = coalesce(nullif($2,''), owner_name),
			  contact_email = coalesce(nullif($3,''), contact_email),
			  updated_at = now()
			 where seller_id = $1`, sellerID, p.OwnerName, p.ContactEmail); err != nil {
			return SellerDetailChangeRequest{}, false, err
		}
	default:
		return SellerDetailChangeRequest{}, false, fmt.Errorf("sellers: unknown change request type %q", requestType)
	}

	// A KYC-bearing account edit re-enters review, exactly like PATCH /sellers/{id} (the admin is the
	// reviewer here, so the account itself is not re-queued) — the shop profile edit only moves the
	// columns the seller asked for.
	if _, err := tx.Exec(ctx, `
		update sellers.seller_detail_change_requests
		   set status = 'APPROVED', reviewed_by = $2, reviewed_at = now(), review_reason = $3,
		       updated_at = now()
		 where request_id = $1`, requestID, reviewer, note); err != nil {
		return SellerDetailChangeRequest{}, false, err
	}
	approved, err := scanDetailRequest(tx.QueryRow(ctx, `
		select `+detailRequestColumns+detailRequestJoin+`
		 where r.request_id = $1`, requestID))
	if err != nil {
		return SellerDetailChangeRequest{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return SellerDetailChangeRequest{}, false, err
	}
	return approved, true, nil
}

// RejectDetailChangeRequest marks a pending request REJECTED, leaving the live value untouched.
func (r *Repo) RejectDetailChangeRequest(ctx context.Context, requestID, reviewer, reason string) (SellerDetailChangeRequest, bool, error) {
	if r.pool == nil {
		return SellerDetailChangeRequest{}, false, fmt.Errorf("sellers: database not configured")
	}
	if _, err := r.pool.Exec(ctx, `
		update sellers.seller_detail_change_requests
		   set status = 'REJECTED', reviewed_by = $2, reviewed_at = now(), review_reason = $3,
		       updated_at = now()
		 where request_id = $1 and status = 'PENDING'`, requestID, reviewer, reason); err != nil {
		return SellerDetailChangeRequest{}, false, err
	}
	req, err := r.DetailChangeRequestByID(ctx, requestID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SellerDetailChangeRequest{}, false, nil
		}
		return SellerDetailChangeRequest{}, false, err
	}
	if req.Status != "REJECTED" {
		// The row was not PENDING (already decided or gone): report "not pending" without mutating.
		return SellerDetailChangeRequest{}, false, nil
	}
	return req, true, nil
}

// ErrSubUserExists is returned when a live (non-revoked) invite already exists for the email.
var ErrSubUserExists = errors.New("sellers: sub-user already invited")

// ProfilePatch is the set of seller-editable business-profile fields (PATCH /sellers/{id}). A nil
// field is left unchanged (true PATCH semantics); a pointer to "" clears an optional KYC field.
// ContactEmail is admin-only and must be a free address across every role (see UpdateProfile).
type ProfilePatch struct {
	OwnerName       *string
	GSTIN           *string
	PAN             *string
	BusinessAddress *string
	ContactPhone    *string
	ContactEmail    *string
}

// apply merges the provided fields onto a seller row (nil = unchanged).
func (p ProfilePatch) apply(s Seller) Seller {
	if p.OwnerName != nil {
		s.OwnerName = *p.OwnerName
	}
	if p.GSTIN != nil {
		s.GSTIN = *p.GSTIN
	}
	if p.PAN != nil {
		s.PAN = *p.PAN
	}
	if p.BusinessAddress != nil {
		s.BusinessAddress = *p.BusinessAddress
	}
	if p.ContactPhone != nil {
		// A profile edit is another write of the merchant identity, so it is canonicalised the same way
		// the registration path does (0197). An unparseable value leaves the stored number untouched.
		if next := normalizeIndianPhone(*p.ContactPhone); next != "" {
			s.ContactPhone = next
		}
	}
	if p.ContactEmail != nil {
		s.ContactEmail = strings.ToLower(strings.TrimSpace(*p.ContactEmail))
	}
	return s
}

// kycChanged reports whether a KYC-bearing field (GSTIN/PAN/address) actually changed. Presence alone
// is not enough: a seller saving an unchanged prefilled form must not be re-queued for review.
func kycChanged(before, after Seller) bool {
	return before.GSTIN != after.GSTIN ||
		before.PAN != after.PAN ||
		before.BusinessAddress != after.BusinessAddress
}

// UpdateProfile writes editable business fields for a seller and records the diff. When requeue is
// true (a seller editing their own profile) an actual KYC-bearing change resets an ACTIVE account to
// PENDING_REVIEW so a self-declared GSTIN/PAN/address is never trusted silently. A non-KYC edit, or
// an account that is already pending/suspended/rejected, keeps its current status. An admin edit
// (requeue=false) is trusted as-is because the admin is the reviewer. ok=false when the row is gone.
func (r *Repo) UpdateProfile(ctx context.Context, id string, patch ProfilePatch, actorID string, requeue bool) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return Seller{}, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	before, err := scanSeller(tx.QueryRow(ctx, sellerSelect+` where seller_id=$1 for update`, id))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Seller{}, false, nil
		}
		return Seller{}, false, err
	}
	merged := patch.apply(before)
	merged.Status = before.Status
	// The contact email is the account's sign-in identity: a new address must belong to no other
	// account at all (any admin tier, a pending district-admin invite, or another seller), checked
	// in the same transaction so a concurrent signup cannot race the write.
	emailChanged := strings.ToLower(strings.TrimSpace(merged.ContactEmail)) !=
		strings.ToLower(strings.TrimSpace(before.ContactEmail))
	if emailChanged {
		if conflict, found, cerr := r.findEmailConflict(ctx, tx, merged.ContactEmail, id); cerr != nil {
			return Seller{}, false, cerr
		} else if found {
			return Seller{}, false, &EmailTakenByRoleError{Conflict: conflict}
		}
	}
	// Re-queue from ACTIVE only: a moderator's SUSPENDED/REJECTED decision must not be lifted by a
	// self-service profile edit, and an already-pending review stays pending.
	if requeue && kycChanged(before, merged) && before.Status == "ACTIVE" {
		merged.Status = "PENDING_REVIEW"
	}
	after, err := scanSeller(tx.QueryRow(ctx, `
		update sellers.sellers set
		  owner_name=$2, gstin=$3, pan=$4, address=$5,
		  phone=nullif($6,''), contact_email=$7, status=$8,
		  login_state = case when $9 and login_state = 'SKIPPED' then 'PENDING_APPROVAL' else login_state end,
		  login_block_reason = case when $9 and login_state = 'SKIPPED' then '' else login_block_reason end,
		  updated_at=now()
		 where seller_id=$1
		 returning `+sellerColumns,
		id, merged.OwnerName, merged.GSTIN, merged.PAN,
		merged.BusinessAddress, merged.ContactPhone, merged.ContactEmail, merged.Status, emailChanged))
	if err != nil {
		// A concurrent signup or admin login may have claimed the address after the guard read it:
		// the unique index is the backstop, and the same structured conflict is derived from it.
		if emailChanged && isUniqueViolation(err) {
			if conflict, found, cerr := r.findEmailConflict(ctx, tx, merged.ContactEmail, id); cerr == nil && found {
				return Seller{}, false, &EmailTakenByRoleError{Conflict: conflict}
			}
			return Seller{}, false, ErrEmailTaken
		}
		return Seller{}, false, err
	}
	if emailChanged {
		// Keep the seller's provisioned owner login on the new address when it still signs in with
		// the old contact email; a login rotated elsewhere keeps its own address. A login left
		// SKIPPED by an older email collision is retried by the next provisioning pass.
		if _, err := tx.Exec(ctx, `
			update admins.portal_users
			   set email = $3, updated_at = now()
			 where seller_id = $1
			   and role = 'SELLER'
			   and coalesce(sub_role,'') = ''
			   and deleted_at is null
			   and lower(email) = lower($2)`, id, before.ContactEmail, merged.ContactEmail); err != nil {
			if isUniqueViolation(err) {
				return Seller{}, false, ErrEmailTaken
			}
			return Seller{}, false, err
		}
	}
	for _, c := range diffFields(before, after) {
		oldValue, newValue := c.oldValue, c.newValue
		if auditPIIFields[c.field] {
			oldValue, newValue = "", ""
		}
		if _, err := tx.Exec(ctx, `
			insert into sellers.seller_request_history
			  (history_id, seller_id, field_name, old_value, new_value, changed_by)
			values ($1,$2,$3,$4,$5,$6)`,
			"reqhist-"+shortID(), id, c.field, oldValue, newValue, actorID); err != nil {
			return Seller{}, false, err
		}
	}
	// Re-read through the shared rollup projection so the response carries vendorCount/vendorApps
	// like every other seller read (the write path's RETURNING cannot join).
	if enriched, rerr := scanSellerWithVendors(tx.QueryRow(ctx, sellerSelectWithVendors+` where s.seller_id = $1`, id)); rerr == nil {
		after = enriched
	}
	if err := tx.Commit(ctx); err != nil {
		return Seller{}, false, err
	}
	return after, true, nil
}

// NotificationPreferences is one sellers.notification_preferences row. Absent row == all alerts on.
type NotificationPreferences struct {
	NewOrder  bool `json:"newOrder"`
	LowStock  bool `json:"lowStock"`
	SLABreach bool `json:"slaBreach"`
	Campaigns bool `json:"campaigns"`
}

// GetNotificationPreferences returns the seller's alert preferences, defaulting to all-on when the
// seller has never toggled one (no row).
func (r *Repo) GetNotificationPreferences(ctx context.Context, sellerID string) (NotificationPreferences, error) {
	prefs := NotificationPreferences{NewOrder: true, LowStock: true, SLABreach: true, Campaigns: true}
	if r.pool == nil {
		return prefs, fmt.Errorf("sellers: database not configured")
	}
	err := r.pool.QueryRow(ctx, `
		select new_order, low_stock, sla_breach, campaigns
		  from sellers.notification_preferences where seller_id = $1`, sellerID).
		Scan(&prefs.NewOrder, &prefs.LowStock, &prefs.SLABreach, &prefs.Campaigns)
	if errors.Is(err, pgx.ErrNoRows) {
		return prefs, nil
	}
	return prefs, err
}

// UpsertNotificationPreferences stores the seller's alert preferences (one row per seller).
func (r *Repo) UpsertNotificationPreferences(ctx context.Context, sellerID string, p NotificationPreferences) (NotificationPreferences, error) {
	if r.pool == nil {
		return p, fmt.Errorf("sellers: database not configured")
	}
	if _, err := r.pool.Exec(ctx, `
		insert into sellers.notification_preferences (seller_id, new_order, low_stock, sla_breach, campaigns, updated_at)
		values ($1,$2,$3,$4,$5, now())
		on conflict (seller_id) do update set
		  new_order  = excluded.new_order,
		  low_stock  = excluded.low_stock,
		  sla_breach = excluded.sla_breach,
		  campaigns  = excluded.campaigns,
		  updated_at = now()`,
		sellerID, p.NewOrder, p.LowStock, p.SLABreach, p.Campaigns); err != nil {
		return p, err
	}
	return p, nil
}

// GetPayoutCycle returns the seller's chosen payout cadence (WEEKLY default, 0150).
func (r *Repo) GetPayoutCycle(ctx context.Context, sellerID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("sellers: database not configured")
	}
	var cycle string
	err := r.pool.QueryRow(ctx, `
		select coalesce(payout_cycle, 'WEEKLY') from sellers.sellers where seller_id = $1`, sellerID).Scan(&cycle)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", pgx.ErrNoRows
	}
	if err != nil {
		return "", err
	}
	return cycle, nil
}

// SetPayoutCycle stores the seller's payout cadence. The caller validates WEEKLY | MONTHLY; the
// check constraint on sellers.sellers is the last line of defence.
func (r *Repo) SetPayoutCycle(ctx context.Context, sellerID, cycle string) error {
	if r.pool == nil {
		return fmt.Errorf("sellers: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update sellers.sellers set payout_cycle = $2, updated_at = now() where seller_id = $1`, sellerID, cycle)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return nil
}

// SubUser is one sellers.sub_users roster row. The invite token hash and the linked portal user id
// are never projected; `InviteExpiresAt` lets the console show/re-send a live invite.
type SubUser struct {
	SubUserID       string `json:"subUserId"`
	SellerID        string `json:"sellerId"`
	Name            string `json:"name"`
	Email           string `json:"email"`
	Role            string `json:"role"`
	Status          string `json:"status"`
	CreatedAt       string `json:"createdAt"`
	LastLoginAt     string `json:"lastLoginAt,omitempty"`
	InviteExpiresAt string `json:"inviteExpiresAt,omitempty"`
	AcceptedAt      string `json:"acceptedAt,omitempty"`
}

const subUserColumns = `sub_user_id, seller_id, name, email, role, status, created_at, last_login_at,
	invite_expires_at, accepted_at`

func scanSubUser(row rowScanner) (SubUser, error) {
	var (
		u           SubUser
		createdAt   time.Time
		lastLoginAt *time.Time
		expiresAt   *time.Time
		acceptedAt  *time.Time
	)
	if err := row.Scan(&u.SubUserID, &u.SellerID, &u.Name, &u.Email, &u.Role, &u.Status, &createdAt,
		&lastLoginAt, &expiresAt, &acceptedAt); err != nil {
		return SubUser{}, err
	}
	u.CreatedAt = createdAt.UTC().Format(time.RFC3339)
	if lastLoginAt != nil {
		u.LastLoginAt = lastLoginAt.UTC().Format(time.RFC3339)
	}
	if expiresAt != nil {
		u.InviteExpiresAt = expiresAt.UTC().Format(time.RFC3339)
	}
	if acceptedAt != nil {
		u.AcceptedAt = acceptedAt.UTC().Format(time.RFC3339)
	}
	return u, nil
}

// ListSubUsers returns a seller's staff roster, newest first.
func (r *Repo) ListSubUsers(ctx context.Context, sellerID string) ([]SubUser, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `select `+subUserColumns+`
		  from sellers.sub_users where seller_id = $1 order by created_at desc`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SubUser{}
	for rows.Next() {
		u, err := scanSubUser(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// Sub-user invite lifecycle errors.
var (
	ErrSubUserNotFound      = errors.New("sellers: sub-user not found")
	ErrSubUserNotPending    = errors.New("sellers: sub-user invite is no longer pending")
	ErrSubUserInviteInvalid = errors.New("sellers: invite is invalid, expired or already used")
)

// InviteTTL is how long a one-time accept link stays valid. There is no scheduler: expiry is checked
// when the link is used (and re-sending rotates the token + window).
const InviteTTL = 7 * 24 * time.Hour

// newInviteToken returns the raw token (shareable link secret) and its SHA-256 hash (stored at rest).
func newInviteToken() (raw, hash string, err error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", "", err
	}
	raw = base64.RawURLEncoding.EncodeToString(b)
	sum := sha256.Sum256([]byte(raw))
	return raw, hex.EncodeToString(sum[:]), nil
}

// HashInviteToken is the at-rest representation of an accept token.
func HashInviteToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// InviteSubUser adds a PENDING_INVITE staff row and returns its one-time accept token. A live
// duplicate email returns ErrSubUserExists. The raw token is returned to the inviter once and is
// never persisted (only its hash is).
func (r *Repo) InviteSubUser(ctx context.Context, sellerID, name, email, role, invitedBy string) (SubUser, string, error) {
	if r.pool == nil {
		return SubUser{}, "", fmt.Errorf("sellers: database not configured")
	}
	raw, hash, err := newInviteToken()
	if err != nil {
		return SubUser{}, "", err
	}
	u, err := scanSubUser(r.pool.QueryRow(ctx, `
		insert into sellers.sub_users
		  (sub_user_id, seller_id, name, email, role, status, invite_token_hash, invite_expires_at, invited_by, last_sent_at)
		values ($1,$2,$3,$4,$5,'PENDING_INVITE',$6, now() + $7::interval, $8, now())
		returning `+subUserColumns,
		"sub-"+shortID(), sellerID, name, email, role, hash, InviteTTL.String(), invitedBy))
	if err != nil {
		if isUniqueViolation(err) {
			return SubUser{}, "", ErrSubUserExists
		}
		return SubUser{}, "", err
	}
	return u, raw, nil
}

// ResendSubUserInvite rotates the accept token + expiry for a still-pending invite. The previous
// link stops working immediately. Returns the new raw token.
func (r *Repo) ResendSubUserInvite(ctx context.Context, sellerID, subUserID string) (SubUser, string, error) {
	if r.pool == nil {
		return SubUser{}, "", fmt.Errorf("sellers: database not configured")
	}
	raw, hash, err := newInviteToken()
	if err != nil {
		return SubUser{}, "", err
	}
	u, err := scanSubUser(r.pool.QueryRow(ctx, `
		update sellers.sub_users
		   set invite_token_hash = $3, invite_expires_at = now() + $4::interval, last_sent_at = now()
		 where sub_user_id = $1 and seller_id = $2 and status = 'PENDING_INVITE'
		 returning `+subUserColumns,
		subUserID, sellerID, hash, InviteTTL.String()))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SubUser{}, "", ErrSubUserNotPending
		}
		return SubUser{}, "", err
	}
	return u, raw, nil
}

// SubUserByInviteToken resolves a live (pending, unexpired) invite by its raw token. It does not
// consume the token; AcceptSubUserInvite does that atomically after the credential is minted.
func (r *Repo) SubUserByInviteToken(ctx context.Context, rawToken string) (SubUser, bool, error) {
	if r.pool == nil {
		return SubUser{}, false, fmt.Errorf("sellers: database not configured")
	}
	u, err := scanSubUser(r.pool.QueryRow(ctx, `
		select `+subUserColumns+`
		  from sellers.sub_users
		 where invite_token_hash = $1 and status = 'PENDING_INVITE'
		   and invite_expires_at is not null and invite_expires_at > now()`, HashInviteToken(rawToken)))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SubUser{}, false, nil
		}
		return SubUser{}, false, err
	}
	return u, true, nil
}

// AcceptSubUserInvite marks a pending invite ACTIVE and links its credential. The token hash is
// cleared so the link is single-use. ok=false when the row is no longer a live pending invite.
func (r *Repo) AcceptSubUserInvite(ctx context.Context, rawToken, portalUserID string) (SubUser, bool, error) {
	if r.pool == nil {
		return SubUser{}, false, fmt.Errorf("sellers: database not configured")
	}
	u, err := scanSubUser(r.pool.QueryRow(ctx, `
		update sellers.sub_users
		   set status = 'ACTIVE', accepted_at = now(), portal_user_id = $2,
		       invite_token_hash = null, invite_expires_at = null
		 where invite_token_hash = $1 and status = 'PENDING_INVITE'
		   and invite_expires_at is not null and invite_expires_at > now()
		 returning `+subUserColumns,
		HashInviteToken(rawToken), portalUserID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SubUser{}, false, nil
		}
		return SubUser{}, false, err
	}
	return u, true, nil
}

// RevokeSubUser marks a seller's sub-user REVOKED and clears any live invite. ok=false only when the
// row does not exist for this seller; an already-revoked row is a successful no-op. The returned row
// carries the linked credential id so the handler can deactivate it.
func (r *Repo) RevokeSubUser(ctx context.Context, sellerID, subUserID string) (SubUser, bool, error) {
	if r.pool == nil {
		return SubUser{}, false, fmt.Errorf("sellers: database not configured")
	}
	u, err := scanSubUser(r.pool.QueryRow(ctx, `
		update sellers.sub_users
		   set status = 'REVOKED', invite_token_hash = null, invite_expires_at = null
		 where sub_user_id = $1 and seller_id = $2
		 returning `+subUserColumns, subUserID, sellerID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return SubUser{}, false, nil
		}
		return SubUser{}, false, err
	}
	return u, true, nil
}

func shortID() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func isUniqueViolation(err error) bool {
	var pgErr interface{ SQLState() string }
	return errors.As(err, &pgErr) && pgErr.SQLState() == "23505"
}

// uniqueViolationConstraint returns the index a 23505 collided on, or "" when err is not a unique
// violation (a bad connection, a check constraint, a deadline).
func uniqueViolationConstraint(err error) string {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return pgErr.ConstraintName
	}
	return ""
}

// conflictErr maps a unique violation on sellers.sellers or directory.stores to the identifier that
// actually collided: stores_phone_active_uniq (the shop phone index, 0232) is ErrShopPhoneTaken and
// sellers_contact_email_lower_uniq (0068) is ErrEmailTaken. 0233 dropped the one-active-application-
// per-owner-phone index — an owner phone may own many accounts — so no collision reaches here from
// sellers.sellers.phone any more. An unnamed 23505 stays ErrEmailTaken — the behaviour every caller
// had before the phone was classified — and a non-unique failure returns nil so the caller keeps its
// own error.
func conflictErr(err error) error {
	switch uniqueViolationConstraint(err) {
	case "":
		return nil
	case "stores_phone_active_uniq":
		return ErrShopPhoneTaken
	default:
		return ErrEmailTaken
	}
}

// conflictField names the field one of the conflict sentinels is about, so the handler can look that
// column up and answer with matchedField. ok is false for any other error.
func conflictField(err error) (field string, ok bool) {
	switch {
	case errors.Is(err, ErrShopPhoneTaken):
		return "shop_phone", true
	case errors.Is(err, ErrEmailTaken):
		return "email", true
	}
	return "", false
}

// isNoRows reports pgx.ErrNoRows (a RETURNING that matched nothing).
func isNoRows(err error) bool {
	return errors.Is(err, pgx.ErrNoRows)
}

func nullIfEmpty(v string) any {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	return v
}

// timeOrNil parses an RFC3339 timestamp for a nullable timestamptz column.
func timeOrNil(v string) any {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		return nil
	}
	return t
}

// nullIfZero keeps optional numeric columns NULL rather than storing a misleading 0.
func nullIfZero(v int) any {
	if v == 0 {
		return nil
	}
	return v
}

// SellerApps returns the verticals of every store the seller owns (an account can hold shops in
// several apps), for district-admin vertical-scope enforcement.
func (r *Repo) SellerApps(ctx context.Context, sellerID string) ([]string, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("sellers: database not configured")
	}
	rows, err := r.pool.Query(ctx, `select distinct app::text from directory.stores where seller_id = $1`, sellerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var app string
		if err := rows.Scan(&app); err != nil {
			return nil, err
		}
		out = append(out, app)
	}
	return out, rows.Err()
}

/* ------------------- seller truth: readiness, phone proof, agreements (0232) ------------------ */

// FindConflictByShopPhone returns the account that owns a normalised shop phone (directory.stores)
// in ANY status, for the 409 a stores_phone_active_uniq collision answers with after the duplicate
// guard found nothing. It answers the ExistingApplication shape so the merchant gets the same card.
func (r *Repo) FindConflictByShopPhone(ctx context.Context, phone string) (ExistingApplication, bool, error) {
	key := phoneMatchKey(phone)
	if key == "" {
		return ExistingApplication{}, false, nil
	}
	if r.pool == nil {
		return ExistingApplication{}, false, fmt.Errorf("sellers: database not configured")
	}
	var out ExistingApplication
	err := r.pool.QueryRow(ctx, `select `+conflictColumns+` from sellers.sellers s
		 where exists (select 1 from directory.stores st
		                where st.seller_id = s.seller_id
		                  and st.approval_status <> 'REJECTED'::seller_status
		                  and right(regexp_replace(coalesce(st.phone, ''), '\D', '', 'g'), 10) = $1)
		 order by s.updated_at desc nulls last limit 1`, key).
		Scan(&out.SellerID, &out.OwnerName, &out.Phone, &out.Status, &out.BusinessName)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ExistingApplication{}, false, nil
		}
		return ExistingApplication{}, false, err
	}
	out.MatchedField = "shop_phone"
	return out, true, nil
}

// ensureShopPhoneFree refuses a shop phone that already belongs to ANOTHER account's shop
// (stores_phone_active_uniq, 0232). One shop phone maps to one shop and to one account: a second
// shop — on this account or any other — cannot claim it, which is what keeps duplicate accounts for
// the same shop from being created. The owner phone (sellers.sellers.phone) is NOT checked: since
// 0233 one owner number may own many independent shops, each with its own shop phone and login
// email. The seller's own account is excluded so a resubmission keeps the number it already
// registered (a same-account duplicate still hits the index and answers 409 phone_taken). A blank or
// unparseable value is left to the nullable column.
func ensureShopPhoneFree(ctx context.Context, q execQuerier, sellerID, phone string) error {
	key := phoneMatchKey(phone)
	if key == "" {
		return nil
	}
	var taken bool
	if err := q.QueryRow(ctx, `
		select exists(select 1 from directory.stores
		               where seller_id <> $1
		                 and approval_status <> 'REJECTED'::seller_status
		                 and right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) = $2)`,
		sellerID, key).Scan(&taken); err != nil {
		return err
	}
	if taken {
		return ErrShopPhoneTaken
	}
	return nil
}

// readinessShop is one directory.stores row projected for the readiness calculation.
type readinessShop struct {
	app                string
	address            string
	phone              string
	latitude           *float64
	longitude          *float64
	fssaiNumber        string
	fssaiCertKey       string
	drugLicenseNumber  string
	drugLicenseCertKey string
	photoKeys          []string
}

// fssaiNumberPattern is the 14-digit FSSAI licence shape the FOOD shop constraint enforces (0207).
var fssaiNumberPattern = fssaiPattern

// Readiness computes the account's "Set up your shop" state from the rows that carry it: the seller
// row (fields, OTP verdict, accepted legal versions), the payout account, the KYC documents, the
// shops (address, pin, licences, photos) and the active legal document versions. It is never a
// stored flag — every read recomputes it, so a correction made a second ago is on the next read.
//
// SetupComplete holds if and only if no field or document is missing, the phone is verified and
// every active SELLER/ALL agreement is signed at its current version. CreationReady is the gate
// POST /seller/products and POST /seller/menus read: phone verified and agreements signed, even
// while a field or a document is still missing — the missing details are only a reminder on the
// seller's Notifications page.
func (r *Repo) Readiness(ctx context.Context, sellerID string) (contracts.SellerReadiness, error) {
	out := contracts.SellerReadiness{
		MissingFields:         []string{},
		MissingDocuments:      []string{},
		PendingAgreementSlugs: []string{},
	}
	if r.pool == nil {
		return out, fmt.Errorf("sellers: database not configured")
	}
	sellerID = strings.TrimSpace(sellerID)
	if sellerID == "" {
		return out, pgx.ErrNoRows
	}

	var (
		ownerName, gstin, pan, businessAddress, phone string
		otpVerified                                   *bool
		legalRaw                                      []byte
	)
	if err := r.pool.QueryRow(ctx, `
		select coalesce(owner_name,''), coalesce(gstin,''), coalesce(pan,''), coalesce(address,''),
		       coalesce(phone,''), otp_verified, coalesce(legal_versions_accepted,'{}'::jsonb)::text
		  from sellers.sellers where seller_id = $1`, sellerID).
		Scan(&ownerName, &gstin, &pan, &businessAddress, &phone, &otpVerified, &legalRaw); err != nil {
		return out, err
	}

	var bankName, bankAccount, bankIfsc, bankBeneficiary string
	if err := r.pool.QueryRow(ctx, `
		select coalesce(bank_name,''), coalesce(account_number_masked,''), coalesce(ifsc,''),
		       coalesce(beneficiary_name,'')
		  from sellers.bank_accounts where seller_id = $1`, sellerID).
		Scan(&bankName, &bankAccount, &bankIfsc, &bankBeneficiary); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return out, err
	}

	kycTypes := map[string]bool{}
	docRows, err := r.pool.Query(ctx,
		`select distinct doc_type::text from sellers.kyc_documents where seller_id = $1`, sellerID)
	if err != nil {
		return out, err
	}
	for docRows.Next() {
		var docType string
		if err := docRows.Scan(&docType); err != nil {
			docRows.Close()
			return out, err
		}
		kycTypes[docType] = true
	}
	docRows.Close()
	if err := docRows.Err(); err != nil {
		return out, err
	}

	shops := []readinessShop{}
	shopRows, err := r.pool.Query(ctx, `
		select app::text, coalesce(address,''), coalesce(phone,''), latitude, longitude,
		       coalesce(fssai_number,''), coalesce(fssai_cert_key,''),
		       coalesce(drug_license_number,''), coalesce(drug_license_cert_key,''),
		       coalesce(photo_keys,'{}')
		  from directory.stores where seller_id = $1 order by created_at`, sellerID)
	if err != nil {
		return out, err
	}
	for shopRows.Next() {
		var s readinessShop
		if err := shopRows.Scan(&s.app, &s.address, &s.phone, &s.latitude, &s.longitude,
			&s.fssaiNumber, &s.fssaiCertKey, &s.drugLicenseNumber, &s.drugLicenseCertKey,
			&s.photoKeys); err != nil {
			shopRows.Close()
			return out, err
		}
		shops = append(shops, s)
	}
	shopRows.Close()
	if err := shopRows.Err(); err != nil {
		return out, err
	}

	// ------------------------------------------------ required business + shop fields
	if strings.TrimSpace(ownerName) == "" {
		out.MissingFields = append(out.MissingFields, "ownerName")
	}
	if strings.TrimSpace(gstin) == "" {
		out.MissingFields = append(out.MissingFields, "gstin")
	}
	if strings.TrimSpace(pan) == "" {
		out.MissingFields = append(out.MissingFields, "pan")
	}
	if strings.TrimSpace(businessAddress) == "" {
		out.MissingFields = append(out.MissingFields, "businessAddress")
	}
	if strings.TrimSpace(bankName) == "" {
		out.MissingFields = append(out.MissingFields, "bank_name")
	}
	if strings.TrimSpace(bankAccount) == "" {
		out.MissingFields = append(out.MissingFields, "bank_account")
	}
	if strings.TrimSpace(bankIfsc) == "" {
		out.MissingFields = append(out.MissingFields, "bank_ifsc")
	}
	if strings.TrimSpace(bankBeneficiary) == "" {
		out.MissingFields = append(out.MissingFields, "bank_beneficiary")
	}

	hasShopAddress := false
	hasShopPin := false
	hasFood := false
	hasPharma := false
	fssaiOK := true
	drugNumberOK := true
	fssaiCertOnShop := false
	drugCertOnShop := false
	hasShopPhoto := false
	shopPhone := ""
	for _, s := range shops {
		if strings.TrimSpace(s.address) != "" {
			hasShopAddress = true
		}
		if s.latitude != nil && s.longitude != nil &&
			*s.latitude != 0 && *s.longitude != 0 &&
			*s.latitude >= -90 && *s.latitude <= 90 && *s.longitude >= -180 && *s.longitude <= 180 {
			hasShopPin = true
		}
		if strings.TrimSpace(s.phone) != "" && shopPhone == "" {
			shopPhone = s.phone
		}
		for _, key := range s.photoKeys {
			if strings.TrimSpace(key) != "" {
				hasShopPhoto = true
			}
		}
		switch strings.ToUpper(strings.TrimSpace(s.app)) {
		case "FOOD":
			hasFood = true
			if !fssaiNumberPattern.MatchString(strings.TrimSpace(s.fssaiNumber)) {
				fssaiOK = false
			}
			if strings.TrimSpace(s.fssaiCertKey) != "" {
				fssaiCertOnShop = true
			}
		case "PHARMA":
			hasPharma = true
			if strings.TrimSpace(s.drugLicenseNumber) == "" {
				drugNumberOK = false
			}
			if strings.TrimSpace(s.drugLicenseCertKey) != "" {
				drugCertOnShop = true
			}
		}
	}
	if !hasShopAddress {
		out.MissingFields = append(out.MissingFields, "shop_address")
	}
	if !hasShopPin {
		out.MissingFields = append(out.MissingFields, "shop_pin")
	}
	if hasFood && !fssaiOK {
		out.MissingFields = append(out.MissingFields, "fssai_number")
	}
	if hasPharma && !drugNumberOK {
		out.MissingFields = append(out.MissingFields, "drug_license_number")
	}

	// ------------------------------------------------ required documents
	if !kycTypes["PASSBOOK"] {
		out.MissingDocuments = append(out.MissingDocuments, "PASSBOOK")
	}
	if hasFood && !kycTypes["FSSAI"] && !fssaiCertOnShop {
		out.MissingDocuments = append(out.MissingDocuments, "FSSAI")
	}
	if hasPharma && !kycTypes["DRUG_LICENSE"] && !drugCertOnShop {
		out.MissingDocuments = append(out.MissingDocuments, "DRUG_LICENSE")
	}
	if !kycTypes["SHOP_PHOTO"] && !hasShopPhoto {
		out.MissingDocuments = append(out.MissingDocuments, "SHOP_PHOTO")
	}

	// ------------------------------------------------ phone OTP proof
	out.PhoneVerified = otpVerified != nil && *otpVerified
	targetPhone := strings.TrimSpace(phone)
	if targetPhone == "" {
		targetPhone = strings.TrimSpace(shopPhone)
	}
	if canonical := normalizeIndianPhone(targetPhone); canonical != "" {
		targetPhone = canonical
	}
	out.TargetPhone = targetPhone

	// ------------------------------------------------ agreements at their current version
	accepted := map[string]int{}
	if len(legalRaw) > 0 {
		_ = json.Unmarshal(legalRaw, &accepted)
	}
	legalRows, err := r.pool.Query(ctx, `
		select slug, version from admins.legal_documents
		 where audience in ('SELLER', 'ALL') order by slug`)
	if err != nil {
		return out, err
	}
	for legalRows.Next() {
		var (
			slug    string
			version int
		)
		if err := legalRows.Scan(&slug, &version); err != nil {
			legalRows.Close()
			return out, err
		}
		if accepted[slug] < version {
			out.PendingAgreementSlugs = append(out.PendingAgreementSlugs, slug)
		}
	}
	legalRows.Close()
	if err := legalRows.Err(); err != nil {
		return out, err
	}
	out.AgreementsSigned = len(out.PendingAgreementSlugs) == 0

	out.SetupComplete = len(out.MissingFields) == 0 && len(out.MissingDocuments) == 0 &&
		out.PhoneVerified && out.AgreementsSigned
	out.CreationReady = out.PhoneVerified && out.AgreementsSigned
	return out, nil
}

// SellerPhone returns the canonical owner phone (sellers.sellers.phone, falling back to the first
// shop's phone), which is the number the Firebase phone OTP must prove.
func (r *Repo) SellerPhone(ctx context.Context, sellerID string) (string, error) {
	if r.pool == nil {
		return "", fmt.Errorf("sellers: database not configured")
	}
	var phone, shopPhone string
	if err := r.pool.QueryRow(ctx, `
		select coalesce(s.phone,''),
		       coalesce((select st.phone from directory.stores st where st.seller_id = s.seller_id
		                  and coalesce(st.phone,'') <> '' order by st.created_at limit 1), '')
		  from sellers.sellers s where s.seller_id = $1`, sellerID).Scan(&phone, &shopPhone); err != nil {
		return "", err
	}
	raw := strings.TrimSpace(phone)
	if raw == "" {
		raw = strings.TrimSpace(shopPhone)
	}
	if canonical := normalizeIndianPhone(raw); canonical != "" {
		return canonical, nil
	}
	return raw, nil
}

// MarkPhoneVerified records the Firebase phone OTP proof on the account: otp_verified true with the
// moment it was proven. It is the gate POST /sellers/me/sign-agreements and the readiness verdict
// read, so an unproven number can never sign an agreement or create a listing.
func (r *Repo) MarkPhoneVerified(ctx context.Context, sellerID string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		update sellers.sellers
		   set otp_verified = true,
		       otp_verified_at = coalesce(otp_verified_at, now()),
		       updated_at = now()
		 where seller_id = $1`, sellerID)
	if err != nil {
		return Seller{}, false, err
	}
	if tag.RowsAffected() == 0 {
		return Seller{}, false, nil
	}
	return r.ByID(ctx, sellerID)
}

// SignAgreements records the seller's acceptance of the active legal document versions. Each
// agreement's own timestamp is stamped (coalesce keeps the first acceptance), legal_versions_accepted
// stores the slug → version map signed now, and setup_completed_at is stamped the moment every
// requirement holds. ok=false when the seller row is absent.
func (r *Repo) SignAgreements(ctx context.Context, sellerID string, versions map[string]int, acceptedSlugs []string) (Seller, bool, error) {
	if r.pool == nil {
		return Seller{}, false, fmt.Errorf("sellers: database not configured")
	}
	encoded, err := json.Marshal(versions)
	if err != nil {
		return Seller{}, false, err
	}
	accepted := func(slug string) bool {
		for _, s := range acceptedSlugs {
			if strings.EqualFold(strings.TrimSpace(s), slug) {
				return true
			}
		}
		return false
	}
	tag, err := r.pool.Exec(ctx, `
		update sellers.sellers
		   set legal_versions_accepted = $2::jsonb,
		       terms_accepted_at = case when $3 then coalesce(terms_accepted_at, now()) else terms_accepted_at end,
		       partner_agreement_accepted_at = case when $4 then coalesce(partner_agreement_accepted_at, now()) else partner_agreement_accepted_at end,
		       ip_license_granted_at = case when $5 then coalesce(ip_license_granted_at, now()) else ip_license_granted_at end,
		       updated_at = now()
		 where seller_id = $1`,
		sellerID, string(encoded), accepted("SELLER_TERMS"), accepted("PARTNER_AGREEMENT"), accepted("IP_LICENSE"))
	if err != nil {
		return Seller{}, false, err
	}
	if tag.RowsAffected() == 0 {
		return Seller{}, false, nil
	}
	// The completed moment is only meaningful once everything else holds, so it is stamped after the
	// signature lands and never cleared: an admin who later updates a policy re-opens signing without
	// un-recording that setup was finished once.
	if readiness, rerr := r.Readiness(ctx, sellerID); rerr == nil && readiness.SetupComplete {
		if _, err := r.pool.Exec(ctx, `
			update sellers.sellers set setup_completed_at = coalesce(setup_completed_at, now())
			 where seller_id = $1`, sellerID); err != nil {
			return Seller{}, false, err
		}
	}
	return r.ByID(ctx, sellerID)
}

// UploadSellerDocument records the seller's own document upload from "Set up your shop" (0232) and
// mirrors it where the readiness check and the review card read it: a licence certificate is written
// onto the shop row it belongs to (fssai_* for FOOD and MART, drug_license_* for PHARMA) and a shop
// photo joins the first shop's public gallery. One row per document type, so a re-upload replaces.
func (r *Repo) UploadSellerDocument(ctx context.Context, sellerID, docType, fileKey, assetID string) (KycDocument, error) {
	if r.pool == nil {
		return KycDocument{}, fmt.Errorf("sellers: database not configured")
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return KycDocument{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if docType == "SHOP_PHOTO" {
		tag, err := tx.Exec(ctx, `
			update directory.stores st
			   set photo_keys = array_append(coalesce(photo_keys, '{}'::text[]), $2),
			       photo_asset_ids = array_append(coalesce(photo_asset_ids, '{}'::text[]), $3),
			       updated_at = now()
			 where st.id = (select id from directory.stores where seller_id = $1
			                 order by created_at limit 1)`,
			sellerID, fileKey, assetID)
		if err != nil {
			return KycDocument{}, err
		}
		if tag.RowsAffected() == 0 {
			return KycDocument{}, pgx.ErrNoRows
		}
	} else {
		if _, err := tx.Exec(ctx, `
			delete from sellers.kyc_documents where seller_id = $1 and doc_type = $2::kyc_doc_type`,
			sellerID, docType); err != nil {
			return KycDocument{}, err
		}
		if _, err := insertKYC(ctx, tx, KycDocument{
			SellerID: sellerID, DocType: docType, FileKey: fileKey, AssetID: assetID,
		}); err != nil {
			return KycDocument{}, err
		}
		// A licence lives on the shop row too; a brand with no shop keeps the KYC row alone rather
		// than failing the upload (the reviewer still sees the document).
		if app := licenceDocApp(docType); app != "" {
			var storeID string
			if err := tx.QueryRow(ctx, `
				select id from directory.stores where seller_id = $1 and app = $2
				 order by created_at limit 1`, sellerID, app).Scan(&storeID); err == nil {
				if err := syncLicenceStore(ctx, tx, sellerID, storeID, docType, fileKey, assetID); err != nil {
					return KycDocument{}, err
				}
			} else if !errors.Is(err, pgx.ErrNoRows) {
				return KycDocument{}, err
			}
		}
	}
	docs, err := kycByType(ctx, tx, sellerID, docType)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return KycDocument{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return KycDocument{}, err
	}
	if docs.KycID == "" {
		// A shop photo writes the gallery only; answer the document the caller just attached.
		docs = KycDocument{SellerID: sellerID, DocType: docType, FileKey: fileKey, AssetID: assetID,
			UploadedAt: time.Now().UTC().Format(time.RFC3339)}
	}
	return docs, nil
}

// kycByType reads the seller's current row of one document type (latest upload).
func kycByType(ctx context.Context, q execQuerier, sellerID, docType string) (KycDocument, error) {
	var (
		d          KycDocument
		uploadedAt time.Time
	)
	err := q.QueryRow(ctx, `
		select kyc_id, seller_id, doc_type::text, file_key, coalesce(asset_id,''), verified, uploaded_at
		  from sellers.kyc_documents where seller_id = $1 and doc_type = $2::kyc_doc_type
		 order by uploaded_at desc limit 1`, sellerID, docType).
		Scan(&d.KycID, &d.SellerID, &d.DocType, &d.FileKey, &d.AssetID, &d.Verified, &uploadedAt)
	if err != nil {
		return KycDocument{}, err
	}
	d.UploadedAt = uploadedAt.UTC().Format(time.RFC3339)
	return d, nil
}

// StoreHasLicenceCert reports whether one shop already carries its licence certificate file (the
// fssai_* pair for FOOD and MART, the drug_license_* pair for PHARMA). The setup screen fills in a
// licence NUMBER for a certificate it uploaded earlier, so a number-only correction is allowed
// when the certificate is already on file (0232).
func (r *Repo) StoreHasLicenceCert(ctx context.Context, sellerID, storeID string, drug bool) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("sellers: database not configured")
	}
	column := "coalesce(fssai_cert_key,'') <> ''"
	if drug {
		column = "coalesce(drug_license_cert_key,'') <> ''"
	}
	var ok bool
	err := r.pool.QueryRow(ctx, `select `+column+`
		  from directory.stores where id = $1 and seller_id = $2`, storeID, sellerID).Scan(&ok)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return ok, nil
}
