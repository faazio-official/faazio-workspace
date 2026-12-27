// Package server is the composition root: it wires every context onto one chi router.
// It is the only package allowed to import all contexts (monolith-breakdown §2).
package server

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/admins"
	"github.com/faazio/server/gateway/internal/ads"
	"github.com/faazio/server/gateway/internal/alerts"
	"github.com/faazio/server/gateway/internal/analytics"
	"github.com/faazio/server/gateway/internal/appconfig"
	"github.com/faazio/server/gateway/internal/approvals"
	"github.com/faazio/server/gateway/internal/blood"
	"github.com/faazio/server/gateway/internal/cartstock"
	"github.com/faazio/server/gateway/internal/catalog"
	"github.com/faazio/server/gateway/internal/categories"
	"github.com/faazio/server/gateway/internal/checkout"
	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/delivery"
	"github.com/faazio/server/gateway/internal/directory"
	"github.com/faazio/server/gateway/internal/districts"
	"github.com/faazio/server/gateway/internal/errorsink"
	"github.com/faazio/server/gateway/internal/favourites"
	"github.com/faazio/server/gateway/internal/festival"
	routegeo "github.com/faazio/server/gateway/internal/geo"
	"github.com/faazio/server/gateway/internal/hierarchy"
	"github.com/faazio/server/gateway/internal/legal"
	"github.com/faazio/server/gateway/internal/mapsbilling"
	"github.com/faazio/server/gateway/internal/media"
	"github.com/faazio/server/gateway/internal/notifications"
	"github.com/faazio/server/gateway/internal/payouts"
	"github.com/faazio/server/gateway/internal/pharma"
	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/cloudflare"
	"github.com/faazio/server/gateway/internal/platform/config"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/geo"
	"github.com/faazio/server/gateway/internal/platform/httpx"
	"github.com/faazio/server/gateway/internal/platform/r2"
	"github.com/faazio/server/gateway/internal/platform/razorpaypay"
	"github.com/faazio/server/gateway/internal/portal"
	"github.com/faazio/server/gateway/internal/promo"
	"github.com/faazio/server/gateway/internal/reco"
	"github.com/faazio/server/gateway/internal/reference"
	"github.com/faazio/server/gateway/internal/reviews"
	"github.com/faazio/server/gateway/internal/rewards"
	"github.com/faazio/server/gateway/internal/sdui"
	"github.com/faazio/server/gateway/internal/search"
	"github.com/faazio/server/gateway/internal/sellers"
	"github.com/faazio/server/gateway/internal/support"
	"github.com/faazio/server/gateway/internal/tax"
	"github.com/faazio/server/gateway/internal/users"
	"github.com/faazio/server/gateway/internal/translit"
	"github.com/faazio/server/gateway/internal/weather"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	gomongo "go.mongodb.org/mongo-driver/mongo"
)

// Deps are the shared platform dependencies.
type Deps struct {
	Config config.Config
	Pool   *db.Pool
	Cache  *cache.Cache
	Mongo  *gomongo.Database
	// Drainer runs one synchronous notification-outbox drain for the manual admin trigger. Optional
	// (nil disables POST /notifications/drain).
	Drainer contracts.Drainer
	// PushNudger wakes the outbox drain worker so a ring push is delivered immediately rather than on
	// the next 30s tick. Optional: nil keeps calls working, just with the tick's latency.
	PushNudger contracts.PushNudger
	// Signer is the shared R2 presigner (nil when credentials are unset → media disabled). Built in
	// main so the media workers and every context share one signing path.
	Signer *r2.Signer
	// Sweeper runs one media GC pass for the manual admin trigger. Optional (nil disables POST /media/gc).
	Sweeper contracts.Sweeper
	// AuditPurger runs one audit-log retention pass for the SUPER_ADMIN manual trigger (nil disables
	// POST /audit-logs/purge; the nightly 00:00 IST pass is the gateway worker in main.go).
	AuditPurger contracts.AuditPurger
	// WorkersCtx starts background workers owned by this router (delivery offer expiry). Main passes
	// its cancellable worker context; tests and tooling leave it nil so no goroutines leak.
	WorkersCtx context.Context
}

