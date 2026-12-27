package tax

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/pricing"
	"github.com/jackc/pgx/v5"
)

var (
	ErrRuleNotFound  = errors.New("tax: rule version not found")
	ErrRuleImmutable = errors.New("tax: published rule version is immutable")
	ErrRuleNotDraft  = errors.New("tax: only draft rule versions can be edited")
)

var validVerticals = map[string]bool{"ALL": true, "FOOD": true, "MART": true, "GROCERY": true, "PHARMA": true}
var validChargeTypes = map[string]bool{
	"GOODS": true, "RESTAURANT_FOOD": true, "DELIVERY_FEE": true,
	"PLATFORM_FEE": true, "COMMISSION": true, "PG_FEE": true,
}

// TaxRuleVersion is one row of the versioned tax-rule ledger.
type TaxRuleVersion struct {
	ID            string `json:"id"`
	Version       int    `json:"version"`
	Status        string `json:"status"`
	EffectiveFrom string `json:"effectiveFrom"`
	EffectiveTo   string `json:"effectiveTo,omitempty"`
	Vertical      string `json:"vertical"`
	ChargeType    string `json:"chargeType"`
	TaxRegime     string `json:"taxRegime"`
	RateBps       int    `json:"rateBps"`
	NoPanRateBps  int    `json:"noPanRateBps"`
	HSNSAC        string `json:"hsnOrSac"`
	DisplayMode   string `json:"displayMode"`
	LegalRef      string `json:"legalRef"`
	CAConfirmed   bool   `json:"caConfirmed"`
	Reason        string `json:"reason"`
	CreatedBy     string `json:"createdBy,omitempty"`
	PublishedBy   string `json:"publishedBy,omitempty"`
	PublishedAt   string `json:"publishedAt,omitempty"`
	CreatedAt     string `json:"createdAt,omitempty"`
}

func (r TaxRuleVersion) Validate() error {
	v := strings.ToUpper(strings.TrimSpace(r.Vertical))
	c := strings.ToUpper(strings.TrimSpace(r.ChargeType))
	regime := strings.ToUpper(strings.TrimSpace(r.TaxRegime))
	mode := strings.ToUpper(strings.TrimSpace(r.DisplayMode))
	if !validVerticals[v] {
		return fmt.Errorf("vertical must be ALL, FOOD, MART, GROCERY or PHARMA")
	}
	if !validChargeTypes[c] {
		return fmt.Errorf("chargeType is not supported")
	}
	if regime != "SEC_9_5_DEEMED_SUPPLIER" && regime != "MARKETPLACE_TCS" {
		return fmt.Errorf("taxRegime must be SEC_9_5_DEEMED_SUPPLIER or MARKETPLACE_TCS")
	}
	if r.RateBps < 0 || r.RateBps > 10000 || r.NoPanRateBps < 0 || r.NoPanRateBps > 10000 {
		return fmt.Errorf("rates must be between 0 and 10000 bps")
	}
	if mode != "INCLUSIVE" && mode != "EXCLUSIVE" {
		return fmt.Errorf("displayMode must be INCLUSIVE or EXCLUSIVE")
	}
	if r.Version <= 0 {
		return fmt.Errorf("version must be positive")
	}
	return nil
}

const taxRuleSelect = `
	select id, version, status, effective_from, effective_to,
	       vertical, charge_type, tax_regime, rate_bps, no_pan_rate_bps,
	       hsn_or_sac, display_mode, legal_ref, ca_confirmed, reason,
	       coalesce(created_by, ''), coalesce(published_by, ''),
	       coalesce(to_char(published_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
	       coalesce(to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '')
	  from tax.tax_rule_versions`

