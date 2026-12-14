// Package media is the enterprise media registry context: the single SQL identity for an image whose
// bytes live in Cloudflare R2. It mints asset rows (DRAFT), confirms them (ACTIVE + owner link),
// resolves public CDN URLs in batch, and signs short-lived private GETs. Bytes never pass through the
// gateway — clients PUT/GET directly against R2 with presigned URLs (monolith-breakdown §1).
package media

import (
	"context"
	"fmt"
	"path"
	"time"

	"github.com/faazio/server/gateway/internal/contracts"
	"github.com/faazio/server/gateway/internal/platform/db"
	"github.com/jackc/pgx/v5"
)

// Repo reads and writes media.assets.
type Repo struct {
	pool *db.Pool
}

// New returns a media registry repo.
func New(pool *db.Pool) *Repo { return &Repo{pool: pool} }

const assetSelect = `
select id, owner_type, owner_id, kind::text, bucket, r2_key, mime, bytes,
       width, height, hash, status::text, created_by, created_at
from media.assets`

// Create inserts a DRAFT asset. media_assets_hash_uniq makes the blob the dedupe key: a repeated
// upload that is a row this caller may claim returns that row untouched (the caller sees a key other
// than the one it minted and reuses that stored blob).
//
// Every other collision mints its own DRAFT row instead (`reusableUpload` says which one is returned):
// a REJECTED row, a row another uploader created, an anonymous upload, and any row already claimed
// (ACTIVE) are not handed back or repointed. That is what keeps `Claim` "an image you uploaded" —
// never another shop's photo — and what makes `POST /media/avif` answer an id the seller application
// can always claim: a REJECTED row is never claimable, and because the identity is the content hash a
// re-upload of the same photo resolves to that same row, so handing it back answered
// `409 shop_photo_unavailable` on every retry the merchant made.
//
// media_assets_r2_key_uniq (0025) makes the object key part of the identity too, and the caller's
// key is content-addressed (mintKey hashes the bytes), so the copy drops the hash that names the
// stored row AND mints an asset-scoped key: keeping either would collide with the row that already
// owns these bytes, and the re-upload the merchant is retrying would fail on the unique index with a
// 23505 instead.
func (r *Repo) Create(ctx context.Context, a contracts.MediaAsset) (contracts.MediaAsset, error) {
	if r.pool == nil {
		return contracts.MediaAsset{}, fmt.Errorf("media: database not configured")
	}
	if a.Hash == "" {
		return r.insert(ctx, a, "")
	}
	asset, err := r.insert(ctx, a, "on conflict (hash) do nothing")
	if err != nil {
		return contracts.MediaAsset{}, err
	}
	if asset.ID != "" {
		return asset, nil
	}
	stored, err := r.byHash(ctx, a.Hash)
	if err != nil {
		return contracts.MediaAsset{}, err
	}
	if reusableUpload(a, stored) {
		return stored, nil
	}
	fresh := a
	fresh.Hash = ""
	// The copy cannot keep the caller's key: it is content-addressed, so it names the stored row
	// too and the insert would violate media_assets_r2_key_uniq. The asset id is unique by
	// construction, so a key scoped by it is unique as well; the object's own extension is kept so
	// a JPEG/PNG row (a KYC document) is never stored under an .avif name.
	ext := path.Ext(a.Key)
	if len(a.Hash) >= 2 {
		fresh.Key = fmt.Sprintf("media/%s/%s-%s%s", a.Hash[:2], a.Hash, a.ID, ext)
	} else {
		fresh.Key = fmt.Sprintf("media/dup/%s%s", a.ID, ext)
	}
	return r.insert(ctx, fresh, "")
}

