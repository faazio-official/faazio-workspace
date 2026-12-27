package checkout

import (
	"bytes"
	"fmt"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/taxmath"
)

// RenderInvoicePDF builds a minimal, valid PDF 1.4 tax invoice for one seller split using only
// the standard library (no external PDF dependency). The content is plain ASCII-safe text with
// the seller identity, GSTIN/FSSAI/drug licence, HSN-wise GST breakup and split reference.
func RenderInvoicePDF(inv taxmath.Invoice) []byte {
	var lines []string
	add := func(format string, args ...any) {
		lines = append(lines, fmt.Sprintf(format, args...))
	}
	add("TAX INVOICE")
	add("Invoice No: %s", inv.InvoiceNumber)
	add("Invoice Date: %s", inv.PlacedDateOrNow())
	add("Order: %s   Split: %s", inv.OrderNumber, firstNonEmpty(inv.SplitID, "-"))
	add("")
	add("Seller: %s", firstNonEmpty(inv.SellerLegalName, inv.SellerName))
	add("GSTIN: %s", firstNonEmpty(inv.SellerGSTIN, "-"))
	if inv.SellerFSSAI != "" {
		add("FSSAI: %s", inv.SellerFSSAI)
	}
	if inv.SellerDrugLicense != "" {
		add("Drug Licence: %s", inv.SellerDrugLicense)
	}
	if inv.PharmacistName != "" {
		add("Pharmacist: %s (%s)", inv.PharmacistName, inv.PharmacistRegNo)
	}
	add("")
	add("Taxable Value: INR %.2f", paisaToRupees(inv.TaxableValuePaisa))
	add("GST @ %d%%: INR %.2f", inv.TaxRatePct, paisaToRupees(inv.ProductTaxPaisa))
	if len(inv.HSNBreakdown) > 0 {
		add("")
		add("HSN Summary")
		for _, h := range inv.HSNBreakdown {
			add("  HSN %s | GST %d%% | Taxable INR %.2f | Tax INR %.2f",
				firstNonEmpty(h.HSNCode, "UNCLASSIFIED"), h.GSTRatePct,
				paisaToRupees(h.TaxableValuePaisa), paisaToRupees(h.ProductTaxPaisa))
		}
	}
	add("Platform Fee: INR %.2f (GST %.2f)", paisaToRupees(inv.PlatformFeePaisa), paisaToRupees(inv.PlatformGSTPaisa))
	add("Delivery Fee: INR %.2f", paisaToRupees(inv.DeliveryFeePaisa))
	add("TCS: INR %.2f   TDS: INR %.2f", paisaToRupees(inv.TCSPaisa), paisaToRupees(inv.TDSPaisa))
	add("Coupon Discount: INR %.2f", paisaToRupees(inv.CouponDiscountPaisa))
	add("Total: INR %.2f", paisaToRupees(inv.TotalPaisa))
	add("Seller Net: INR %.2f", paisaToRupees(inv.SellerNetPaisa))
	add("")
	add("Computer-generated invoice. Issued per seller split; immutable once issued.")

	var content bytes.Buffer
	content.WriteString("BT\n/F1 10 Tf\n12 TL\n40 800 Td\n")
	for _, line := range lines {
		fmt.Fprintf(&content, "(%s) Tj T*\n", pdfEscape(line))
	}
	content.WriteString("ET\n")

	var pdf bytes.Buffer
	pdf.WriteString("%PDF-1.4\n")
	offsets := make([]int, 0, 6)
	writeObj := func(id int, body string) {
		offsets = append(offsets, pdf.Len())
		fmt.Fprintf(&pdf, "%d 0 obj\n%s\nendobj\n", id, body)
	}
	writeObj(1, "<< /Type /Catalog /Pages 2 0 R >>")
	writeObj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
	writeObj(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>")
	writeObj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
	writeObj(5, fmt.Sprintf("<< /Length %d >>\nstream\n%sendstream", content.Len(), content.String()))
	xref := pdf.Len()
	fmt.Fprintf(&pdf, "xref\n0 %d\n0000000000 65535 f \n", len(offsets)+1)
	for _, off := range offsets {
		fmt.Fprintf(&pdf, "%010d 00000 n \n", off)
	}
	fmt.Fprintf(&pdf, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(offsets)+1, xref)
	return pdf.Bytes()
}

func paisaToRupees(p int64) float64 { return float64(p) / 100 }

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func pdfEscape(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r < 32 || r > 126 {
			r = '?'
		}
		if r == '(' || r == ')' || r == '\\' {
			b.WriteByte('\\')
		}
		b.WriteRune(r)
	}
	return b.String()
}
