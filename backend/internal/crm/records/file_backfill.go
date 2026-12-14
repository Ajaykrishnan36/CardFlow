package records

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"cardflow-backend/internal/crm/shared"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Files saved before live links (D-197) — product photos, lead and customer documents, PDFs —
// get everything new files get (D-199): their links already work (links are made from the
// file's id, nothing is stored), and this catch-up gives them a category, a thumbnail for
// photos and a cover photo for products. It runs at every start, does nothing once all files
// are done, and touches only what is missing; it never moves, renames or deletes a file.

// BackfillFiles brings older files up to date. Safe to run any number of times.
func (h *Handler) BackfillFiles(ctx context.Context) {
	cats, err := h.backfillCategories(ctx)
	if err != nil {
		slog.Warn("crm files: categories not filled", "error", err)
	}
	covers, err := h.backfillCovers(ctx)
	if err != nil {
		slog.Warn("crm files: covers not set", "error", err)
	}
	thumbs, failed := h.backfillThumbs(ctx)
	if cats+covers+thumbs+failed > 0 {
		slog.Info("crm files: older files brought up to date", "categories", cats, "covers", covers, "thumbnails", thumbs, "thumbnailsFailed", failed)
	}
}

func (h *Handler) backfillCategories(ctx context.Context) (int, error) {
	done := 0
	for {
		rows, err := h.store.Pool.Query(ctx, `SELECT id, object_key, COALESCE(field_key, ''), content_type, COALESCE(doc_type, '')
			FROM crm.files WHERE category IS NULL AND purged_at IS NULL ORDER BY id LIMIT 500`)
		if err != nil {
			return done, err
		}
		type row struct {
			id                     uuid.UUID
			object, field, ct, doc string
		}
		var list []row
		for rows.Next() {
			var x row
			if err := rows.Scan(&x.id, &x.object, &x.field, &x.ct, &x.doc); err != nil {
				rows.Close()
				return done, err
			}
			list = append(list, x)
		}
		rows.Close()
		if len(list) == 0 {
			return done, nil
		}
		batch := &pgx.Batch{}
		for _, x := range list {
			batch.Queue(`UPDATE crm.files SET category = $2 WHERE id = $1 AND category IS NULL`, x.id, defaultCategory(x.object, x.field, x.ct, x.doc))
		}
		if err := h.store.Pool.SendBatch(ctx, batch).Close(); err != nil {
			return done, err
		}
		done += len(list)
	}
}

// backfillCovers: a product (and the other things shown with a picture) that has photos but
// no cover gets the one it already shows — its photo field's first, else its first photo.
func (h *Handler) backfillCovers(ctx context.Context) (int, error) {
	objects := make([]string, 0, len(coverObjects))
	for k := range coverObjects {
		objects = append(objects, k)
	}
	tag, err := h.store.Pool.Exec(ctx, `
		UPDATE crm.files f SET is_cover = true
		FROM (SELECT DISTINCT ON (workspace_id, object_key, record_id) id FROM crm.files
		      WHERE object_key = ANY($1) AND deleted_at IS NULL AND content_type LIKE 'image/%'
		        AND NOT EXISTS (SELECT 1 FROM crm.files c WHERE c.workspace_id = files.workspace_id AND c.object_key = files.object_key
		                        AND c.record_id = files.record_id AND c.is_cover AND c.deleted_at IS NULL)
		      ORDER BY workspace_id, object_key, record_id, (COALESCE(field_key, '') = 'photos') DESC, created_at) pick
		WHERE f.id = pick.id`, objects)
	return int(tag.RowsAffected()), err
}