// NewRouter builds the HTTP router with all contexts mounted.
func NewRouter(d Deps) http.Handler {
	r := chi.NewRouter()
	// CORS is the outermost middleware: it must wrap route matching, the 404/405 handlers and every
	// short-circuit below it (throttle 429, timeout 504, recoverer 500, body limits), so a browser
	// sees Access-Control-Allow-Origin on error and preflight responses too.
	r.Use(corsMiddleware(d.Config.AllowedOrigins))
	r.Use(middleware.RequestID)
	r.Use(middleware.RealIP)
	// errorLogger sits outside Recoverer and Timeout so a panic 500 and a deadline 504 are logged too.
	r.Use(errorLogger(httpLogger))
	r.Use(middleware.Recoverer)
	r.Use(routeTimeout())
	r.Use(middleware.Throttle(100))
	r.Use(bodyLimit())
	r.Use(mediaBodyLimit())
	r.Use(sensitiveThrottle())
	if d.Config.OTelEnabled {
		r.Use(requestLogger())
	}

	// One media origin for every reader. MediaBase() already prefers the CDN custom domain and falls
	// back to the gateway's /assets route; the extra step covers a deploy with neither set, so a
	// product that stored only image_key still hands its clients an absolute URL.
	mediaBase := d.Signer.MediaBase()
	if mediaBase == "" && d.Config.PublicBaseURL != "" {
		mediaBase = strings.TrimRight(d.Config.PublicBaseURL, "/") + "/assets"
	}

	catalogRepo := catalog.New(d.Pool, mediaBase)
	directoryRepo := directory.New(d.Pool, mediaBase)
	// Partner control plane (0015). The seller repo is built here (rather than next to its own
	// handler) because the catalogue and directory write gates read the account's setup readiness
	// through it (0232): a shop that is not set up cannot create a product or a dish.
	sellersRepo := sellers.New(d.Pool)
	legalRepo := legal.New(d.Pool)
	cartRepo := cartstock.New(d.Pool)
	favouritesRepo := favourites.New(d.Pool)
	checkoutRepo := checkout.NewWithCache(d.Pool, d.Cache)
	reviewsRepo := reviews.New(d.Pool)
	rewardsRepo := rewards.New(d.Pool)
	recoRepo := reco.New(d.Mongo)
	pharmaRepo := pharma.New(d.Pool)
	// R2 signer is built in main (shared with the media GC/purge workers); nil when credentials are
	// unset (media disabled). One signing path for the media registry, pharma Rx and seller KYC.
	r2Signer := d.Signer
	// Rx images prefer the R2 private bucket; fall back to Supabase Storage when R2 is off.
	pharmaStorage := pharma.NewR2Storage(r2Signer)
	if pharmaStorage == nil {
		pharmaStorage = pharma.NewStorage(d.Config.SupabaseURL, d.Config.SupabaseServiceKey, d.Config.PrescriptionBucket)
	}
	mediaRepo := media.New(d.Pool)
	notificationsRepo := notifications.New(d.Pool, d.Cache)
	bloodRepo := blood.New(d.Pool)
	// Customer Razorpay rail (UPI order creation + webhook). Disabled (503) when keys are unset —
	// there is no mock/synthetic paid order. Razorpay Route/settlement was removed (0077); payouts
	// are a recorded manual "Mark as Paid" ledger.
	razorpayPay := razorpaypay.New(d.Config.RazorpayKeyID, d.Config.RazorpayKeySecret, d.Config.RazorpayWebhookSecret)
	var razorpayRefunder razorpaypay.Refunder
	if rf, ok := razorpayPay.(razorpaypay.Refunder); ok {
		razorpayRefunder = rf
	}

	// Partner control plane (0015). adminsRepo also implements contracts.AuditWriter so every
	// partner mutation is recorded.
	adminsRepo := admins.New(d.Pool)
	appconfigRepo := appconfig.New(d.Pool)
	promoRepo := promo.New(d.Pool)
	// Inline ads (0208): a served ad carries an HMAC impression token, and only a click that
	// presents one is billed. The secret is its own (ADS_TOKEN_SECRET); without one the plane still
	// serves free impressions and fails closed on billing (never a billable click it cannot verify).
	adsSecret := d.Config.AdsTokenSecret
	if adsSecret == "" {
		adsSecret = d.Config.SupabaseJWTSecret
	}
	adsRepo := ads.New(d.Pool).WithSigner(ads.NewTokenSigner(adsSecret))
	payoutsRepo := payouts.New(d.Pool)
	supportRepo := support.New(d.Pool)
	// Gateway-native portal credentials (0032 + 0033) and credential management. Audited through the admins context.
	portalRepo := portal.New(d.Pool)
	// Delivery partner (0042/0043): rider onboarding/KYC, availability, dispatch fallback and multi-stop execution.
	deliveryRepo := delivery.New(d.Pool).WithDeliveredHook(rewards.CreditReferralOnDelivery)
	// Google Maps Platform India-SKU usage/cost tracking (0257): every Routes matrix and
	// checkout Routes call, plus client beacons, flows through this one tracker (async buffered
	// write, Valkey cap guard, never slowing dispatch).
	mapsBillingRepo := mapsbilling.NewRepo(d.Pool)
	mapsTracker := mapsbilling.NewTracker(d.Cache, mapsBillingRepo).WithClock(time.Now)
	var deliveryMatrix delivery.RoadMatrix = delivery.NewRoutesMatrix(d.Config.GoogleRoutesAPIKey, d.Cache)
	if d.Config.LocalStraightLineMatrix {
		deliveryMatrix = delivery.StraightLineMatrix{}
	}
	deliveryMatrix = delivery.WithMapsUsage(deliveryMatrix, mapsTracker)
	deliveryHandler := delivery.NewHandler(deliveryRepo, d.Cache, adminsRepo, notificationsRepo, deliveryMatrix, checkoutRepo,
		d.Config.DeliveryMaxDispatchAttempts).
		WithOfferTTL(time.Duration(d.Config.DeliveryOfferTTLSeconds) * time.Second).
		WithGeofenceMaxMeters(float64(d.Config.DeliveryGeofenceMaxMeters)).
		WithCalling(delivery.CallConfig{
			VirtualNumber:        d.Config.DeliveryCallVirtualNumber,
			PSTNProvider:         d.Config.PSTNProvider,
			ExotelAccountSID:     d.Config.ExotelAccountSID,
			ExotelAPIKey:         d.Config.ExotelAPIKey,
			ExotelAPIToken:       d.Config.ExotelAPIToken,
			ExotelSubdomain:      d.Config.ExotelSubdomain,
			PSTNWebhookURL:       d.Config.PSTNWebhookURL,
			PSTNWebhookToken:     d.Config.PSTNWebhookToken,
			PSTNTimeLimitSeconds: d.Config.PSTNTimeLimitSeconds,
			PSTNTimeOutSeconds:   d.Config.PSTNTimeOutSeconds,
			HMSAppAccessKey:      d.Config.HMSAppAccessKey,
			HMSAppSecret:         d.Config.HMSAppSecret,
			HMSManagementToken:   d.Config.HMSManagementToken,
			HMSTemplateID:        d.Config.HMSTemplateID,
			HMSRoomID:            d.Config.HMSRoomID,
			HMSRole:              d.Config.HMSRole,
			HMSEndpoint:          d.Config.HMSEndpoint,
			RingingAckSeconds:    d.Config.HMSRingingAckSeconds,
			InAppVoiceEnabled:      d.Config.EnableInAppVoice,
			TollFreeMaskingEnabled: d.Config.EnableTollFreeMasking,
		}).WithPushNudger(d.PushNudger).WithSellerMapsUsage(mapsTracker).
		WithDropPhotoSigner(d.Signer)
	// The expiry/offer/call sweeper and the packed-order retry sweeper are started after
	// checkout wires its retrier below, so the worker never reads a half-wired handler.

	// Server-authoritative delivery pricing: weather budget/override (Weather Union) + festival
	// calendar. Checkout reads the rider surge card via deliveryHandler (contracts.SurgeReader).
	weatherRepo := weather.NewRepo(d.Pool)
	weatherChecker := weather.NewChecker(d.Cache,
		weather.NewClient(d.Config.ZomatoWeatherUnionBaseURL, d.Config.ZomatoWeatherUnionKey),
		weatherRepo, weather.AnnualCallLimit)
	festivalRepo := festival.NewRepo(d.Pool)

	// Auth: Firebase ID tokens for the mobile app (phone OTP); portal HS256 tokens are verified
	// separately. The legacy Supabase/GoTrue path remains for older partner tokens during the
	// migration. checkout resolves the auth subject → app user slug.
	authConfig := auth.Config{
		JWTSecret: []byte(d.Config.SupabaseJWTSecret),
		Resolver:  checkoutRepo,
	}
	if d.Config.FirebaseProjectID != "" {
		authConfig.Firebase = auth.NewFirebaseVerifier(d.Config.FirebaseProjectID)
	} else {
		// Mobile phone-OTP sessions carry Firebase ID tokens (RS256). With no project id the verifier
		// is nil, so every Firebase token is rejected with 401 (only portal/legacy HS256 tokens
		// verify). Flag the misconfig loudly at startup so it shows up in the host logs.
		slog.Warn("FIREBASE_PROJECT_ID is empty — Firebase ID tokens (mobile phone OTP) will be rejected with 401; set it to the client's Firebase project id")
	}
	if d.Config.PortalJWTSecret != "" {
		authConfig.Portal = auth.NewPortalVerifier([]byte(d.Config.PortalJWTSecret), d.Cache).
			WithCutoff(portalRepo)
		// Instant permission propagation: the middleware compares the token's grant_version
		// against the live admins.portal_users row (2 s Valkey snapshot, invalidated by the
		// hierarchy write below) and answers 401 token_stale when it moved, so a revoked
		// capability blocks the very next request instead of waiting out the 15-minute TTL.
		authConfig.GrantState = portal.NewGrantState(portalRepo, d.Cache)
	}
	r.Use(auth.Middleware(authConfig))
	// Seller sub-users with the VIEWER role are read-only server-side (all contexts, not just
	// settings); portal credential endpoints stay open so they can rotate their own password.
	r.Use(auth.EnforceSubUserReadOnly())
	// Maker–checker (0179): the dual-control routes are parked as approvals here and replayed through
	// this same router when a second admin approves, so audit/cache side effects stay single-pathed.
	approvalsStore := approvals.NewStore(d.Pool, approvals.Registry{}).WithLimits(grantLimits{pool: d.Pool})
	r.Use(approvals.NewGate(approvalsStore, r, grantLimits{pool: d.Pool}).Middleware())
	// Every successful write drops the cached console reads it can move, so an edit is on the next
	// read instead of on the next TTL. Installed after auth and the approvals gate, so a write that
	// was never allowed cannot purge anything.
	r.Use(purgeOnWrite(d.Cache))

	r.Get("/health", healthHandler(d))

	// Crash/error sink (mobile apps, fire-and-forget, non-PII). Mounted before the contexts.
	errorsink.New(d.Pool).Register(r)

	// Contexts. Each owns its routes; cross-context calls use contracts interfaces.
	// Checkout road distance: Google Routes Essentials (DRIVE + TRAFFIC_UNAWARE +
	// SHORTER_DISTANCE) behind a 15-minute Valkey quote lock and a 68,000/month hard cap,
	// falling back to the H3 road estimate (ops.routes_api_usage is the durable trail).
	routesProvider := routegeo.NewRoutesProvider(d.Config.GoogleRoutesAPIKey, d.Cache, routegeo.NewUsageRepo(d.Pool)).
		WithMapsUsage(mapsTracker)
	// Super Admin Maps Usage & Cost dashboard + client telemetry beacon (0257).
	mapsbilling.NewHandler(mapsBillingRepo, d.Cache, mapsTracker, checkoutRepo).Register(r)
	if d.WorkersCtx != nil {
		go mapsTracker.Run(d.WorkersCtx)
	}
	checkoutService := checkout.NewService(checkoutRepo, cartRepo, d.Cache, rewardsRepo, promoRepo, promoRepo, adsRepo,
		deliveryHandler, weatherChecker, festivalRepo).WithRouteProvider(routesProvider)
	reviewsService := reviews.NewService(reviewsRepo, checkoutRepo, checkoutRepo, d.Cache)
	// SDUI section plane: the published sections of a screen live in that screen's own Postgres
	// document (admins.sdui_layout_versions), read through the same control store the widgets and the
	// header theme come from. One publish, one version row, every reader.
	sduiStore := sdui.NewStore(d.Pool)
	sduiService := sdui.NewService(sdui.NewLayouts(sduiStore), catalogRepo, directoryRepo, d.Cache).
		WithAutoFill(catalogRepo, directoryRepo).
		WithSponsored(railAds{repo: adsRepo}).
		WithSalesRanker(catalogRepo)
	recoService := reco.NewService(recoRepo, catalogRepo, d.Cache)

	catalog.NewHandler(catalogRepo, d.Cache, adminsRepo, mediaRepo, notificationsRepo).
		WithReadiness(sellersRepo).Register(r)
	search.NewHandler(catalogRepo, d.Cache).WithDishes(directoryRepo).Register(r)
	// English→Tamil spelling for the seller portal's live name_ta field.
	translit.NewHandler(d.Cache).Register(r)
	directory.NewHandler(directoryRepo, d.Cache, adminsRepo, mediaRepo).
		WithReadiness(sellersRepo).
		// Dish review loop (0240): a submission lands in the Super Admin inbox, an admin decision
		// tells the owning seller why. Same notifier the catalog and sellers contexts use.
		WithNotifier(notificationsRepo).Register(r)
	cartstock.NewHandler(cartRepo, d.Cache).Register(r)
	favourites.NewHandler(favouritesRepo, d.Cache).Register(r)
	rewards.NewHandler(rewardsRepo, d.Cache, adminsRepo).Register(r)
	pharma.NewHandler(pharmaRepo, pharmaStorage, d.Cache, adminsRepo, notificationsRepo).Register(r)
	notifications.NewHandler(notificationsRepo, d.Cache, d.Drainer).Register(r)
	// Super Admin stale-order alerts (0177): the admin bell feed plus the 30 s scanner that keeps
	// one open row per stale (order, kind) and auto-resolves it when the condition clears.
	alertsRepo := alerts.New(d.Pool)
	alerts.NewHandler(alertsRepo).Register(r)
	if d.WorkersCtx != nil && d.Pool != nil {
		go alerts.NewWorker(alertsRepo, 30*time.Second, slog.Default()).Run(d.WorkersCtx)
	}
	blood.NewHandler(bloodRepo, d.Cache, adminsRepo, notificationsRepo).Register(r)
	checkoutHandler := checkout.NewHandler(checkoutRepo, checkoutService, d.Cache, adminsRepo, notificationsRepo, promoRepo,
		directoryRepo, deliveryHandler, d.Signer).WithRxBlobDeleter(pharmaStorage).WithPaymentGateway(razorpayPay).
		WithStockReserver(cartRepo).
		WithRxQuotes(pharmaRepo).WithPickupHandover(deliveryHandler).WithDeliveryCanceller(deliveryHandler).
		WithSellerDeletionDrainer(sellersRepo).WithDispatchAlerts(alertsRepo).
		WithRefunder(razorpayRefunder).
		WithAutoCancelAfter(time.Duration(d.Config.SellerAcceptAutoCancelMinutes) * time.Minute)
	// 0255: the delivery retry sweeper re-runs the order-ready auto-dispatch through this
	// handler, wired before the sweeper starts so the worker never reads a nil retrier.
	deliveryHandler.WithAutoDispatchRetrier(checkoutHandler)
	// Seller-ignore watchdog runs on the delivery 30 s retry ticker (same pass as retries).
	deliveryHandler.WithAutoCancel(checkoutHandler.AutoCancelStaleSellerOrders)
	checkoutHandler.Register(r)
	if d.WorkersCtx != nil && d.Pool != nil {
		go deliveryHandler.RunExpiry(d.WorkersCtx)
		go checkout.NewRefundWorker(checkoutRepo, razorpayRefunder, 15*time.Second, slog.Default()).Run(d.WorkersCtx)
		// Wave 3 maintenance: release expired FEFO reservations and retry invoice PDFs.
		go func() {
			t := time.NewTicker(60 * time.Second)
			defer t.Stop()
			for {
				select {
				case <-d.WorkersCtx.Done():
					return
				case <-t.C:
					if n, err := cartRepo.ReleaseExpiredReservations(d.WorkersCtx, time.Now().UTC()); err != nil {
						slog.Warn("cartstock: release expired reservations failed", "err", err)
					} else if n > 0 {
						slog.Info("cartstock: released expired reservations", "count", n)
					}
					checkoutHandler.RetryPendingInvoicePDFs(d.WorkersCtx)
				}
			}
		}()
	}
	reviews.NewHandler(reviewsRepo, reviewsService, d.Cache, adminsRepo).Register(r)
	reco.NewHandler(recoRepo, recoService).Register(r)
	// SDUI control plane (0148): versioned, district-targeted screen layouts + R2 upload signing.
	// A publish flushes Valkey and purges the matching Cloudflare URLs (purge disabled when the CF
	// zone credentials are unset), so the edge copy can never outlive a publish.
	var edgePurger sdui.EdgePurger
	if p := cloudflare.New(cloudflare.Config{ZoneID: d.Config.CFZoneID, APIToken: d.Config.CFAPIToken}); p != nil {
		edgePurger = p
	}
	sdui.NewHandler(sduiService, adminsRepo).Register(r)
	sdui.NewControlHandler(sduiStore, d.Cache, d.Signer, adminsRepo, sdui.ControlOptions{
		PublicBaseURL: d.Config.PublicBaseURL,
		Edge:          edgePurger,
	}).Register(r)
	admins.NewHandler(adminsRepo, admins.NewProvisioner(d.Pool, portal.NewHasher(d.Config.PortalPepper)), d.AuditPurger).
		WithInviteNotifier(admins.NewInviteNotifier(
			admins.NewPortalInviteMailer(d.Config.PortalInviteEmailURL, d.Config.PortalInviteEmailSecret),
			d.Config.PortalPublicURL,
		)).
		// A roster write can switch a vertical back on for a district; the counters of the pages
		// customers saw while it was off are dropped then (0178).
		WithVerticalCoverage(districts.NewRepo(d.Pool)).
		// The customer directory is read-through cached per (role, scope, search, page) in Valkey.
		WithCache(d.Cache).
		Register(r)
	portal.NewHandler(portalRepo, d.Cache, adminsRepo, d.Config.PortalJWTSecret, d.Config.PortalPepper).Register(r)
	// Central remote config (0059): public GET /app-config for the mobile apps + SUPER_ADMIN control
	// plane (GET/PUT/DELETE /admin/app-config). Audited through the admins context.
	appconfig.NewHandler(appconfigRepo, adminsRepo).Register(r)
	portalHasher := portal.NewHasher(d.Config.PortalPepper)
	// Delegated admin hierarchy (0179): super sub admins, super zonal admins and district sub admins.
	// Grants are minted into the portal token; auth.Require enforces the authz route map.
	hierarchy.NewHandler(hierarchy.NewRepo(d.Pool, portalHasher)).Register(r)
	// Maker–checker queue (0179): pending approvals, decision and execution.
	approvals.NewHandler(approvalsStore).Register(r)
	// Versioned legal documents (0232): public reads for the landing page, the app and the seller
	// setup screen, plus the Super Admin view/update surface (no create, no delete).
	legal.NewHandler(legalRepo, d.Cache, adminsRepo).Register(r)
	sellersHandler := sellers.NewHandler(sellersRepo, d.Cache, adminsRepo,
		portal.NewSellerLoginProvisioner(portalRepo, portalHasher)).
		WithSubUsers(portal.NewSubUserLoginProvisioner(portalRepo, portalHasher)).
		WithAdminAudience(notificationsRepo).
		WithPhotos(mediaRepo).
		WithPhotoURLs(d.Signer.PublicURL).
		WithLegal(legalRepo).
		WithNotifier(notificationsRepo)
	// The seller's own phone OTP proof (POST /sellers/me/verify-phone) verifies a Firebase ID token
	// with the same verifier the auth middleware uses; with no project id the route answers 503
	// rather than trusting an unverified token.
	if authConfig.Firebase != nil {
		sellersHandler.WithFirebaseVerifier(authConfig.Firebase)
	}
	sellersHandler.Register(r)
	promo.NewHandler(promoRepo, d.Cache, adminsRepo).Register(r)
	// The Super Admin's per-seller ad view shows what the billed clicks are deducted from: the same
	// net sales balance the payouts board pays.
	ads.NewHandler(adsRepo, d.Cache, adminsRepo).WithSalesBalance(payoutsRepo).Register(r)
	// Manual seller payouts: super/state board + seller-read ledger. Razorpay Route/settlement was
	// removed; a payout is a recorded "Mark as Paid" entry with balance carry-forward (0077).
	payouts.NewHandler(payoutsRepo, d.Cache, adminsRepo).Register(r)
	tax.NewHandler(tax.NewRepo(d.Pool)).Register(r)
	// Central superadmin category taxonomy (0067): read tree/rail for every app + CRUD for the portal.
	// The list reads are read-through cached per filter (see categories.WithCache).
	categories.NewHandler(categories.NewRepo(d.Pool)).WithCache(d.Cache).Register(r)
	districts.NewHandler(districts.NewRepo(d.Pool), adminsRepo, func() error {
		return geo.Reload(context.Background(), d.Pool)
	}).WithZoneSync(func(ctx context.Context, code string, active bool) error {
		// Reactivating a district fills its zero-cell delivery zones from the district centroid
		// (the same idempotent fill the zone console's Auto-fill uses). Deactivation's pause
		// sync runs inside districts.Repo.SetActive.
		if !active {
			return nil
		}
		_, err := deliveryRepo.AutoGenerateDistrictZones(ctx, code, delivery.ZoneAutoGenerateRequest{})
		return err
	}).Register(r)
	reference.NewHandler(reference.NewRepo(d.Pool)).Register(r)
	analytics.NewHandler(analytics.NewRepo(d.Pool)).Register(r)
	users.NewHandler(users.NewRepo(d.Pool)).Register(r)
	support.NewHandler(supportRepo, adminsRepo).WithNotifier(notificationsRepo).Register(r)
	deliveryHandler.Register(r)
	weather.NewHandler(weatherChecker, adminsRepo).Register(r)
	festival.NewHandler(festivalRepo, adminsRepo).Register(r)
	media.NewHandler(mediaRepo, r2Signer, d.Cache, adminsRepo, d.Sweeper).Register(r)
	// Public media without a CDN custom domain: a stable /assets/{key} URL that 302-redirects to a
	// short-lived presigned GET, so cached JSON can hold a non-expiring URL (R2_CDN_BASE unset).
	r.Get("/assets/*", publicAssetRedirect(d.Signer))
	if d.Signer != nil && d.Signer.Local() {
		r.Get("/local-media/{bucket}/{key...}", localMediaHandler(d.Signer))
		r.Put("/local-media/{bucket}/{key...}", localMediaHandler(d.Signer))
		r.Delete("/local-media/{bucket}/{key...}", localMediaHandler(d.Signer))
	}

	// ---- Commerce / RBAC / analytics workstreams: keep the newest Wire lines at the end of the
	// block, one per owning context. Each Wire call must stay a no-op when its repo is nil.

	return r
}