func scanTaxRule(row pgx.Row) (TaxRuleVersion, error) {
	var r TaxRuleVersion
	var from time.Time
	var to *time.Time
	err := row.Scan(&r.ID, &r.Version, &r.Status, &from, &to,
		&r.Vertical, &r.ChargeType, &r.TaxRegime, &r.RateBps, &r.NoPanRateBps,
		&r.HSNSAC, &r.DisplayMode, &r.LegalRef, &r.CAConfirmed, &r.Reason,
		&r.CreatedBy, &r.PublishedBy, &r.PublishedAt, &r.CreatedAt)
	if err != nil {
		return r, err
	}
	r.EffectiveFrom = from.UTC().Format(time.RFC3339)
	if to != nil {
		r.EffectiveTo = to.UTC().Format(time.RFC3339)
	}
	return r, nil
}

func (r *Repo) ListTaxRuleVersions(ctx context.Context) ([]TaxRuleVersion, error) {
	if r == nil || r.pool == nil {
		return []TaxRuleVersion{}, nil
	}
	rows, err := r.pool.Query(ctx, taxRuleSelect+`
		 order by vertical, charge_type, version desc, created_at desc`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TaxRuleVersion{}
	for rows.Next() {
		v, err := scanTaxRule(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (r *Repo) GetTaxRuleVersion(ctx context.Context, id string) (TaxRuleVersion, error) {
	if r == nil || r.pool == nil {
		return TaxRuleVersion{}, fmt.Errorf("tax: database not configured")
	}
	v, err := scanTaxRule(r.pool.QueryRow(ctx, taxRuleSelect+` where id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return TaxRuleVersion{}, ErrRuleNotFound
	}
	return v, err
}

func (r *Repo) CreateTaxRuleVersion(ctx context.Context, v TaxRuleVersion, actorID string) (TaxRuleVersion, error) {
	if r == nil || r.pool == nil {
		return TaxRuleVersion{}, fmt.Errorf("tax: database not configured")
	}
	v.ID = strings.TrimSpace(v.ID)
	if v.ID == "" {
		v.ID = "taxrule-" + randomTaxID()
	}
	if !validSlug(v.ID) {
		return TaxRuleVersion{}, fmt.Errorf("id must be a short slug")
	}
	v.Status = "DRAFT"
	v.Vertical = strings.ToUpper(strings.TrimSpace(v.Vertical))
	v.ChargeType = strings.ToUpper(strings.TrimSpace(v.ChargeType))
	v.TaxRegime = strings.ToUpper(strings.TrimSpace(v.TaxRegime))
	v.DisplayMode = strings.ToUpper(strings.TrimSpace(v.DisplayMode))
	v.CreatedBy = actorID
	if err := v.Validate(); err != nil {
		return TaxRuleVersion{}, err
	}
	from := time.Now().UTC()
	if strings.TrimSpace(v.EffectiveFrom) != "" {
		t, err := time.Parse(time.RFC3339, v.EffectiveFrom)
		if err != nil {
			return TaxRuleVersion{}, fmt.Errorf("effectiveFrom must be RFC3339")
		}
		from = t
	}
	_, err := r.pool.Exec(ctx, `
		insert into tax.tax_rule_versions
		  (id, version, status, effective_from, effective_to, vertical, charge_type,
		   tax_regime, rate_bps, no_pan_rate_bps, hsn_or_sac, display_mode, legal_ref,
		   ca_confirmed, reason, created_by)
		values ($1,$2,'DRAFT',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
		v.ID, v.Version, from, nullableTime(v.EffectiveTo), v.Vertical, v.ChargeType,
		v.TaxRegime, v.RateBps, v.NoPanRateBps, v.HSNSAC, v.DisplayMode, v.LegalRef,
		v.CAConfirmed, v.Reason, actorID)
	if err != nil {
		return TaxRuleVersion{}, err
	}
	return r.GetTaxRuleVersion(ctx, v.ID)
}

func (r *Repo) UpdateTaxRuleVersion(ctx context.Context, id string, v TaxRuleVersion, actorID string) (TaxRuleVersion, error) {
	if r == nil || r.pool == nil {
		return TaxRuleVersion{}, fmt.Errorf("tax: database not configured")
	}
	cur, err := r.GetTaxRuleVersion(ctx, id)
	if err != nil {
		return TaxRuleVersion{}, err
	}
	if cur.Status != "DRAFT" {
		return TaxRuleVersion{}, ErrRuleNotDraft
	}
	v.ID = id
	v.Status = "DRAFT"
	v.CreatedBy = cur.CreatedBy
	v.Version = cur.Version
	v.Vertical = strings.ToUpper(strings.TrimSpace(v.Vertical))
	v.ChargeType = strings.ToUpper(strings.TrimSpace(v.ChargeType))
	v.TaxRegime = strings.ToUpper(strings.TrimSpace(v.TaxRegime))
	v.DisplayMode = strings.ToUpper(strings.TrimSpace(v.DisplayMode))
	if err := v.Validate(); err != nil {
		return TaxRuleVersion{}, err
	}
	from, err := time.Parse(time.RFC3339, v.EffectiveFrom)
	if err != nil {
		from = time.Now().UTC()
	}
	tag, err := r.pool.Exec(ctx, `
		update tax.tax_rule_versions
		   set effective_from = $2, effective_to = $3, vertical = $4, charge_type = $5,
		       tax_regime = $6, rate_bps = $7, no_pan_rate_bps = $8, hsn_or_sac = $9,
		       display_mode = $10, legal_ref = $11, ca_confirmed = $12, reason = $13
		 where id = $1 and status = 'DRAFT'`,
		id, from, nullableTime(v.EffectiveTo), v.Vertical, v.ChargeType, v.TaxRegime,
		v.RateBps, v.NoPanRateBps, v.HSNSAC, v.DisplayMode, v.LegalRef, v.CAConfirmed, v.Reason)
	if err != nil {
		return TaxRuleVersion{}, err
	}
	if tag.RowsAffected() == 0 {
		return TaxRuleVersion{}, ErrRuleNotDraft
	}
	return r.GetTaxRuleVersion(ctx, id)
}

func (r *Repo) PublishTaxRuleVersion(ctx context.Context, id, actorID, reason string) (TaxRuleVersion, error) {
	if r == nil || r.pool == nil {
		return TaxRuleVersion{}, fmt.Errorf("tax: database not configured")
	}
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return TaxRuleVersion{}, fmt.Errorf("reason is required to publish")
	}
	cur, err := r.GetTaxRuleVersion(ctx, id)
	if err != nil {
		return TaxRuleVersion{}, err
	}
	if cur.Status == "PUBLISHED" {
		return cur, nil
	}
	if cur.Status != "DRAFT" {
		return TaxRuleVersion{}, ErrRuleNotDraft
	}
	tag, err := r.pool.Exec(ctx, `
		update tax.tax_rule_versions
		   set status = 'PUBLISHED', published_by = $2, published_at = now(),
		       reason = case when $3 = '' then reason else $3 end
		 where id = $1 and status = 'DRAFT'`, id, actorID, reason)
	if err != nil {
		return TaxRuleVersion{}, err
	}
	if tag.RowsAffected() == 0 {
		return TaxRuleVersion{}, ErrRuleNotDraft
	}
	return r.GetTaxRuleVersion(ctx, id)
}

// ActivePublishedRules returns the effective PUBLISHED rule snapshot.
func (r *Repo) ActivePublishedRules(ctx context.Context, at time.Time) ([]pricing.TaxRule, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	rows, err := r.pool.Query(ctx, `
		select id, status, vertical, charge_type, tax_regime, rate_bps,
		       no_pan_rate_bps, display_mode, legal_ref, ca_confirmed
		  from tax.tax_rule_versions
		 where status = 'PUBLISHED'
		   and effective_from <= $1
		   and (effective_to is null or effective_to > $1)
		 order by effective_from desc`, at)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []pricing.TaxRule{}
	for rows.Next() {
		var x pricing.TaxRule
		if err := rows.Scan(&x.ID, &x.Status, &x.Vertical, &x.ChargeType, &x.TaxRegime,
			&x.RateBps, &x.NoPanRateBps, &x.DisplayMode, &x.LegalRef, &x.CaConfirmed); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

func nullableTime(raw string) *time.Time {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return nil
	}
	return &t
}

func randomTaxID() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
