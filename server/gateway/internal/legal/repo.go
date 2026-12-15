// Package legal owns the versioned legal documents every seller and customer reads (admins.legal_documents,
// migration 0232). The gateway is the only source of truth: the landing page, the mobile app and the
// seller portal all render what this table holds, and a seller's acceptance records the exact version
// they signed.
//
// The table is seeded by the migration and managed by Super Admin: there is a read surface for the
// public and an update surface for the portal — deliberately no create and no delete, so a document
// slug can never disappear while an acceptance still points at it.
package legal

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/jackc/pgx/v5"
)

// Document is one admins.legal_documents row, shaped for every reader (public page, seller setup
// screen and the Super Admin portal).
type Document struct {
	Slug      string `json:"slug"`
	Audience  string `json:"audience"`
	Title     string `json:"title"`
	Summary   string `json:"summary"`
	BodyMD    string `json:"bodyMd"`
	Version   int    `json:"version"`
	UpdatedBy string `json:"updatedBy,omitempty"`
	UpdatedAt string `json:"updatedAt"`
}

// Repo reads and updates the versioned legal documents.
type Repo struct {
	pool *db.Pool
}

// New returns a legal repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

const legalColumns = `slug, audience, title, summary, body_md, version, coalesce(updated_by,''), updated_at`

// scanDocument fills one document from legalColumns.
func scanDocument(row pgx.Row) (Document, error) {
	var (
		d         Document
		updatedAt time.Time
	)
	if err := row.Scan(&d.Slug, &d.Audience, &d.Title, &d.Summary, &d.BodyMD, &d.Version,
		&d.UpdatedBy, &updatedAt); err != nil {
		return Document{}, err
	}
	d.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
	return d, nil
}

// List returns every document, optionally narrowed to one audience. A SELLER read also includes the
// ALL rows (the privacy policy binds both sides), which is what `GET /public/legal?audience=SELLER`
// answers; an empty audience returns all five in their seeded order.
func (r *Repo) List(ctx context.Context, audience string) ([]Document, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("legal: database not configured")
	}
	aud := strings.ToUpper(strings.TrimSpace(audience))
	if aud != "" && aud != "SELLER" && aud != "CUSTOMER" && aud != "ALL" {
		return nil, fmt.Errorf("legal: unknown audience %q", audience)
	}
	rows, err := r.pool.Query(ctx, `
		select `+legalColumns+`
		  from admins.legal_documents
		 where ($1 = ''
		        or audience = $1
		        or ($1 in ('SELLER','CUSTOMER') and audience = 'ALL'))
		 order by case slug
		            when 'SELLER_TERMS' then 0
		            when 'PARTNER_AGREEMENT' then 1
		            when 'IP_LICENSE' then 2
		            when 'CUSTOMER_TERMS' then 3
		            when 'PRIVACY_POLICY' then 4
		            else 5
		          end, slug`, aud)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Document{}
	for rows.Next() {
		d, err := scanDocument(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// Get returns one document by slug. ok=false when the slug does not exist.
func (r *Repo) Get(ctx context.Context, slug string) (Document, bool, error) {
	if r.pool == nil {
		return Document{}, false, fmt.Errorf("legal: database not configured")
	}
	d, err := scanDocument(r.pool.QueryRow(ctx, `
		select `+legalColumns+` from admins.legal_documents where slug = $1`,
		strings.ToUpper(strings.TrimSpace(slug))))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Document{}, false, nil
		}
		return Document{}, false, err
	}
	return d, true, nil
}

// Update rewrites one document's title, summary and body and bumps its version atomically, so every
// reader (the seller setup screen, the landing page, the mobile app) sees the new text while every
// acceptance recorded against the old version re-opens signing. The slug, audience and row identity
// never change: there is no create and no delete in this package. ok=false when the slug is absent.
func (r *Repo) Update(ctx context.Context, slug, title, summary, bodyMD, updatedBy string) (Document, bool, error) {
	if r.pool == nil {
		return Document{}, false, fmt.Errorf("legal: database not configured")
	}
	d, err := scanDocument(r.pool.QueryRow(ctx, `
		update admins.legal_documents
		   set title = $2,
		       summary = $3,
		       body_md = $4,
		       version = version + 1,
		       updated_by = $5,
		       updated_at = now()
		 where slug = $1
		 returning `+legalColumns,
		strings.ToUpper(strings.TrimSpace(slug)), title, summary, bodyMD, updatedBy))
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Document{}, false, nil
		}
		return Document{}, false, err
	}
	return d, true, nil
}

// ActiveVersions lists the slug + active version pairs one audience must accept: a SELLER read
// covers the SELLER and ALL rows, a CUSTOMER read the CUSTOMER and ALL rows. It is the catalogue the
// sellers context checks a signature against (contracts.LegalCatalogue).
func (r *Repo) ActiveVersions(ctx context.Context, audience string) ([]contracts.LegalDocumentVersion, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("legal: database not configured")
	}
	aud := strings.ToUpper(strings.TrimSpace(audience))
	if aud == "" {
		aud = "SELLER"
	}
	rows, err := r.pool.Query(ctx, `
		select slug, version from admins.legal_documents
		 where audience = $1 or audience = 'ALL'
		 order by slug`, aud)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []contracts.LegalDocumentVersion{}
	for rows.Next() {
		var v contracts.LegalDocumentVersion
		if err := rows.Scan(&v.Slug, &v.Version); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