// publicAssetRedirect serves the gateway's own stable public-media path when no CDN custom domain is
// configured (R2_CDN_BASE unset). It presigns a short-lived GET for the public bucket and redirects;
// when a CDN base is set, PublicURL points straight at the CDN and this route is never used.
func publicAssetRedirect(signer *r2.Signer) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimLeft(chi.URLParam(r, "*"), "/")
		if signer == nil || !signer.Enabled() || key == "" || strings.Contains(key, "..") {
			http.NotFound(w, r)
			return
		}
		if signer.Local() {
			body, err := signer.LocalPublicRead(key)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Cache-Control", "private, no-store, max-age=0")
			w.Header().Set("Content-Type", mediaContentType(key))
			_, _ = w.Write(body)
			return
		}
		url, err := signer.PresignGet(r.Context(), signer.PublicBucket(), key, 300*time.Second)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		// The Location is a presigned URL that expires in five minutes, so the redirect itself must
		// never be stored: a cached 302 replays a dead signature and reloads get a 403 from R2.
		w.Header().Set("Cache-Control", "private, no-store, max-age=0")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Pragma", "no-cache")
		http.Redirect(w, r, url, http.StatusFound)
	}
}

// writeInvalidation maps a write subtree to the cached console reads it can move. It is a table,
// matched with a plain path prefix, for one reason: a write is user-initiated and rare while the poll
// it invalidates is not, so dropping the whole subtree of every read a write can change is cheaper to
// maintain than one key per handler — and a route added inside one of these subtrees inherits its
// invalidation for free. A write that never reaches the gateway over HTTP (a background worker, a
// rider's in-app handover) is bounded by the read's own TTL instead; that is what the TTLs are for.
var writeInvalidation = []struct {
	match []string
	purge []string
}{
	{
		// Order boards: a placed order, a status move, a payment settle, a prescription checkout,
		// the Razorpay order/webhook. POST /checkout/validate-coupon is deliberately absent — it is
		// a read that happens per keystroke and moves nothing.
		match: []string{
			"/orders", "/seller/orders", "/admin/orders", "/admin/district/orders",
			"/prescriptions/", "/razorpay/customer/orders", "/webhooks/razorpay/payments",
		},
		purge: []string{cache.OrdersPrefix(), cache.SellerOrdersPrefix(), cache.AdminOrdersPrefix()},
	},
	{
		// Seller console: a shop, its fee/live/availability/cover, a dish, and the public pause
		// projection a customer screen polls (which embeds the live flag and the menu hours).
		match: []string{
			"/seller/stores", "/admin/seller-stores", "/seller/menus",
			"/seller/menu-sections",
		},
		purge: []string{
			cache.SellerStoresPrefix(), cache.SellerMenusPrefix(),
			cache.StoreStatusPrefix(), cache.MenuPrefix(),
		},
	},
	{
		// Seller catalogue: a product, its stock/Eta/batch/expiry, its price, an addon link. All
		// three console boards (/seller/products, /seller/inventory, /seller/pricing) read one key.
		match: []string{
			"/seller/products", "/seller/inventory", "/seller/pricing",
			"/seller/addons", "/seller/menu-addons", "/seller/product-addons", "/admin/products",
		},
		purge: []string{cache.SellerProductsPrefix()},
	},
	{
		// Onboarding: an application, a decision, a KYC document, a document request, a login
		// provision, a profile/store-application edit, an autosaved draft.
		match: []string{"/sellers", "/public/sellers", "/seller-drafts"},
		purge: []string{cache.SellersPrefix},
	},
	{
		// Taxonomy: a category, its children, its header tags, the rail shape.
		match: []string{"/categories", "/admin/categories", "/admin/food-master"},
		purge: []string{cache.TaxonomyCategoriesPrefix()},
	},
	{
		// Portal credentials: a login, its password, its active flag, its agency grants.
		match: []string{"/admin/portal-users", "/admin/seller-credentials"},
		purge: []string{cache.PortalUserBoardPrefix()},
	},
	{
		// Delegated admin hierarchy: a create, a grant edit, a pause/delete, a capability or
		// scope change. Every list/roster read is cached behind the portal-user board.
		match: []string{"/admin/hierarchy"},
		purge: []string{cache.PortalUserBoardPrefix()},
	},
	{
		// Legal documents: a Super Admin update bumps the version, so every public copy (landing
		// page, mobile app, seller setup screen) must be re-read instead of waiting for its TTL.
		match: []string{"/admin/legal"},
		purge: []string{cache.LegalPrefix},
	},
}

