package catalog

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/authtest"
	"github.com/faazio/server/gateway/internal/platform/cache"
	"github.com/faazio/server/gateway/internal/platform/testenv"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// stubReadiness answers one fixed readiness verdict, so the product gate can be exercised without
// importing the sellers context (boundary rule §2).
type stubReadiness struct{ r contracts.SellerReadiness }

func (s stubReadiness) Readiness(context.Context, string) (contracts.SellerReadiness, error) {
	return s.r, nil
}

func readinessRouter(t *testing.T, pool *pgxpool.Pool, c *cache.Cache, r contracts.SellerReadiness) http.Handler {
	t.Helper()
	router := chi.NewRouter()
	router.Use(authtest.Middleware())
	NewHandler(New(pool), c, nil, nil, nil).WithReadiness(stubReadiness{r: r}).Register(router)
	return router
}

// TestCreateProductRefusedWhileSetupIncomplete is the 0232 gate: a seller whose phone is not
// verified or whose agreements are unsigned is refused 403 setup_incomplete with the readiness
// payload; a seller missing only a GSTIN or a document creates normally (the missing details are a
// reminder on the Notifications page, not a block); an admin creating on their behalf is never gated.
func TestCreateProductRefusedWhileSetupIncomplete(t *testing.T) {
	pool := testenv.Pool(t)
	c := testenv.Cache(t)
	sellerID, storeID := seedSellerAndStore(t, pool, "TCH")
	body := `{"storeId":"` + storeID + `","name":"N","category":"C","price":10}`

	incomplete := contracts.SellerReadiness{
		SetupComplete:         false,
		CreationReady:         false,
		MissingFields:         []string{"gstin", "fssai_number"},
		MissingDocuments:      []string{"SHOP_PHOTO"},
		PhoneVerified:         false,
		TargetPhone:           "+919876500000",
		AgreementsSigned:      false,
		PendingAgreementSlugs: []string{"SELLER_TERMS"},
	}
	gated := readinessRouter(t, pool, c, incomplete)

	rec := call(t, gated, http.MethodPost, "/seller/products", body, sellerHeaders(sellerID))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("incomplete setup status = %d, want 403; body=%s", rec.Code, rec.Body.String())
	}
	got := rec.Body.String()
	for _, want := range []string{`"code":"setup_incomplete"`, `"missingFields":["gstin","fssai_number"]`, `"pendingAgreementSlugs":["SELLER_TERMS"]`} {
		if !strings.Contains(got, want) {
			t.Fatalf("403 body = %s, want it to carry %s", got, want)
		}
	}

	// An admin moderating on the seller's behalf is never gated by the seller's setup.
	super := map[string]string{"X-Dev-Role": "SUPER_ADMIN"}
	if rec := call(t, gated, http.MethodPost, "/seller/products", body, super); rec.Code != http.StatusCreated {
		t.Fatalf("super-admin status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}

	// Missing details and documents, phone verified + agreements signed: creation is allowed.
	detailsPending := readinessRouter(t, pool, c, contracts.SellerReadiness{
		SetupComplete:         false,
		CreationReady:         true,
		MissingFields:         []string{"gstin", "fssai_number"},
		MissingDocuments:      []string{"SHOP_PHOTO"},
		PhoneVerified:         true,
		AgreementsSigned:      true,
		PendingAgreementSlugs: []string{},
	})
	if rec := call(t, detailsPending, http.MethodPost, "/seller/products", body, sellerHeaders(sellerID)); rec.Code != http.StatusCreated {
		t.Fatalf("missing-details-only status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}

	// Complete setup clears the gate for the seller too.
	ready := readinessRouter(t, pool, c, contracts.SellerReadiness{
		SetupComplete:         true,
		CreationReady:         true,
		MissingFields:         []string{},
		MissingDocuments:      []string{},
		PhoneVerified:         true,
		AgreementsSigned:      true,
		PendingAgreementSlugs: []string{},
	})
	if rec := call(t, ready, http.MethodPost, "/seller/products", body, sellerHeaders(sellerID)); rec.Code != http.StatusCreated {
		t.Fatalf("complete setup status = %d, want 201; body=%s", rec.Code, rec.Body.String())
	}
}
