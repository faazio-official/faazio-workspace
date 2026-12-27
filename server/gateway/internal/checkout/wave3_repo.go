package checkout

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/platform/taxmath"
	"github.com/jackc/pgx/v5"
)

// ApplyOrderItemOOS marks one line out of stock inside a transaction. It recomputes the split and
// order payable totals, appends an immutable audit row and (optionally) toggles the catalog listing
// out of stock. Captured payment rows are never modified.
func (r *Repo) ApplyOrderItemOOS(ctx context.Context, orderID, itemID, actorID string, scope SellerScope, toggleCatalog bool) (OOSResult, error) {
	if r.pool == nil {
		return OOSResult{}, fmt.Errorf("checkout: database not configured")
	}
	var res OOSResult
	err := r.WithTx(ctx, func(tx pgx.Tx) error {
		var (
			userID, orderNumber, orderStatus string
			orderTaxable, orderTax, orderTotal int64
		)
		if err := tx.QueryRow(ctx, `
			select user_id, order_number, status::text,
			       taxable_value_paisa, product_tax_paisa,
			       case when total_charged_paisa > 0 then total_charged_paisa else total_paisa end
			  from checkout.orders where order_id = $1 for update`, orderID).
			Scan(&userID, &orderNumber, &orderStatus, &orderTaxable, &orderTax, &orderTotal); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrOrderItemNotFound
			}
			return err
		}
		pst := portalStatus(orderStatus)
		if pst != "NEW" && pst != "ACCEPTED" {
			return ErrOrderAlreadyPacked
		}
		var (
			lineID, productID, name, storeID, splitID string
			qty, unitPrice                              int64
			isOOS                                      bool
			prodID                                     *string
			storePtr, splitPtr                         *string
		)
		if err := tx.QueryRow(ctx, `
			select line_id, product_id, name, store_id, split_id, qty, unit_price_paisa, is_oos
			  from checkout.order_items
			 where order_id = $1 and line_id = $2 for update`, orderID, itemID).
			Scan(&lineID, &prodID, &name, &storePtr, &splitPtr, &qty, &unitPrice, &isOOS); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrOrderItemNotFound
			}
			return err
		}
		if prodID != nil {
			productID = *prodID
		}
		if storePtr != nil {
			storeID = *storePtr
		}
		if splitPtr != nil {
			splitID = *splitPtr
		}
		if isOOS {
			return ErrItemAlreadyOOS
		}
		if !scope.SuperAdmin {
			var allowed bool
			var err error
			if scope.SellerID != "" {
				err = tx.QueryRow(ctx, `select exists (
					select 1 from directory.stores where id = $1 and seller_id = $2)`,
					storeID, scope.SellerID).Scan(&allowed)
			} else if scope.DistrictCode != "" || scope.StateCode != "" {
				err = tx.QueryRow(ctx, `select exists (
					select 1 from directory.stores s
					  join sellers.sellers sl on sl.seller_id = s.seller_id
					 where s.id = $1
					   and (($2 <> '' and sl.district_code = $2)
					        or ((sl.district_code is null or sl.district_code = '' or $2 = '')
					            and sl.state_code = $3)))`,
					storeID, scope.DistrictCode, scope.StateCode).Scan(&allowed)
			}
			if err != nil {
				return err
			}
			if !allowed {
				return ErrOrderItemNotFound
			}
		}
		if splitID == "" {
			if err := tx.QueryRow(ctx, `
				select split_id from checkout.order_splits
				 where order_id = $1 and store_id = $2 for update`, orderID, storeID).Scan(&splitID); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return ErrOrderItemNotFound
				}
				return err
			}
		}
		var (
			sellerID                         string
			splitSubtotal, splitTax, splitPay int64
		)
		if err := tx.QueryRow(ctx, `
			select seller_id, subtotal_paisa, product_tax_paisa, seller_payout_paisa
			  from checkout.order_splits where split_id = $1 for update`, splitID).
			Scan(&sellerID, &splitSubtotal, &splitTax, &splitPay); err != nil {
			return err
		}
		lineGross := qty * unitPrice
		rec := computeOOSRecompute(splitSubtotal, splitTax, splitPay, orderTaxable, orderTax, orderTotal, lineGross)
		if _, err := tx.Exec(ctx, `
			update checkout.order_items set is_oos = true, oos_at = now()
			 where order_id = $1 and line_id = $2`, orderID, lineID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			update checkout.order_splits
			   set subtotal_paisa = $2, product_tax_paisa = $3, seller_payout_paisa = $4, updated_at = now()
			 where split_id = $1`, splitID, rec.SplitSubtotalPaisa, rec.SplitProductTax, rec.SplitPayoutPaisa); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			update checkout.orders
			   set taxable_value_paisa = $2, product_tax_paisa = $3,
			       total_charged_paisa = case when total_charged_paisa > 0 then $4 else total_charged_paisa end,
			       total_paisa = greatest(total_paisa - $5, 0)
			 where order_id = $1`, orderID, rec.OrderTaxablePaisa, rec.OrderProductTax, rec.OrderTotalPaisa, lineGross); err != nil {
			return err
		}
		auditID := "OOS-" + fmt.Sprintf("%d", time.Now().UnixNano())
		if _, err := tx.Exec(ctx, `
			insert into checkout.order_item_oos_audit
			  (audit_id, order_id, split_id, line_id, product_id, seller_id, actor_id,
			   qty, unit_price_paisa, removed_paisa, previous_split_subtotal, new_split_subtotal,
			   previous_order_total, new_order_total)
			values ($1,$2,nullif($3,''),$4,nullif($5,''),nullif($6,''),$7,$8,$9,$10,$11,$12,$13,$14)`,
			auditID, orderID, splitID, lineID, productID, sellerID, actorID,
			qty, unitPrice, rec.RemovedPaisa, splitSubtotal, rec.SplitSubtotalPaisa,
			orderTotal, rec.OrderTotalPaisa); err != nil {
			return err
		}
		toggled := false
		if toggleCatalog && productID != "" {
			tag, err := tx.Exec(ctx, `
				update catalog.products p set in_stock = false
				  from directory.stores s
				 where p.store_id = s.id and p.id = $1 and s.seller_id = $2`, productID, sellerID)
			if err != nil {
				return err
			}
			toggled = tag.RowsAffected() > 0
		}
		res = OOSResult{
			AuditID: auditID, OrderID: orderID, UserID: userID, OrderNumber: orderNumber,
			SplitID: splitID, StoreID: storeID, ProductID: productID, Name: name, Qty: qty,
			RemovedPaisa: rec.RemovedPaisa, PreviousTotal: orderTotal, NewTotal: rec.OrderTotalPaisa,
			CatalogToggled: toggled,
		}
		return nil
	})
	return res, err
}