// purgeOnWrite drops the cached console reads a successful write can move. It runs after the
// handler, so a rejected write (4xx) or a failed one (5xx) purges nothing — that keeps an
// unauthorised or invalid request from turning into a cache-miss storm — and a 2xx means the row is
// committed, so the reads must not wait for their TTL.
func purgeOnWrite(c *cache.Cache) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		if c == nil || !c.Enabled() {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
			next.ServeHTTP(ww, r)
			switch r.Method {
			case http.MethodGet, http.MethodHead, http.MethodOptions:
				return
			}
			if status := ww.Status(); status < 200 || status >= 300 {
				return
			}
			// Detached from the request: the purge must still land when the client hung up after
			// its write was committed.
			ctx := context.WithoutCancel(r.Context())
			path := r.URL.Path
			for _, rule := range writeInvalidation {
				matched := false
				for _, m := range rule.match {
					if strings.HasPrefix(path, m) {
						matched = true
						break
					}
				}
				if !matched {
					continue
				}
				for _, prefix := range rule.purge {
					c.DelPrefix(ctx, prefix)
				}
				return
			}
		})
	}
}

// healthHandler reports liveness plus per-dependency probes (latency + ok) so a Render
// health-check and uptime alert see a real signal, not just `status:"ok"`. Postgres is the core
// dependency: a configured-but-unreachable pool returns 503. Cache/Mongo are optional (the gateway
// degrades without them) and only mark the response `degraded`.
func healthHandler(d Deps) http.HandlerFunc {
	probe := func(ctx context.Context, fn func(context.Context) error) map[string]any {
		start := time.Now()
		err := fn(ctx)
		return map[string]any{"configured": true, "ok": err == nil, "ms": time.Since(start).Milliseconds()}
	}
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()

		deps := map[string]any{}
		healthy := true
		if d.Pool == nil {
			deps["db"] = map[string]any{"configured": false}
		} else {
			deps["db"] = probe(ctx, d.Pool.Ping)
			if deps["db"].(map[string]any)["ok"] != true {
				healthy = false
			}
		}
		if d.Cache == nil || !d.Cache.Enabled() {
			deps["cache"] = map[string]any{"configured": false}
		} else {
			deps["cache"] = probe(ctx, d.Cache.Ping)
		}
		if d.Mongo == nil {
			deps["mongo"] = map[string]any{"configured": false}
		} else {
			deps["mongo"] = probe(ctx, func(ctx context.Context) error { return d.Mongo.Client().Ping(ctx, nil) })
		}

		status, code := "ok", http.StatusOK
		if !healthy {
			status, code = "degraded", http.StatusServiceUnavailable
		}
		httpx.JSON(w, code, map[string]any{
			"status":       status,
			"db":           d.Pool != nil,
			"cache":        d.Cache.Enabled(),
			"mongo":        d.Mongo != nil,
			"dependencies": deps,
			"time":         time.Now().UTC().Format(time.RFC3339),
		})
	}
}

