package categories

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/locale"
	"github.com/faazio/server/gateway/internal/translit"
	"github.com/jackc/pgx/v5"
)

// AttributeGroup is one superadmin-authored facet group attached to a leaf sub-category
// (Burger → Patty, Cheese Type, Bun). It is deliberately separate from the navigation/GST taxonomy
// tree so attribute permutations never become categories.
type AttributeGroup struct {
	ID            string            `json:"id"`
	SubcategoryID string            `json:"subcategoryId"`
	Slug          string            `json:"slug"`
	DisplayName   string            `json:"displayName"`
	NameTA        string            `json:"nameTa,omitempty"`
	NameKn        string            `json:"nameKn,omitempty"`
	NameHi        string            `json:"nameHi,omitempty"`
	NameMl        string            `json:"nameMl,omitempty"`
	InputType     string            `json:"inputType"`
	DisplayOrder  int               `json:"displayOrder"`
	Options       []AttributeOption `json:"options"`
	// UsedDishCount is how many live dishes apply any option of this group — the number the Super
	// Admin sheet shows before deleting the whole group.
	UsedDishCount int `json:"usedDishCount"`
}

// AttributeOption is one selectable value in a group (Chicken, Cheddar, Brioche).
type AttributeOption struct {
	ID              string   `json:"id"`
	Label           string   `json:"label"`
	NameTA          string   `json:"nameTa,omitempty"`
	NameKn          string   `json:"nameKn,omitempty"`
	NameHi          string   `json:"nameHi,omitempty"`
	NameMl          string   `json:"nameMl,omitempty"`
	ParentFilterTab string   `json:"parentFilterTab,omitempty"`
	IconURL         string   `json:"iconUrl,omitempty"`
	Keywords        []string `json:"keywords"`
	DisplayOrder    int      `json:"displayOrder"`
	// UsedDishCount is how many live dishes apply this option. The Super Admin sheet shows it on the
	// row and warns before a delete, because removing the option cascades those dish tags away.
	UsedDishCount int `json:"usedDishCount"`
}

// AttributeGroupInput is one group in a replace-all write. An empty ID mints a new group; a supplied
// ID updates in place so seller-applied dish tags survive an edit.
type AttributeGroupInput struct {
	ID           string                 `json:"id"`
	Slug         string                 `json:"slug"`
	DisplayName  string                 `json:"displayName"`
	NameTA       string                 `json:"nameTa"`
	NameKn       string                 `json:"nameKn"`
	NameHi       string                 `json:"nameHi"`
	NameMl       string                 `json:"nameMl"`
	InputType    string                 `json:"inputType"`
	DisplayOrder int                    `json:"displayOrder"`
	Options      []AttributeOptionInput `json:"options"`
}

// AttributeOptionInput is one option in a replace-all write.
type AttributeOptionInput struct {
	ID              string   `json:"id"`
	Label           string   `json:"label"`
	NameTA          string   `json:"nameTa"`
	NameKn          string   `json:"nameKn"`
	NameHi          string   `json:"nameHi"`
	NameMl          string   `json:"nameMl"`
	ParentFilterTab string   `json:"parentFilterTab"`
	IconURL         string   `json:"iconUrl"`
	Keywords        []string `json:"keywords"`
	DisplayOrder    int      `json:"displayOrder"`
}

// facetLanguages is the four translated languages a facet row carries, in the order of its
// name_<lang> columns. `catalog.sync_entity_translations` (0214) keeps the translations JSON in the
// same four keys, so the columns and the JSON cannot disagree.
var facetLanguages = [...]string{"ta", "kn", "hi", "ml"}

// localizedNames is one group/option's four translated spellings keyed by language: the submitted
// one when the superadmin typed it, else the English name spelled by the same rule table the seller
// forms post through — so a facet authored in English alone still ships all five languages.
func localizedNames(english string, submitted ...string) map[string]string {
	out := make(map[string]string, len(facetLanguages))
	for i, lang := range facetLanguages {
		value := ""
		if i < len(submitted) {
			value = strings.TrimSpace(submitted[i])
		}
		if value == "" {
			value = translit.TransliterateLang(lang, english).Text
		}
		out[lang] = value
	}
	return out
}

// validLocalizedNames reports whether every translated spelling is written in its own script and
// fits the column's length budget, so a Tamil spelling posted into name_kn is refused rather than
// stored and silently shown to a Kannada shopper.
func validLocalizedNames(names map[string]string, maxRunes int) bool {
	for _, lang := range facetLanguages {
		value := names[lang]
		if value == "" {
			continue
		}
		if !locale.IsValidLocalizedText(lang, value) || len([]rune(value)) > maxRunes {
			return false
		}
	}
	return true
}