// backfillThumbs makes the small picture for photos that don't have one yet, a few at a time
// so a big backlog never holds the database or memory. A photo that can't be read is skipped
// (its link still shows the photo itself).
func (h *Handler) backfillThumbs(ctx context.Context) (made, failed int) {
	after := uuid.Nil
	for {
		if ctx.Err() != nil {
			return
		}
		rows, err := h.store.Pool.Query(ctx, `SELECT id, content_type FROM crm.files
			WHERE thumb IS NULL AND deleted_at IS NULL AND content_type IN ('image/jpeg', 'image/png') AND size_bytes <= $2 AND id > $1
			ORDER BY id LIMIT 20`, after, int64(25<<20))
		if err != nil {
			return
		}
		type row struct {
			id uuid.UUID
			ct string
		}
		var list []row
		for rows.Next() {
			var x row
			if rows.Scan(&x.id, &x.ct) == nil {
				list = append(list, x)
			}
		}
		rows.Close()
		if len(list) == 0 {
			return
		}
		for _, x := range list {
			after = x.id
			var data []byte
			var key string
			if err := h.store.Pool.QueryRow(ctx, `SELECT COALESCE(data, ''::bytea), COALESCE(storage_key, '') FROM crm.files WHERE id = $1`, x.id).Scan(&data, &key); err != nil {
				failed++
				continue
			}
			full, err := h.getBlob(ctx, data, key)
			thumb := []byte(nil)
			if err == nil && len(full) > 0 {
				thumb = makeThumb(full, x.ct)
			}
			if thumb == nil {
				failed++
				continue
			}
			if _, err := h.store.Pool.Exec(ctx, `UPDATE crm.files SET thumb = $2 WHERE id = $1 AND thumb IS NULL`, x.id, thumb); err != nil {
				failed++
				continue
			}
			made++
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// ---- the owner's check: GET /platform/files/health ----

// FileHealth: every business's files, and whether each one is complete and reachable.
type FileHealth struct {
	Files              int64 `json:"files"`
	Bytes              int64 `json:"bytes"`
	InDatabase         int64 `json:"inDatabase"`
	InBucket           int64 `json:"inBucket"`
	WithoutCategory    int64 `json:"withoutCategory"`
	PhotosWithoutThumb int64 `json:"photosWithoutThumb"`
	ProductsNoCover    int64 `json:"productsWithoutCover"`
	MissingBytes       int64 `json:"missingBytes"`
	// With ?verify=1: every file's bytes were read back and checked against its size.
	Verified   int64              `json:"verified"`
	Unreadable []string           `json:"unreadable"`
	Businesses []FileHealthByBiz  `json:"businesses"`
	Sample     []FileHealthSample `json:"sample"`
}

type FileHealthByBiz struct {
	Business string `json:"business"`
	Code     string `json:"code"`
	Files    int64  `json:"files"`
	Bytes    int64  `json:"bytes"`
}

// FileHealthSample: a few of the newest files with their live links, to open and check.
type FileHealthSample struct {
	Business    string `json:"business"`
	Name        string `json:"name"`
	PreviewURL  string `json:"previewUrl"`
	DownloadURL string `json:"downloadUrl"`
}

// OwnerRoutes are for the platform owner only (mounted behind RequireOwner).
func (h *Handler) OwnerRoutes(r chi.Router) {
	r.Get("/platform/files/health", h.handleFileHealth)
}

func (h *Handler) handleFileHealth(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var out FileHealth
	objects := make([]string, 0, len(coverObjects))
	for k := range coverObjects {
		objects = append(objects, k)
	}
	err := h.store.Pool.QueryRow(ctx, `
		SELECT count(*), COALESCE(sum(size_bytes), 0),
		       count(*) FILTER (WHERE storage_key IS NULL), count(*) FILTER (WHERE storage_key IS NOT NULL),
		       count(*) FILTER (WHERE category IS NULL),
		       count(*) FILTER (WHERE thumb IS NULL AND content_type IN ('image/jpeg', 'image/png')),
		       count(*) FILTER (WHERE storage_key IS NULL AND COALESCE(length(data), 0) = 0 AND size_bytes > 0)
		FROM crm.files WHERE deleted_at IS NULL`).Scan(&out.Files, &out.Bytes, &out.InDatabase, &out.InBucket, &out.WithoutCategory, &out.PhotosWithoutThumb, &out.MissingBytes)
	if err == nil {
		err = h.store.Pool.QueryRow(ctx, `
			SELECT count(*) FROM (SELECT 1 FROM crm.files WHERE object_key = ANY($1) AND deleted_at IS NULL AND content_type LIKE 'image/%'
			GROUP BY workspace_id, object_key, record_id HAVING NOT bool_or(is_cover)) x`, objects).Scan(&out.ProductsNoCover)
	}
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	out.Unreadable = []string{}
	if r.URL.Query().Get("verify") == "1" {
		h.verifyFiles(ctx, &out)
	}
	out.Businesses = []FileHealthByBiz{}
	rows, err := h.store.Pool.Query(ctx, `SELECT w.name, w.code, count(*), COALESCE(sum(f.size_bytes), 0) FROM crm.files f JOIN crm.workspaces w ON w.id = f.workspace_id
		WHERE f.deleted_at IS NULL GROUP BY w.id ORDER BY 4 DESC LIMIT 200`)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	for rows.Next() {
		var b FileHealthByBiz
		if rows.Scan(&b.Business, &b.Code, &b.Files, &b.Bytes) == nil {
			out.Businesses = append(out.Businesses, b)
		}
	}
	rows.Close()
	out.Sample = []FileHealthSample{}
	exp := linkExpiry(time.Now())
	rows, err = h.store.Pool.Query(ctx, `SELECT f.id::text, w.name, f.name FROM crm.files f JOIN crm.workspaces w ON w.id = f.workspace_id
		WHERE f.deleted_at IS NULL ORDER BY f.created_at LIMIT 5`)
	if err == nil {
		for rows.Next() {
			var id string
			var s FileHealthSample
			if rows.Scan(&id, &s.Business, &s.Name) == nil {
				s.PreviewURL = h.fileURL(id, linkModePreview, exp)
				s.DownloadURL = h.fileURL(id, linkModeDownload, exp)
				out.Sample = append(out.Sample, s)
			}
		}
		rows.Close()
	}
	shared.WriteJSON(w, http.StatusOK, out)
}

// verifyFiles reads every live file back (database or bucket) and lists any whose bytes are
// gone or don't match the size saved with it.
func (h *Handler) verifyFiles(ctx context.Context, out *FileHealth) {
	after := uuid.Nil
	for ctx.Err() == nil {
		rows, err := h.store.Pool.Query(ctx, `SELECT f.id, f.name, w.name, f.size_bytes, COALESCE(f.storage_key, '') FROM crm.files f JOIN crm.workspaces w ON w.id = f.workspace_id
			WHERE f.deleted_at IS NULL AND f.id > $1 ORDER BY f.id LIMIT 100`, after)
		if err != nil {
			return
		}
		type row struct {
			id        uuid.UUID
			name, biz string
			size      int64
			key       string
		}
		var list []row
		for rows.Next() {
			var x row
			if rows.Scan(&x.id, &x.name, &x.biz, &x.size, &x.key) == nil {
				list = append(list, x)
			}
		}
		rows.Close()
		if len(list) == 0 {
			return
		}
		for _, x := range list {
			after = x.id
			var data []byte
			if x.key == "" {
				_ = h.store.Pool.QueryRow(ctx, `SELECT COALESCE(data, ''::bytea) FROM crm.files WHERE id = $1`, x.id).Scan(&data)
			}
			b, err := h.getBlob(ctx, data, x.key)
			out.Verified++
			if err != nil || int64(len(b)) != x.size || (x.size > 0 && len(b) == 0) {
				out.Unreadable = append(out.Unreadable, x.biz+" · "+x.name+" ("+x.id.String()+")")
			}
		}
	}
}