// maxAVIFBodyBytes is the request-body ceiling for POST /media/avif. It must match the handler's
// own input cap (media.maxAVIFInputBytes): the conversion endpoint is the only route that carries raw
// image bytes, because no client on either surface can encode AVIF.
const maxAVIFBodyBytes = 12 << 20

// maxPosterBodyBytes is the request-body ceiling for POST /admin/sdui/media. The portal sends an
// already-cropped 16:10 WebP poster as raw bytes (server-side upload, no browser→R2 PUT), so it is
// the second binary-ingest exception.
const maxPosterBodyBytes = 8 << 20

// bodyLimit applies the JSON body ceiling per path. Every endpoint is JSON and stays at the global
// DefaultMaxBodyBytes; the two binary-ingest routes (AVIF conversion, SDUI poster) get their own caps.
// One middleware (rather than nesting a bigger reader inside a smaller one) because an inner
// MaxBytesReader cannot raise a limit the outer one already clamped.
func bodyLimit() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body == nil {
				next.ServeHTTP(w, r)
				return
			}
			limit := int64(httpx.DefaultMaxBodyBytes)
			switch r.URL.Path {
			case "/media/avif":
				limit = maxAVIFBodyBytes
			case "/public/media/kyc":
				limit = maxPosterBodyBytes
			case "/admin/sdui/media":
				limit = maxPosterBodyBytes
			}
			r.Body = http.MaxBytesReader(w, r.Body, limit)
			next.ServeHTTP(w, r)
		})
	}
}