// ErrInvalidAttribute is returned when an attribute group/option payload is malformed or references a
// row outside the target sub-category.
var ErrInvalidAttribute = errors.New("categories: invalid attribute definition")

// ErrNotSubCategory is returned when facets are written against a top-level (root) category. A root is
// a container only: filter tags live on the leaf sub-categories the dishes are filed under, so a facet
// on a root could never be applied to a dish.
var ErrNotSubCategory = errors.New("categories: attribute groups belong to a sub-category")

// ValidInputType reports whether s is an accepted facet input type.
func ValidInputType(s string) bool {
	return s == "single_select" || s == "multi_select"
}

// attributeQuerier is the read surface shared by the pool and a write transaction, so a sub-category's
// facet definition and its dish usage are read through one implementation whether or not a write is open.
type attributeQuerier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// ListAttributeGroups returns the facet groups + options for one sub-category, ordered for display.
func (r *Repo) ListAttributeGroups(ctx context.Context, subcategoryID string) ([]AttributeGroup, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("categories: database not configured")
	}
	subcategoryID = strings.TrimSpace(subcategoryID)
	if subcategoryID == "" {
		return []AttributeGroup{}, nil
	}
	return queryAttributeGroups(ctx, r.pool, subcategoryID)
}

// queryAttributeGroups reads one sub-category's facet groups with their options, each carrying how many
// live dishes apply it. Options are ordered by their filter tab first (`coalesce(parent_filter_tab, '')`)
// and only then by display order, so a tab's options stay contiguous instead of interleaving with the
// other tabs the way a plain display_order read does.
func queryAttributeGroups(ctx context.Context, q attributeQuerier, subcategoryID string) ([]AttributeGroup, error) {
	rows, err := q.Query(ctx, `
		select id, subcategory_id, slug, display_name,
		       coalesce(name_ta, ''), coalesce(name_kn, ''), coalesce(name_hi, ''), coalesce(name_ml, ''),
		       input_type, display_order
		  from taxonomy.subcategory_attribute_groups
		 where subcategory_id = $1
		 order by display_order asc, lower(display_name) asc`, subcategoryID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	groups := []AttributeGroup{}
	index := map[string]int{}
	for rows.Next() {
		var g AttributeGroup
		g.Options = []AttributeOption{}
		if err := rows.Scan(&g.ID, &g.SubcategoryID, &g.Slug, &g.DisplayName, &g.NameTA, &g.NameKn,
			&g.NameHi, &g.NameMl, &g.InputType, &g.DisplayOrder); err != nil {
			return nil, err
		}
		index[g.ID] = len(groups)
		groups = append(groups, g)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(groups) == 0 {
		return groups, nil
	}

	optRows, err := q.Query(ctx, `
		select o.id, o.group_id, coalesce(o.parent_filter_tab, ''), o.label,
		       coalesce(o.name_ta, ''), coalesce(o.name_kn, ''), coalesce(o.name_hi, ''), coalesce(o.name_ml, ''),
		       coalesce(o.icon_url, ''), o.keywords, o.display_order
		  from taxonomy.attribute_options o
		  join taxonomy.subcategory_attribute_groups g on g.id = o.group_id
		 where g.subcategory_id = $1
		 order by coalesce(o.parent_filter_tab, '') asc, o.display_order asc, lower(o.label) asc`, subcategoryID)
	if err != nil {
		return nil, err
	}
	defer optRows.Close()
	optionIDs := []string{}
	for optRows.Next() {
		var (
			o       AttributeOption
			groupID string
		)
		if err := optRows.Scan(&o.ID, &groupID, &o.ParentFilterTab, &o.Label, &o.NameTA, &o.NameKn,
			&o.NameHi, &o.NameMl, &o.IconURL, &o.Keywords, &o.DisplayOrder); err != nil {
			return nil, err
		}
		if o.Keywords == nil {
			o.Keywords = []string{}
		}
		if i, ok := index[groupID]; ok {
			groups[i].Options = append(groups[i].Options, o)
			optionIDs = append(optionIDs, o.ID)
		}
	}
	if err := optRows.Err(); err != nil {
		return nil, err
	}

	groupIDs := make([]string, 0, len(groups))
	for _, g := range groups {
		groupIDs = append(groupIDs, g.ID)
	}
	optionUsage, err := countOptionUsage(ctx, q, optionIDs)
	if err != nil {
		return nil, err
	}
	groupUsage, err := countGroupUsage(ctx, q, groupIDs)
	if err != nil {
		return nil, err
	}
	for i := range groups {
		groups[i].UsedDishCount = groupUsage[groups[i].ID]
		for j := range groups[i].Options {
			groups[i].Options[j].UsedDishCount = optionUsage[groups[i].Options[j].ID]
		}
	}
	return groups, nil
}

// countOptionUsage returns, per option id, how many dishes currently apply it.
func countOptionUsage(ctx context.Context, q attributeQuerier, optionIDs []string) (map[string]int, error) {
	out := map[string]int{}
	if len(optionIDs) == 0 {
		return out, nil
	}
	rows, err := q.Query(ctx, `
		select option_id, count(*)::int
		  from directory.menu_item_attributes
		 where option_id = any($1::text[])
		 group by option_id`, optionIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	// 2 selected columns → 2 scan destinations, in order.
	for rows.Next() {
		var (
			optionID string
			n        int
		)
		if err := rows.Scan(&optionID, &n); err != nil {
			return nil, err
		}
		out[optionID] = n
	}
	return out, rows.Err()
}

// countGroupUsage returns, per group id, how many distinct dishes apply any of its options — a dish
// with two options of one group counts once, so the number reads as "dishes using this filter".
func countGroupUsage(ctx context.Context, q attributeQuerier, groupIDs []string) (map[string]int, error) {
	out := map[string]int{}
	if len(groupIDs) == 0 {
		return out, nil
	}
	rows, err := q.Query(ctx, `
		select o.group_id, count(distinct a.dish_id)::int
		  from directory.menu_item_attributes a
		  join taxonomy.attribute_options o on o.id = a.option_id
		 where o.group_id = any($1::text[])
		 group by o.group_id`, groupIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	// 2 selected columns → 2 scan destinations, in order.
	for rows.Next() {
		var (
			groupID string
			n       int
		)
		if err := rows.Scan(&groupID, &n); err != nil {
			return nil, err
		}
		out[groupID] = n
	}
	return out, rows.Err()
}

// ReplaceAttributeGroups rewrites the facet groups of one sub-category. Group and option ids are
// preserved when supplied (so dish tags never orphan on a reorder); ids absent from the payload are
// deleted. The whole rewrite runs in one transaction.
func (r *Repo) ReplaceAttributeGroups(ctx context.Context, subcategoryID string, groups []AttributeGroupInput, actor string) ([]AttributeGroup, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("categories: database not configured")
	}
	subcategoryID = strings.TrimSpace(subcategoryID)

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	// Facets belong to a LEAF sub-category only: a root is a container (identity + children), so
	// attaching filter tags to it would create chips no dish could ever satisfy — the dish write
	// validates every option against the dish's own sub-category. `parent_id is null` is the root test.
	var rootCheck *string
	if err := tx.QueryRow(ctx,
		`select parent_id from taxonomy.categories where id = $1`, subcategoryID).Scan(&rootCheck); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if rootCheck == nil {
		return nil, ErrNotSubCategory
	}

	keptGroups := make([]string, 0, len(groups))
	for i, g := range groups {
		display := strings.TrimSpace(g.DisplayName)
		if display == "" || len(display) > 100 {
			return nil, ErrInvalidAttribute
		}
		// Every language is stored: a blank one is spelled from the English name here rather than left
		// for the app to fall back on, so all five languages read the same on every surface.
		names := localizedNames(display, g.NameTA, g.NameKn, g.NameHi, g.NameMl)
		if !validLocalizedNames(names, 100) {
			return nil, ErrInvalidAttribute
		}
		slug := strings.TrimSpace(g.Slug)
		if slug == "" {
			slug = slugify(display)
		}
		if !validSlug(slug) {
			return nil, ErrInvalidAttribute
		}
		inputType := strings.TrimSpace(g.InputType)
		if inputType == "" {
			inputType = "multi_select"
		}
		if !ValidInputType(inputType) {
			return nil, ErrInvalidAttribute
		}
		id := strings.TrimSpace(g.ID)
		if id == "" {
			id = "ag-" + shortID()
		} else {
			var owner string
			err := tx.QueryRow(ctx,
				`select subcategory_id from taxonomy.subcategory_attribute_groups where id = $1`, id).Scan(&owner)
			switch {
			case err == nil && owner != subcategoryID:
				return nil, ErrInvalidAttribute
			case err != nil && !errors.Is(err, pgx.ErrNoRows):
				return nil, err
			}
		}
		if _, err := tx.Exec(ctx, `
			insert into taxonomy.subcategory_attribute_groups
			  (id, subcategory_id, slug, display_name, name_ta, name_kn, name_hi, name_ml, input_type, display_order)
			values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			on conflict (id) do update
			  set subcategory_id = excluded.subcategory_id,
			      slug = excluded.slug,
			      display_name = excluded.display_name,
			      name_ta = excluded.name_ta,
			      name_kn = excluded.name_kn,
			      name_hi = excluded.name_hi,
			      name_ml = excluded.name_ml,
			      input_type = excluded.input_type,
			      display_order = excluded.display_order,
			      updated_at = now()`,
			id, subcategoryID, slug, display, names["ta"], names["kn"], names["hi"], names["ml"],
			inputType, i); err != nil {
			if isUniqueViolation(err) {
				return nil, ErrDuplicate
			}
			return nil, err
		}

		keptOptions := make([]string, 0, len(g.Options))
		for j, o := range g.Options {
			label := strings.TrimSpace(o.Label)
			if label == "" || len(label) > 100 {
				return nil, ErrInvalidAttribute
			}
			// The option's labels carry the same four languages as its group: an omitted one is
			// spelled from the English label, so a facet option is never English-only.
			optionNames := localizedNames(label, o.NameTA, o.NameKn, o.NameHi, o.NameMl)
			if !validLocalizedNames(optionNames, 100) {
				return nil, ErrInvalidAttribute
			}
			tab := strings.TrimSpace(o.ParentFilterTab)
			if len(tab) > 50 {
				return nil, ErrInvalidAttribute
			}
			oid := strings.TrimSpace(o.ID)
			if oid == "" {
				oid = "ao-" + shortID()
			} else {
				var owner string
				err := tx.QueryRow(ctx, `
					select g.subcategory_id
					  from taxonomy.attribute_options o
					  join taxonomy.subcategory_attribute_groups g on g.id = o.group_id
					 where o.id = $1`, oid).Scan(&owner)
				switch {
				case err == nil && owner != subcategoryID:
					return nil, ErrInvalidAttribute
				case err != nil && !errors.Is(err, pgx.ErrNoRows):
					return nil, err
				}
			}
			if _, err := tx.Exec(ctx, `
				insert into taxonomy.attribute_options
				  (id, group_id, parent_filter_tab, label, name_ta, name_kn, name_hi, name_ml, icon_url, keywords, display_order)
				values ($1, $2, nullif($3, ''), $4, $5, $6, $7, $8, nullif($9, ''), $10, $11)
				on conflict (id) do update
				  set group_id = excluded.group_id,
				      parent_filter_tab = excluded.parent_filter_tab,
				      label = excluded.label,
				      name_ta = excluded.name_ta,
				      name_kn = excluded.name_kn,
				      name_hi = excluded.name_hi,
				      name_ml = excluded.name_ml,
				      icon_url = excluded.icon_url,
				      keywords = excluded.keywords,
				      display_order = excluded.display_order,
				      updated_at = now()`,
				oid, id, tab, label, optionNames["ta"], optionNames["kn"], optionNames["hi"],
				optionNames["ml"], strings.TrimSpace(o.IconURL), normalizeKeywords(o.Keywords), j); err != nil {
				if isUniqueViolation(err) {
					return nil, ErrDuplicate
				}
				return nil, err
			}
			keptOptions = append(keptOptions, oid)
		}
		// Remove options the payload dropped. A removed option cascades its dish links.
		if _, err := tx.Exec(ctx, `
			delete from taxonomy.attribute_options
			 where group_id = $1 and not (id = any($2::text[]))`, id, keptOptions); err != nil {
			return nil, err
		}
		keptGroups = append(keptGroups, id)
	}

	// Remove groups the payload dropped (their options + dish links cascade).
	if _, err := tx.Exec(ctx, `
		delete from taxonomy.subcategory_attribute_groups
		 where subcategory_id = $1 and not (id = any($2::text[]))`, subcategoryID, keptGroups); err != nil {
		return nil, err
	}

	_ = actor

	result, err := listAttributeGroupsTx(ctx, tx, subcategoryID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return result, nil
}

// listAttributeGroupsTx is ListAttributeGroups bound to a transaction so the write returns the exact
// persisted shape (tab order + dish usage included) before commit.
func listAttributeGroupsTx(ctx context.Context, tx pgx.Tx, subcategoryID string) ([]AttributeGroup, error) {
	return queryAttributeGroups(ctx, tx, subcategoryID)
}

func validSlug(s string) bool {
	if s == "" || len(s) > 50 {
		return false
	}
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-', r == '_':
		default:
			return false
		}
	}
	return true
}

// normalizeKeywords trims, lower-cases and de-duplicates the auto-tag keywords, capping the list so a
// single option cannot bloat a read.
func normalizeKeywords(in []string) []string {
	out := make([]string, 0, len(in))
	seen := map[string]bool{}
	for _, raw := range in {
		k := strings.ToLower(strings.TrimSpace(raw))
		if k == "" || seen[k] || len(k) > 60 {
			continue
		}
		seen[k] = true
		out = append(out, k)
		if len(out) >= 12 {
			break
		}
	}
	return out
}