// reusableUpload reports whether a hash collision may hand the stored row back instead of minting a
// fresh DRAFT. Only an identical, non-anonymous repeat upload of the same unclaimed draft is ordinary
// deduplication: that row is still a DRAFT nobody has claimed, and it was written by this caller
// (`POST /media/avif` has no session, so its uploader is the actor id — an anonymous uploader is
// everyone at once and never a match).
//
// Everything else is a row the caller cannot prove is theirs and `Claim` may refuse: a REJECTED row
// (never claimable), an ACTIVE row of another owner, a private KYC document, a row of a different
// kind/mime/owner type, and any anonymous upload. Each of those gets its own DRAFT row, so the id
// `POST /media/avif` hands back is always one the seller application can attach.
func reusableUpload(a, stored contracts.MediaAsset) bool {
	if a.CreatedBy == "" || a.CreatedBy == "anonymous" {
		return false
	}
	return stored.Status == "DRAFT" &&
		stored.Kind == a.Kind &&
		stored.Mime == a.Mime &&
		stored.OwnerType == a.OwnerType &&
		stored.OwnerID == "" &&
		stored.CreatedBy == a.CreatedBy
}

// insert runs the row write. With `on conflict (hash) do nothing` it returns no row when those bytes are
// already registered.
func (r *Repo) insert(ctx context.Context, a contracts.MediaAsset, conflict string) (contracts.MediaAsset, error) {
	rows, err := r.pool.Query(ctx, `
		insert into media.assets
		  (id, owner_type, owner_id, kind, bucket, r2_key, mime, bytes, width, height, hash, status, created_by)
		values ($1,$2,$3,$4::asset_kind,$5,$6,$7,$8,$9,$10,$11,'DRAFT',$12)
		`+conflict+`
		returning id, owner_type, owner_id, kind::text, bucket, r2_key, mime, bytes,
		          width, height, hash, status::text, created_by, created_at`,
		a.ID, a.OwnerType, a.OwnerID, a.Kind, a.Bucket, a.Key, a.Mime, a.Bytes,
		a.Width, a.Height, nullableString(a.Hash), a.CreatedBy)
	if err != nil {
		return contracts.MediaAsset{}, err
	}
	defer rows.Close()
	assets, err := scanAssets(rows)
	if err != nil {
		return contracts.MediaAsset{}, err
	}
	if len(assets) == 0 {
		return contracts.MediaAsset{}, nil
	}
	return assets[0], nil
}

// byHash returns the row that already owns this content hash.
func (r *Repo) byHash(ctx context.Context, hash string) (contracts.MediaAsset, error) {
	rows, err := r.pool.Query(ctx, assetSelect+` where hash = $1 order by created_at limit 1`, hash)
	if err != nil {
		return contracts.MediaAsset{}, err
	}
	defer rows.Close()
	assets, err := scanAssets(rows)
	if err != nil {
		return contracts.MediaAsset{}, err
	}
	if len(assets) == 0 {
		return contracts.MediaAsset{}, fmt.Errorf("media: duplicate hash without a stored row")
	}
	return assets[0], nil
}