// mediaBodyLimit caps bodies on the R2 media routes at 256 KiB — well below the global 1 MiB — so
// an oversized presign/confirm body is rejected before it is read. Uploads stream directly to R2 via
// a presigned URL, so no media endpoint legitimately carries image bytes. /media/avif is exempt: it is
// the byte-ingest exception and owns its limit in bodyLimit.
func mediaBodyLimit() func(http.Handler) http.Handler {
	const mediaMaxBodyBytes = 256 << 10
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body != nil && strings.HasPrefix(r.URL.Path, "/media/") && r.URL.Path != "/media/avif" {
				r.Body = http.MaxBytesReader(w, r.Body, mediaMaxBodyBytes)
			}
			next.ServeHTTP(w, r)
		})
	}
}

// sensitiveThrottle applies a tighter concurrency cap (10) to abuse-prone writes on top of the
// global Throttle(100): OTP/rating/media bursts must not be able to consume the whole
// server's concurrency. The limiter is built once so the semaphore is shared across requests.
func sensitiveThrottle() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		sensitive := middleware.Throttle(10)(next)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if isSensitiveRequest(r) {
				sensitive.ServeHTTP(w, r)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func isSensitiveRequest(r *http.Request) bool {
	path := r.URL.Path
	switch {
	case r.Method == http.MethodPost && path == "/errors":
		return true
	case r.Method == http.MethodPost && path == "/ads/events":
		return true
	case r.Method == http.MethodPut && strings.HasPrefix(path, "/vendors/") && strings.HasSuffix(path, "/rating"):
		return true
	case strings.HasPrefix(path, "/media/"):
		return true
	case path == "/public/media/kyc":
		return true
	case strings.HasPrefix(path, "/auth/portal/"):
		return true
	case strings.HasPrefix(path, "/admin/portal-users"):
		return true
	default:
		return false
	}
}

// httpLogger is the API's structured log destination: JSON on stdout, the one line format Render and the
// Loki drain parse. Tests swap it to capture output.
var httpLogger = slog.New(slog.NewJSONHandler(os.Stdout, nil))

// errorLogger writes one structured slog line for every 5xx response regardless of OTEL_ENABLED: the
// full request logger is opt-in, and a 5xx that leaves no trace cannot be debugged. It never logs
// request bodies, query strings or auth headers.
func errorLogger(logger *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
			next.ServeHTTP(ww, r)
			if ww.Status() >= http.StatusInternalServerError {
				logger.Error("http 5xx",
					"method", r.Method,
					"path", r.URL.Path,
					"status", ww.Status(),
					"request_id", middleware.GetReqID(r.Context()),
					"duration_ms", time.Since(start).Milliseconds(),
				)
			}
		})
	}
}

