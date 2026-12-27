package sellers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/geo"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Handler serves the seller directory + onboarding. Reads and writes are role-gated; every mutation
// writes an admins.audit_logs row via contracts.AuditWriter.
//
// Seller records carry PII, so what is cached here stays deliberately narrow: the four console reads
// only (the onboarding list, the caller's own application, the drafts list and the operator activity
// feed), each under a hashed key with a 30–60 s TTL, and purged by every seller write — so an
// approval or rejection is on the very next read, and no other seller read is ever cached.
type Handler struct {
	repo  *Repo
	cache *cache.Cache
	audit contracts.AuditWriter
	// logins auto-provisions the seller's portal credential on approval; nil disables it.
	logins contracts.SellerLoginProvisioner
	// subUsers mints/deactivates a staff sub-user credential when an invite is accepted/revoked.
	// nil leaves invites roster-only (unit/test wiring) and refuses accept with 503.
	subUsers contracts.SubUserProvisioner
	// compliance is the government/provider validation adapter. Defaults to format checks; the
	// router may install a real provider with WithCompliance.
	compliance ComplianceValidator
	// photos claims the DRAFT media assets a shop photo was uploaded as (POST /media/avif). nil
	// leaves claiming disabled (unit/test wiring) — a real deployment always wires it, otherwise an
	// application could not attach shop pictures.
	photos contracts.PhotoClaimer
	// photoURL turns a stored object key into a browser-usable URL for a public shop photo. nil (test
	// wiring) leaves the keys only; the portal then renders a placeholder instead of a broken image.
	photoURL func(key string) string
	// notifier tells the applicant when their onboarding status changes (approve/reject/suspend).
	// nil disables it (unit/test wiring); a notification failure never fails the status change.
	notifier contracts.Notifier
	// admins resolves the Super Admin audience for a shop awaiting review (a second "Sell with us"
	// shop on an existing account). nil disables the nudge; the shop itself is already committed.
	admins AdminAudience
	// legal lists the active legal document versions the seller signs (0232). nil leaves
	// POST /sellers/me/sign-agreements refused with 503 rather than accepting an unverifiable set.
	legal contracts.LegalCatalogue
	// firebase verifies the phone OTP ID token POST /sellers/me/verify-phone proves the seller's
	// number with. nil (no FIREBASE_PROJECT_ID) refuses the route with 503 instead of trusting a
	// client-asserted flag.
	firebase *auth.FirebaseVerifier
}

// AdminAudience lists the user ids that review seller onboarding.
type AdminAudience interface {
	ActiveSuperAdminIDs(ctx context.Context) ([]string, error)
}

// NewHandler builds the sellers handler.
func NewHandler(repo *Repo, c *cache.Cache, audit contracts.AuditWriter, logins contracts.SellerLoginProvisioner) *Handler {
	return &Handler{repo: repo, cache: c, audit: audit, logins: logins, compliance: FormatComplianceValidator{}}
}

// WithCompliance swaps the compliance validation adapter (nil keeps the format-only default).
func (h *Handler) WithCompliance(v ComplianceValidator) *Handler {
	if v != nil {
		h.compliance = v
	}
	return h
}

// WithSubUsers wires the portal sub-user credential provisioner (accept/revoke lifecycle).
func (h *Handler) WithSubUsers(p contracts.SubUserProvisioner) *Handler {
	h.subUsers = p
	return h
}

// WithPhotos wires the media photo-claim adapter (POST /media/avif drafts → ACTIVE, owned by the
// seller). Without it onboarding cannot attach a shop-front picture.
func (h *Handler) WithPhotos(p contracts.PhotoClaimer) *Handler {
	h.photos = p
	return h
}

// WithPhotoURLs wires the public-URL builder for shop-front photos (r2.Signer.PublicURL). Without it
// reads carry the object key but no `url`, so the portal cannot preview a gallery.
func (h *Handler) WithPhotoURLs(fn func(key string) string) *Handler {
	h.photoURL = fn
	return h
}

// WithNotifier wires the notification outbox so a seller is told in-app when their onboarding status
// changes (approved / rejected / suspended). nil leaves the status change silent (test wiring).
func (h *Handler) WithNotifier(n contracts.Notifier) *Handler {
	h.notifier = n
	return h
}

// WithAdminAudience wires the Super Admin lookup a newly submitted shop is announced to.
func (h *Handler) WithAdminAudience(a AdminAudience) *Handler {
	h.admins = a
	return h
}

// WithLegal wires the legal document catalogue the seller's signature is checked against.
func (h *Handler) WithLegal(l contracts.LegalCatalogue) *Handler {
	h.legal = l
	return h
}

// WithFirebaseVerifier wires the Firebase ID-token verifier the seller's phone OTP proof uses. nil
// keeps the route answering 503 rather than accepting an unverified phone.
func (h *Handler) WithFirebaseVerifier(v *auth.FirebaseVerifier) *Handler {
	h.firebase = v
	return h
}

// withReadiness fills the computed "Set up your shop" state on a seller read. A failure leaves the
// seller without readiness rather than failing the read: the page then shows no gate, and the write
// gates still compute it fresh inside the request that matters.
func (h *Handler) withReadiness(ctx context.Context, s Seller) Seller {
	if s.SellerID == "" {
		return s
	}
	r, err := h.repo.Readiness(ctx, s.SellerID)
	if err != nil {
		return s
	}
	s.Readiness = &r
	return s
}

// withPhotoURLs fills ShopPhoto.URL on one seller's gallery. Called on every read that can return an
// INQUIRY row, because the photos are stored as keys (the CDN origin is deployment config, not data).
func (h *Handler) withPhotoURLs(s Seller) Seller {
	if h.photoURL == nil || len(s.ShopPhotos) == 0 {
		return s
	}
	out := make([]ShopPhoto, len(s.ShopPhotos))
	copy(out, s.ShopPhotos)
	for i := range out {
		if out[i].URL == "" {
			out[i].URL = h.photoURL(out[i].Key)
		}
	}
	s.ShopPhotos = out
	return s
}

// withVendorPhotoURLs fills the browser-usable CDN URLs for one vendor's shop-front gallery. The
// keys are what is stored; the URL is deployment config resolved on read.
func (h *Handler) withVendorPhotoURLs(v Vendor) Vendor {
	if h.photoURL == nil || len(v.PhotoKeys) == 0 {
		return v
	}
	urls := make([]string, 0, len(v.PhotoKeys))
	for _, key := range v.PhotoKeys {
		if key == "" {
			continue
		}
		if u := h.photoURL(key); u != "" {
			urls = append(urls, u)
		}
	}
	if len(urls) > 0 {
		v.PhotoURLs = urls
	}
	return v
}

// withPhotoURLsList applies withPhotoURLs across a queue/list read.
func (h *Handler) withPhotoURLsList(items []Seller) []Seller {
	if h.photoURL == nil {
		return items
	}
	for i := range items {
		items[i] = h.withPhotoURLs(items[i])
	}
	return items
}

// Register mounts the sellers routes.
func (h *Handler) Register(r chi.Router) {
	// Onboarding: any authenticated applicant can create a PENDING_REVIEW seller.
	r.With(auth.Require).Post("/sellers", h.create)
	// Public landing-page onboarding. Anonymous visitors submit the same KYC-complete application as
	// the app; the handler runs the full validation and writes user_id NULL with source 'web'.
	r.Post("/public/sellers", h.createPublic)
	// The applicant's own status. auth.Require (not RequireRole) is intentional: a shopper is
	// authenticated via Firebase but has no SELLER role until an admin activates the account.
	r.With(auth.Require).Get("/sellers/me", h.me)
	// Applicant-side document requests: what Faazio has asked them to (re)upload, and the fulfilment
	// once they pick a file. auth.Require for the same reason as /sellers/me (no SELLER role yet).
	r.With(auth.Require).Get("/sellers/me/document-requests", h.myDocumentRequests)
	r.With(auth.Require).Post("/sellers/me/document-requests/{requestId}/fulfill", h.fulfillDocumentRequest)
	// "Set up your shop" (0232): the seller proves their registered phone with a Firebase ID token
	// and signs the active legal documents. auth.Require for the same reason as /sellers/me — the
	// caller may be a portal SELLER login or a customer-app applicant.
	r.With(auth.Require).Post("/sellers/me/verify-phone", h.verifyPhoneOTP)
	r.With(auth.Require).Post("/sellers/me/sign-agreements", h.signAgreements)
	r.With(auth.Require).Post("/sellers/me/kyc", h.uploadMyDocument)
	// Server-owned contract tiers/rate cards. Read by the applicant before accepting the agreement;
	// never hardcoded on the client. Public alias for the anonymous landing form.
	r.With(auth.Require).Get("/sellers/contract-tiers", h.listContractTiers)
	r.Get("/public/sellers/contract-tiers", h.listContractTiers)
	h.registerContractAdmin(r)

	// Seller-scoped reads/writes + admin moderation. Admin-only actions re-check the role and the
	// state scope inside the handler so a seller can never moderate their own application.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSeller, auth.RoleDistrictAdmin, auth.RoleSuperAdmin))
		g.Get("/sellers", h.list)
		g.Get("/sellers/{id}", h.get)
		g.Get("/sellers/{id}/detail", h.get)
		g.Get("/sellers/{id}/kyc", h.listKYC)
		g.Post("/sellers/{id}/kyc", h.addKYC)
		// Replace (not append) the current document of one type: the admin re-uploads over a bad or
		// expired document. The replacement clears verification so it is re-checked.
		g.Put("/sellers/{id}/kyc/{docType}", h.replaceKYC)
		// Ask the applicant to (re)upload a KYC document themselves. The applicant fulfils it from the
		// customer-app Sell with us screen (POST /sellers/me/document-requests/{id}/fulfill).
		g.Post("/sellers/{id}/document-requests", h.requestDocument)
		// Payout account + business profile are owner-only for a seller sub-user (admins unaffected).
		g.With(auth.RequireSellerOwner).Get("/sellers/{id}/bank-account", h.getBank)
		g.With(auth.RequireSellerOwner).Put("/sellers/{id}/bank-account", h.putBank)
		// Bank / COD / shop-detail changes a seller may only REQUEST (0212): the live value moves
		// when a SUPER_ADMIN approves, so a seller can never redirect a payout unilaterally.
		g.Get("/sellers/{id}/change-requests", h.listSellerDetailChangeRequests)
		g.With(auth.RequireSellerOwner).Post("/sellers/{id}/change-requests", h.createSellerDetailChangeRequest)
		g.Patch("/sellers/{id}/status", h.setStatus)
		// One-click login provisioning retry (0209): an approval whose automatic provisioning was
		// skipped — e.g. the contact email already belongs to another portal login — is recoverable
		// without re-running the status change. Super Admin / District Admin scoped via adminSeller.
		g.Post("/sellers/{id}/provision-login", h.provisionSellerLogin)
		// The seller's own platform-fee request history (requests are no longer filed by sellers).
		g.Get("/sellers/{id}/platform-fee-requests", h.listSellerFeeChangeRequests)
		// Admin review actions (DISTRICT_ADMIN in-district, SUPER_ADMIN anywhere; sellers are rejected).
		g.Patch("/sellers/{id}/platform-fee", h.updatePlatformFee)
		g.Post("/sellers/{id}/verify-kyc", h.verifyKYC)
		g.Post("/sellers/{id}/verify-doc/{docType}", h.verifyDoc)
		g.Post("/sellers/{id}/reject", h.reject)
		// Super Admin "Drain & Purge" deletion (0193): what the purge would remove and which live
		// orders still block it, the two-phase delete itself, and the undo before the drain finishes.
		g.Get("/sellers/{id}/deletion-preview", h.deletionPreview)
		g.Delete("/sellers/{id}", h.deleteSeller)
		g.Post("/sellers/{id}/cancel-deletion", h.cancelDeletion)
		// Seller resubmission of a rejected application (history preserved until approval).
		g.Post("/sellers/{id}/edit", h.edit)
		// Seller self-service business-profile edit (KYC-bearing fields re-enter admin review).
		// This is the generic PATCH the portal has always called; POST /sellers/{id}/edit stays the
		// REJECTED-application resubmission path.
		g.With(auth.RequireSellerOwner).Patch("/sellers/{id}", h.editProfile)
		// Per-shop review (0192): a shop added by an already-approved seller waits as PENDING_REVIEW.
		// Super Admin fixes its Mart category binding and/or approves it on its own, leaving the
		// account's already-live shops untouched.
		g.Patch("/sellers/{id}/stores/{storeId}", h.updateStoreApplication)
	})

	// Seller self-service settings: alert preferences + staff sub-users. Scope comes from the JWT
	// seller_id, never a request body. These are owner-only: a sub-user (STAFF/VIEWER) may work the
	// console but cannot manage the roster, account preferences or the sign-in identity.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSeller))
		g.Use(auth.RequireSellerOwner)
		g.Get("/seller/notifications/preferences", h.getNotificationPreferences)
		g.Put("/seller/notifications/preferences", h.putNotificationPreferences)
		// Payout cadence the seller chooses (WEEKLY | MONTHLY, 0150). Superadmins read it on the
		// seller ledger and it never appears on the district admin console.
		g.Get("/seller/payout-cycle", h.getPayoutCycle)
		g.Put("/seller/payout-cycle", h.putPayoutCycle)
		g.Get("/seller/sub-users", h.listSubUsers)
		g.Post("/seller/sub-users", h.inviteSubUser)
		g.Post("/seller/sub-users/{id}/resend", h.resendSubUserInvite)
		g.Delete("/seller/sub-users/{id}", h.revokeSubUser)
	})

	// Accept an invite: public (the invitee has no session yet). The one-time token in the body is
	// the capability; the invitee sets their password here and the credential is minted.
	r.Post("/seller/sub-users/accept", h.acceptSubUserInvite)

	// In-progress "Sell with us" drafts (0163): the app autosaves on typing; the superadmin console
	// lists who started and stopped. Authenticated caller saves their own; admins list all.
	r.With(auth.Require).Get("/seller-drafts/me", h.getDraft)
	r.With(auth.Require).Put("/seller-drafts/me", h.saveDraft)
	r.With(auth.Require).Delete("/seller-drafts/me", h.clearDraft)
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		g.Get("/seller-drafts", h.listDrafts)
		// Dismiss a dead lead: the applicant never signed back in, so only an admin can clear the row.
		g.Delete("/seller-drafts/{userId}", h.dismissDraft)
	})

	// Platform-fee change review queue: district admin sees their district, super admin sees all.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleDistrictAdmin, auth.RoleSuperAdmin))
		g.Get("/seller/fee-change-requests", h.listFeeChangeRequests)
		g.Patch("/seller/fee-change-requests/{id}/approve", h.approveFeeChangeRequest)
		g.Patch("/seller/fee-change-requests/{id}/reject", h.rejectFeeChangeRequest)
		// Operator activity feed: new applications, uploaded KYC documents and fulfilled document
		// requests, scoped like the rest of the console. Read straight from the seller tables, not
		// the customer push outbox (which has no admin recipient).
		g.Get("/admin/seller-activity", h.sellerActivity)
	})

	// Bank / COD / shop-detail change review (0212): Super Admin only — the request moves money or
	// a customer-facing promise, so a district admin cannot decide it.
	r.Group(func(g chi.Router) {
		g.Use(auth.RequireRole(auth.RoleSuperAdmin))
		g.Get("/admin/seller-change-requests", h.listAdminDetailChangeRequests)
		g.Patch("/admin/seller-change-requests/{requestId}/approve", h.approveDetailChangeRequest)
		g.Patch("/admin/seller-change-requests/{requestId}/reject", h.rejectDetailChangeRequest)
		// Store merge rescue for a login-email collision: the second application's shops move onto
		// the account that already owns the sign-in, and the second account is retired. Super Admin
		// only, like the force override it is the recommended alternative to.
		g.Post("/sellers/{id}/merge-into/{targetSellerId}", h.mergeSellerInto)
	})
}

// sellerActivity returns the admin console's seller-onboarding event feed (registrations, document
// uploads, requested-document fulfilments), scoped to the caller's district (or state fallback) and
// unscoped for a super admin.
func (h *Handler) sellerActivity(w http.ResponseWriter, r *http.Request) {
	district, state := "", ""
	if auth.Role(r.Context()) != auth.RoleSuperAdmin {
		if d := auth.DistrictCode(r.Context()); d != "" {
			district = d
		} else {
			state = auth.StateCode(r.Context())
		}
	}
	// The operator activity feed is polled every 30 s while the console bell is mounted, and it is a
	// union over the seller tables, so it is cached per scope and revalidated by ETag.
	key := cache.SellerActivity(cache.QueryKey(district, state))
	httpx.ServeCachedJSONCode(w, r, h.cache, key, cache.TTLSellerActivity,
		"seller_activity_unavailable", "seller activity unavailable",
		func(ctx context.Context) (any, error) {
			items, err := h.repo.SellerActivity(ctx, district, state, 100)
			if err != nil {
				return nil, err
			}
			if items == nil {
				items = []SellerActivity{}
			}
			return items, nil
		})
}

// defaultSellerPageLimit and maxSellerPageLimit bound one batch of the Super Admin Sellers board
// (0233). A caller that sends none of limit / cursor / q keeps reading the whole roster.
const (
	defaultSellerPageLimit = 50
	maxSellerPageLimit     = 200
)

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	cursor := strings.TrimSpace(r.URL.Query().Get("cursor"))
	limitParam := strings.TrimSpace(r.URL.Query().Get("limit"))
	f := ListFilter{
		SellerID:     strings.TrimSpace(r.URL.Query().Get("sellerId")),
		StateCode:    strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("state"))),
		DistrictCode: geo.Normalise(r.URL.Query().Get("district")),
		Status:       strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status"))),
		Query:        q,
		Cursor:       cursor,
	}
	// 0233: the Super Admin board reads batches (q + cursor + limit, default 50) and loads more on
	// demand. The callers that predate it — the mobile console's seller queue and the portal's store
	// hydration — send none of the three and keep receiving the whole roster.
	if limitParam != "" || cursor != "" || q != "" {
		f.Limit = httpx.LimitParam(r, defaultSellerPageLimit, maxSellerPageLimit)
	}
	// Role scoping: a seller sees only themself; a district admin only their district (falling back
	// to the parent state for legacy admins without a district claim).
	switch auth.Role(r.Context()) {
	case auth.RoleSeller:
		f.SellerID = auth.SellerID(r.Context())
		if f.SellerID == "" {
			httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
			return
		}
		f.StateCode = ""
		f.DistrictCode = ""
	case auth.RoleDistrictAdmin:
		if d := auth.DistrictCode(r.Context()); d != "" {
			f.DistrictCode = d
			f.StateCode = ""
		} else {
			f.StateCode = auth.StateCode(r.Context())
		}
	}
	// The onboarding queue is the widest seller read (the whole applicant row plus a rollup over
	// every shop) and the console re-reads it on open and after every landed write, so it is cached
	// per filter shape and revalidated by ETag. The key carries the filter hashed, never a raw id.
	// The vertical scope below is claims-derived, so it stays per request and is not cached.
	var page SellerPage
	key := cache.SellerList(cache.QueryKey(f.SellerID, f.StateCode, f.DistrictCode, f.Status,
		f.Query, f.Cursor, strconv.Itoa(f.Limit)))
	if err := httpx.CachedValue(r.Context(), h.cache, key, cache.TTLSellerList,
		func(ctx context.Context) (any, error) {
			p, err := h.repo.ListPage(ctx, f)
			if err != nil {
				return nil, err
			}
			if p.Items == nil {
				p.Items = []Seller{}
			}
			return p, nil
		}, &page); err != nil {
		httpx.FailServer(w, r, "sellers_unavailable", "sellers unavailable", err)
		return
	}
	items := page.Items
	if items == nil {
		items = []Seller{}
	}
	if allowed := auth.AllowedVerticals(r.Context()); allowed != nil {
		filtered := items[:0]
		for _, it := range items {
			if sellerInVerticalScope(r.Context(), it) {
				filtered = append(filtered, it)
			}
		}
		items = filtered
	}
	// The board's batch counters ride response headers so the array body shape every existing caller
	// reads stays exactly the same (httpx.SetNextCursor's rule for every paged list).
	w.Header().Set("X-Total-Count", strconv.Itoa(page.Total))
	httpx.SetNextCursor(w, page.NextCursor)
	httpx.ConditionalJSON(w, r, http.StatusOK, h.withPhotoURLsList(items))
}

