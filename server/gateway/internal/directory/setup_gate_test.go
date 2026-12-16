package directory

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// menuReadiness answers one fixed readiness verdict for the dish write gate.
type menuReadiness struct{ r contracts.SellerReadiness }

func (m menuReadiness) Readiness(context.Context, string) (contracts.SellerReadiness, error) {
	return m.r, nil
}

func menuReadinessRouter(t *testing.T, pool *pgxpool.Pool, r contracts.SellerReadiness) http.Handler {
	t.Helper()
	c, err := cache.Connect(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	router.Use(authtest.Middleware())
	NewHandler(New(pool), c, nil, nil).WithReadiness(menuReadiness{r: r}).Register(router)
	return router
}

// TestUpsertMenuRefusedWhileSetupIncomplete is the 0232 gate on the Food menu: an unverified
// phone or unsigned agreement is refused 403 setup_incomplete before any dish is written; a seller
// missing only a licence or a document adds the dish normally (the missing details are a reminder on
// the Notifications page, not a block); a complete shop adds the dish too.
func TestUpsertMenuRefusedWhileSetupIncomplete(t *testing.T) {
	pool := testenv.Pool(t)
	ctx := context.Background()
	sectionID, leafID := seedLeafCategory(t, pool, "Setup Gate")

	sellerID := "sel-dir-" + manageID("")
	if _, err := pool.Exec(ctx, `
		insert into sellers.sellers (seller_id, owner_name, state_code, district_code)
		values ($1,'O','TN','TCH')`, sellerID); err != nil {
		t.Fatalf("seed seller: %v", err)
	}
	venueID := "store-" + manageID("")
	// A live FOOD shop must carry a valid 14-digit FSSAI number (0207), so the seed includes one.
	if _, err := pool.Exec(ctx, `
		insert into directory.stores (id, app, name, seller_id, state_code, is_live, approval_status, fssai_number)
		values ($1,'FOOD','Gate Kitchen',$2,'TN',true,'ACTIVE','12345678901234')`, venueID, sellerID); err != nil {
		t.Fatalf("seed store: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `delete from directory.menus where venue_id=$1`, venueID)
		_, _ = pool.Exec(ctx, `delete from directory.stores where id=$1`, venueID)
		_, _ = pool.Exec(ctx, `delete from sellers.sellers where seller_id=$1`, sellerID)
	})
	_ = sectionID

	body := `{"venueId":"` + venueID + `","name":"Gate Dish","price":120,"subCategoryId":"` + leafID + `"}`

	incomplete := contracts.SellerReadiness{
		SetupComplete:         false,
		CreationReady:         false,
		MissingFields:         []string{"fssai_number"},
		MissingDocuments:      []string{"FSSAI"},
		PhoneVerified:         false,
		AgreementsSigned:      false,
		PendingAgreementSlugs: []string{"SELLER_TERMS", "PARTNER_AGREEMENT", "IP_LICENSE", "PRIVACY_POLICY"},
	}
	gated := menuReadinessRouter(t, pool, incomplete)
	req := httptest.NewRequest(http.MethodPost, "/seller/menus", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Dev-Role", "SELLER")
	req.Header.Set("X-Dev-Seller", sellerID)
	req.Header.Set("X-Dev-User", sellerID)
	rec := httptest.NewRecorder()
	gated.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("incomplete setup status = %d, want 403; body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"code":"setup_incomplete"`) {
		t.Fatalf("403 body = %s, want setup_incomplete", rec.Body.String())
	}

	// Missing a licence and a document, phone verified + agreements signed: the dish is written.
	detailsPending := menuReadinessRouter(t, pool, contracts.SellerReadiness{
		SetupComplete:         false,
		CreationReady:         true,
		MissingFields:         []string{"fssai_number"},
		MissingDocuments:      []string{"FSSAI"},
		PhoneVerified:         true,
		AgreementsSigned:      true,
		PendingAgreementSlugs: []string{},
	})
	req = httptest.NewRequest(http.MethodPost, "/seller/menus", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Dev-Role", "SELLER")
	req.Header.Set("X-Dev-Seller", sellerID)
	req.Header.Set("X-Dev-User", sellerID)
	rec = httptest.NewRecorder()
	detailsPending.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("missing-details-only status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}

	ready := menuReadinessRouter(t, pool, contracts.SellerReadiness{
		SetupComplete:         true,
		CreationReady:         true,
		MissingFields:         []string{},
		MissingDocuments:      []string{},
		PhoneVerified:         true,
		AgreementsSigned:      true,
		PendingAgreementSlugs: []string{},
	})
	req = httptest.NewRequest(http.MethodPost, "/seller/menus", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Dev-Role", "SELLER")
	req.Header.Set("X-Dev-Seller", sellerID)
	req.Header.Set("X-Dev-User", sellerID)
	rec = httptest.NewRecorder()
	ready.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("complete setup status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
}