// Request budgets. The interactive routes answer in 10s; the two byte-ingest routes carry an image in
// the request body and are uploaded from phones on mobile data, so 10s was cancelling their insert.
const (
	requestTimeout      = 10 * time.Second
	binaryUploadTimeout = 60 * time.Second
)

// routeTimeout applies binaryUploadTimeout to the byte-ingest routes and requestTimeout to everything
// else.
func routeTimeout() func(http.Handler) http.Handler {
	fast := middleware.Timeout(requestTimeout)
	slow := middleware.Timeout(binaryUploadTimeout)
	return func(next http.Handler) http.Handler {
		fastHandler, slowHandler := fast(next), slow(next)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if isBinaryUpload(r) {
				slowHandler.ServeHTTP(w, r)
				return
			}
			fastHandler.ServeHTTP(w, r)
		})
	}
}

// isBinaryUpload reports the routes that accept image bytes in the request body and store them
// themselves (no presigned URL): they own both the longer timeout and the larger body ceiling.
func isBinaryUpload(r *http.Request) bool {
	switch r.URL.Path {
	case "/media/avif", "/public/media/kyc":
		return r.Method == http.MethodPost
	default:
		return false
	}
}

// requestLogger emits one structured slog line per request. It is gated by OTEL_ENABLED
// so local dev (and tests) stay quiet; never logs request bodies or auth headers.
func requestLogger() func(http.Handler) http.Handler {
	logger := httpLogger
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
			next.ServeHTTP(ww, r)
			logger.Info("request",
				"method", r.Method,
				"path", r.URL.Path,
				"status", ww.Status(),
				"bytes", ww.BytesWritten(),
				"request_id", middleware.GetReqID(r.Context()),
				"duration_ms", time.Since(start).Milliseconds(),
			)
		})
	}
}