// listContractTiers returns the active server-owned rate cards.
func (h *Handler) listContractTiers(w http.ResponseWriter, r *http.Request) {
	tiers, err := h.repo.ContractTiers(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, tiers)
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	d, ok, err := h.repo.DetailByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), d.SellerID, d.DistrictCode, d.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	d.Seller = h.withPhotoURLs(d.Seller)
	for i := range d.Vendors {
		d.Vendors[i] = h.withVendorPhotoURLs(d.Vendors[i])
	}
	// GET /sellers/{id} carries the same computed readiness as GET /sellers/me (0232), so the review
	// console can say what the seller still has to complete.
	d.Seller = h.withReadiness(r.Context(), d.Seller)
	httpx.JSON(w, http.StatusOK, d)
}

// me returns the authenticated shopper's latest seller application, or 404 when none exists.
// callerSeller resolves the application that belongs to the authenticated caller. A portal SELLER
// credential (the seller app / web console) is resolved by its token's seller_id: its token id is the
// portal credential row ("pu-…") while sellers.user_id holds the customer-app identity, so the
// user_id lookup below can never answer for it. A customer-app caller (a still-shopper applicant) is
// resolved by user_id and, when the account has none, claims a submission that was filed without an
// account — a landing-page ("sell with us") application is written with user_id NULL, so the verified
// phone on the token is the only thing that identifies it (0197). The claim binds user_id +
// otp_verified, writes a SELLER_CLAIM audit entry and returns the row, so the app immediately shows
// "Registration under review" (or "Rejected") and loads the document requests Super Admin queued while
// the row was unclaimed.
func (h *Handler) callerSeller(r *http.Request) (Seller, bool, error) {
	ctx := r.Context()
	if auth.Role(ctx) == auth.RoleSeller {
		// A seller token always names its seller (the verifier rejects one without it), so this is
		// the whole read: it answers every approved seller — landing page, mobile app or Super
		// Admin — instead of a 404 the console cannot tell apart from "no application".
		if sellerID := strings.TrimSpace(auth.SellerID(ctx)); sellerID != "" {
			return h.repo.GetBySellerID(ctx, sellerID)
		}
	}
	userID := auth.UserID(ctx)
	s, ok, err := h.repo.GetByUserID(ctx, userID)
	if err != nil || ok {
		return s, ok, err
	}
	phone := strings.TrimSpace(auth.Phone(ctx))
	if userID != "" && phone != "" {
		claimed, claimedOK, cerr := h.repo.ClaimByPhone(ctx, userID, phone)
		if cerr != nil {
			return Seller{}, false, cerr
		}
		if claimedOK {
			h.log(r, "SELLER_CLAIM", claimed.SellerID, nil, map[string]string{
				"status": claimed.Status,
				"source": claimed.Source,
				"phone":  maskPhone(claimed.ContactPhone),
			})
			return claimed, true, nil
		}
	}
	// A merchant who signed in on the app with an email instead of a phone claims the web
	// application filed under that address the same way: the verified email on the token is the
	// identity, so the row is the same seller instead of a second one.
	email := strings.TrimSpace(auth.Email(ctx))
	if userID != "" && email != "" {
		claimed, claimedOK, cerr := h.repo.ClaimByEmail(ctx, userID, email)
		if cerr != nil {
			return Seller{}, false, cerr
		}
		if claimedOK {
			h.log(r, "SELLER_CLAIM", claimed.SellerID, nil, map[string]string{
				"status": claimed.Status,
				"source": claimed.Source,
				"email":  maskEmail(claimed.ContactEmail),
			})
			return claimed, true, nil
		}
	}
	return Seller{}, false, nil
}

// meEntry carries the "no application" verdict through the cache, so a cached hit answers 404
// exactly like the miss does. A created application is never masked by it: every seller write purges
// the sellers subtree (see purgeOnWrite in the composition root).
type meEntry struct {
	Found  bool   `json:"found"`
	Seller Seller `json:"seller"`
}

func (h *Handler) me(w http.ResponseWriter, r *http.Request) {
	// The console status banner and the mobile app both read this on every boot, and it carries the
	// same wide applicant row as the list, so it is cached per caller. The key is a hash of the
	// caller's own identity — never a raw user/seller id — and the TTL is a minute.
	identity := strings.TrimSpace(auth.SellerID(r.Context()))
	if identity == "" {
		identity = strings.TrimSpace(auth.UserID(r.Context()))
	}
	var entry meEntry
	if err := httpx.CachedValue(r.Context(), h.cache, cache.SellerMe(cache.QueryKey(identity)), cache.TTLSellerMe,
		func(ctx context.Context) (any, error) {
			s, ok, err := h.callerSeller(r)
			if err != nil {
				return nil, err
			}
			// The readiness verdict is computed inside the cached loader (0232): it is part of the
			// row the seller console reads, and every seller write purges this key.
			if ok {
				s = h.withReadiness(ctx, s)
			}
			return meEntry{Found: ok, Seller: s}, nil
		}, &entry); err != nil {
		httpx.FailServer(w, r, "sellers_unavailable", "sellers unavailable", err)
		return
	}
	if !entry.Found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no seller application")
		return
	}
	httpx.ConditionalJSON(w, r, http.StatusOK, h.withPhotoURLs(entry.Seller))
}

// verifyPhoneOTP proves the seller's registered phone with a Firebase phone-OTP ID token
// (POST /sellers/me/verify-phone). The token is verified with the gateway's own Firebase verifier —
// the same authority the auth middleware trusts — so a client-asserted flag can never set
// otp_verified. The verified number must be the account's own registered number (owner phone, or
// the shop's phone), which is what makes one phone map to one account.
func (h *Handler) verifyPhoneOTP(w http.ResponseWriter, r *http.Request) {
	if h.firebase == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "phone_otp_unavailable",
			"phone verification is not configured on this gateway")
		return
	}
	var req struct {
		FirebaseIDToken string `json:"firebaseIdToken"`
	}
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	token := strings.TrimSpace(req.FirebaseIDToken)
	if token == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "firebaseIdToken is required")
		return
	}
	s, ok, err := h.callerSeller(r)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no seller application")
		return
	}
	claims, err := h.firebase.Verify(r.Context(), token)
	if err != nil {
		httpx.Fail(w, http.StatusUnauthorized, "invalid_otp_token", "the phone verification token is invalid or expired")
		return
	}
	verifiedPhone := strings.TrimSpace(claims.Phone)
	if verifiedPhone == "" {
		httpx.Fail(w, http.StatusBadRequest, "phone_missing", "the verification token carries no phone number")
		return
	}
	expected, err := h.repo.SellerPhone(r.Context(), s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !samePhone(verifiedPhone, expected) {
		httpx.Fail(w, http.StatusBadRequest, "phone_mismatch",
			"the verified number does not match the phone registered on this account")
		return
	}
	updated, found, err := h.repo.MarkPhoneVerified(r.Context(), s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not record the phone verification")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	h.log(r, "SELLER_PHONE_VERIFIED", s.SellerID, nil, map[string]string{"phone": maskPhone(verifiedPhone)})
	httpx.JSON(w, http.StatusOK, h.withReadiness(r.Context(), h.withPhotoURLs(updated)))
}

type signAgreementsRequest struct {
	AcceptedSlugs []string `json:"acceptedSlugs"`
}

// signAgreements records the seller's acceptance of the active legal documents
// (POST /sellers/me/sign-agreements). The phone OTP proof is required first — an unverified number
// cannot sign — and every active SELLER/ALL document's slug must be accepted, so the acceptance the
// server records is the whole set the seller was shown.
func (h *Handler) signAgreements(w http.ResponseWriter, r *http.Request) {
	if h.legal == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "legal_unavailable",
			"legal documents are not configured on this gateway")
		return
	}
	var req signAgreementsRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	s, ok, err := h.callerSeller(r)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no seller application")
		return
	}
	if s.OTPVerified == nil || !*s.OTPVerified {
		httpx.Fail(w, http.StatusForbidden, "phone_otp_required",
			"verify your registered phone with the OTP before signing the agreements")
		return
	}
	active, err := h.legal.ActiveVersions(r.Context(), "SELLER")
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "legal_unavailable", "legal documents unavailable")
		return
	}
	accepted := map[string]bool{}
	for _, slug := range req.AcceptedSlugs {
		accepted[strings.ToUpper(strings.TrimSpace(slug))] = true
	}
	versions := map[string]int{}
	missing := []string{}
	for _, doc := range active {
		if !accepted[strings.ToUpper(doc.Slug)] {
			missing = append(missing, doc.Slug)
			continue
		}
		versions[doc.Slug] = doc.Version
	}
	if len(missing) > 0 {
		httpx.JSON(w, http.StatusBadRequest, map[string]any{
			"error":   map[string]string{"code": "agreements_missing", "message": "every active agreement must be accepted"},
			"code":    "agreements_missing",
			"message": "every active agreement must be accepted",
			"missing": missing,
		})
		return
	}
	slugs := make([]string, 0, len(versions))
	for slug := range versions {
		slugs = append(slugs, slug)
	}
	updated, found, err := h.repo.SignAgreements(r.Context(), s.SellerID, versions, slugs)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not record the agreement acceptance")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	h.log(r, "SELLER_AGREEMENTS_SIGNED", s.SellerID, nil, map[string]any{"slugs": slugs, "versions": versions})
	httpx.JSON(w, http.StatusOK, h.withReadiness(r.Context(), h.withPhotoURLs(updated)))
}

// uploadMyDocument records a document the seller uploads from "Set up your shop"
// (POST /sellers/me/kyc): a missing passbook, licence certificate or shop photo. The seller may
// only upload to their own account, which the caller identity proves — there is no seller id in
// the body.
func (h *Handler) uploadMyDocument(w http.ResponseWriter, r *http.Request) {
	var req kycRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.DocType = strings.ToUpper(strings.TrimSpace(req.DocType))
	if !validDocType(req.DocType) || !isStorageKey(strings.TrimSpace(req.FileKey)) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "docType or fileKey is invalid")
		return
	}
	s, ok, err := h.callerSeller(r)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no seller application")
		return
	}
	doc, err := h.repo.UploadSellerDocument(r.Context(), s.SellerID, req.DocType,
		strings.TrimSpace(req.FileKey), strings.TrimSpace(req.AssetID))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "no shop to attach this document to")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "kyc_create_failed", "could not record the document")
		return
	}
	h.log(r, "KYC_UPLOAD_"+req.DocType, s.SellerID, nil, map[string]string{"docType": doc.DocType})
	httpx.JSON(w, http.StatusCreated, doc)
}

// vendorApplication is one VENDOR (shop) created with the account. The account itself is
// brand-agnostic (0068); app brand, platform fee, taxonomy category and FSSAI live here.
type vendorApplication struct {
	Name       string `json:"name"`
	App        string `json:"app"`
	CategoryID string `json:"categoryId"`
	// SubCategoryID is the finer taxonomy row picked in the app under CategoryID; optional, but when
	// present it must be an active child of CategoryID in the same app pool.
	SubCategoryID string `json:"subCategoryId,omitempty"`
	// 0211: the shop may sell under several leaves of the same root. Each id must be an active child
	// of CategoryID; the first one also becomes seller_subcategory_id, so a client that sends only the
	// single field keeps working.
	SubCategoryIDs []string `json:"subCategoryIds,omitempty"`
	// 0229: a FOOD shop sells under several restaurant types (ROOT categories) and picks no leaf —
	// the leaf picker is a Mart/Pharma idea. Every id must be an active FOOD root; the first one also
	// becomes seller_category_id, so the Food feed and every older read still see one category. Mart
	// and Pharma keep CategoryID alone, and the array is dropped for them.
	CategoryIDs []string `json:"categoryIds,omitempty"`
	// DietaryMode is a FOOD shop's diet (VEG / NON_VEG / BOTH). Empty means BOTH; every other
	// vertical stores BOTH.
	DietaryMode    string `json:"dietaryMode,omitempty"`
	PlatformFeePct int    `json:"platformFeePct"`
	FSSAINumber    string `json:"fssaiNumber,omitempty"`
	FSSAIFileKey   string `json:"fssaiFileKey,omitempty"`
	FSSAIAssetID   string `json:"fssaiAssetId,omitempty"`
	// PHARMA shops carry a drug-selling licence (number + certificate), optional like FSSAI.
	DrugLicenseNumber  string `json:"drugLicenseNumber,omitempty"`
	DrugLicenseFileKey string `json:"drugLicenseFileKey,omitempty"`
	DrugLicenseAssetID string `json:"drugLicenseAssetId,omitempty"`
	// PHARMA shops carry the registered pharmacist who dispenses prescriptions (0265).
	PharmacistName  string `json:"pharmacistName,omitempty"`
	PharmacistRegNo string `json:"pharmacistRegNo,omitempty"`
	// Per-shop payout override; falls back to the account bank when omitted. The full account number
	// is accepted transiently and masked before it is stored.
	BankName          string `json:"bankName,omitempty"`
	BankAccountNumber string `json:"bankAccountNumber,omitempty"`
	BankIFSC          string `json:"bankIfsc,omitempty"`
	BankBeneficiary   string `json:"bankBeneficiary,omitempty"`
	Address           string `json:"address"`
	Phone             string `json:"phone"`
	Hours             string `json:"hours,omitempty"`
	// OpenTime / CloseTime are the shop's IST selling window (migration 0155), collected at
	// registration. Omitted clocks fall back to the 09:00–21:00 defaults.
	OpenTime  string   `json:"openTime,omitempty"`
	CloseTime string   `json:"closeTime,omitempty"`
	Latitude  *float64 `json:"latitude"`
	Longitude *float64 `json:"longitude"`
	// ShopPhotoIDs are the media ids returned by POST /media/avif. At least one is required: a shop
	// with no picture is not reviewable.
	ShopPhotoIDs []string `json:"shopPhotoIds"`
}

type createSellerRequest struct {
	OwnerName       string              `json:"ownerName"`
	GSTIN           string              `json:"gstin"`
	PAN             string              `json:"pan"`
	BusinessAddress string              `json:"businessAddress"`
	ContactPhone    string              `json:"contactPhone"`
	ContactEmail    string              `json:"contactEmail"`
	StateCode       string              `json:"stateCode"`
	DistrictCode    string              `json:"districtCode"`
	Latitude        *float64            `json:"latitude"`
	Longitude       *float64            `json:"longitude"`
	Vendors         []vendorApplication `json:"vendors"`
	// Bank details. The full account number is accepted transiently for Razorpay Route and is
	// masked before it ever reaches Postgres.
	BankName          string `json:"bankName"`
	BankAccountNumber string `json:"bankAccountNumber"`
	BankIFSC          string `json:"bankIfsc"`
	BankBeneficiary   string `json:"bankBeneficiary"`
	// KYC uploads (private R2). Passbook is mandatory for the account; the asset id is optional
	// (the file key alone satisfies the upload requirement).
	PassbookFileKey string `json:"passbookFileKey"`
	PassbookAssetID string `json:"passbookAssetId,omitempty"`
	// OTPVerified is the digital-signature gate. The mobile client only sets it after a successful
	// Firebase OTP round-trip on the authenticated phone.
	OTPVerified bool `json:"otpVerified"`
	// Contract clickwrap. All three acceptances are mandatory: the server rejects a submission when
	// any is missing so a merchant can never be activated without an auditable agreement.
	TermsAccepted            bool `json:"termsAccepted"`
	PartnerAgreementAccepted bool `json:"partnerAgreementAccepted"`
	IPLicenseGranted         bool `json:"ipLicenseGranted"`
	// ContractTier selects a server-owned rate card; the commission/settlement are resolved from
	// sellers.contract_tiers, never trusted from the client.
	ContractTier string `json:"contractTier"`
	// Source is where the application came from: 'app' (the customer-app Sell with us screen, the
	// default when omitted) or 'web' (the landing page's port of that screen). Anything else is a
	// client bug and is rejected rather than silently recorded.
	Source string `json:"source,omitempty"`
}

const (
	// maxPublicSellerApplicationsPerIPPerDay caps anonymous application writes (a merchant retrying a
	// fix needs a few; a script needs to be stopped). Cache errors fail open.
	maxPublicSellerApplicationsPerIPPerDay = 5
)

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	h.createApplication(w, r, false)
}

// validPublicPhone accepts the formats the public form normalises to: 10 Indian national digits or
// an E.164 value. It never rewrites the number; it only rejects an unusable contact.
func validPublicPhone(value string) bool {
	raw := strings.TrimSpace(value)
	digits := strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, raw)
	if strings.HasPrefix(raw, "+") {
		return len(digits) >= 10 && len(digits) <= 15
	}
	if len(digits) == 10 && digits[0] >= '6' && digits[0] <= '9' {
		return true
	}
	return len(digits) == 12 && strings.HasPrefix(digits, "91")
}

// duplicateApplicationMessage is the 409 copy for the field that actually collided, so the applicant is
// never told to change a field that is still free (the guard matches every identifier in one query).
// Since 0233 one owner phone may own many shops, so only the shop phone and the contact email
// identify one shop account; a portal login already on the email keeps its own code.
func duplicateApplicationMessage(matchedField string) string {
	switch matchedField {
	case "email", "login_email":
		return LoginEmailTakenMessage
	case "both":
		return "This shop phone and email are already registered to an existing shop."
	default:
		return "This shop phone number is already registered to an existing shop."
	}
}

// writeApplicationConflict answers the one 409 for "this merchant already has an application" —
// the same body whether the duplicate guard read the row before the write or a unique index
// refused the write after it. The landing page renders its duplicate card from `code` and
// `businessName` alone, so both paths must carry them, and `matchedField` names the single input
// the merchant has to change. `via` records which check caught it: "guard" is the ordinary answer,
// "index" means a concurrent submit or a status the guard does not read.
//
// A collision on a portal login (matchedField "login_email") is its own code and copy: the merchant
// already has a sign-in, so the answer names the account and the credential that hold the address
// (`existingSellerId` / `existingUserId`, `portalLoginExists: true`) instead of a form field to
// change.
func (h *Handler) writeApplicationConflict(w http.ResponseWriter, r *http.Request, app ExistingApplication, source, via string) {
	message := duplicateApplicationMessage(app.MatchedField)
	code := "application_already_exists"
	if app.MatchedField == "login_email" {
		code = LoginEmailTakenCode
	}
	h.log(r, "SELLER_APPLICATION_EXISTS", app.SellerID, nil, map[string]string{
		"status": app.Status, "source": source, "matchedField": app.MatchedField, "via": via,
	})
	body := map[string]any{
		"error":        map[string]string{"code": code, "message": message},
		"code":         code,
		"message":      message,
		"status":       app.Status,
		"businessName": app.BusinessName,
		"maskedPhone":  maskPhone(app.Phone),
		"matchedField": app.MatchedField,
	}
	if app.PortalLoginExists {
		body["portalLoginExists"] = true
		body["existingSellerId"] = app.SellerID
		body["existingUserId"] = app.UserID
	}
	httpx.JSON(w, http.StatusConflict, body)
}

