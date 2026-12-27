package checkout

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/faazio/server/gateway/internal/platform/taxmath"
)

// TestPlaceOrderPersistsHSNInvoiceAgainstPostgres drives the real placement handler against a
// real Postgres and asserts the stored invoice row, its HSN breakup JSONB, idempotent re-insert,
// PDF render state and ownership check.
func TestPlaceOrderPersistsHSNInvoiceAgainstPostgres(t *testing.T) {
	h, pool, c := newCheckoutRouter(t)
	ctx := context.Background()
	productID, _ := pickInStockProduct(t, pool)

	suffix := time.Now().UnixNano()
	userID := fmt.Sprintf("it-inv-user-%d", suffix)
	if _, err := pool.Exec(ctx, `
		insert into checkout.users (user_id, name, email, phone)
		values ($1, 'IT Invoice', $2, $3)`,
		userID, fmt.Sprintf("it-inv-%d@example.test", suffix), fmt.Sprintf("+91%010d", suffix%1_000_000_0000)); err != nil {
		t.Fatalf("create invoice test user: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from checkout.users where user_id = $1`, userID)
	})

	var oldHSN string
	if err := pool.QueryRow(ctx, `select hsn_code from catalog.products where id = $1`, productID).Scan(&oldHSN); err != nil {
		t.Fatalf("read product hsn_code: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(),
			`update catalog.products set hsn_code = $2 where id = $1`, productID, oldHSN)
	})
	if _, err := pool.Exec(ctx, `update catalog.products set hsn_code = '30049099' where id = $1`, productID); err != nil {
		t.Fatalf("set product hsn_code: %v", err)
	}

	key := fmt.Sprintf("it-inv-%d", suffix)
	body := fmt.Sprintf(`{"items":[{"productId":%q,"qty":1}],"idempotencyKey":%q,"paymentMethod":"COD","fulfillment":"PICKUP"}`, productID, key)
	rec := callAPI(t, h, http.MethodPost, "/orders", body, map[string]string{"X-Dev-User": userID})
	if rec.Code != http.StatusCreated {
		t.Fatalf("place status = %d body=%s", rec.Code, rec.Body.String())
	}
	var placed struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &placed); err != nil || placed.ID == "" {
		t.Fatalf("decode order: %v (%s)", err, rec.Body.String())
	}
	t.Cleanup(cleanupOrder(pool, c, placed.ID, productID))

	var invoiceID, invoiceNumber, splitID, hsnRaw, pdfStatus string
	if err := pool.QueryRow(ctx, `
		select invoice_id, invoice_number, coalesce(split_id,''), coalesce(hsn_breakdown,'[]'::jsonb)::text, pdf_status
		  from tax.tax_invoices where order_id = $1`, placed.ID).
		Scan(&invoiceID, &invoiceNumber, &splitID, &hsnRaw, &pdfStatus); err != nil {
		t.Fatalf("load persisted invoice: %v", err)
	}
	if splitID == "" {
		t.Fatalf("single-store order invoice split_id is empty")
	}
	if pdfStatus != "PENDING" {
		t.Fatalf("pdf_status = %q, want PENDING", pdfStatus)
	}
	var storedHSN []taxmath.HSNSummary
	if err := json.Unmarshal([]byte(hsnRaw), &storedHSN); err != nil {
		t.Fatalf("decode stored hsn_breakdown: %v (%s)", err, hsnRaw)
	}
	if len(storedHSN) != 1 || storedHSN[0].HSNCode != "30049099" {
		t.Fatalf("stored hsn_breakdown = %+v, want one 30049099 row", storedHSN)
	}
	if storedHSN[0].TaxableValuePaisa <= 0 || storedHSN[0].ProductTaxPaisa <= 0 ||
		storedHSN[0].TaxableValuePaisa+storedHSN[0].ProductTaxPaisa <= 0 {
		t.Fatalf("stored hsn row = %+v, want non-zero taxable and tax", storedHSN[0])
	}

	repo := NewWithCache(pool, c)
	inv, ok, err := repo.InvoiceForUser(ctx, placed.ID, userID)
	if err != nil || !ok {
		t.Fatalf("InvoiceForUser = ok:%v err:%v", ok, err)
	}
	if inv.InvoiceID != invoiceID || inv.InvoiceNumber != invoiceNumber || inv.SplitID != splitID {
		t.Fatalf("read invoice (%s,%s,%s) != stored (%s,%s,%s)",
			inv.InvoiceID, inv.InvoiceNumber, inv.SplitID, invoiceID, invoiceNumber, splitID)
	}
	if len(inv.HSNBreakdown) != 1 || inv.HSNBreakdown[0].HSNCode != "30049099" {
		t.Fatalf("read HSNBreakdown = %+v, want one 30049099 row", inv.HSNBreakdown)
	}
	var taxSum, taxTotal int64
	for _, row := range inv.HSNBreakdown {
		taxSum += row.TaxableValuePaisa
		taxTotal += row.ProductTaxPaisa
	}
	if taxSum != inv.TaxableValuePaisa || taxTotal != inv.ProductTaxPaisa {
		t.Fatalf("HSN sums (%d,%d) != invoice totals (%d,%d)",
			taxSum, taxTotal, inv.TaxableValuePaisa, inv.ProductTaxPaisa)
	}
	if _, ok, err := repo.InvoiceForUser(ctx, placed.ID, "someone-else"); err != nil || ok {
		t.Fatalf("InvoiceForUser for another user = ok:%v err:%v, want ok:false", ok, err)
	}

	pdf := string(RenderInvoicePDF(inv))
	if !strings.Contains(pdf, "HSN Summary") || !strings.Contains(pdf, "HSN 30049099") {
		t.Fatalf("rendered PDF does not carry the stored HSN breakdown")
	}

	pending, err := repo.PendingInvoicesForOrder(ctx, placed.ID)
	if err != nil || len(pending) != 1 || pending[0].InvoiceID != invoiceID {
		t.Fatalf("PendingInvoicesForOrder = %+v err=%v, want only %s", pending, err, invoiceID)
	}
	pdfKey := "invoices/" + invoiceID + ".pdf"
	if err := repo.RecordInvoicePDFResult(ctx, invoiceID, pdfKey, true, ""); err != nil {
		t.Fatalf("RecordInvoicePDFResult: %v", err)
	}
	pending, err = repo.PendingInvoicesForOrder(ctx, placed.ID)
	if err != nil || len(pending) != 0 {
		t.Fatalf("PendingInvoicesForOrder after READY = %+v err=%v, want none", pending, err)
	}
	invAfter, ok, err := repo.InvoiceForUser(ctx, placed.ID, userID)
	if err != nil || !ok || invAfter.PDFKey != pdfKey {
		t.Fatalf("InvoiceForUser after READY = (%q, ok:%v, err:%v), want pdf key %q", invAfter.PDFKey, ok, err, pdfKey)
	}

	// Re-inserting the same invoice must be a no-op (idempotent on the immutable invoice row).
	if err := repo.InsertInvoice(ctx, inv); err != nil {
		t.Fatalf("duplicate InsertInvoice returned error: %v", err)
	}
	var count int
	if err := pool.QueryRow(ctx, `select count(*) from tax.tax_invoices where order_id = $1`, placed.ID).Scan(&count); err != nil {
		t.Fatalf("count invoices: %v", err)
	}
	if count != 1 {
		t.Fatalf("tax_invoices rows for order = %d, want 1", count)
	}
}