// Confirm transitions a DRAFT to ACTIVE and links its owner. A non-admin may only confirm a row they
// created (created_by = actorID). Returns ok=false when the row is absent, not theirs, or not a DRAFT.
func (r *Repo) Confirm(ctx context.Context, id, ownerType, ownerID, actorID string, admin bool) (contracts.MediaAsset, bool, error) {
	if r.pool == nil {
		return contracts.MediaAsset{}, false, fmt.Errorf("media: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		update media.assets
		   set status = 'ACTIVE', owner_type = $2, owner_id = $3, updated_at = now()
		 where id = $1 and status = 'DRAFT' and ($4 or created_by = $5)
		 returning id, owner_type, owner_id, kind::text, bucket, r2_key, mime, bytes,
		           width, height, hash, status::text, created_by, created_at`,
		id, ownerType, ownerID, admin, actorID)
	if err != nil {
		return contracts.MediaAsset{}, false, err
	}
	defer rows.Close()
	assets, err := scanAssets(rows)
	if err != nil {
		return contracts.MediaAsset{}, false, err
	}
	if len(assets) == 0 {
		return contracts.MediaAsset{}, false, nil
	}
	return assets[0], true, nil
}

// Claim promotes DRAFT PUBLIC AVIF assets to ACTIVE and links them to ownerType/ownerID, in one
// statement so the caller's transaction can attach shop photos to a row it is creating. It returns
// the object keys in the same order as ids.
//
// An id is claimable when the asset is a PUBLIC AVIF image and is either still a DRAFT, or is
// ACTIVE and already held by THIS owner (or carries no owner at all, a row claimed before owners
// were recorded). That second case is what a resubmitted application needs: its shop photo was
// claimed by the application it is resubmitting, so refusing it rolled the whole submission back
// with a 500. Anything else — an unknown id, a private KYC document, another merchant's photo — is
// contracts.ErrPhotoNotClaimable, which is what stops a client from attaching an asset it did not
// upload by guessing an id.
func (r *Repo) Claim(ctx context.Context, q contracts.Querier, ids []string, ownerType, ownerID string) ([]string, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	if r.pool == nil {
		return nil, fmt.Errorf("media: database not configured")
	}
	rows := q.QueryRow(ctx, `
		with claimed as (
		  update media.assets
		     set status = 'ACTIVE', owner_type = $2, owner_id = $3, updated_at = now()
		   where id = any($1::text[])
		     and kind = 'PUBLIC' and mime = 'image/avif'
		     and (status = 'DRAFT'
		          or (status = 'ACTIVE'
		              and (coalesce(owner_id, '') in ('', coalesce($3, '')))))
		  returning id, r2_key
		)
		select array_agg(r2_key order by array_position($1::text[], id))
		  from claimed`, ids, ownerType, ownerID)
	var keys []string
	if err := rows.Scan(&keys); err != nil {
		return nil, err
	}
	if len(keys) != len(ids) {
		return nil, fmt.Errorf("%w: %d of %d photos", contracts.ErrPhotoNotClaimable, len(ids)-len(keys), len(ids))
	}
	return keys, nil
}

// ByID returns one asset by id.
func (r *Repo) ByID(ctx context.Context, id string) (contracts.MediaAsset, bool, error) {
	if r.pool == nil {
		return contracts.MediaAsset{}, false, fmt.Errorf("media: database not configured")
	}
	rows, err := r.pool.Query(ctx, assetSelect+` where id = $1`, id)
	if err != nil {
		return contracts.MediaAsset{}, false, err
	}
	defer rows.Close()
	assets, err := scanAssets(rows)
	if err != nil {
		return contracts.MediaAsset{}, false, err
	}
	if len(assets) == 0 {
		return contracts.MediaAsset{}, false, nil
	}
	return assets[0], true, nil
}

// ByKey returns one asset by its immutable r2_key (used to link an upload the client only knows by key).
func (r *Repo) ByKey(ctx context.Context, key string) (contracts.MediaAsset, bool, error) {
	if r.pool == nil {
		return contracts.MediaAsset{}, false, fmt.Errorf("media: database not configured")
	}
	rows, err := r.pool.Query(ctx, assetSelect+` where r2_key = $1`, key)
	if err != nil {
		return contracts.MediaAsset{}, false, err
	}
	defer rows.Close()
	assets, err := scanAssets(rows)
	if err != nil {
		return contracts.MediaAsset{}, false, err
	}
	if len(assets) == 0 {
		return contracts.MediaAsset{}, false, nil
	}
	return assets[0], true, nil
}

// Resolve returns ACTIVE assets for the given ids (public batch read), preserving no particular order.
func (r *Repo) Resolve(ctx context.Context, ids []string) ([]contracts.MediaAsset, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("media: database not configured")
	}
	if len(ids) == 0 {
		return []contracts.MediaAsset{}, nil
	}
	rows, err := r.pool.Query(ctx, assetSelect+` where id = any($1) and status = 'ACTIVE'`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAssets(rows)
}

// StaleDrafts returns DRAFT assets created before the cutoff (orphaned uploads never confirmed),
// oldest first. The GC sweeper removes their R2 object + registry row (served by media_assets_status_idx).
func (r *Repo) StaleDrafts(ctx context.Context, before time.Time, limit int) ([]contracts.MediaAsset, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("media: database not configured")
	}
	if limit <= 0 {
		return []contracts.MediaAsset{}, nil
	}
	rows, err := r.pool.Query(ctx,
		assetSelect+` where status = 'DRAFT' and created_at < $1 order by created_at asc limit $2`,
		before, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanAssets(rows)
}

// SetStatus transitions an asset's moderation status, scoped to the creator unless admin.
func (r *Repo) SetStatus(ctx context.Context, id, status, actorID string, admin bool) (contracts.MediaAsset, bool, error) {
	if r.pool == nil {
		return contracts.MediaAsset{}, false, fmt.Errorf("media: database not configured")
	}
	rows, err := r.pool.Query(ctx, `
		update media.assets set status = $2::asset_status, updated_at = now()
		 where id = $1 and ($3 or created_by = $4)
		 returning id, owner_type, owner_id, kind::text, bucket, r2_key, mime, bytes,
		           width, height, hash, status::text, created_by, created_at`,
		id, status, admin, actorID)
	if err != nil {
		return contracts.MediaAsset{}, false, err
	}
	defer rows.Close()
	assets, err := scanAssets(rows)
	if err != nil {
		return contracts.MediaAsset{}, false, err
	}
	if len(assets) == 0 {
		return contracts.MediaAsset{}, false, nil
	}
	return assets[0], true, nil
}

// PurgeObject is one queued R2 object for deletion.
type PurgeObject struct {
	Bucket string
	Key    string
}

// QueuedPurges returns the oldest queued R2 objects (a seller purge queues asset keys there).
func (r *Repo) QueuedPurges(ctx context.Context, limit int) ([]PurgeObject, error) {
	if r.pool == nil {
		return nil, fmt.Errorf("media: database not configured")
	}
	if limit <= 0 {
		return []PurgeObject{}, nil
	}
	rows, err := r.pool.Query(ctx, `
		select coalesce(bucket,''), object_key
		  from media.purge_queue
		 order by id
		 limit $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PurgeObject{}
	for rows.Next() {
		var p PurgeObject
		if err := rows.Scan(&p.Bucket, &p.Key); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// DeleteQueuedPurge removes a queue row after its R2 object was confirmed deleted.
func (r *Repo) DeleteQueuedPurge(ctx context.Context, bucket, key string) error {
	if r.pool == nil {
		return fmt.Errorf("media: database not configured")
	}
	_, err := r.pool.Exec(ctx,
		`delete from media.purge_queue where bucket = $1 and object_key = $2`, bucket, key)
	return err
}

// Delete removes an asset row (GC), scoped to the creator unless admin. The R2 object is deleted by the
// caller/ops by key; this only drops the identity row.
func (r *Repo) Delete(ctx context.Context, id, actorID string, admin bool) (bool, error) {
	if r.pool == nil {
		return false, fmt.Errorf("media: database not configured")
	}
	tag, err := r.pool.Exec(ctx, `
		delete from media.assets
		 where id = $1 and ($2 or created_by = $3)`, id, admin, actorID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func scanAssets(rows pgx.Rows) ([]contracts.MediaAsset, error) {
	out := []contracts.MediaAsset{}
	for rows.Next() {
		var (
			a         contracts.MediaAsset
			hash      *string
			createdAt time.Time
		)
		if err := rows.Scan(
			&a.ID, &a.OwnerType, &a.OwnerID, &a.Kind, &a.Bucket, &a.Key, &a.Mime, &a.Bytes,
			&a.Width, &a.Height, &hash, &a.Status, &a.CreatedBy, &createdAt,
		); err != nil {
			return nil, err
		}
		if hash != nil {
			a.Hash = *hash
		}
		a.CreatedAt = createdAt.UTC().Format(time.RFC3339)
		out = append(out, a)
	}
	return out, rows.Err()
}

func nullableString(v string) *string {
	if v == "" {
		return nil
	}
	return &v
}