// indexedConflict resolves the row a unique index collided with, by the column the index named.
// The row can be gone by the time this reads it (a purge between the INSERT and the read), so the
// card is answered from what the applicant just sent rather than a second failure for a request
// they have already lost.
func (h *Handler) indexedConflict(r *http.Request, req createSellerRequest, field string) ExistingApplication {
	lookup, value := h.repo.FindConflictByEmail, req.ContactEmail
	if field == "shop_phone" {
		// A shop phone collision names the shop's number, not the owner's: the first vendor carries
		// the number the index collided on.
		shopPhone := req.ContactPhone
		if len(req.Vendors) > 0 && strings.TrimSpace(req.Vendors[0].Phone) != "" {
			shopPhone = req.Vendors[0].Phone
		}
		lookup, value = h.repo.FindConflictByShopPhone, shopPhone
	}
	app, found, err := lookup(r.Context(), value)
	if err != nil {
		logSellerPersistenceError(r, "conflict_lookup", err)
	}
	if found {
		app.MatchedField = field
		return app
	}
	shop := strings.TrimSpace(req.OwnerName)
	if len(req.Vendors) > 0 && strings.TrimSpace(req.Vendors[0].Name) != "" {
		shop = strings.TrimSpace(req.Vendors[0].Name)
	}
	return ExistingApplication{BusinessName: shop, Phone: req.ContactPhone, MatchedField: field}
}

// createPublic accepts the landing-page application with no user JWT and no OTP signature. It runs the
// same field, identifier, compliance, rate-card and clickwrap gates, then persists with a NULL user_id
// and source 'web'. The row is a normal PENDING_REVIEW application the Super Admin queue reviews.
func (h *Handler) createPublic(w http.ResponseWriter, r *http.Request) {
	if !h.allowPublicApplication(r) {
		httpx.Fail(w, http.StatusTooManyRequests, "rate_limited", "too many applications from this connection today")
		return
	}
	h.createApplication(w, r, true)
}

func (h *Handler) allowPublicApplication(r *http.Request) bool {
	if h.cache == nil {
		return true
	}
	ipHash := shortHash(clientIP(r))
	day := time.Now().UTC().Format("20060102")
	n, err := h.cache.Incr(r.Context(), cache.SellerApplicationRate(ipHash, day), cache.TTLPublicSellerRate)
	return err != nil || n <= maxPublicSellerApplicationsPerIPPerDay
}

// maxShopSubCategories caps the leaf set one shop may register under (0211).
const maxShopSubCategories = 50

// normalizeSubCategoryIDs trims, drops blanks, de-duplicates and caps the leaf set in the order the
// merchant picked it, so the array written is exactly what the picker showed.
func normalizeSubCategoryIDs(ids []string) []string {
	if len(ids) == 0 {
		return nil
	}
	out := make([]string, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] || len(out) >= maxShopSubCategories {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// normalizeCategoryIDs trims, drops blanks, de-duplicates and caps the restaurant-type set a FOOD shop
// picked (0229). It is the leaf helper below: the same shape, the same order, the same cap — so the
// array written is exactly what the picker showed, whichever of the two sets it holds.
func normalizeCategoryIDs(ids []string) []string { return normalizeSubCategoryIDs(ids) }

// validDietaryMode keeps the Food diet to the three stored values; "" means "not sent", which
// stores BOTH.
func validDietaryMode(mode string) bool {
	switch strings.ToUpper(strings.TrimSpace(mode)) {
	case "", "VEG", "NON_VEG", "BOTH":
		return true
	}
	return false
}

func (h *Handler) createApplication(w http.ResponseWriter, r *http.Request, public bool) {
	var req createSellerRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	// 0233: every accepted submission is a full account application — a second account under the same
	// owner number, with its own shop phone, contact email (the portal login), KYC, bank and payouts.
	// The 0192 "add a shop to the existing account" branch is gone: the same owner phone may now own
	// many accounts, so a signed-in resubmission with a fresh shop phone and email runs the full
	// account create bound to the same user_id. A public application has no account identity to match.
	accountID := ""
	if !public {
		accountID = auth.UserID(r.Context())
	}
	req.StateCode = strings.ToUpper(strings.TrimSpace(req.StateCode))
	req.DistrictCode = geo.Normalise(req.DistrictCode)
	req.GSTIN = strings.ToUpper(strings.TrimSpace(req.GSTIN))
	req.PAN = strings.ToUpper(strings.TrimSpace(req.PAN))
	req.ContactEmail = strings.TrimSpace(req.ContactEmail)
	// The owner phone is the merchant identity across the landing page, the app token and the phone
	// lookups (0197): write one canonical form (+91XXXXXXXXXX) so a "+91 98765 43210" submission and a
	// later "9876543210" sign-in are the same merchant. An unparseable number is rejected by the
	// per-source phone validation below.
	if normalized := normalizeIndianPhone(req.ContactPhone); normalized != "" {
		req.ContactPhone = normalized
	}
	req.Source = strings.TrimSpace(req.Source)
	if public {
		req.Source = "web"
	} else {
		if req.Source == "" {
			req.Source = "app"
		}
		if req.Source != "app" && req.Source != "web" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "source must be app or web")
			return
		}
	}

	if strings.TrimSpace(req.OwnerName) == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "owner name is required")
		return
	}
	if len(req.StateCode) != 2 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "state is invalid")
		return
	}
	// The gateway is the write authority for sellers.sellers.state_code: reject a code that is not
	// an active ISO 3166-2:IN state/UT rather than persisting an out-of-master value (e.g. "ZZ").
	stateOK, serr := h.repo.ValidStateCode(r.Context(), req.StateCode)
	if serr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !stateOK {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "state is invalid")
		return
	}
	// One account, one vendor (0149): the application carries exactly one shop. The multi-vendor
	// payload is kept for wire compatibility but more than one is rejected.
	if len(req.Vendors) == 0 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "one vendor is required")
		return
	}
	if len(req.Vendors) > 1 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "one account can own only one vendor")
		return
	}
	for i := range req.Vendors {
		v := &req.Vendors[i]
		v.App = strings.ToUpper(strings.TrimSpace(v.App))
		v.Name = strings.TrimSpace(v.Name)
		v.CategoryID = strings.TrimSpace(v.CategoryID)
		v.FSSAINumber = strings.TrimSpace(v.FSSAINumber)
		v.DrugLicenseNumber = strings.TrimSpace(v.DrugLicenseNumber)
		v.SubCategoryID = strings.TrimSpace(v.SubCategoryID)
		v.BankName = strings.TrimSpace(v.BankName)
		v.BankAccountNumber = strings.TrimSpace(v.BankAccountNumber)
		v.BankIFSC = strings.ToUpper(strings.TrimSpace(v.BankIFSC))
		v.BankBeneficiary = strings.TrimSpace(v.BankBeneficiary)
		v.Phone = strings.TrimSpace(v.Phone)
		v.Address = strings.TrimSpace(v.Address)
		v.OpenTime = strings.TrimSpace(v.OpenTime)
		v.CloseTime = strings.TrimSpace(v.CloseTime)
		if v.OpenTime == "" {
			v.OpenTime = "09:00"
		}
		if v.CloseTime == "" {
			v.CloseTime = "21:00"
		}
		if !validClock(v.OpenTime) || !validClock(v.CloseTime) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop hours must be HH:MM (24-hour)")
			return
		}
		if v.OpenTime == v.CloseTime {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop open and close time must differ")
			return
		}
		if v.Name == "" || !validCategory(v.App) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "each vendor needs a name and a valid app")
			return
		}
		if v.PlatformFeePct == 0 {
			v.PlatformFeePct = 10
		}
		if !validPlatformFee(v.App, v.PlatformFeePct) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "platform fee is outside the allowed range for this app")
			return
		}
		if !validLatLng(v.Latitude, v.Longitude) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "vendor shop location is invalid")
			return
		}
		// At least one shop-front picture per vendor. The landing page already requires one, and the
		// app matches it: an application that cannot show the shop is not reviewable.
		v.ShopPhotoIDs = dedupeIDs(v.ShopPhotoIDs)
		if len(v.ShopPhotoIDs) == 0 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "at least one shop picture is required for each shop")
			return
		}
		if len(v.ShopPhotoIDs) > maxShopPhotos {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "at most 5 shop pictures per shop")
			return
		}
		// Mart binds a shop to exactly one ROOT category ("Sell with us"): the catalog refuses every
		// product outside that root's leaves (0192), so both picks are mandatory and a leaf can never
		// stand in for the root.
		if v.App == "MART" {
			if v.CategoryID == "" {
				httpx.Fail(w, http.StatusBadRequest, "category_required", "pick the Mart category this shop will sell in")
				return
			}
			ok, err := h.repo.ValidRootCategoryID(r.Context(), v.App, v.CategoryID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !ok {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "category must be an active Mart category")
				return
			}
			if v.SubCategoryID == "" {
				httpx.Fail(w, http.StatusBadRequest, "sub_category_required", "pick the sub-category of the chosen Mart category")
				return
			}
		}
		if v.CategoryID != "" {
			ok, err := h.repo.ValidCategoryID(r.Context(), v.App, v.CategoryID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !ok {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "category is not an active category of this app")
				return
			}
		}
		// 0229: a FOOD shop picks several restaurant types (roots) and no leaf. Every id must be an
		// active FOOD root, the first one becomes seller_category_id — the single binding the Food
		// feed and every older read still use — and the leaf fields an older Food client sends are
		// dropped rather than stored, because a Food shop sells under roots now.
		if v.App == "FOOD" {
			ids := normalizeCategoryIDs(v.CategoryIDs)
			if len(ids) == 0 && v.CategoryID != "" {
				ids = []string{v.CategoryID}
			}
			if len(ids) == 0 {
				httpx.Fail(w, http.StatusBadRequest, "category_required", "pick at least one restaurant type this shop sells")
				return
			}
			ok, err := h.repo.ValidCategoryIDs(r.Context(), v.App, ids)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !ok {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "each restaurant type must be an active Food category")
				return
			}
			v.CategoryIDs = ids
			v.CategoryID = ids[0]
			v.SubCategoryID = ""
			v.SubCategoryIDs = nil
		} else {
			// The restaurant-type set belongs to a Food shop alone; a Mart/Pharma shop sells under
			// its one root and stays exactly as it registered.
			v.CategoryIDs = nil
		}
		// A sub-category needs its parent: reject a lone sub-category, then verify it is an active
		// child of the submitted category in the same app pool.
		if v.SubCategoryID != "" {
			if v.CategoryID == "" {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "sub-category requires a category")
				return
			}
			ok, err := h.repo.ValidSubCategoryID(r.Context(), v.App, v.SubCategoryID, v.CategoryID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !ok {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "sub-category is not an active sub-category of the chosen category")
				return
			}
		}
		// 0211: a shop may register under several leaves of the same root. Every id has to be an
		// active child of the submitted category, and the single field falls back to the first one so
		// an older client that sends only `subCategoryId` stores exactly one leaf.
		ids := normalizeSubCategoryIDs(v.SubCategoryIDs)
		if len(ids) == 0 && v.SubCategoryID != "" {
			ids = []string{v.SubCategoryID}
		}
		if len(ids) > 0 {
			if v.CategoryID == "" {
				httpx.Fail(w, http.StatusBadRequest, "sub_category_required", "a sub-category needs a category")
				return
			}
			ok, err := h.repo.ValidSubCategoryIDs(r.Context(), v.App, v.CategoryID, ids)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !ok {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "sub-category is not an active sub-category of the chosen category")
				return
			}
			v.SubCategoryIDs = ids
			v.SubCategoryID = ids[0]
		}
		if !validDietaryMode(v.DietaryMode) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "diet must be VEG, NON_VEG or BOTH")
			return
		}
		// Licences are optional at submission: an admin verifies them during review, and a vendor may
		// attach them later. If one part is supplied, require the number + certificate key + media asset
		// together — the review card previews the file by asset id, so a licence saved without one is a
		// licence the reviewer can never open.
		if v.FSSAINumber != "" || v.FSSAIFileKey != "" || v.FSSAIAssetID != "" {
			if v.FSSAINumber == "" || !isStorageKey(v.FSSAIFileKey) || !isStorageKey(v.FSSAIAssetID) {
				httpx.Fail(w, http.StatusBadRequest, "bad_request",
					"fssai number, certificate key and asset id are required together")
				return
			}
		}
		// PHARMA drug licence follows the same all-or-none rule (accepted for any app, but it is
		// semantically a pharmacy licence).
		if v.DrugLicenseNumber != "" || v.DrugLicenseFileKey != "" || v.DrugLicenseAssetID != "" {
			if v.DrugLicenseNumber == "" || !isStorageKey(v.DrugLicenseFileKey) || !isStorageKey(v.DrugLicenseAssetID) {
				httpx.Fail(w, http.StatusBadRequest, "bad_request",
					"drug licence number, certificate key and asset id are required together")
				return
			}
		}
		// A per-shop payout override must be complete when any field is supplied; mask the account
		// number so only the tail reaches Postgres.
		if v.BankName != "" || v.BankAccountNumber != "" || v.BankIFSC != "" || v.BankBeneficiary != "" {
			masked, ok := maskAccount(v.BankAccountNumber)
			if !ok || v.BankName == "" || !isIFSC(v.BankIFSC) || v.BankBeneficiary == "" {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop bank name, account number, ifsc and beneficiary are required together")
				return
			}
			v.BankAccountNumber = masked
		}
	}
	// New onboarding requires a district (migration 0047): district-scoped admin queues
	// (auth.CanActForSellerDistrict) fall back to state scope for a NULL-district row, so a
	// district-less seller would break district routing. The district must be in the active master
	// (admins.district_master → geo) and belong to the selected state. Legacy sellers created before
	// the rollout keep a NULL district and can still be edited (see edit).
	if req.DistrictCode == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "district is required")
		return
	}
	if !geo.IsValid(req.DistrictCode) {
		httpx.Fail(w, http.StatusBadRequest, "unknown_district", "unknown district code")
		return
	}
	if geo.StateForDistrict(req.DistrictCode) != req.StateCode {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "district does not belong to the selected state")
		return
	}
	if !validLatLng(req.Latitude, req.Longitude) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop location is invalid")
		return
	}
	if !public {
		if !req.OTPVerified {
			httpx.Fail(w, http.StatusBadRequest, "otp_required", "OTP verification is required before submission")
			return
		}
		if !auth.OTPSigned(r.Context(), req.ContactPhone) {
			httpx.Fail(w, http.StatusUnauthorized, "otp_unverified", "a Firebase ID token for this phone is required")
			return
		}
	} else {
		if !validPublicPhone(req.ContactPhone) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "a valid 10-digit contact number is required")
			return
		}
		for _, v := range req.Vendors {
			if !validPublicPhone(v.Phone) {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "each shop needs a valid 10-digit phone number")
				return
			}
		}
	}
	// GSTIN is optional for onboarding (small/unregistered shops); PAN + email remain required.
	if req.PAN == "" || !strings.Contains(req.ContactEmail, "@") {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "pan and contact email are required")
		return
	}
	if !panPattern.MatchString(req.PAN) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "PAN must be 10 characters (e.g. ABCDE1234F)")
		return
	}
	if req.GSTIN != "" && len(req.GSTIN) != 15 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "GSTIN must be 15 characters when provided")
		return
	}
	// Clickwrap: every agreement must be explicitly accepted. The timestamp/IP/account audit is
	// written below from server-observed values, never from the request body.
	if !req.TermsAccepted || !req.PartnerAgreementAccepted || !req.IPLicenseGranted {
		httpx.Fail(w, http.StatusBadRequest, "agreements_required",
			"accept the Terms of Service, Partner Agreement and IP licence before submitting")
		return
	}
	req.ContractTier = strings.ToUpper(strings.TrimSpace(req.ContractTier))
	tier, tierOK, terr := h.repo.ContractTier(r.Context(), req.ContractTier)
	if terr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !tierOK {
		httpx.Fail(w, http.StatusBadRequest, "invalid_contract_tier", "select a valid contract tier")
		return
	}
	// One shop phone and one contact email per shop account: a second submission for either — a
	// SHOP phone already held by a non-rejected shop, or a contact email already on a
	// PENDING_REVIEW / ACTIVE / SUSPENDED account — is the same shop, not a new one: answer with
	// the application it already holds so the owner is told where to look (the console, with their
	// sign-in) and the reviewer never sees the same shop twice. A contact email that already owns a
	// live portal login is refused before any row is written (login_email_in_use), so no seller row
	// nobody could sign in to is ever created. Since 0233 the OWNER phone is not a conflict: one
	// owner number may own many independent shops, each with its own shop phone and email. A
	// REJECTED row is not blocked — CreateExtended promotes it back to PENDING_REVIEW in place,
	// with the newly claimed KYC and shop media.
	shopPhone := req.ContactPhone
	if len(req.Vendors) > 0 && strings.TrimSpace(req.Vendors[0].Phone) != "" {
		shopPhone = req.Vendors[0].Phone
	}
	existingApp, found, ferr := h.repo.FindActiveConflict(r.Context(), shopPhone, req.ContactEmail)
	if ferr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if found && (public || existingApp.UserID != accountID) {
		h.writeApplicationConflict(w, r, existingApp, req.Source, "guard")
		return
	}
	// Every application carries the account-level bank + passbook: a second account under the same
	// owner number is its own account with its own payouts, so it cannot ride on another account's
	// reviewed bank.
	masked, ok := maskAccount(req.BankAccountNumber)
	if !ok || strings.TrimSpace(req.BankName) == "" ||
		!isIFSC(req.BankIFSC) || strings.TrimSpace(req.BankBeneficiary) == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "bank name, account number, a valid ifsc (e.g. HDFC0001234) and beneficiary are required")
		return
	}
	if !isStorageKey(req.PassbookFileKey) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "passbook document is required")
		return
	}
	bank := &BankAccount{
		BankName: strings.TrimSpace(req.BankName), AccountNumberMasked: masked,
		IFSC:            strings.ToUpper(strings.TrimSpace(req.BankIFSC)),
		BeneficiaryName: strings.TrimSpace(req.BankBeneficiary),
	}
	docs := []KycDocument{
		{DocType: "PASSBOOK", FileKey: strings.TrimSpace(req.PassbookFileKey), AssetID: strings.TrimSpace(req.PassbookAssetID)},
	}
	vendors := make([]VendorSeed, 0, len(req.Vendors))
	for _, v := range req.Vendors {
		photos := make([]ShopPhoto, 0, len(v.ShopPhotoIDs))
		for _, id := range v.ShopPhotoIDs {
			photos = append(photos, ShopPhoto{AssetID: id})
		}
		vendors = append(vendors, VendorSeed{
			Name: v.Name, App: v.App, StateCode: req.StateCode, Address: v.Address, Phone: v.Phone,
			Hours: v.Hours, OpenTime: v.OpenTime, CloseTime: v.CloseTime,
			Latitude: v.Latitude, Longitude: v.Longitude, PlatformFeePct: v.PlatformFeePct,
			SellerCategoryID: v.CategoryID, SellerSubCategoryID: v.SubCategoryID, FSSAINumber: v.FSSAINumber,
			SellerCategoryIDs:    v.CategoryIDs,
			SellerSubCategoryIDs: v.SubCategoryIDs,
			DietaryMode:          strings.ToUpper(strings.TrimSpace(v.DietaryMode)),
			FSSAICertKey:         strings.TrimSpace(v.FSSAIFileKey), FSSAICertAssetID: strings.TrimSpace(v.FSSAIAssetID),
			DrugLicenseNumber: v.DrugLicenseNumber, DrugLicenseCertKey: strings.TrimSpace(v.DrugLicenseFileKey),
			DrugLicenseCertAssetID: strings.TrimSpace(v.DrugLicenseAssetID),
			PharmacistName:         strings.TrimSpace(v.PharmacistName),
			PharmacistRegNo:        strings.TrimSpace(v.PharmacistRegNo),
			ShopPhotos:             photos,
			BankName:               v.BankName, BankAccountNumber: v.BankAccountNumber, BankIFSC: v.BankIFSC,
			BankBeneficiary: v.BankBeneficiary,
		})
	}
	now := time.Now().UTC().Format(time.RFC3339)
	ipHash := shortHash(clientIP(r))

	seller := Seller{
		OwnerName: req.OwnerName,
		GSTIN:     req.GSTIN, PAN: req.PAN, BusinessAddress: req.BusinessAddress,
		ContactPhone: req.ContactPhone, ContactEmail: req.ContactEmail, StateCode: req.StateCode,
		DistrictCode: req.DistrictCode,
		Source:       req.Source,
		Latitude:     req.Latitude, Longitude: req.Longitude,
		TermsAcceptedAt:              now,
		TermsAcceptedIP:              ipHash,
		TermsAcceptedAccountID:       accountID,
		PartnerAgreementAcceptedAt:   now,
		PartnerAgreementAcceptedIP:   ipHash,
		PartnerAgreementAcceptedAcct: accountID,
		IPLicenseGrantedAt:           now,
		IPLicenseGrantedIP:           ipHash,
		IPLicenseGrantedAccountID:    accountID,
		ContractTier:                 tier.TierCode,
		RateCardVersion:              tier.RateCardVersion,
		CommissionPct:                tier.CommissionPct,
		SettlementTerms:              tier.SettlementTerms,
	}
	validator := h.compliance
	if validator == nil {
		validator = FormatComplianceValidator{}
	}
	report := validator.Validate(r.Context(), ComplianceInput{Seller: seller, Bank: bank, Vendors: vendors})
	seller.ComplianceStatus = report.Status
	seller.ComplianceNote = report.Note
	s, err := h.repo.CreateExtended(r.Context(), accountID, seller, bank, docs, vendors, report.Checks, h.photos)
	if err != nil {
		logSellerPersistenceError(r, "create", err)
		// A shop photo that can no longer be claimed is not a server fault: the merchant re-uploads
		// it. It is its own code so the form can drop the dead references and retry, instead of
		// resubmitting the same ids that will fail again.
		if errors.Is(err, contracts.ErrPhotoNotClaimable) {
			httpx.Fail(w, http.StatusConflict, "shop_photo_unavailable",
				"one or more shop photos could not be attached — re-upload them and submit again")
			return
		}
		// A unique index means this merchant already holds an application the guard could not see
		// (a concurrent submit, or a status that guard does not read). The app keeps the machine
		// codes its own screen maps; the public form gets the duplicate card it can act on, naming
		// the field the index collided on rather than "could not create seller".
		if field, taken := conflictField(err); taken {
			if public {
				h.writeApplicationConflict(w, r, h.indexedConflict(r, req, field), req.Source, "index")
				return
			}
			if field == "shop_phone" {
				httpx.Fail(w, http.StatusConflict, "phone_taken", "another shop already uses this phone number")
				return
			}
			httpx.Fail(w, http.StatusConflict, "email_taken", "a seller application with this contact email already exists")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "seller_create_failed", "could not create seller")
		return
	}

	h.log(r, "SELLER_CREATE", s.SellerID, nil, redactSeller(s))
	h.notifyAdminsOfApplication(r.Context(), s)
	httpx.JSON(w, http.StatusCreated, s)
}