const invoiceSelectCols = `invoice_id, invoice_number, order_id, order_number, customer_id,
	coalesce(seller_id,''), seller_name, seller_gstin, coalesce(split_id,''),
	seller_legal_name, seller_fssai, seller_drug_license,
	pharmacist_name, pharmacist_reg_no,
	tax_rate_pct, taxable_value_paisa, product_tax_paisa, platform_fee_paisa,
	platform_gst_paisa, delivery_fee_paisa, tcs_paisa, tds_paisa,
	coupon_discount_paisa, total_paisa, seller_net_paisa, coalesce(pdf_key,''), generated_at,
	coalesce(hsn_breakdown,'[]'::jsonb)::text`

func scanInvoice(row pgx.Row) (taxmath.Invoice, error) {
	var inv taxmath.Invoice
	var hsnRaw string
	err := row.Scan(&inv.InvoiceID, &inv.InvoiceNumber, &inv.OrderID, &inv.OrderNumber, &inv.CustomerID,
		&inv.SellerID, &inv.SellerName, &inv.SellerGSTIN, &inv.SplitID,
		&inv.SellerLegalName, &inv.SellerFSSAI, &inv.SellerDrugLicense,
		&inv.PharmacistName, &inv.PharmacistRegNo,
		&inv.TaxRatePct, &inv.TaxableValuePaisa, &inv.ProductTaxPaisa, &inv.PlatformFeePaisa,
		&inv.PlatformGSTPaisa, &inv.DeliveryFeePaisa, &inv.TCSPaisa, &inv.TDSPaisa,
		&inv.CouponDiscountPaisa, &inv.TotalPaisa, &inv.SellerNetPaisa, &inv.PDFKey, &inv.PlacedAt, &hsnRaw)
	if err != nil {
		return taxmath.Invoice{}, err
	}
	if strings.TrimSpace(hsnRaw) != "" {
		if err := json.Unmarshal([]byte(hsnRaw), &inv.HSNBreakdown); err != nil {
			return taxmath.Invoice{}, fmt.Errorf("checkout: bad hsn_breakdown: %w", err)
		}
	}
	return inv, nil
}

// StoreLegalProfile carries a store's invoice/compliance identity.
type StoreLegalProfile struct {
	FSSAI           string
	DrugLicense     string
	PharmacistName  string
	PharmacistRegNo string
}

