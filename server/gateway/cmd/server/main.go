// Command server runs the Faazio production modular monolith: one chi binary hosting all
// six bounded contexts over Supabase (Postgres) + MongoDB + Aiven Valkey.
// See docs/architecture/mvp-backend.md and monolith-breakdown.md.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/faazio/server/gateway/internal/admins"
	"github.com/faazio/server/gateway/internal/blood"
	"github.com/faazio/server/gateway/internal/catalog"
	"github.com/faazio/server/gateway/internal/categories"
	"github.com/faazio/server/gateway/internal/districts"
	"github.com/faazio/server/gateway/internal/media"
	"github.com/faazio/server/gateway/internal/notifications"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/cloudflare"
	"github.com/faazio/server/gateway/internal/platform/config"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/faazio/server/gateway/internal/platform/geo"
	"github.com/faazio/server/gateway/internal/platform/mongo"
	"github.com/faazio/server/gateway/internal/platform/r2"
	"github.com/faazio/server/gateway/internal/portal"
	"github.com/faazio/server/gateway/internal/sellers"
	"github.com/faazio/server/gateway/internal/server"
)

func main() {
	cfg := config.Load()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("db: %v", err)
	}
	if pool != nil {
		defer pool.Close()
	} else {
		log.Print("DATABASE_URL unset — starting without Postgres (health-only)")
	}

	// Seed the in-process district mirror from admins.district_master (the DB is the authority; the
	// embedded seed is only the no-database fallback). Later writes reload it through the districts
	// handler, so a newly created district validates for onboarding without a restart.
	if pool != nil {
		if err := geo.Init(ctx, pool); err != nil {
			log.Printf("geo: district mirror NOT loaded from DB (%v) — serving the embedded seed", err)
		}
	}

	valkey, err := cache.Connect(ctx, cfg.ValkeyURL)
	if err != nil {
		log.Fatalf("cache: %v", err)
	}
	defer func() { _ = valkey.Close() }()

	mongoDB, err := mongo.Connect(ctx, cfg.MongoURI, cfg.MongoDatabase)
	if err != nil {
		log.Fatalf("mongo: %v", err)
	}
	if mongoDB != nil {
		log.Printf("mongo connected (db=%s)", cfg.MongoDatabase)
	}

	logPortalStartup(ctx, cfg, pool)
	logPaymentStartup(cfg)

	// Notification outbox drain worker. The worker is always constructed so the admin manual trigger
	// (POST /notifications/drain) works; the background loop only runs when at least one transport is
	// configured, so PENDING rows are never marked SENT without a real delivery attempt. Two
	// transports feed one router: the embedded FCM HTTP v1 sender (alerts + Android/background) and a
	// direct APNs sender (PushKit VoIP only — FCM cannot carry `apns-push-type: voip`). When both are
	// unset push delivery is disabled and an admin drain returns 503 push_unconfigured without
	// touching PENDING rows (their in-app inbox read is unaffected).
	workerCtx, stopWorkers := context.WithCancel(context.Background())
	defer stopWorkers()
	var fcmSender notifications.Sender
	if cfg.FCMProjectID != "" && cfg.FCMServiceAccount != "" {
		sender, fcmErr := notifications.NewFCMSender(cfg.FCMProjectID, []byte(cfg.FCMServiceAccount))
		if fcmErr != nil {
			log.Printf("notifications: fcm sender disabled (%v)", fcmErr)
		} else {
			fcmSender = sender
			log.Printf("notifications: using FCM HTTP v1 sender (project=%s)", cfg.FCMProjectID)
		}
	}
	var apnsSender notifications.Sender
	if cfg.APNsKeyID != "" && cfg.APNsTeamID != "" && cfg.APNsPrivateKeyPEM != "" {
		sender, apnsErr := notifications.NewAPNSender(
			cfg.APNsKeyID, cfg.APNsTeamID, []byte(cfg.APNsPrivateKeyPEM), cfg.APNsTopic, cfg.APNsEnvironment)
		if apnsErr != nil {
			log.Printf("notifications: apns sender disabled (%v)", apnsErr)
		} else {
			apnsSender = sender
			log.Printf("notifications: using APNs VoIP sender (topic=%s env=%s)", cfg.APNsTopic, cfg.APNsEnvironment)
		}
	}
	pushRouter := notifications.NewMultiSender(fcmSender, apnsSender)
	notifyWorker := notifications.NewWorker(notifications.New(pool, valkey), pushRouter, nil)
	if pushRouter != nil && pool != nil {
		go notifyWorker.Run(workerCtx)
	}
	// A missing/broken transport config must be loud at boot, not surface as a silent no-push outage.
	// Greppable key=value, matching the portal_auth= line above.
	if pushRouter == nil && pool != nil {
		log.Print("notifications_push=disabled reason=no_push_transport hint=set FCM_PROJECT_ID + FCM_SERVICE_ACCOUNT_JSON and/or APNS_KEY_ID + APNS_TEAM_ID + APNS_PRIVATE_KEY_PEM (docs/RUNBOOKS/FIREBASE_AUTH.md)")
	} else if pushRouter != nil {
		log.Printf("notifications_push=%s", pushTransports(fcmSender, apnsSender))
	}

	// Media plane: one R2 signer shared by the registry, the GC sweeper and the CDN purge worker.
	// The signer/purger are nil when their credentials are unset, so each worker is disabled rather than
	// making broken calls. GC reclaims orphaned DRAFT uploads; the purge worker LISTENs on media_updated
	// and purges CDN URLs (URL purge only when CF_ZONE_ID/CF_API_TOKEN are set).
	r2Signer := r2.New(r2.Config{
		AccountID:     cfg.R2AccountID,
		AccessKeyID:   cfg.R2AccessKeyID,
		SecretKey:     cfg.R2SecretKey,
		PublicBucket:  cfg.R2PublicBucket,
		PrivateBucket: cfg.R2PrivateBucket,
		CDNBase:       cfg.R2CDNBase,
		PublicBase:    cfg.PublicBaseURL,
		LocalDir:      cfg.LocalMediaDir,
	})
	mediaRepo := media.New(pool)
	mediaGC := media.NewSweeper(mediaRepo, r2Signer, nil)
	if mediaGC.Enabled() && pool != nil {
		go mediaGC.Run(workerCtx)
	}
	mediaPurgeQueue := media.NewPurgeQueueDrainer(mediaRepo, r2Signer, nil)
	if mediaPurgeQueue.Enabled() && pool != nil {
		go mediaPurgeQueue.Run(workerCtx)
	}
	mediaPurge := media.NewPurgeWorker(pool, r2Signer, cloudflare.New(cloudflare.Config{
		ZoneID: cfg.CFZoneID, APIToken: cfg.CFAPIToken,
	}), valkey, nil)
	if mediaPurge.Enabled() {
		go mediaPurge.Run(workerCtx)
	}
	if mediaGC.Enabled() {
		log.Print("media workers started (gc)")
	}
	if mediaPurge.Enabled() {
		log.Print("media workers started (cdn purge)")
	}

	// Audit-log retention worker: nightly 00:00 IST purge of rows older than 7 days (0037).
	// Deliberately NOT pg_cron — this gateway is the single scheduling authority (superadmin
	// decision); the migration documents the optional pg_cron alternative for teams that want an
	// out-of-band fire-and-forget scheduler. Requires Postgres; disabled otherwise.
	auditPurger := admins.NewPurger(admins.New(pool), nil)
	if pool != nil {
		go auditPurger.Run(workerCtx)
	}

	// Credential trash worker: hourly sweep of soft-deleted portal logins past the 7-day undo window
	// (0128). Runs only with a database; the console also sweeps on every list read.
	if pool != nil {
		go portal.NewPurger(portal.New(pool), nil).Run(workerCtx)
	}

	// Catalogue + district + category trash workers: hourly sweep of soft-deleted listings (0089),
	// districts (0134) and categories (0136) past their 7-day undo window. The gateway is the
	// scheduling authority; pg_cron remains an optional out-of-band scheduler, and each console list
	// also sweeps on read.
	if pool != nil {
		go catalog.NewPurger(catalog.New(pool), nil).Run(workerCtx)
		go districts.NewPurger(districts.NewRepo(pool), nil).Run(workerCtx)
		go categories.NewPurger(categories.NewRepo(pool), nil).Run(workerCtx)
	}

	// Blood request expiry worker: deletes requests past the requester's chosen shelf life (1/2/5/7
	// days) so the contact/address on them leaves the database. The board also hides expired rows on
	// read, so this is the durable half. Hourly, one indexed delete per pass.
	if pool != nil {
		go blood.NewSweeper(blood.New(pool), nil).Run(workerCtx)
	}

	// Seller deletion drainer: a terminal order drains its PENDING_DELETION seller inline, and this
	// sweep retries anything a missed event left behind (0193).
	if pool != nil {
		go sellers.NewDrainer(sellers.New(pool), 0, nil).Run(workerCtx)
	}

	handler := server.NewRouter(server.Deps{
		Config:  cfg,
		Pool:    pool,
		Cache:   valkey,
		Mongo:   mongoDB,
		Drainer: notifyWorker,
		// Same worker: a call push nudges it so the ring is delivered in milliseconds, not on the
		// next 30s tick (which would outlive the 45s ring TTL).
		PushNudger: notifyWorker,
		Signer:     r2Signer,
		Sweeper:    mediaGC,
		// Manual SUPER_ADMIN trigger parity with POST /media/gc (test/ops without waiting for midnight).
		AuditPurger: auditPurger,
		// Delivery offer expiry: releases 45 s accept windows that no rider acted on.
		WorkersCtx: workerCtx,
	})

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		// /media/avif converts a photo to AVIF inside the request (detached from the router's 10s
		// timeout, bounded at 45s) and can legitimately take 15–25s on a shared instance. The socket
		// write window must outlast that bound, or the client loses the JSON response even though the
		// asset row was written.
		WriteTimeout: 60 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	go func() {
		log.Printf("faazio gateway listening on %s", cfg.Addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("listen: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("shutdown: %v", err)
	}
	log.Print("gateway stopped")
}

// pushTransports names the live push transports for the greppable boot line (fcm, apns, apns+fcm).
func pushTransports(fcm, apns notifications.Sender) string {
	switch {
	case fcm != nil && apns != nil:
		return "apns+fcm"
	case apns != nil:
		return "apns"
	default:
		return "fcm"
	}
}

// logPaymentStartup reports whether the customer Razorpay rail is configured. Mirrors the
// greppable portal_auth= log: a missing key pair means checkout returns 503 payments_disabled and
// the webhook rejects every request, so it must be visible at boot. Never logs a key or secret.
func logPaymentStartup(cfg config.Config) {
	if cfg.RazorpayKeyID == "" || cfg.RazorpayKeySecret == "" {
		log.Print("razorpay_customer=disabled reason=keys_unset hint=set RAZORPAY_KEY_ID + RAZORPAY_KEY_SECRET (+ RAZORPAY_WEBHOOK_SECRET) before accepting payments")
		return
	}
	log.Print("razorpay_customer=enabled")
}

// logPortalStartup emits the two facts that explain a portal 503 in the Render logs: whether the
// signing secret is set and whether the credential tables (0032 + 0033) are applied. Never logs the
// secret/pepper or the database URL.
func logPortalStartup(ctx context.Context, cfg config.Config, pool *db.Pool) {
	if cfg.PortalJWTSecret == "" {
		log.Print("portal_auth=disabled reason=jwt_secret_empty (set PORTAL_JWT_SECRET; docs/RUNBOOKS/PORTAL_AUTH.md)")
	} else {
		log.Print("portal_auth=enabled")
	}
	status := portal.CheckSchema(ctx, pool)
	switch {
	case pool == nil:
		log.Print("portal_tables=unknown reason=database_unconfigured")
	case !status.Tables:
		log.Print("portal_tables=missing hint=apply migrations 0032 + 0033")
	case !status.Scoped:
		log.Print("portal_tables=partial hint=apply migration 0033")
	case !status.Lifetime:
		log.Print("portal_tables=partial hint=apply migration 0038")
	default:
		log.Print("portal_tables=ok")
	}
}
