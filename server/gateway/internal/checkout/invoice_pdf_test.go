package checkout

import (
	"strings"
	"testing"

	"github.com/faazio/server/gateway/internal/platform/taxmath"
)

func TestRenderInvoicePDFIncludesHSNBreakdown(t *testing.T) {
	inv := taxmath.Invoice{
		InvoiceNumber:     "INV-1",
		OrderNumber:       "ORD-1",
		TotalPaisa:        118000,
		HSNBreakdown: []taxmath.HSNSummary{
			{HSNCode: "3004", GSTRatePct: 18, TaxableValuePaisa: 100000, ProductTaxPaisa: 18000},
		},
	}
	pdf := string(RenderInvoicePDF(inv))
	if !strings.HasPrefix(pdf, "%PDF-1.4") {
		t.Fatalf("not a PDF")
	}
	if !strings.Contains(pdf, "HSN 3004 | GST 18% | Taxable INR 1000.00 | Tax INR 180.00") {
		t.Fatalf("PDF missing HSN summary line")
	}
}