// notifyAdminsOfApplication nudges Super Admins that a new onboarding application awaits review.
// Best-effort: the application is already committed and a notification hiccup never fails the submit.
func (h *Handler) notifyAdminsOfApplication(ctx context.Context, s Seller) {
	if h.notifier == nil || h.admins == nil {
		return
	}
	ids, err := h.admins.ActiveSuperAdminIDs(ctx)
	if err != nil {
		slog.Warn("sellers: admin audience lookup failed", "seller_id", s.SellerID, "err", err)
		return
	}
	if len(ids) == 0 {
		return
	}
	// EnqueueManyInbox, not EnqueueMany: a portal admin holds no push token, and EnqueueMany skips
	// tokenless recipients before writing a row.
	if err := h.notifier.EnqueueManyInbox(ctx, ids, "SELLER_APPLICATION_SUBMITTED",
		"New seller application", s.OwnerName+" · "+s.ContactPhone,
		map[string]any{
			"sellerId": s.SellerID,
			"deepLink": "/admin/super/sellers/" + s.SellerID,
		}); err != nil {
		slog.Warn("sellers: admin application notification failed", "seller_id", s.SellerID, "err", err)
	}
}

func (h *Handler) setStatus(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	before, ok, err := h.repo.ByID(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), before.SellerID, before.DistrictCode, before.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	if !h.sellerVerticalAllowed(w, r, before) {
		return
	}
	if auth.Role(r.Context()) == auth.RoleSeller {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "sellers cannot change their own status")
		return
	}
	var req setStatusRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Status = strings.ToUpper(strings.TrimSpace(req.Status))
	req.Reason = strings.TrimSpace(req.Reason)
	// An optional alternate sign-in address for this activation's login (0209). The application's
	// contact_email may already belong to another portal login — the one provisioning refusal an admin
	// can actually fix — so the activation mints on the address the admin picked instead. It shapes
	// this mint only: sellers.sellers.contact_email is never rewritten.
	req.LoginEmail = strings.TrimSpace(req.LoginEmail)
	if req.LoginEmail != "" && !validEmailAddress(req.LoginEmail) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid alternate login email")
		return
	}
	if !validSellerStatus(req.Status) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid seller status")
		return
	}
	// An open web enquiry has no KYC, so it can never be activated (or suspended — there is nothing
	// live to suspend). It may only become a pending application or be rejected; the enquiry queue
	// owns that decision (inquiry_admin.go), not the generic status endpoint.
	if before.Status == "INQUIRY" && !validInquiryTransition(req.Status) {
		httpx.Fail(w, http.StatusConflict, "invalid_transition",
			"an enquiry can only move to PENDING_REVIEW or REJECTED — review it from the enquiry queue")
		return
	}
	if len(req.Reason) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "reason is too long")
		return
	}
	// A failed compliance check blocks activation. Revalidate first so a corrected bank/profile
	// clears a stale FAILED verdict instead of blocking forever. PENDING is allowed because the
	// district admin's manual KYC review is the current verification path until a provider is linked.
	if req.Status == "ACTIVE" {
		fresh, rerr := h.revalidateCompliance(r.Context(), before)
		if rerr != nil {
			httpx.Fail(w, http.StatusInternalServerError, "compliance_unavailable", "could not revalidate compliance")
			return
		}
		before = fresh
		if before.ComplianceStatus == ComplianceFailed {
			note := before.ComplianceNote
			if note == "" {
				note = "compliance checks failed"
			}
			httpx.Fail(w, http.StatusConflict, "compliance_failed", "cannot activate: "+note)
			return
		}
	}
	// Activation mints the portal login, so an address that already belongs to another account is
	// answered BEFORE the approval commits: activating anyway would approve a seller whose login can
	// only be skipped, which is an ACTIVE account with nothing to sign in with. The 409 names the
	// account that owns the address, so the admin merges this shop into it, picks another login
	// email, or takes that login over — the three fixes, none of which a stranded row offers.
	if req.Status == "ACTIVE" && req.LoginEmail == "" && !req.ForceOverride {
		if conflict := h.loginCollision(r, before); conflict != nil {
			httpx.JSON(w, http.StatusConflict, conflict)
			return
		}
	}
	after, ok, err := h.repo.SetStatus(r.Context(), id, req.Status, req.Reason, h.actor(r))
	if err != nil {
		// 0207: a FOOD shop cannot go live without a valid 14-digit FSSAI, so activating an
		// account that owns one is refused as a readable conflict instead of a 500.
		if isFoodFssaiViolation(err) {
			httpx.Fail(w, http.StatusConflict, "fssai_required",
				"a Food shop on this account has no valid 14-digit FSSAI licence, so it cannot go live")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not update seller")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	afterMap := map[string]string{"status": after.Status}
	if req.Reason != "" {
		afterMap["reason"] = req.Reason
	}
	h.log(r, "SELLER_"+req.Status, id, map[string]string{"status": before.Status}, afterMap)
	resp := sellerResponse{Seller: after}
	if after.Status == "ACTIVE" {
		// The activation mints the portal login (0209). When it is refused — a missing contact email,
		// or one that already belongs to another login — the verdict is recorded on the account so the
		// seller is visible on the credentials board with a one-click retry instead of being stranded.
		// An alternate loginEmail mints on that address in the same request, so an admin who already
		// knows the contact address collides never needs the retry at all.
		resp.Credential = h.provisionLogin(r, after, req.LoginEmail, req.ForceOverride)
		state, reason := loginVerdict(resp.Credential)
		// `after` was read before the verdict was persisted, so the response carries the fresh state
		// itself (reason is empty once the login exists, which clears a stale block reason).
		resp.LoginState, resp.LoginBlockReason = state, reason
		if state != LoginStateProvisioned {
			h.log(r, "SELLER_LOGIN_SKIPPED", after.SellerID, nil, map[string]string{
				"status": after.Status, "reason": reason,
			})
		}
	}
	h.notifyStatus(r.Context(), after.SellerID, after.Status, req.Reason)
	httpx.JSON(w, http.StatusOK, resp)
}

type setStatusRequest struct {
	Status string `json:"status"`
	// Reason is an optional moderator note (e.g. a suspension/rejection reason). Persisted to the
	// rejection trail only on a REJECTED transition; always recorded in the audit entry.
	Reason string `json:"reason"`
	// LoginEmail is an optional alternate sign-in address for the ACTIVE activation's portal login
	// (0209), used when the application's contact email already belongs to another portal login. It is
	// applied to that one mint only — sellers.sellers.contact_email is never rewritten — and minting a
	// credential never sends a notification of its own.
	LoginEmail string `json:"loginEmail,omitempty"`
	// ForceOverride reassigns and resets the login that already owns the contact email instead of
	// refusing the activation (the superadmin's transfer, 0209). It is the deliberate alternative to
	// the login_email_conflict refusal, so it also skips that check — and it never applies to an admin
	// or staff login, which no seller may take over.
	ForceOverride bool `json:"forceOverride,omitempty"`
}

type platformFeeRequest struct {
	StoreID        string `json:"storeId"`
	PlatformFeePct int    `json:"platformFeePct"`
}

// updatePlatformFee lets an admin apply a fee to one VENDOR (directory.stores). The fee is a property
// of the shop (0069), so a storeId is required; validation uses the store's real app.
func (h *Handler) updatePlatformFee(w http.ResponseWriter, r *http.Request) {
	before, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	var req platformFeeRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	storeID := strings.TrimSpace(req.StoreID)
	if storeID == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId is required")
		return
	}
	_, app, owned, err := h.repo.StoreFeeForSeller(r.Context(), storeID, before.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not update platform fee")
		return
	}
	if !owned {
		httpx.Fail(w, http.StatusNotFound, "not_found", "vendor not found")
		return
	}
	if !validPlatformFee(app, req.PlatformFeePct) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "platform fee is outside the allowed range for this app")
		return
	}
	if _, err := h.repo.UpdateStorePlatformFee(r.Context(), before.SellerID, storeID, req.PlatformFeePct); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not update platform fee")
		return
	}
	after, ok, err := h.repo.ByID(r.Context(), before.SellerID)
	if err != nil || !ok {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not reload seller")
		return
	}
	h.log(r, "SELLER_PLATFORM_FEE", before.SellerID,
		map[string]string{"storeId": storeID},
		map[string]int{"platformFeePct": req.PlatformFeePct})
	httpx.JSON(w, http.StatusOK, map[string]any{
		"seller": after, "storeId": storeID, "platformFeePct": req.PlatformFeePct,
	})
}

// revalidateCompliance re-runs the compliance adapter against the current persisted application
// (profile + payout account + vendors) and stores the fresh verdict. Compliance is otherwise only
// computed at application creation, so a stale FAILED would permanently block activation even after
// the offending field (e.g. a bad payout IFSC) has been corrected.
func (h *Handler) revalidateCompliance(ctx context.Context, s Seller) (Seller, error) {
	var bank *BankAccount
	if b, found, err := h.repo.BankAccount(ctx, s.SellerID); err != nil {
		return Seller{}, err
	} else if found {
		bank = &b
	}
	vendors, err := h.repo.Vendors(ctx, s.SellerID)
	if err != nil {
		return Seller{}, err
	}
	seeds := make([]VendorSeed, 0, len(vendors))
	for _, v := range vendors {
		seeds = append(seeds, VendorSeed{App: v.App, FSSAINumber: v.FSSAINumber})
	}
	validator := h.compliance
	if validator == nil {
		validator = FormatComplianceValidator{}
	}
	report := validator.Validate(ctx, ComplianceInput{Seller: s, Bank: bank, Vendors: seeds})
	if err := h.repo.SaveCompliance(ctx, s.SellerID, report); err != nil {
		return Seller{}, err
	}
	s.ComplianceStatus = report.Status
	s.ComplianceNote = report.Note
	return s, nil
}

func (h *Handler) verifyKYC(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	// verifyKYC is the activation shortcut: it has no meaning for an enquiry, which has no KYC.
	if s.Status == "INQUIRY" {
		httpx.Fail(w, http.StatusConflict, "not_an_application",
			"an enquiry has no KYC to verify — move it to PENDING_REVIEW first")
		return
	}
	fresh, err := h.revalidateCompliance(r.Context(), s)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "compliance_unavailable", "could not revalidate compliance")
		return
	}
	s = fresh
	if s.ComplianceStatus == ComplianceFailed {
		note := s.ComplianceNote
		if note == "" {
			note = "compliance checks failed"
		}
		httpx.Fail(w, http.StatusConflict, "compliance_failed", "cannot activate: "+note)
		return
	}
	after, ok, err := h.repo.SetStatus(r.Context(), s.SellerID, "ACTIVE", "", h.actor(r))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not activate seller")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	h.log(r, "SELLER_VERIFY_KYC", s.SellerID,
		map[string]string{"status": s.Status},
		map[string]string{"status": after.Status})
	h.notifyStatus(r.Context(), after.SellerID, after.Status, "")
	// verifyKYC is the activation shortcut, so it mints the login exactly like setStatus does (0209):
	// a refused provisioning is recorded on the account and shows on the credentials board.
	credential := h.provisionLogin(r, after, "", false)
	if state, reason := loginVerdict(credential); state != LoginStateProvisioned {
		h.log(r, "SELLER_LOGIN_SKIPPED", after.SellerID, nil, map[string]string{
			"status": after.Status, "reason": reason,
		})
	}
	// Read the detail after the verdict is persisted, so it carries the fresh loginState.
	detail, _, _ := h.repo.DetailByID(r.Context(), after.SellerID)
	httpx.JSON(w, http.StatusOK, sellerDetailResponse{
		Detail:     detail,
		Credential: credential,
	})
}

// sellerResponse is a seller row plus the one-time credential minted when it is activated. The
// embedded Seller keeps the existing camelCase fields at the top level of the JSON object.
type sellerResponse struct {
	Seller
	Credential *contracts.SellerLogin `json:"credential,omitempty"`
}

// sellerDetailResponse is the admin review projection plus the activation credential.
type sellerDetailResponse struct {
	Detail
	Credential *contracts.SellerLogin `json:"credential,omitempty"`
}

// loginFailedReason is the verdict persisted when the provisioner itself errored (a storage/hash
// failure, not a refusal). It carries no PII and is retryable from POST /sellers/{id}/provision-login.
const loginFailedReason = "login provisioning failed"

// loginReassignedReason is the verdict recorded on the seller whose login a superadmin override
// reassigned to another account (0209): they no longer have a sign-in, so the credentials board
// lists them again as a seller that needs one.
const loginReassignedReason = "Login reassigned by super admin"

// loginVerdict maps a provisioning outcome onto the persisted sellers.sellers.login_state + its reason
// (0209). A nil credential means no provisioner is wired, so nothing was attempted.
func loginVerdict(c *contracts.SellerLogin) (state, reason string) {
	switch {
	case c == nil:
		return LoginStatePendingApproval, ""
	case !c.Skipped:
		return LoginStateProvisioned, ""
	case c.Reason == loginFailedReason:
		return LoginStateFailed, c.Reason
	default:
		return LoginStateSkipped, c.Reason
	}
}

// loginCollision is the 409 envelope an activation answers when the seller's own contact email already
// belongs to another portal login: it names the account that holds it (the shop name and how many shops
// it already runs, so the admin can merge into it) and the one action that fixes each case. nil means
// nothing collides, so the activation may proceed.
//
// A read failure is deliberately NOT a conflict: the provisioner then records the ordinary FAILED verdict
// after the approval, exactly as it did before this check existed, so a database hiccup never blocks an
// approval the admin meant to commit.
func (h *Handler) loginCollision(r *http.Request, s Seller) map[string]any {
	if h.logins == nil {
		return nil
	}
	ctx := r.Context()
	conflict, err := h.logins.CheckSellerLoginConflict(ctx, s.SellerID, s.ContactEmail)
	if err != nil {
		slog.WarnContext(ctx, "seller_login_collision_check_failed",
			"seller_id", s.SellerID, "error_type", fmt.Sprintf("%T", err))
		return nil
	}
	if !conflict.Skipped {
		return nil
	}
	existing := SellerIdentity{}
	if conflict.ExistingSellerID != "" {
		identity, ok, ierr := h.repo.Identity(ctx, conflict.ExistingSellerID)
		if ierr != nil {
			slog.WarnContext(ctx, "seller_login_collision_identity_failed",
				"seller_id", conflict.ExistingSellerID, "error_type", fmt.Sprintf("%T", ierr))
		} else if ok {
			existing = identity
		}
	}
	h.log(r, "SELLER_LOGIN_CONFLICT", s.SellerID, map[string]string{"status": s.Status},
		map[string]string{"existingSellerId": conflict.ExistingSellerID, "reason": conflict.Reason})
	return map[string]any{
		"code": "login_email_conflict",
		"error": "this contact email already has a portal login — merge this shop into that " +
			"account, use a different login email, or transfer that login to this seller",
		"reason":               conflict.Reason,
		"existingSellerId":     conflict.ExistingSellerID,
		"existingUserId":       conflict.ExistingUserID,
		"existingEmail":        conflict.Email,
		"existingBusinessName": existing.BusinessName,
		"existingStoreCount":   existing.StoreCount,
		"seller":               s,
	}
}