// StoreLegalProfiles loads license and pharmacist metadata for the given stores.
func (r *Repo) StoreLegalProfiles(ctx context.Context, storeIDs []string) (map[string]StoreLegalProfile, error) {
	out := map[string]StoreLegalProfile{}
	if r.pool == nil || len(storeIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		select id, coalesce(fssai_number,''), coalesce(drug_license_number,''),
		       coalesce(pharmacist_name,''), coalesce(pharmacist_reg_no,'')
		  from directory.stores where id = any($1)`, storeIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var p StoreLegalProfile
		if err := rows.Scan(&id, &p.FSSAI, &p.DrugLicense, &p.PharmacistName, &p.PharmacistRegNo); err != nil {
			return nil, err
		}
		out[id] = p
	}
	return out, rows.Err()
}

// MinOrderValuePaisa resolves the effective minimum order value: zone override when set, else the
// platform default. Zero disables the floor.
func (r *Repo) MinOrderValuePaisa(ctx context.Context, zoneID string) (int64, error) {
	if r.pool == nil {
		return 0, fmt.Errorf("checkout: database not configured")
	}
	if strings.TrimSpace(zoneID) != "" {
		var zone *int64
		if err := r.pool.QueryRow(ctx, `
			select min_order_value_paisa from delivery.zones where zone_code = $1`, zoneID).Scan(&zone); err != nil {
			if !errors.Is(err, pgx.ErrNoRows) {
				return 0, err
			}
		} else if zone != nil {
			return *zone, nil
		}
	}
	var v int64
	if err := r.pool.QueryRow(ctx, `
		select coalesce(min_order_value_paisa, 0) from tax.platform_settings limit 1`).Scan(&v); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, nil
		}
		return 0, err
	}
	return v, nil
}

// PharmaRxPaymentMode resolves the Rx payment policy (zone override, else platform default).
func (r *Repo) PharmaRxPaymentMode(ctx context.Context, zoneID string) (string, error) {
	if r.pool == nil {
		return "ONLINE_ONLY", fmt.Errorf("checkout: database not configured")
	}
	if strings.TrimSpace(zoneID) != "" {
		var zone *string
		if err := r.pool.QueryRow(ctx, `
			select pharma_rx_payment_mode from delivery.zones where zone_code = $1`, zoneID).Scan(&zone); err != nil {
			if !errors.Is(err, pgx.ErrNoRows) {
				return "", err
			}
		} else if zone != nil && *zone != "" {
			return *zone, nil
		}
	}
	var mode string
	if err := r.pool.QueryRow(ctx, `
		select coalesce(pharma_rx_payment_mode, 'ONLINE_ONLY') from tax.platform_settings limit 1`).Scan(&mode); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "ONLINE_ONLY", nil
		}
		return "", err
	}
	return mode, nil
}

// InvoicesForUser returns every split invoice for one of the caller's own orders.
func (r *Repo) InvoicesForUser(ctx context.Context, orderID, userID string) ([]taxmath.Invoice, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+invoiceSelectCols+`
		  from tax.tax_invoices where order_id = $1 and customer_id = $2
		 order by split_id nulls first, invoice_id`, orderID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []taxmath.Invoice
	for rows.Next() {
		inv, err := scanInvoice(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, inv)
	}
	return out, rows.Err()
}

// RxOrderRequiresOnline reports whether an Rx order's resolved policy is ONLINE_ONLY.
func (r *Repo) RxOrderRequiresOnline(ctx context.Context, orderID string) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("checkout: database not configured")
	}
	var rxID string
	var zoneID *string
	if err := r.pool.QueryRow(ctx, `
		select coalesce(rx_id,''), delivery_zone_id from checkout.orders where order_id = $1`, orderID).
		Scan(&rxID, &zoneID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	if strings.TrimSpace(rxID) == "" {
		return false, nil
	}
	zone := ""
	if zoneID != nil {
		zone = *zoneID
	}
	mode, err := r.PharmaRxPaymentMode(ctx, zone)
	if err != nil {
		return false, err
	}
	return strings.EqualFold(mode, "ONLINE_ONLY"), nil
}

// PendingInvoicesForOrder returns the order's invoices that do not yet have a stored PDF.
func (r *Repo) PendingInvoicesForOrder(ctx context.Context, orderID string) ([]taxmath.Invoice, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		select `+invoiceSelectCols+`
		  from tax.tax_invoices
		 where order_id = $1 and coalesce(pdf_key,'') = ''
		 order by split_id nulls first, invoice_id`, orderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []taxmath.Invoice
	for rows.Next() {
		inv, err := scanInvoice(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, inv)
	}
	return out, rows.Err()
}

// RecordInvoicePDFResult updates the PDF render state for one invoice.
func (r *Repo) RecordInvoicePDFResult(ctx context.Context, invoiceID, key string, ok bool, errMsg string) error {
	if r.pool == nil {
		return fmt.Errorf("checkout: database not configured")
	}
	status := "FAILED"
	if ok {
		status = "READY"
	}
	_, err := r.pool.Exec(ctx, `
		update tax.tax_invoices
		   set pdf_key = case when $2 <> '' then $2 else pdf_key end,
		       pdf_status = $3, pdf_error = $4, pdf_attempts = pdf_attempts + 1
		 where invoice_id = $1`, invoiceID, key, status, errMsg)
	return err
}

// OrdersWithPendingInvoicePDFs returns order ids whose invoice PDF is still missing or failed.
func (r *Repo) OrdersWithPendingInvoicePDFs(ctx context.Context, limit int) ([]string, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("checkout: database not configured")
	}
	if limit <= 0 {
		limit = 25
	}
	rows, err := r.pool.Query(ctx, `
		select distinct order_id from tax.tax_invoices
		 where coalesce(pdf_key,'') = '' and pdf_attempts < 5
		 order by order_id limit $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}