// productionWebOrigins are the origins of the public web properties (the apex + www landing page and
// the seller portal's custom domains). They are always allowed in addition to ALLOWED_ORIGINS so the
// anonymous /public/* calls the landing page makes (geo, categories, contract tiers, KYC upload,
// seller application) and the /media/avif upload never depend on an operator env entry being present.
var productionWebOrigins = []string{
	"https://www.faazio.com",
	"https://faazio.com",
}

// corsMiddleware is an explicit allow-list: only a configured origin gets CORS headers (default
// deny). A literal `*` is honoured only when the operator explicitly configures it.
func corsMiddleware(origins []string) func(http.Handler) http.Handler {
	allowed := map[string]struct{}{}
	wildcard := false
	for _, o := range append(append([]string{}, productionWebOrigins...), origins...) {
		o = strings.TrimSpace(o)
		switch o {
		case "":
			continue
		case "*":
			wildcard = true
		default:
			allowed[o] = struct{}{}
		}
	}
	const (
		allowHeaders = "Authorization, Content-Type"
		allowMethods = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
	)
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if origin := r.Header.Get("Origin"); origin != "" {
				// Vary is set whether or not the origin is allowed: the cached (or not) response
				// must never be replayed to a different origin.
				w.Header().Add("Vary", "Origin")
				_, ok := allowed[origin]
				if wildcard || ok {
					// Reflect the origin (rather than "*") so bearer/credentialed calls and Vary behave.
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Access-Control-Allow-Methods", allowMethods)
					w.Header().Set("Access-Control-Allow-Headers", allowHeaders)
					w.Header().Set("Access-Control-Max-Age", "600")
				}
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// railAds adapts the ads context to contracts.SponsoredSource: the SDUI compile pass interleaves
// served inline ads into every organic product/food rail. Keeping the adapter here (the composition
// root) means neither context imports the other's types.
type railAds struct{ repo *ads.Repo }

func (a railAds) LiveInline(ctx context.Context, vertical, district string) ([]contracts.SponsoredAd, error) {
	rows, err := a.repo.LiveInline(ctx, vertical, district)
	if err != nil {
		return nil, err
	}
	out := make([]contracts.SponsoredAd, 0, len(rows))
	for _, ad := range rows {
		// Money crosses this boundary once: the ads context reads paisa, the feed contract shows
		// whole rupees (the same rule every catalog row follows).
		var mrp *int64
		if ad.MRPPaisa != nil && *ad.MRPPaisa > ad.PricePaisa {
			rupees := *ad.MRPPaisa / 100
			mrp = &rupees
		}
		out = append(out, contracts.SponsoredAd{
			SlotID: ad.SlotID, SellerID: ad.SellerID, ProductID: ad.ProductID,
			ItemType: ad.ItemType, Vertical: ad.Vertical, Placement: ad.Placement,
			StoreID: ad.StoreID, StoreName: ad.StoreName, Name: ad.Name, NameTA: ad.NameTA,
			Image: ad.ImageURL, Emoji: ad.Emoji, Price: ad.PricePaisa / 100,
			OriginalPrice: mrp, Rating: ad.Rating, SubCategoryID: ad.SubCategoryID,
			ParentCategoryID: ad.ParentCategory, OpenTime: ad.OpenTime, CloseTime: ad.CloseTime,
			ManualClosed: ad.ManualClosed, IsOpen: ad.IsOpen,
			Availability: ad.Availability, ImpressionToken: ad.ImpressionToken,
		})
	}
	return out, nil
}