// provisionLogin creates (or reuses) the seller's portal login and records the verdict on the account
// (0209). overrideEmail replaces the application's contact email for the retry path, where that address
// already belongs to another portal login — the reason the automatic provisioning was skipped.
// forceOverride reassigns and resets that other seller's login instead of refusing (the superadmin's
// one-click override); the seller who lost it records the skip and the reassignment is audited.
// It is best-effort: a provisioning failure must never roll back an approval the admin already
// committed, so it is reported in the response instead. The temporary password is never logged.
func (h *Handler) provisionLogin(r *http.Request, s Seller, overrideEmail string, forceOverride bool) *contracts.SellerLogin {
	if h.logins == nil {
		return nil
	}
	email := strings.TrimSpace(overrideEmail)
	if email == "" {
		email = s.ContactEmail
	}
	ctx := r.Context()
	login, err := h.logins.ProvisionSellerLogin(ctx, s.SellerID, email, s.OwnerName, forceOverride)
	if err != nil {
		h.recordLoginState(ctx, s.SellerID, LoginStateFailed, loginFailedReason)
		return &contracts.SellerLogin{Skipped: true, Reason: loginFailedReason}
	}
	state, reason := loginVerdict(&login)
	h.recordLoginState(ctx, s.SellerID, state, reason)
	// A force override took that login away from the seller who owned it (0209): their account has
	// no sign-in any more, so it records the skip and the reassignment is audited on that row.
	if login.ReassignedFromSellerID != "" {
		h.recordLoginState(ctx, login.ReassignedFromSellerID, LoginStateSkipped, loginReassignedReason)
		h.log(r, "SELLER_LOGIN_REASSIGNED", login.ReassignedFromSellerID, nil, map[string]string{
			"loginReassignedTo": s.SellerID,
		})
	}
	// An EMPTY account shell's login was re-linked to this seller instead of refused: the merchant
	// keeps their sign-in, the shell is already retired (REJECTED + the skipped verdict), and the
	// re-link is audited on that shell so the board shows why it closed.
	if login.RelinkedFromSellerID != "" {
		h.log(r, "SELLER_LOGIN_RELINKED", login.RelinkedFromSellerID, nil, map[string]string{
			"loginRelinkedTo": s.SellerID,
		})
	}
	return &login
}

// recordLoginState persists the provisioning verdict so the credentials board can list an account that
// still has no login (0209). Best effort: the status change is already committed, so a write hiccup
// must never fail it — a retry records the verdict again.
func (h *Handler) recordLoginState(ctx context.Context, sellerID, state, reason string) {
	if err := h.repo.SaveLoginProvision(ctx, sellerID, state, reason); err != nil {
		slog.WarnContext(ctx, "seller_login_state_persist_failed",
			"seller_id", sellerID, "login_state", state, "error_type", fmt.Sprintf("%T", err))
	}
}

// provisionLoginRequest is the optional body of POST /sellers/{id}/provision-login. Email is the
// alternate login address, used when the application's own contact email already belongs to another
// portal login — the only refusal an admin can actually fix. ForceOverride is the superadmin's
// deliberate override of that collision: the other seller's login is reassigned to this seller and
// reset with a fresh password.
type provisionLoginRequest struct {
	Email string `json:"email"`
	// ForceOverride reassigns and resets a seller login that already owns the email (0209). It never
	// applies to an admin or staff login, so a seller can never take over an admin sign-in.
	ForceOverride bool `json:"forceOverride,omitempty"`
}

// sellerLoginResponse is the seller row plus the one-time credential a provisioning minted. A refused
// provisioning answers 409 instead (code login_skipped + the exact reason), after recording the verdict
// on the account, so the row's loginState/loginBlockReason say the same thing on the next read.
type sellerLoginResponse struct {
	Seller
	Credential *contracts.SellerLogin `json:"credential,omitempty"`
}

// provisionSellerLogin re-runs the login provisioner for an already-approved seller whose automatic
// provisioning was skipped or failed (0209), and records the fresh verdict on the account. It is the
// one-click recovery behind the "Provision Login" row action on /admin/super/credentials, so no seller
// is stranded without a sign-in because their contact email collided.
func (h *Handler) provisionSellerLogin(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	// Only an ACTIVE seller holds a login: a pending application has no approved account to sign in
	// to, and approving it provisions one on the way through setStatus.
	if s.Status != "ACTIVE" {
		httpx.Fail(w, http.StatusConflict, "not_active", "approve the seller before provisioning a login")
		return
	}
	var req provisionLoginRequest
	// The body is optional: an empty request retries with the application's own contact email.
	if err := httpx.Decode(r, &req); err != nil && !errors.Is(err, io.EOF) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	override := strings.TrimSpace(req.Email)
	if override != "" && !validEmailAddress(override) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "provide a valid alternate login email")
		return
	}
	credential := h.provisionLogin(r, s, override, req.ForceOverride)
	if credential == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "login_provisioning_unavailable",
			"login provisioning is not enabled on this deployment")
		return
	}
	state, reason := loginVerdict(credential)
	s.LoginState, s.LoginBlockReason = state, reason
	if credential.Skipped {
		// A refused provisioning is a readable conflict, never a silent success: the reason says why
		// (e.g. the address already has a login) and an alternate email fixes it. `code`/`error` are
		// the gateway's error envelope, so the console shows the verdict, not a bare status.
		h.log(r, "SELLER_LOGIN_SKIPPED", s.SellerID, nil, map[string]string{
			"reason": reason, "alternateEmail": strconv.FormatBool(override != ""),
			"forceOverride": strconv.FormatBool(req.ForceOverride),
		})
		conflict := map[string]any{
			"code":       "login_skipped",
			"error":      "no login was created: " + reason,
			"reason":     reason,
			"seller":     s,
			"credential": credential,
		}
		if credential.ExistingUserID != "" {
			// The address belongs to another seller's login, so it is the one refusal a superadmin
			// can override. Naming it in the conflict envelope is what lets the console offer that
			// one-click override; an admin or staff login names nobody and offers nothing.
			conflict["conflictingRole"] = auth.RoleSeller
			conflict["conflictingId"] = credential.ExistingUserID
		}
		httpx.JSON(w, http.StatusConflict, conflict)
		return
	}
	h.log(r, "SELLER_LOGIN_PROVISIONED", s.SellerID, nil, map[string]string{
		"created": strconv.FormatBool(credential.Created), "alternateEmail": strconv.FormatBool(override != ""),
		"reassigned": strconv.FormatBool(credential.ReassignedFromSellerID != ""),
	})
	httpx.JSON(w, http.StatusOK, sellerLoginResponse{Seller: s, Credential: credential})
}

type verifyDocRequest struct {
	Notes string `json:"notes"`
}

// mergeSellerInto moves every shop of {id} onto {targetSellerId} and retires {id}, so a merchant whose
// second application collided on the login email keeps ONE sign-in that already shows the new shop in its
// Store Switcher (POST /sellers/{id}/merge-into/{targetSellerId}). It is the recommended fix on the
// login-collision dialog, and like the force override it is Super Admin only: it moves a live shop under
// another merchant's account and retires the one it came from.
func (h *Handler) mergeSellerInto(w http.ResponseWriter, r *http.Request) {
	sourceID := chi.URLParam(r, "id")
	targetID := chi.URLParam(r, "targetSellerId")
	if auth.Role(r.Context()) != auth.RoleSuperAdmin {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "merging a seller is a super admin action")
		return
	}
	if sourceID == targetID {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a seller cannot be merged into itself")
		return
	}
	merged, ok, err := h.repo.MergeSellerInto(r.Context(), sourceID, targetID)
	if err != nil {
		logSellerPersistenceError(r, "merge", err)
		httpx.Fail(w, http.StatusInternalServerError, "seller_merge_failed", "could not merge the seller")
		return
	}
	if !ok {
		// Every refusal is the same 409: the two ids name what was asked, and the fix (pick an
		// approved, still-live target) is the same whether one account is gone, the target is
		// suspended or being purged, or the source is already retired.
		httpx.Fail(w, http.StatusConflict, "merge_not_allowed",
			"the merge needs two live sellers: the target must be approved and the source must not be retired or scheduled for deletion")
		return
	}
	h.log(r, "SELLER_MERGED", merged.SourceSellerID,
		map[string]string{"status": "MOVED"},
		map[string]string{
			"targetSellerId": merged.TargetSellerID,
			"storeCount":     strconv.Itoa(len(merged.StoreIDs)),
		})
	// The shops changed owner and published, so every cached console read of BOTH accounts is stale:
	// the whole sellers subtree (list, me, activity, credentials) plus each moved shop's own rows.
	h.cache.DelPrefix(r.Context(), cache.SellersPrefix)
	h.cache.DelPrefix(r.Context(), cache.SellerStoresPrefix())
	h.cache.DelPrefix(r.Context(), cache.SellerMenusPrefix())
	for _, storeID := range merged.StoreIDs {
		h.cache.Del(r.Context(), cache.Store(storeID))
		h.cache.Del(r.Context(), cache.StoreStatus(storeID))
	}
	httpx.JSON(w, http.StatusOK, merged)
}

func (h *Handler) verifyDoc(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	docType := strings.ToUpper(strings.TrimSpace(chi.URLParam(r, "docType")))
	if !validDocType(docType) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid document type")
		return
	}
	var req verifyDocRequest
	_ = httpx.Decode(r, &req)
	ok, err := h.repo.VerifyDoc(r.Context(), s.SellerID, docType, h.actor(r), strings.TrimSpace(req.Notes))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "kyc_update_failed", "could not verify document")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "kyc document not found")
		return
	}
	h.log(r, "KYC_VERIFY_"+docType, s.SellerID, nil, map[string]string{"docType": docType})
	detail, _, _ := h.repo.DetailByID(r.Context(), s.SellerID)
	httpx.JSON(w, http.StatusOK, detail)
}

type rejectRequest struct {
	Reason string `json:"reason"`
}

func (h *Handler) reject(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	var req rejectRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if len(req.Reason) < 4 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a rejection reason is required")
		return
	}
	after, ok, err := h.repo.Reject(r.Context(), s.SellerID, req.Reason, h.actor(r))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not reject seller")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	h.log(r, "SELLER_REJECTED", s.SellerID, map[string]string{"status": s.Status},
		map[string]string{"status": after.Status, "reason": req.Reason})
	h.notifyStatus(r.Context(), after.SellerID, after.Status, req.Reason)
	httpx.JSON(w, http.StatusOK, after)
}

// notifyStatus tells the applicant in-app when their onboarding status changes. It targets the auth
// user that owns the application (the account that applied from the app) AND the seller's owner
// portal logins (once provisioned), so the approval/rejection reaches whichever surface they use.
// Best-effort: the status is already committed, so a notification hiccup must never fail the action.
func (h *Handler) notifyStatus(ctx context.Context, sellerID, status, reason string) {
	if h.notifier == nil {
		return
	}
	var title, body string
	switch status {
	case "ACTIVE":
		title = "Your seller account is approved"
		body = "You can now start listing products and receiving orders."
	case "REJECTED":
		title = "Your seller application needs attention"
		body = "Your application was not approved."
		if reason != "" {
			body += " Reason: " + reason
		}
	case "SUSPENDED":
		title = "Your seller account is suspended"
		body = "Contact support for details."
	default:
		return
	}
	data := map[string]any{"status": status, "sellerId": sellerID}
	switch status {
	case "ACTIVE":
		data["url"] = "/seller/orders"
	case "REJECTED", "SUSPENDED":
		data["url"] = "/seller/stores"
	}
	// The applicant's own auth identity gets the durable inbox row.
	if userID, err := h.repo.UserID(ctx, sellerID); err == nil && userID != "" {
		_ = h.notifier.Enqueue(ctx, userID, "SELLER_"+status, title, body, data)
	}
	// The seller's provisioned portal login(s) (the seller app signs in with a portal JWT) get the
	// same alert via EnqueueSeller, keyed by the shops the account owns.
	if storeIDs, err := h.repo.StoreIDs(ctx, sellerID); err == nil && len(storeIDs) > 0 {
		_ = h.notifier.EnqueueSeller(ctx, storeIDs, "SELLER_"+status, title, body, data)
	}
}

type editSellerRequest struct {
	OwnerName         string   `json:"ownerName"`
	GSTIN             string   `json:"gstin"`
	PAN               string   `json:"pan"`
	BusinessAddress   string   `json:"businessAddress"`
	ContactPhone      string   `json:"contactPhone"`
	ContactEmail      string   `json:"contactEmail"`
	StateCode         string   `json:"stateCode"`
	DistrictCode      string   `json:"districtCode"`
	Latitude          *float64 `json:"latitude"`
	Longitude         *float64 `json:"longitude"`
	PassbookFileKey   string   `json:"passbookFileKey"`
	PassbookAssetID   string   `json:"passbookAssetId"`
	BankName          string   `json:"bankName"`
	BankAccountNumber string   `json:"bankAccountNumber"`
	BankIFSC          string   `json:"bankIfsc"`
	BankBeneficiary   string   `json:"bankBeneficiary"`
}

func (h *Handler) edit(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if auth.Role(r.Context()) != auth.RoleSeller || auth.SellerID(r.Context()) != id {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "only the seller can edit their application")
		return
	}
	var req editSellerRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.StateCode = strings.ToUpper(strings.TrimSpace(req.StateCode))
	req.DistrictCode = geo.Normalise(req.DistrictCode)
	req.GSTIN = strings.ToUpper(strings.TrimSpace(req.GSTIN))
	req.PAN = strings.ToUpper(strings.TrimSpace(req.PAN))
	if len(req.StateCode) != 2 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "state is invalid")
		return
	}
	stateOK, serr := h.repo.ValidStateCode(r.Context(), req.StateCode)
	if serr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !stateOK {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "state is invalid")
		return
	}
	if req.DistrictCode != "" {
		if !geo.IsValid(req.DistrictCode) {
			httpx.Fail(w, http.StatusBadRequest, "unknown_district", "unknown district code")
			return
		}
		if geo.StateForDistrict(req.DistrictCode) != req.StateCode {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "district does not belong to the selected state")
			return
		}
	}
	if !validLatLng(req.Latitude, req.Longitude) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop location is invalid")
		return
	}
	var bank *BankAccount
	if strings.TrimSpace(req.BankAccountNumber) != "" {
		masked, ok := maskAccount(req.BankAccountNumber)
		if !ok || !isIFSC(req.BankIFSC) || strings.TrimSpace(req.BankBeneficiary) == "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "bank details are incomplete or the ifsc is not valid (e.g. HDFC0001234)")
			return
		}
		bank = &BankAccount{
			BankName: strings.TrimSpace(req.BankName), AccountNumberMasked: masked,
			IFSC:            strings.ToUpper(strings.TrimSpace(req.BankIFSC)),
			BeneficiaryName: strings.TrimSpace(req.BankBeneficiary),
		}
	}
	if req.PassbookFileKey != "" && !isStorageKey(req.PassbookFileKey) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "passbook document is invalid")
		return
	}
	docs := []KycDocument{}
	if req.PassbookFileKey != "" {
		docs = append(docs, KycDocument{
			DocType: "PASSBOOK", FileKey: strings.TrimSpace(req.PassbookFileKey),
			AssetID: strings.TrimSpace(req.PassbookAssetID),
		})
	}
	after, changes, err := h.repo.EditRequest(r.Context(), id, Seller{
		OwnerName: req.OwnerName,
		GSTIN:     req.GSTIN, PAN: req.PAN, BusinessAddress: req.BusinessAddress,
		ContactPhone: req.ContactPhone, ContactEmail: strings.TrimSpace(req.ContactEmail),
		StateCode: req.StateCode, DistrictCode: req.DistrictCode,
		Latitude: req.Latitude, Longitude: req.Longitude,
	}, bank, docs, h.actor(r))
	if err != nil {
		if errors.Is(err, ErrNotEditable) {
			httpx.Fail(w, http.StatusConflict, "not_editable", "only a rejected application can be edited")
			return
		}
		if errors.Is(err, ErrEmailTaken) {
			httpx.Fail(w, http.StatusConflict, "email_taken", "a seller application with this contact email already exists")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not update application")
		return
	}
	h.log(r, "SELLER_RESUBMIT", id, nil, map[string]any{"changedFields": redactHistory(changes)})
	if _, err := h.revalidateCompliance(r.Context(), after); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not revalidate compliance")
		return
	}
	httpx.JSON(w, http.StatusOK, after)
}

// editProfileRequest is a partial PATCH body. Pointer fields distinguish "not provided" (leave
// unchanged) from a zero value, so editing only the phone never clears the stored GSTIN/PAN/address.
// contactEmail is admin-only: it is the account's sign-in identity and must be free across roles.
type editProfileRequest struct {
	OwnerName       *string `json:"ownerName"`
	GSTIN           *string `json:"gstin"`
	PAN             *string `json:"pan"`
	BusinessAddress *string `json:"businessAddress"`
	ContactPhone    *string `json:"contactPhone"`
	ContactEmail    *string `json:"contactEmail"`
}

func trimmedPtr(v *string) *string {
	if v == nil {
		return nil
	}
	t := strings.TrimSpace(*v)
	return &t
}

func upperPtr(v *string) *string {
	if v == nil {
		return nil
	}
	t := strings.ToUpper(strings.TrimSpace(*v))
	return &t
}

// editProfile updates a seller's editable business profile. A seller may only edit their own row; an
// admin may edit a seller in their district/state scope. A seller's KYC-bearing change (GSTIN/PAN/
// address) re-enters PENDING_REVIEW so it is re-verified; an admin edit is trusted as-is.
func (h *Handler) editProfile(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	requeue := auth.Role(r.Context()) == auth.RoleSeller
	if requeue {
		if auth.SellerID(r.Context()) != id {
			httpx.Fail(w, http.StatusForbidden, "forbidden", "only the seller can edit their profile")
			return
		}
	} else {
		s, ok, err := h.repo.ByID(r.Context(), id)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
			return
		}
		if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
			return
		}
	}
	var req editProfileRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	patch := ProfilePatch{
		OwnerName:       trimmedPtr(req.OwnerName),
		GSTIN:           upperPtr(req.GSTIN),
		PAN:             upperPtr(req.PAN),
		BusinessAddress: trimmedPtr(req.BusinessAddress),
		ContactPhone:    trimmedPtr(req.ContactPhone),
	}
	if req.ContactEmail != nil {
		// The contact email is the seller's sign-in identity: only an admin (super admin anywhere,
		// a district admin in scope) changes it, never the seller themselves.
		if auth.Role(r.Context()) == auth.RoleSeller {
			httpx.Fail(w, http.StatusForbidden, "forbidden", "only an admin can change the contact email")
			return
		}
		mail := strings.ToLower(strings.TrimSpace(*req.ContactEmail))
		if !validEmailAddress(mail) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "a valid contact email is required")
			return
		}
		patch.ContactEmail = &mail
	}
	if patch.OwnerName == nil && patch.GSTIN == nil && patch.PAN == nil &&
		patch.BusinessAddress == nil && patch.ContactPhone == nil && patch.ContactEmail == nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "no changes provided")
		return
	}
	if patch.OwnerName != nil && *patch.OwnerName == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "an owner name is required")
		return
	}
	after, ok, err := h.repo.UpdateProfile(r.Context(), id, patch, h.actor(r), requeue)
	if err != nil {
		var taken *EmailTakenByRoleError
		if errors.As(err, &taken) {
			failEmailBelongsToOtherRole(w, taken.Conflict)
			return
		}
		if errors.Is(err, ErrEmailTaken) {
			httpx.Fail(w, http.StatusConflict, "email_taken", "a seller application with this contact email already exists")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not update profile")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	if patch.ContactEmail != nil && h.cache != nil {
		// The login this seller signs in with moved, so every cached seller read (detail,
		// credentials board, login status) is stale.
		h.cache.DelPrefix(r.Context(), cache.SellersPrefix)
	}
	h.log(r, "SELLER_PROFILE_UPDATE", id, nil, redactSeller(after))
	// GSTIN/PAN/address feed the compliance checks; recompute so a corrected identifier clears a
	// stale FAILED verdict instead of blocking activation forever.
	if _, err := h.revalidateCompliance(r.Context(), after); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "seller_update_failed", "could not revalidate compliance")
		return
	}
	httpx.JSON(w, http.StatusOK, after)
}

// getNotificationPreferences returns the signed-in seller's alert preferences (all-on by default).
func (h *Handler) getNotificationPreferences(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	prefs, err := h.repo.GetNotificationPreferences(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "preferences_unavailable", "notification preferences unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, prefs)
}

type notificationPreferencesRequest struct {
	NewOrder  bool `json:"newOrder"`
	LowStock  bool `json:"lowStock"`
	SLABreach bool `json:"slaBreach"`
	Campaigns bool `json:"campaigns"`
}

// putNotificationPreferences stores the signed-in seller's alert preferences.
func (h *Handler) putNotificationPreferences(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	var req notificationPreferencesRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	prefs, err := h.repo.UpsertNotificationPreferences(r.Context(), sellerID, NotificationPreferences{
		NewOrder: req.NewOrder, LowStock: req.LowStock, SLABreach: req.SLABreach, Campaigns: req.Campaigns,
	})
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "preferences_update_failed", "could not update notification preferences")
		return
	}
	h.log(r, "NOTIFICATION_PREFS_UPDATE", sellerID, nil, prefs)
	httpx.JSON(w, http.StatusOK, prefs)
}

// getPayoutCycle returns the signed-in seller's payout cadence for the settings screen.
func (h *Handler) getPayoutCycle(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	cycle, err := h.repo.GetPayoutCycle(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payout_cycle_unavailable", "payout cycle unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"payoutCycle": cycle})
}

type payoutCycleRequest struct {
	PayoutCycle string `json:"payoutCycle"`
}

// putPayoutCycle stores the seller's chosen payout cadence (WEEKLY | MONTHLY).
func (h *Handler) putPayoutCycle(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	var req payoutCycleRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	cycle := strings.ToUpper(strings.TrimSpace(req.PayoutCycle))
	if cycle != "WEEKLY" && cycle != "MONTHLY" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "payoutCycle must be WEEKLY or MONTHLY")
		return
	}
	if err := h.repo.SetPayoutCycle(r.Context(), sellerID, cycle); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "payout_cycle_update_failed", "could not update payout cycle")
		return
	}
	h.log(r, "PAYOUT_CYCLE_UPDATE", sellerID, nil, map[string]string{"payoutCycle": cycle})
	httpx.JSON(w, http.StatusOK, map[string]string{"payoutCycle": cycle})
}

// listSubUsers returns the signed-in seller's staff roster.
func (h *Handler) listSubUsers(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	users, err := h.repo.ListSubUsers(r.Context(), sellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sub_users_unavailable", "sub-users unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, users)
}

type inviteSubUserRequest struct {
	// SellerID is accepted for wire compatibility with the portal; the real scope is the JWT.
	SellerID string `json:"sellerId"`
	Name     string `json:"name"`
	Email    string `json:"email"`
	Role     string `json:"role"`
}

// subUserInviteResponse is the roster row plus the one-time accept token (returned only on create /
// resend; it is never projected by list).
type subUserInviteResponse struct {
	SubUser
	InviteToken string `json:"inviteToken"`
}

// inviteSubUser adds a PENDING_INVITE staff row scoped to the signed-in seller and returns the
// one-time accept token for the seller to share.
func (h *Handler) inviteSubUser(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	var req inviteSubUserRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	req.Email = strings.TrimSpace(req.Email)
	req.Role = strings.ToUpper(strings.TrimSpace(req.Role))
	if req.Name == "" || len(req.Name) > 120 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a name is required")
		return
	}
	if !validEmailAddress(req.Email) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a valid email is required")
		return
	}
	if req.Role != "STAFF" && req.Role != "VIEWER" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "role must be STAFF or VIEWER")
		return
	}
	// Reject an email that already has a portal login up front (the accept step would fail otherwise).
	if h.subUsers != nil {
		if inUse, err := h.subUsers.EmailInUse(r.Context(), req.Email); err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "sub_user_create_failed", "could not invite sub-user")
			return
		} else if inUse {
			httpx.Fail(w, http.StatusConflict, "email_in_use", "that email already has a portal login")
			return
		}
	}
	u, token, err := h.repo.InviteSubUser(r.Context(), sellerID, req.Name, req.Email, req.Role, h.actor(r))
	if err != nil {
		if errors.Is(err, ErrSubUserExists) {
			httpx.Fail(w, http.StatusConflict, "sub_user_exists", "a sub-user with this email already exists")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "sub_user_create_failed", "could not invite sub-user")
		return
	}
	h.log(r, "SUBUSER_INVITE", u.SubUserID, nil, map[string]string{"emailHash": shortEmailHash(u.Email), "role": u.Role})
	httpx.JSON(w, http.StatusCreated, subUserInviteResponse{SubUser: u, InviteToken: token})
}

// resendSubUserInvite rotates the accept token + expiry for a still-pending invite.
func (h *Handler) resendSubUserInvite(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	id := chi.URLParam(r, "id")
	u, token, err := h.repo.ResendSubUserInvite(r.Context(), sellerID, id)
	if err != nil {
		if errors.Is(err, ErrSubUserNotPending) {
			httpx.Fail(w, http.StatusConflict, "invite_not_pending", "this invite can no longer be resent")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "sub_user_resend_failed", "could not resend the invite")
		return
	}
	h.log(r, "SUBUSER_INVITE_RESEND", id, nil, map[string]string{"role": u.Role})
	httpx.JSON(w, http.StatusOK, subUserInviteResponse{SubUser: u, InviteToken: token})
}

type acceptSubUserRequest struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

// acceptSubUserInvite consumes a one-time invite token, mints the scoped staff credential with the
// invitee's chosen password and activates the roster row. Public: the invitee has no session yet.
func (h *Handler) acceptSubUserInvite(w http.ResponseWriter, r *http.Request) {
	if h.subUsers == nil {
		httpx.Fail(w, http.StatusServiceUnavailable, "sub_user_accept_unavailable", "sub-user invites are not enabled")
		return
	}
	var req acceptSubUserRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Token = strings.TrimSpace(req.Token)
	if req.Token == "" || req.Password == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "token and password are required")
		return
	}
	u, ok, err := h.repo.SubUserByInviteToken(r.Context(), req.Token)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sub_user_accept_failed", "could not accept the invite")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusBadRequest, "invite_invalid", "this invite link is invalid or has expired")
		return
	}
	result, err := h.subUsers.CreateSubUserLogin(r.Context(), contracts.SubUserLogin{
		SellerID:    u.SellerID,
		SubUserID:   u.SubUserID,
		Email:       u.Email,
		DisplayName: u.Name,
		Password:    req.Password,
		SubRole:     u.Role,
	})
	if err != nil {
		switch {
		case errors.Is(err, contracts.ErrWeakPassword):
			httpx.Fail(w, http.StatusBadRequest, "weak_password", "use at least 12 characters and avoid common passwords")
		case errors.Is(err, contracts.ErrSubUserEmailInUse):
			httpx.Fail(w, http.StatusConflict, "email_in_use", "that email already has a portal login")
		default:
			httpx.Fail(w, http.StatusInternalServerError, "sub_user_accept_failed", "could not accept the invite")
		}
		return
	}
	active, ok, err := h.repo.AcceptSubUserInvite(r.Context(), req.Token, result.UserID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sub_user_accept_failed", "could not accept the invite")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusConflict, "invite_invalid", "this invite link has already been used or expired")
		return
	}
	h.log(r, "SUBUSER_ACCEPT", active.SubUserID, nil, map[string]string{"role": active.Role})
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true, "email": result.Email})
}

// revokeSubUser marks a seller's sub-user REVOKED and deactivates its portal credential.
func (h *Handler) revokeSubUser(w http.ResponseWriter, r *http.Request) {
	sellerID := auth.SellerID(r.Context())
	if sellerID == "" {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "no seller scope on this account")
		return
	}
	id := chi.URLParam(r, "id")
	_, ok, err := h.repo.RevokeSubUser(r.Context(), sellerID, id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sub_user_revoke_failed", "could not revoke sub-user")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "sub-user not found")
		return
	}
	// Deactivate the linked credential + revoke its sessions (no-op when the invite was never accepted).
	if h.subUsers != nil {
		if err := h.subUsers.DeactivateSubUser(r.Context(), id); err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "sub_user_revoke_failed", "could not revoke sub-user")
			return
		}
	}
	h.log(r, "SUBUSER_REVOKE", id, nil, nil)
	httpx.JSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// validEmailAddress is a deliberately small shape check (the portal login is the real identity
// authority); it rejects empty/oversized values and anything without an @.
func validEmailAddress(v string) bool {
	if v == "" || len(v) > 254 {
		return false
	}
	at := strings.IndexByte(v, '@')
	return at > 0 && at < len(v)-1 && !strings.ContainsAny(v, " \t\r\n")
}

// emailConflictRoleLabel is the human name of the role that owns a conflicting address, worded
// exactly like the console's Role labels so both sides name the same account.
func emailConflictRoleLabel(role string) string {
	switch role {
	case "SUPER_ADMIN":
		return "Super Admin"
	case "SUPER_SUB_ADMIN":
		return "Super Assistant"
	case "SUPER_ZONAL_ADMIN":
		return "Super Zonal Admin"
	case "JILLA_ADMIN":
		return "Jilla Admin"
	case "JILLA_SUB_ADMIN":
		return "Jilla Assistant"
	case "DISTRICT_ADMIN":
		return "District Admin"
	case "DISTRICT_SUB_ADMIN":
		return "District Assistant"
	case "ZONAL_ADMIN":
		return "Zonal Admin"
	case "ZONAL_SUB_ADMIN":
		return "Zonal Assistant"
	case "SELLER":
		return "Seller"
	default:
		return "Admin"
	}
}

// failEmailBelongsToOtherRole writes the 409 a contact-email change answers when the address
// already belongs to another account. The envelope is structured (role, name, id) AND repeats the
// same three fields in `details`, so the console renders the inline warning from either.
func failEmailBelongsToOtherRole(w http.ResponseWriter, conflict EmailConflict) {
	role := emailConflictRoleLabel(conflict.Role)
	owner := role
	if name := strings.TrimSpace(conflict.Name); name != "" {
		owner = role + " (" + name + ")"
	}
	message := "This email already belongs to a " + owner + ". Enter a different email."
	httpx.JSON(w, http.StatusConflict, map[string]any{
		"code":         EmailBelongsToOtherRoleCode,
		"error":        message,
		"message":      message,
		"conflictRole": conflict.Role,
		"conflictName": conflict.Name,
		"conflictId":   conflict.ID,
		"details": map[string]string{
			"conflictRole": conflict.Role,
			"conflictName": conflict.Name,
			"conflictId":   conflict.ID,
		},
	})
}

// shortEmailHash returns a stable 64-bit hex prefix of an email for audit logs (never raw PII).
func shortEmailHash(v string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(v))))
	return hex.EncodeToString(sum[:8])
}

// listSellerFeeChangeRequests returns the caller's own history (seller, or an admin with scope).
func (h *Handler) listSellerFeeChangeRequests(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	s, ok, err := h.repo.ByID(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	items, err := h.repo.ListSellerFeeChangeRequests(r.Context(), s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "requests_unavailable", "fee-change requests unavailable")
		return
	}
	if items == nil {
		items = []FeeChangeRequest{}
	}
	httpx.JSON(w, http.StatusOK, items)
}

// listFeeChangeRequests returns the review queue: a district admin sees their district, a super
// admin sees everything (optionally filtered by ?district= / ?status=).
func (h *Handler) listFeeChangeRequests(w http.ResponseWriter, r *http.Request) {
	districtCode := geo.Normalise(r.URL.Query().Get("district"))
	stateCode := ""
	if auth.Role(r.Context()) == auth.RoleDistrictAdmin {
		if d := auth.DistrictCode(r.Context()); d != "" {
			districtCode = d
		} else {
			stateCode = auth.StateCode(r.Context())
		}
	}
	status := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status")))
	items, err := h.repo.ListFeeChangeRequests(r.Context(), districtCode, stateCode, status)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "requests_unavailable", "fee-change requests unavailable")
		return
	}
	if items == nil {
		items = []FeeChangeRequest{}
	}
	if allowed := auth.AllowedVerticals(r.Context()); allowed != nil {
		filtered := items[:0]
		for _, it := range items {
			apps, appErr := h.repo.SellerApps(r.Context(), it.SellerID)
			if appErr != nil {
				httpx.Fail(w, http.StatusInternalServerError, "requests_unavailable", "fee-change requests unavailable")
				return
			}
			if auth.AllowsVertical(r.Context(), apps...) {
				filtered = append(filtered, it)
			}
		}
		items = filtered
	}
	httpx.JSON(w, http.StatusOK, items)
}

type reviewFeeRequestBody struct {
	Reason string `json:"reason"`
	Note   string `json:"note"`
}

func (h *Handler) approveFeeChangeRequest(w http.ResponseWriter, r *http.Request) {
	f, ok := h.adminFeeRequest(w, r)
	if !ok {
		return
	}
	var req reviewFeeRequestBody
	_ = httpx.Decode(r, &req)
	seller, approved, ok, err := h.repo.ApproveFeeChangeRequest(r.Context(), f.RequestID, h.actor(r), strings.TrimSpace(req.Note))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "request_update_failed", "could not approve the request")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusConflict, "not_pending", "request is not pending")
		return
	}
	h.log(r, "SELLER_PLATFORM_FEE_APPROVED", f.SellerID,
		map[string]int{"platformFeePct": f.CurrentFeePct},
		map[string]int{"platformFeePct": f.RequestedFeePct})
	httpx.JSON(w, http.StatusOK, map[string]any{"request": approved, "seller": seller})
}

func (h *Handler) rejectFeeChangeRequest(w http.ResponseWriter, r *http.Request) {
	f, ok := h.adminFeeRequest(w, r)
	if !ok {
		return
	}
	var req reviewFeeRequestBody
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if len(req.Reason) < 4 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a rejection reason is required")
		return
	}
	rejected, ok, err := h.repo.RejectFeeChangeRequest(r.Context(), f.RequestID, h.actor(r), req.Reason)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "request_update_failed", "could not reject the request")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusConflict, "not_pending", "request is not pending")
		return
	}
	h.log(r, "SELLER_PLATFORM_FEE_REJECTED", f.SellerID,
		map[string]int{"requestedFeePct": f.RequestedFeePct}, map[string]string{"reason": req.Reason})
	httpx.JSON(w, http.StatusOK, rejected)
}

// adminFeeRequest resolves a pending request and enforces the admin's district/state scope.
func (h *Handler) adminFeeRequest(w http.ResponseWriter, r *http.Request) (FeeChangeRequest, bool) {
	f, ok, err := h.repo.FeeChangeRequestByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "requests_unavailable", "fee-change requests unavailable")
		return FeeChangeRequest{}, false
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "request not found")
		return FeeChangeRequest{}, false
	}
	s, ok, err := h.repo.ByID(r.Context(), f.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return FeeChangeRequest{}, false
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "request not found")
		return FeeChangeRequest{}, false
	}
	if !auth.CanActForSellerDistrict(r.Context(), f.SellerID, f.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "request not found")
		return FeeChangeRequest{}, false
	}
	if !h.sellerVerticalAllowed(w, r, s) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "request not found")
		return FeeChangeRequest{}, false
	}
	return f, true
}

/* ------------------- detail change requests (0212) ------------------------ */

// detailChangeRequestInput is one seller-filed change. Every field is declared because
// httpx.Decode rejects a key the struct does not name, and the type decides which are read.
type detailChangeRequestInput struct {
	RequestType string `json:"requestType"`
	StoreID     string `json:"storeId"`
	SellerNote  string `json:"sellerNote"`
	// BANK_ACCOUNT
	BankName            string `json:"bankName"`
	AccountNumberMasked string `json:"accountNumberMasked"`
	IFSC                string `json:"ifsc"`
	BeneficiaryName     string `json:"beneficiaryName"`
	UPIID               string `json:"upiId"`
	// COD_SETTINGS
	AcceptsCOD *bool `json:"acceptsCod"`
	// SHOP_DETAILS
	ShopName     string `json:"shopName"`
	ShopAddress  string `json:"shopAddress"`
	ShopPhone    string `json:"shopPhone"`
	OpenTime     string `json:"openTime"`
	CloseTime    string `json:"closeTime"`
	OwnerName    string `json:"ownerName"`
	ContactEmail string `json:"contactEmail"`
}

// validStoreClock reports whether s is a 24-hour HH:MM clock (the store window's own format).
func validStoreClock(s string) bool {
	if len(s) != 5 || s[2] != ':' {
		return false
	}
	h, errH := strconv.Atoi(s[:2])
	m, errM := strconv.Atoi(s[3:])
	return errH == nil && errM == nil && h >= 0 && h <= 23 && m >= 0 && m <= 59
}

// createSellerDetailChangeRequest files a PENDING bank / COD / shop-detail change for review. The
// current value is captured from the database, and 202 is returned (not 200): nothing is applied.
func (h *Handler) createSellerDetailChangeRequest(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.repo.ByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	// A seller may only file against their own account; an admin path is not offered here.
	if !ok || (auth.Role(r.Context()) != auth.RoleSuperAdmin && s.SellerID != auth.SellerID(r.Context())) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	var req detailChangeRequestInput
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	requestType := strings.ToUpper(strings.TrimSpace(req.RequestType))
	storeID := strings.TrimSpace(req.StoreID)
	note := strings.TrimSpace(req.SellerNote)
	if len(note) > 500 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "note must be 500 characters or fewer")
		return
	}
	payload := map[string]any{}
	switch requestType {
	case "BANK_ACCOUNT":
		bankName := strings.TrimSpace(req.BankName)
		masked := strings.TrimSpace(req.AccountNumberMasked)
		ifsc := strings.ToUpper(strings.TrimSpace(req.IFSC))
		beneficiary := strings.TrimSpace(req.BeneficiaryName)
		upi := strings.TrimSpace(req.UPIID)
		// Only a masked tail may be stored — the full number never reaches Postgres.
		if !strings.Contains(masked, "*") || !isIFSC(ifsc) || beneficiary == "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request",
				"provide a masked account number, a valid IFSC (e.g. HDFC0001234) and a beneficiary")
			return
		}
		if upi != "" && !isUPI(upi) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "UPI ID must look like name@bank")
			return
		}
		payload = map[string]any{
			"bankName": bankName, "accountNumberMasked": masked, "ifsc": ifsc,
			"beneficiaryName": beneficiary, "upiId": upi,
		}
	case "COD_SETTINGS":
		if storeID == "" || req.AcceptsCOD == nil {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId and acceptsCod are required")
			return
		}
		payload = map[string]any{"storeId": storeID, "acceptsCod": *req.AcceptsCOD}
	case "SHOP_DETAILS":
		openTime := strings.TrimSpace(req.OpenTime)
		closeTime := strings.TrimSpace(req.CloseTime)
		email := strings.TrimSpace(req.ContactEmail)
		if openTime != "" && !validStoreClock(openTime) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "openTime must be HH:MM")
			return
		}
		if closeTime != "" && !validStoreClock(closeTime) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "closeTime must be HH:MM")
			return
		}
		if openTime != "" && openTime == closeTime {
			httpx.Fail(w, http.StatusBadRequest, "bad_request",
				"opening and closing time must differ — that is what taking the shop off live is for")
			return
		}
		if email != "" && !validEmailAddress(email) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "enter a valid contact email")
			return
		}
		fields := map[string]string{
			"shopName": strings.TrimSpace(req.ShopName), "shopAddress": strings.TrimSpace(req.ShopAddress),
			"shopPhone": strings.TrimSpace(req.ShopPhone), "openTime": openTime, "closeTime": closeTime,
			"ownerName": strings.TrimSpace(req.OwnerName), "contactEmail": email,
		}
		for key, value := range fields {
			if value != "" {
				payload[key] = value
			}
		}
		if len(payload) == 0 {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "nothing to change")
			return
		}
		payload["storeId"] = storeID
	default:
		httpx.Fail(w, http.StatusBadRequest, "bad_request",
			"requestType must be BANK_ACCOUNT, COD_SETTINGS or SHOP_DETAILS")
		return
	}
	// A COD or shop-detail change names a shop: it must be this seller's own.
	if requestType != "BANK_ACCOUNT" {
		if storeID == "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId is required")
			return
		}
		owned, ownErr := h.repo.StoreOwnedBy(r.Context(), storeID, s.SellerID)
		if ownErr != nil {
			httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
			return
		}
		if !owned {
			httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
			return
		}
	}
	current, err := h.repo.CurrentDetailSnapshot(r.Context(), s.SellerID, storeID, requestType)
	if err != nil {
		if errors.Is(err, ErrStoreNotOwned) {
			httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	created, err := h.repo.CreateDetailChangeRequest(r.Context(), DetailChangeRequestInput{
		SellerID: s.SellerID, StoreID: storeID, RequestType: requestType,
		CurrentSnapshot: current, RequestedPayload: payload, SellerNote: note,
	})
	if err != nil {
		if errors.Is(err, ErrDetailRequestPending) {
			httpx.Fail(w, http.StatusConflict, "request_pending",
				"a change request for this field is already waiting for review")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "request_create_failed", "could not file the change request")
		return
	}
	h.log(r, "SELLER_CHANGE_REQUEST", s.SellerID, current, payload)
	httpx.JSON(w, http.StatusAccepted, created)
}

// listSellerDetailChangeRequests returns one seller's own change history, newest first.
func (h *Handler) listSellerDetailChangeRequests(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.repo.ByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	items, err := h.repo.ListSellerDetailChangeRequests(r.Context(), s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "requests_unavailable", "change requests unavailable")
		return
	}
	if items == nil {
		items = []SellerDetailChangeRequest{}
	}
	httpx.JSON(w, http.StatusOK, items)
}

// listAdminDetailChangeRequests is the Super Admin queue, optionally filtered by ?status=PENDING.
func (h *Handler) listAdminDetailChangeRequests(w http.ResponseWriter, r *http.Request) {
	items, err := h.repo.ListDetailChangeRequests(r.Context(),
		strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status"))))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "requests_unavailable", "change requests unavailable")
		return
	}
	if items == nil {
		items = []SellerDetailChangeRequest{}
	}
	if allowed := auth.AllowedVerticals(r.Context()); allowed != nil {
		filtered := items[:0]
		for _, it := range items {
			apps, appErr := h.repo.SellerApps(r.Context(), it.SellerID)
			if appErr != nil {
				httpx.Fail(w, http.StatusInternalServerError, "requests_unavailable", "change requests unavailable")
				return
			}
			if auth.AllowsVertical(r.Context(), apps...) {
				filtered = append(filtered, it)
			}
		}
		items = filtered
	}
	httpx.JSON(w, http.StatusOK, items)
}

// approveDetailChangeRequest applies the requested value and marks the request APPROVED.
func (h *Handler) approveDetailChangeRequest(w http.ResponseWriter, r *http.Request) {
	requestID := chi.URLParam(r, "requestId")
	var body reviewFeeRequestBody
	_ = httpx.Decode(r, &body)
	approved, ok, err := h.repo.ApproveDetailChangeRequest(r.Context(), requestID,
		h.actor(r), strings.TrimSpace(body.Note))
	if err != nil {
		if errors.Is(err, ErrStoreNotOwned) {
			httpx.Fail(w, http.StatusConflict, "store_not_owned", "the shop in this request is not owned by that seller")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "request_update_failed", "could not approve the request")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusConflict, "not_pending", "request is not pending")
		return
	}
	// The applied value moves a console read and the customer-facing shop row: drop both subtrees so
	// the seller and the shop list answer from the new value on the very next read.
	h.log(r, "SELLER_CHANGE_REQUEST_APPROVED", approved.SellerID,
		approved.CurrentSnapshot, approved.RequestedPayload)
	h.cache.DelPrefix(r.Context(), cache.SellersPrefix)
	h.cache.DelPrefix(r.Context(), cache.SellerStoresPrefix())
	if approved.StoreID != "" {
		h.cache.Del(r.Context(), cache.Store(approved.StoreID))
		h.cache.Del(r.Context(), cache.StoreStatus(approved.StoreID))
	}
	httpx.JSON(w, http.StatusOK, approved)
}

// rejectDetailChangeRequest marks a pending request REJECTED, leaving the live value untouched.
func (h *Handler) rejectDetailChangeRequest(w http.ResponseWriter, r *http.Request) {
	var body reviewFeeRequestBody
	if err := httpx.Decode(r, &body); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	reason := strings.TrimSpace(body.Reason)
	if len(reason) < 4 {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "a rejection reason is required")
		return
	}
	rejected, ok, err := h.repo.RejectDetailChangeRequest(r.Context(), chi.URLParam(r, "requestId"),
		h.actor(r), reason)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "request_update_failed", "could not reject the request")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusConflict, "not_pending", "request is not pending")
		return
	}
	h.log(r, "SELLER_CHANGE_REQUEST_REJECTED", rejected.SellerID,
		rejected.RequestedPayload, map[string]string{"reason": reason})
	httpx.JSON(w, http.StatusOK, rejected)
}

// storeApplicationRequest is the Super Admin adjustment of one shop's review (0192) and of its licence
// (0207): the Mart category binding, the per-shop verdict, and the shop's licence — the FOOD FSSAI
// pair, the MART registration certificate (kept in the same pair, 0068) or the PHARMA drug licence.
// The licence fields are optional pointers, so an adjustment that only sets a verdict leaves them as
// they are; a supplied number needs the certificate key it belongs to, and a certificate-only
// correction keeps the stored number.
type storeApplicationRequest struct {
	SellerCategoryID    *string `json:"sellerCategoryId"`
	SellerSubCategoryID *string `json:"sellerSubCategoryId"`
	ApprovalStatus      string  `json:"approvalStatus"`
	FSSAINumber         *string `json:"fssaiNumber"`
	FSSAIFileKey        *string `json:"fssaiFileKey"`
	FSSAIAssetID        *string `json:"fssaiAssetId"`
	DrugLicenseNumber   *string `json:"drugLicenseNumber"`
	DrugLicenseFileKey  *string `json:"drugLicenseFileKey"`
	DrugLicenseAssetID  *string `json:"drugLicenseAssetId"`
	PharmacistName      *string `json:"pharmacistName"`
	PharmacistRegNo     *string `json:"pharmacistRegNo"`
	// Address/Latitude/Longitude let "Set up your shop" fill in a shop address or map pin the
	// registration left empty (0232). Absent leaves the stored value alone.
	Address   *string  `json:"address"`
	Latitude  *float64 `json:"latitude"`
	Longitude *float64 `json:"longitude"`
}

// updateStoreApplication fixes a pending shop's Mart category binding, corrects its licence and/or
// approves it. Approving one shop publishes that shop; the account's other shops keep their own verdict.
func (h *Handler) updateStoreApplication(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	storeID := chi.URLParam(r, "storeId")
	before, ok, err := h.repo.ByID(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !h.sellerVerticalAllowed(w, r, before) {
		if !ok {
			httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		}
		return
	}
	// A seller may only adjust a shop of their own account; the path id is never a grant.
	if auth.Role(r.Context()) == auth.RoleSeller && auth.SellerID(r.Context()) != id {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "only the seller can edit their own shop")
		return
	}
	var req storeApplicationRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	var app string
	if a, found, err := h.repo.StoreApp(r.Context(), id, storeID); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	} else if found {
		app = a
	}
	if app == "" {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	upd := StoreApplicationUpdate{ApprovalStatus: strings.ToUpper(strings.TrimSpace(req.ApprovalStatus))}
	// 0232: the shop address and map pin "Set up your shop" fills in. A pin must be a real
	// coordinate pair; the handler never invents one.
	if req.Address != nil {
		upd.Address = strings.TrimSpace(*req.Address)
	}
	if req.Latitude != nil || req.Longitude != nil {
		if !validLatLng(req.Latitude, req.Longitude) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "shop location is invalid")
			return
		}
		upd.Latitude, upd.Longitude = req.Latitude, req.Longitude
	}
	switch upd.ApprovalStatus {
	case "", "PENDING_REVIEW", "ACTIVE", "REJECTED":
	default:
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid approval status")
		return
	}
	// 0207: the admin may correct a shop's licence like any other field — a FOOD FSSAI in the fssai_*
	// pair, a MART shop's registration certificate in that same pair (0068) or a PHARMA drug licence in
	// the drug_license_* pair. A supplied number needs the certificate key it belongs to, while a
	// correction that carries only the certificate keeps the stored number — that is what lets this page
	// replace an unreadable file without retyping its number. Only a FOOD shop's number carries the
	// 14-digit shape, which is the one the database check enforces when the shop goes live.
	if req.FSSAINumber != nil || req.FSSAIFileKey != nil || req.FSSAIAssetID != nil {
		number, fileKey, assetID := "", "", ""
		if req.FSSAINumber != nil {
			number = strings.TrimSpace(*req.FSSAINumber)
		}
		if app == "FOOD" && number != "" && !fssaiPattern.MatchString(number) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "the FSSAI number is 14 digits")
			return
		}
		if req.FSSAIFileKey != nil {
			fileKey = strings.TrimSpace(*req.FSSAIFileKey)
		}
		if fileKey != "" && !isStorageKey(fileKey) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "the licence certificate must be an uploaded file")
			return
		}
		if number != "" && fileKey == "" {
			// 0232: the setup screen fills in a licence number for a certificate it uploaded earlier,
			// so a number-only correction is allowed when the shop already holds its certificate. A
			// shop with neither is still refused — a number nobody can check is not a licence.
			hasCert, cerr := h.repo.StoreHasLicenceCert(r.Context(), id, storeID, false)
			if cerr != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !hasCert {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "the licence certificate is required with its number")
				return
			}
		}
		if req.FSSAIAssetID != nil {
			assetID = strings.TrimSpace(*req.FSSAIAssetID)
		}
		upd.FSSAINumber, upd.FSSAIFileKey, upd.FSSAIAssetID = number, fileKey, assetID
	}
	if req.DrugLicenseNumber != nil || req.DrugLicenseFileKey != nil || req.DrugLicenseAssetID != nil {
		number, fileKey, assetID := "", "", ""
		if req.DrugLicenseNumber != nil {
			number = strings.TrimSpace(*req.DrugLicenseNumber)
		}
		if req.DrugLicenseFileKey != nil {
			fileKey = strings.TrimSpace(*req.DrugLicenseFileKey)
		}
		if fileKey != "" && !isStorageKey(fileKey) {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "the drug licence certificate must be an uploaded file")
			return
		}
		if number != "" && fileKey == "" {
			hasCert, cerr := h.repo.StoreHasLicenceCert(r.Context(), id, storeID, true)
			if cerr != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !hasCert {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "the drug licence certificate is required with its number")
				return
			}
		}
		if req.DrugLicenseAssetID != nil {
			assetID = strings.TrimSpace(*req.DrugLicenseAssetID)
		}
		upd.DrugLicenseNumber, upd.DrugLicenseFileKey, upd.DrugLicenseAssetID = number, fileKey, assetID
	}
	if req.PharmacistName != nil || req.PharmacistRegNo != nil {
		name, reg := "", ""
		if req.PharmacistName != nil {
			name = strings.TrimSpace(*req.PharmacistName)
		}
		if req.PharmacistRegNo != nil {
			reg = strings.TrimSpace(*req.PharmacistRegNo)
		}
		if app != "PHARMA" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "pharmacist details apply only to a pharmacy")
			return
		}
		if name == "" || reg == "" {
			httpx.Fail(w, http.StatusBadRequest, "pharmacist_required", "pharmacist name and registration number are required")
			return
		}
		upd.PharmacistName, upd.PharmacistRegNo = name, reg
	}
	if req.SellerCategoryID != nil {
		categoryID := strings.TrimSpace(*req.SellerCategoryID)
		if categoryID != "" {
			rootOK, err := h.repo.ValidRootCategoryID(r.Context(), app, categoryID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !rootOK {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "category must be an active root category of this app")
				return
			}
			subCategoryID := ""
			if req.SellerSubCategoryID != nil {
				subCategoryID = strings.TrimSpace(*req.SellerSubCategoryID)
			}
			if subCategoryID == "" {
				httpx.Fail(w, http.StatusBadRequest, "sub_category_required", "pick a sub-category of the chosen category")
				return
			}
			subOK, err := h.repo.ValidSubCategoryID(r.Context(), app, subCategoryID, categoryID)
			if err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
				return
			}
			if !subOK {
				httpx.Fail(w, http.StatusBadRequest, "bad_request", "sub-category is not an active sub-category of the chosen category")
				return
			}
			upd.SellerCategoryID = &categoryID
			upd.SellerSubCategoryID = &subCategoryID
		}
	}
	after, found, err := h.repo.UpdateStoreApplication(r.Context(), id, storeID, upd)
	if err != nil {
		// 0207: approving a FOOD shop publishes it, which it cannot be without a valid FSSAI.
		if isFoodFssaiViolation(err) {
			httpx.Fail(w, http.StatusConflict, "fssai_required",
				"this Food shop has no valid 14-digit FSSAI licence, so it cannot be approved live")
			return
		}
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "store not found")
		return
	}
	h.log(r, "SELLER_STORE_REVIEW", id, nil, map[string]string{
		"storeId": storeID, "approvalStatus": upd.ApprovalStatus,
	})
	httpx.JSON(w, http.StatusOK, h.withPhotoURLs(after))
}

// adminSeller resolves the path seller and enforces admin role + state scope.

// sellerVerticalAllowed enforces district-admin vertical scope (0130) on a seller action. A seller can
// own shops in several verticals, so any one in scope allows the action; an enquiry with no vendor yet
// is judged by its enquiry category. Writes the response and answers false when it is outside scope.
func (h *Handler) sellerVerticalAllowed(w http.ResponseWriter, r *http.Request, s Seller) bool {
	verticals := append([]string{}, s.VendorApps...)
	if len(verticals) == 0 && s.InquiryCategory != "" {
		verticals = append(verticals, s.InquiryCategory)
	}
	if len(verticals) == 0 || auth.AllowsVertical(r.Context(), verticals...) {
		return true
	}
	httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
	return false
}

// sellerInVerticalScope is the read-side predicate used to narrow a district queue to the verticals
// the caller manages. Unrestricted callers (nil allowed set) keep every row.
func sellerInVerticalScope(ctx context.Context, s Seller) bool {
	verticals := s.VendorApps
	if len(verticals) == 0 && s.InquiryCategory != "" {
		verticals = []string{s.InquiryCategory}
	}
	return auth.AllowsVertical(ctx, verticals...)
}

func (h *Handler) adminSeller(w http.ResponseWriter, r *http.Request) (Seller, bool) {
	if !auth.IsAdmin(r.Context()) {
		httpx.Fail(w, http.StatusForbidden, "forbidden", "admin role required")
		return Seller{}, false
	}
	s, ok, err := h.repo.ByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return Seller{}, false
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return Seller{}, false
	}
	if !h.sellerVerticalAllowed(w, r, s) {
		return Seller{}, false
	}
	return s, true
}

func (h *Handler) listKYC(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.repo.ByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	docs, err := h.repo.KYC(r.Context(), s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "kyc_unavailable", "kyc documents unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, docs)
}

type kycRequest struct {
	DocType string `json:"docType"`
	FileKey string `json:"fileKey"`
	AssetID string `json:"assetId"`
}

// kycReplaceRequest is the body of PUT /sellers/{id}/kyc/{docType}: the fresh private upload that
// replaces the seller's current document of that type.
type kycReplaceRequest struct {
	FileKey string `json:"fileKey"`
	AssetID string `json:"assetId"`
}

// addKYC appends one KYC document (admin- or seller-supplied). Replacing an existing document of the
// same type is PUT /sellers/{id}/kyc/{docType}, which clears its verification.
func (h *Handler) addKYC(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	if s.Status == "INQUIRY" {
		httpx.Fail(w, http.StatusConflict, "not_an_application",
			"an enquiry has no KYC documents yet — the merchant uploads them from the app")
		return
	}
	var req kycRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.DocType = strings.ToUpper(strings.TrimSpace(req.DocType))
	if !validDocType(req.DocType) || !isStorageKey(req.FileKey) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "docType or fileKey is invalid")
		return
	}
	doc, err := h.repo.AddKYC(r.Context(), KycDocument{
		SellerID: s.SellerID, DocType: req.DocType, FileKey: req.FileKey, AssetID: strings.TrimSpace(req.AssetID),
	})
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "kyc_create_failed", "could not record kyc document")
		return
	}
	h.log(r, "KYC_ADD", s.SellerID, nil, map[string]string{"docType": doc.DocType})
	httpx.JSON(w, http.StatusCreated, doc)
}

// replaceKYC swaps the seller's current document of one type for a fresh upload and clears the old
// verification. It is the admin "re-upload over this document" action on the seller detail page,
// distinct from POST /sellers/{id}/kyc which only appends.
func (h *Handler) replaceKYC(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	if s.Status == "INQUIRY" {
		httpx.Fail(w, http.StatusConflict, "not_an_application",
			"an enquiry has no KYC documents yet — the merchant uploads them from the app")
		return
	}
	docType := strings.ToUpper(strings.TrimSpace(chi.URLParam(r, "docType")))
	if !validDocType(docType) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid document type")
		return
	}
	var req kycReplaceRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if !isStorageKey(strings.TrimSpace(req.FileKey)) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "fileKey is invalid")
		return
	}
	doc, err := h.repo.ReplaceKYC(r.Context(), KycDocument{
		SellerID: s.SellerID, DocType: docType,
		FileKey: strings.TrimSpace(req.FileKey), AssetID: strings.TrimSpace(req.AssetID),
	})
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "kyc_update_failed", "could not replace document")
		return
	}
	h.log(r, "KYC_REPLACE_"+docType, s.SellerID, nil, map[string]string{"docType": doc.DocType})
	detail, _, _ := h.repo.DetailByID(r.Context(), s.SellerID)
	httpx.JSON(w, http.StatusOK, detail)
}

type documentRequestBody struct {
	DocType string `json:"docType"`
	Note    string `json:"note"`
	// StoreID targets a shop for SHOP_PHOTO requests (ignored for KYC document types).
	StoreID string `json:"storeId"`
}

// requestDocument is the admin "ask the applicant to (re)upload this document" action. It replaces the
// old admin-side Replace: the applicant uploads from their own device on the Sell with us screen, which
// then calls the fulfilment endpoint. Returns the refreshed detail so the review page shows the ask.
func (h *Handler) requestDocument(w http.ResponseWriter, r *http.Request) {
	s, ok := h.adminSeller(w, r)
	if !ok {
		return
	}
	if s.Status == "INQUIRY" {
		httpx.Fail(w, http.StatusConflict, "not_an_application",
			"an enquiry has no KYC documents yet — the merchant uploads them from the app")
		return
	}
	var req documentRequestBody
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	docType := strings.ToUpper(strings.TrimSpace(req.DocType))
	if !validDocType(docType) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid document type")
		return
	}
	// A shop document is asked for against one shop: shop photos are appended to that shop's gallery and
	// a licence lands in that shop's *_cert_* columns, so the request has to name the shop it repairs.
	// Licence requests keep `storeId` optional for backwards compatibility with account-level KYC asks
	// (the fulfil path then falls back to the first shop of the matching brand), but a supplied shop must
	// belong to this seller and carry the brand the document class belongs to.
	storeID := strings.TrimSpace(req.StoreID)
	if docType == "SHOP_PHOTO" {
		if storeID == "" {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId is required for a shop-photo request")
			return
		}
	}
	if storeID != "" {
		vendors, err := h.repo.Vendors(r.Context(), s.SellerID)
		if err != nil {
			httpx.Fail(w, http.StatusInternalServerError, "document_request_failed", "could not request document")
			return
		}
		var shop *Vendor
		for i := range vendors {
			if vendors[i].StoreID == storeID {
				shop = &vendors[i]
				break
			}
		}
		if shop == nil {
			httpx.Fail(w, http.StatusBadRequest, "bad_request", "storeId does not belong to this seller")
			return
		}
		if app := licenceDocApp(docType); app != "" && shop.App != app {
			httpx.Fail(w, http.StatusBadRequest, "bad_request",
				"this shop is not a "+app+" shop, so it has no "+documentLabel(docType))
			return
		}
	}
	created, err := h.repo.CreateDocumentRequest(r.Context(), s.SellerID, docType,
		strings.TrimSpace(req.Note), h.actor(r), storeID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "document_request_failed", "could not request document")
		return
	}
	h.log(r, "DOCUMENT_REQUEST", s.SellerID, nil, map[string]string{"docType": docType})
	// The request row is the source of truth and is persisted either way. Delivery differs: a seller
	// with an account gets an in-app push now; a landing-page submission has no user_id yet (0197), so
	// the request waits in sellers.document_requests and the app shows it the moment the merchant signs
	// in with their phone — GET /sellers/me claims the row (callerSeller). Record that state so Super
	// Admin sees the queue is waiting on a sign-in rather than silently "sent".
	title := "Faazio has requested a document"
	body := "Please upload your " + documentLabel(docType) + " in Sell with us."
	data := map[string]any{
		"kind":      "SELLER_DOC_REQUEST",
		"screen":    "SellWithUs",
		"docType":   docType,
		"requestId": created.RequestID,
		"sellerId":  s.SellerID,
		"url":       "/seller/setup",
	}
	delivery := "queued_unclaimed"
	userID, uerr := h.repo.UserID(r.Context(), s.SellerID)
	if uerr != nil {
		httpx.Fail(w, http.StatusInternalServerError, "document_request_failed", "could not request document")
		return
	}
	if userID != "" {
		delivery = "pushed"
		if h.notifier != nil {
			if err := h.notifier.Enqueue(r.Context(), userID, "SELLER_DOC_REQUEST",
				title, body, data); err != nil {
				delivery = "push_failed"
			}
		}
	} else {
		h.log(r, "SELLER_DOC_REQUEST_UNCLAIMED", s.SellerID, nil, map[string]string{
			"docType":   docType,
			"requestId": created.RequestID,
			"phone":     maskPhone(s.ContactPhone),
			"source":    s.Source,
		})
	}
	// The seller's owner portal login(s) get the same request in the web portal's notification
	// inbox. EnqueueSellerAccount is keyed by seller, not by store, so it reaches an account whose
	// shop is not published yet; it is best-effort — the request row is persisted either way.
	if h.notifier != nil {
		_ = h.notifier.EnqueueSellerAccount(r.Context(), s.SellerID, "SELLER_DOC_REQUEST",
			title, body, data)
	}
	detail, _, _ := h.repo.DetailByID(r.Context(), s.SellerID)
	// documentRequestDelivery tells the portal whether the merchant can already see the request
	// ("pushed") or will see it after signing in with their phone ("queued_unclaimed").
	httpx.JSON(w, http.StatusCreated, struct {
		Detail
		DocumentRequestDelivery string `json:"documentRequestDelivery"`
		DocumentRequestPhone    string `json:"documentRequestPhone,omitempty"`
	}{Detail: detail, DocumentRequestDelivery: delivery, DocumentRequestPhone: maskPhone(s.ContactPhone)})
}

// myDocumentRequests lists the signed-in applicant's still-open document requests. An account with no
// application gets an empty list (not a 404) so the screen can stay simple.
func (h *Handler) myDocumentRequests(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.callerSeller(r)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "document_requests_unavailable", "document requests unavailable")
		return
	}
	if !ok {
		httpx.JSON(w, http.StatusOK, []DocumentRequest{})
		return
	}
	reqs, err := h.repo.PendingDocumentRequests(r.Context(), s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "document_requests_unavailable", "document requests unavailable")
		return
	}
	httpx.JSON(w, http.StatusOK, reqs)
}

type fulfillDocumentRequestBody struct {
	FileKey string `json:"fileKey"`
	AssetID string `json:"assetId"`
}

// fulfillDocumentRequest consumes one of the applicant's pending requests with the file they uploaded.
func (h *Handler) fulfillDocumentRequest(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.callerSeller(r)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "not_found", "no seller application")
		return
	}
	var req fulfillDocumentRequestBody
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	if !isStorageKey(strings.TrimSpace(req.FileKey)) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "fileKey is invalid")
		return
	}
	fulfilled, err := h.repo.FulfillDocumentRequest(r.Context(), chi.URLParam(r, "requestId"),
		s.SellerID, strings.TrimSpace(req.FileKey), strings.TrimSpace(req.AssetID))
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Fail(w, http.StatusNotFound, "request_not_found", "document request not found or already fulfilled")
		return
	}
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "document_upload_failed", "could not save the document")
		return
	}
	httpx.JSON(w, http.StatusOK, fulfilled)
}

// documentLabel is the human label used in the applicant notification.
func documentLabel(docType string) string {
	switch docType {
	case "GSTIN":
		return "GSTIN"
	case "PAN":
		return "PAN"
	case "BANK_PROOF":
		return "bank proof"
	case "SHOP_LICENSE":
		return "shop licence"
	case "PASSBOOK":
		return "bank passbook"
	case "FSSAI":
		return "FSSAI licence"
	case "SHOP_PHOTO":
		return "shop photos"
	default:
		return "document"
	}
}

func (h *Handler) getBank(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.repo.ByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	b, found, err := h.repo.BankAccount(r.Context(), s.SellerID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "bank_unavailable", "bank account unavailable")
		return
	}
	if !found {
		httpx.Fail(w, http.StatusNotFound, "not_found", "bank account not found")
		return
	}
	httpx.JSON(w, http.StatusOK, b)
}

type bankRequest struct {
	BankName            string `json:"bankName"`
	AccountNumberMasked string `json:"accountNumberMasked"`
	IFSC                string `json:"ifsc"`
	BeneficiaryName     string `json:"beneficiaryName"`
	// UPIID is optional: a VPA the seller can also be paid on. Empty means bank-only.
	UPIID string `json:"upiId"`
}

func (h *Handler) putBank(w http.ResponseWriter, r *http.Request) {
	s, ok, err := h.repo.ByID(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "sellers_unavailable", "sellers unavailable")
		return
	}
	if !ok || !auth.CanActForSellerDistrict(r.Context(), s.SellerID, s.DistrictCode, s.StateCode) {
		httpx.Fail(w, http.StatusNotFound, "not_found", "seller not found")
		return
	}
	var req bankRequest
	if err := httpx.Decode(r, &req); err != nil {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "invalid request body")
		return
	}
	req.IFSC = strings.ToUpper(strings.TrimSpace(req.IFSC))
	req.BeneficiaryName = strings.TrimSpace(req.BeneficiaryName)
	req.UPIID = strings.TrimSpace(req.UPIID)
	// Only a masked tail may be stored — reject a full number.
	if !strings.Contains(req.AccountNumberMasked, "*") || !isIFSC(req.IFSC) || req.BeneficiaryName == "" {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "provide a masked account number, a valid IFSC (e.g. HDFC0001234) and a beneficiary")
		return
	}
	// UPI is optional; when given it must look like name@bank, never a phone number or a raw account.
	if req.UPIID != "" && !isUPI(req.UPIID) {
		httpx.Fail(w, http.StatusBadRequest, "bad_request", "UPI ID must look like name@bank")
		return
	}
	// A seller cannot move the payout destination on their own (0212): the write is parked as a
	// PENDING change request and only a SUPER_ADMIN approval applies it. The reviewer roles keep the
	// direct write — they are the ones deciding, so queueing their own correction would be a
	// self-review loop — and a seller's path returns 202, never 200.
	//
	// 0232: the one exception is a FIRST payout account. A seller who has no bank account yet (a
	// registration that never captured one) is not moving an existing destination, so they capture it
	// directly — otherwise "Set up your shop" could never clear its missing bank fields. Any later
	// edit still takes the review path.
	if auth.Role(r.Context()) == auth.RoleSeller {
		if _, hasBank, berr := h.repo.BankAccount(r.Context(), s.SellerID); berr == nil && !hasBank {
			b, uerr := h.repo.UpsertBankAccount(r.Context(), BankAccount{
				SellerID: s.SellerID, BankName: strings.TrimSpace(req.BankName),
				AccountNumberMasked: req.AccountNumberMasked, IFSC: req.IFSC,
				BeneficiaryName: req.BeneficiaryName, UPIID: req.UPIID,
			})
			if uerr != nil {
				httpx.Fail(w, http.StatusInternalServerError, "bank_update_failed", "could not update bank account")
				return
			}
			h.log(r, "BANK_ACCOUNT_ADD", s.SellerID, nil, map[string]string{"ifsc": b.IFSC})
			if _, err := h.revalidateCompliance(r.Context(), s); err != nil {
				httpx.Fail(w, http.StatusInternalServerError, "bank_update_failed", "could not revalidate bank account")
				return
			}
			httpx.JSON(w, http.StatusOK, b)
			return
		}
		payload := map[string]any{
			"bankName": strings.TrimSpace(req.BankName), "accountNumberMasked": req.AccountNumberMasked,
			"ifsc": req.IFSC, "beneficiaryName": req.BeneficiaryName, "upiId": req.UPIID,
		}
		current, snapErr := h.repo.CurrentDetailSnapshot(r.Context(), s.SellerID, "", "BANK_ACCOUNT")
		if snapErr != nil {
			httpx.Fail(w, http.StatusInternalServerError, "bank_unavailable", "bank account unavailable")
			return
		}
		created, createErr := h.repo.CreateDetailChangeRequest(r.Context(), DetailChangeRequestInput{
			SellerID: s.SellerID, RequestType: "BANK_ACCOUNT",
			CurrentSnapshot: current, RequestedPayload: payload,
		})
		if createErr != nil {
			if errors.Is(createErr, ErrDetailRequestPending) {
				httpx.Fail(w, http.StatusConflict, "request_pending",
					"a bank change is already waiting for review")
				return
			}
			httpx.Fail(w, http.StatusInternalServerError, "bank_update_failed", "could not update bank account")
			return
		}
		h.log(r, "SELLER_BANK_CHANGE_REQUEST", s.SellerID, current, payload)
		httpx.JSON(w, http.StatusAccepted, created)
		return
	}
	b, err := h.repo.UpsertBankAccount(r.Context(), BankAccount{
		SellerID: s.SellerID, BankName: strings.TrimSpace(req.BankName),
		AccountNumberMasked: req.AccountNumberMasked, IFSC: req.IFSC, BeneficiaryName: req.BeneficiaryName,
		UPIID: req.UPIID,
	})
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "bank_update_failed", "could not update bank account")
		return
	}
	h.log(r, "BANK_UPDATE", s.SellerID, nil, map[string]string{"ifsc": b.IFSC})
	// A corrected IFSC must clear a stale FAILED verdict; otherwise activation stays blocked by the
	// compliance check computed at application creation.
	if _, err := h.revalidateCompliance(r.Context(), s); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, "bank_update_failed", "could not revalidate bank account")
		return
	}
	httpx.JSON(w, http.StatusOK, b)
}

func logSellerPersistenceError(r *http.Request, operation string, err error) {
	fields := []any{"operation", operation, "request_id", middleware.GetReqID(r.Context())}
	fields = append(fields, sellerPersistenceErrorFields(err)...)
	slog.ErrorContext(r.Context(), "seller_persistence_failed", fields...)
}

// persistenceErrorTagPattern matches the static tag a package error starts with ("media: …").
var persistenceErrorTagPattern = regexp.MustCompile(`^([a-z][a-z0-9_]*): `)

// persistenceErrorTag returns the static tag an error message starts with, or "". Only a bare
// lowercase word before ": " matches, so a DSN, a host, a credential or an id never reaches the log
// through it.
func persistenceErrorTag(err error) string {
	if match := persistenceErrorTagPattern.FindStringSubmatch(err.Error()); match != nil {
		return match[1]
	}
	return ""
}

// persistenceReasonShapes are the two shapes a trigger message could carry PII in.
var persistenceReasonShapes = []struct {
	pattern     *regexp.Regexp
	replacement string
}{
	{regexp.MustCompile(`\S+@\S+`), "<email>"},
	{regexp.MustCompile(`\+?\d{10,}`), "<number>"},
}

// redactPersistenceReason strips the PII a trigger message could interpolate and bounds its length,
// so a check_violation can be logged at all (Postgres puts the reason in Message, never in
// ConstraintName) without writing a merchant's email or number to the log.
func redactPersistenceReason(message string) string {
	out := message
	for _, shape := range persistenceReasonShapes {
		out = shape.pattern.ReplaceAllString(out, shape.replacement)
	}
	if runes := []rune(out); len(runes) > 200 {
		return string(runes[:200])
	}
	return out
}

func sellerPersistenceErrorFields(err error) []any {
	var fields []any
	var staged interface{ PersistenceStage() string }
	if errors.As(err, &staged) {
		fields = append(fields, "stage", staged.PersistenceStage())
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		fields = append(fields, "sqlstate", pgErr.Code)
		if pgErr.SchemaName != "" {
			fields = append(fields, "schema", pgErr.SchemaName)
		}
		if pgErr.TableName != "" {
			fields = append(fields, "table", pgErr.TableName)
		}
		if pgErr.ColumnName != "" {
			fields = append(fields, "column", pgErr.ColumnName)
		}
		if pgErr.ConstraintName != "" {
			fields = append(fields, "constraint", pgErr.ConstraintName)
		}
		// A trigger that raises with errcode check_violation names no constraint: its reason lives
		// in Message, and without it a 23514 is unreadable in the log.
		if pgErr.ConstraintName == "" && pgErr.Message != "" {
			fields = append(fields, "reason", redactPersistenceReason(pgErr.Message))
		}
		return fields
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return append(fields, "error_type", "deadline_exceeded")
	}
	if errors.Is(err, context.Canceled) {
		return append(fields, "error_type", "canceled")
	}
	// A non-pg failure (the media registry, the pool) has no sqlstate, and its own message can carry
	// a DSN or a credential: only the static tag it starts with is logged.
	fields = append(fields, "error_type", fmt.Sprintf("%T", err))
	if tag := persistenceErrorTag(err); tag != "" {
		fields = append(fields, "reason", tag)
	}
	return fields
}

// log writes one audit row; never fails the request (best-effort, but recorded).
func (h *Handler) log(r *http.Request, action, entityID string, before, after any) {
	if h.audit == nil {
		return
	}
	_ = h.audit.Audit(r.Context(), contracts.AuditEntry{
		ActorID: h.actor(r), ActorRole: h.role(r), Action: action,
		Entity: "sellers.sellers", EntityID: entityID,
		Before: marshal(before), After: marshal(after),
	})
}

func (h *Handler) actor(r *http.Request) string {
	if id := auth.UserID(r.Context()); id != "" {
		return id
	}
	if id := auth.SellerID(r.Context()); id != "" {
		return id
	}
	return "anonymous"
}

func (h *Handler) role(r *http.Request) string {
	role := auth.Role(r.Context())
	if role == "" {
		return auth.RoleSeller
	}
	return role
}

func marshal(v any) json.RawMessage {
	if v == nil {
		return nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return b
}

// auditPIIFields are seller field names whose values must never be written to admins.audit_logs
// (AGENTS.md: never log PII). The live row and API responses keep the values; only the audit
// snapshot is masked.
var auditPIIFields = map[string]bool{"contactPhone": true, "contactEmail": true}

// redactSeller returns a copy safe to serialize into the audit trail: contact phone and email are
// dropped, everything else (status, names, geo, KYC flags) is retained for accountability.
func redactSeller(s Seller) Seller {
	s.ContactPhone = ""
	s.ContactEmail = ""
	return s
}

// redactHistory masks the old/new values of PII fields in a resubmission diff before it is audited.
func redactHistory(in []RequestHistoryEntry) []RequestHistoryEntry {
	out := make([]RequestHistoryEntry, len(in))
	copy(out, in)
	for i := range out {
		if auditPIIFields[out[i].FieldName] {
			out[i].OldValue = ""
			out[i].NewValue = ""
		}
	}
	return out
}

// validClock accepts a 24-hour HH:MM clock (the IST selling-window format of 0155/0195).
func validClock(clock string) bool {
	if len(clock) != 5 || clock[2] != ':' {
		return false
	}
	h, errH := strconv.Atoi(clock[:2])
	m, errM := strconv.Atoi(clock[3:])
	return errH == nil && errM == nil && h >= 0 && h <= 23 && m >= 0 && m <= 59
}

// validLatLng accepts absent coordinates or a complete in-range pair.
func validLatLng(lat, lng *float64) bool {
	if lat == nil && lng == nil {
		return true
	}
	if lat == nil || lng == nil {
		return false
	}
	return *lat >= -90 && *lat <= 90 && *lng >= -180 && *lng <= 180
}

func validCategory(c string) bool { return c == "MART" || c == "FOOD" || c == "PHARMA" }

// validPlatformFee enforces the product rule: 1–100 for MART/PHARMA, 5–100 for FOOD.
func validPlatformFee(category string, pct int) bool {
	if pct < 1 || pct > 100 {
		return false
	}
	if category == "FOOD" && pct < 5 {
		return false
	}
	return true
}

func validSellerStatus(s string) bool {
	switch s {
	case "PENDING_REVIEW", "ACTIVE", "SUSPENDED", "REJECTED", "INQUIRY":
		return true
	default:
		return false
	}
}

// isFoodFssaiViolation reports the 0207 check `stores_live_food_requires_fssai`: a FOOD shop may
// only be live with a valid 14-digit FSSAI number. Every write that can publish a shop hits it at
// once, so the handlers only have to translate it into a readable 409.
func isFoodFssaiViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) &&
		pgErr.Code == "23514" &&
		pgErr.ConstraintName == "stores_live_food_requires_fssai"
}

func validDocType(d string) bool {
	switch d {
	case "GSTIN", "PAN", "BANK_PROOF", "SHOP_LICENSE", "PASSBOOK", "FSSAI", "SHOP_PHOTO", "DRUG_LICENSE":
		return true
	default:
		return false
	}
}

// maskAccount keeps only the last four digits. The full number never enters Postgres.
func maskAccount(raw string) (string, bool) {
	digits := digitsOnly(raw)
	if len(digits) < 6 || len(digits) > 20 {
		return "", false
	}
	return "******" + digits[len(digits)-4:], true
}

func digitsOnly(v string) string {
	var b strings.Builder
	for _, r := range v {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// isStorageKey rejects URLs and inline data — KYC files live in R2 as private object keys.
func isStorageKey(k string) bool {
	k = strings.TrimSpace(k)
	if k == "" || len(k) > 512 {
		return false
	}
	lower := strings.ToLower(k)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") ||
		strings.HasPrefix(lower, "data:") || strings.HasPrefix(lower, "mock://") {
		return false
	}
	return true
}
