package records

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"cardflow-backend/internal/crm/shared"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Live file links (D-197). Every uploaded file — product photos, customer documents, PDFs —
// is stored once (in the database, or encrypted in the bucket) and reached by two signed
// links that need no sign-in:
//
//	preview  …/public/files/{id}/preview?exp=…&sig=…   shown in the page (images, PDFs, video)
//	download …/public/files/{id}/download?exp=…&sig=…  saved as a file with its own name
//	thumb    …/public/files/{id}/thumb?exp=…&sig=…     a small JPEG for lists and covers
//
// A link is an HMAC of the file id, the mode and an expiry, signed with a key derived from
// the CRM's encryption key; nothing is stored. Links handed to the app last one to two hours
// (the expiry is rounded to the hour so a picture keeps one URL and stays cached); a "share"
// link for a customer can last up to 30 days. Replacing or deleting a file erases its bytes,
// so every link to the old file stops working at once.

const (
	linkModePreview  = "preview"
	linkModeDownload = "download"
	linkModeThumb    = "thumb"
	thumbPx          = 480
	maxShareDays     = 30
)

var categoryRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,39}$`)

func (h *Handler) fileLinkKey() []byte {
	m := hmac.New(sha256.New, h.cfg.EncryptionKey)
	m.Write([]byte("crm-file-link:v1"))
	return m.Sum(nil)
}

func (h *Handler) fileSig(id, mode string, exp int64) string {
	m := hmac.New(sha256.New, h.fileLinkKey())
	fmt.Fprintf(m, "%s|%s|%d", id, mode, exp)
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// linkExpiry: links made now stay the same until the hour turns, and work for an hour after.
func linkExpiry(now time.Time) time.Time { return now.Truncate(time.Hour).Add(2 * time.Hour) }

func (h *Handler) fileURL(id, mode string, exp time.Time) string {
	e := exp.Unix()
	return h.cfg.BaseURL + "/api/crm/v1/public/files/" + url.PathEscape(id) + "/" + mode +
		"?exp=" + strconv.FormatInt(e, 10) + "&sig=" + h.fileSig(id, mode, e)
}

// fileKind groups a file for filters and icons.
func fileKind(ct, name string) string {
	n := strings.ToLower(name)
	switch {
	case strings.HasPrefix(ct, "image/"):
		return "image"
	case ct == "application/pdf" || strings.HasSuffix(n, ".pdf"):
		return "pdf"
	case strings.HasPrefix(ct, "video/"):
		return "video"
	case strings.HasPrefix(ct, "audio/"):
		return "audio"
	case strings.Contains(ct, "spreadsheet") || strings.Contains(ct, "excel") || strings.HasSuffix(n, ".csv") || strings.HasSuffix(n, ".xlsx") || strings.HasSuffix(n, ".xls"):
		return "spreadsheet"
	case strings.Contains(ct, "word") || strings.HasSuffix(n, ".docx") || strings.HasSuffix(n, ".doc") || strings.HasPrefix(ct, "text/"):
		return "document"
	}
	return "other"
}

// previewable: shown inside the browser rather than saved. SVG can carry script, so never.
func previewable(ct string) bool {
	if ct == "image/svg+xml" {
		return false
	}
	return strings.HasPrefix(ct, "image/") || ct == "application/pdf" || strings.HasPrefix(ct, "video/") || strings.HasPrefix(ct, "audio/") || ct == "text/plain"
}

func thumbable(ct string) bool { return ct == "image/jpeg" || ct == "image/png" }

// makeThumb: a small JPEG of a photo (nil for anything else).
func makeThumb(data []byte, ct string) []byte {
	if !thumbable(ct) || len(data) > 25<<20 {
		return nil
	}
	img, ok := pdfThumb(data, thumbPx)
	if !ok {
		return nil
	}
	return img.data
}

// withLinks fills a file's live links.
func (h *Handler) withLinks(f *FileInfo) {
	exp := linkExpiry(time.Now())
	f.Kind = fileKind(f.ContentType, f.Name)
	f.PreviewURL = h.fileURL(f.ID, linkModePreview, exp)
	f.DownloadURL = h.fileURL(f.ID, linkModeDownload, exp)
	if strings.HasPrefix(f.ContentType, "image/") && f.ContentType != "image/svg+xml" {
		f.ThumbURL = h.fileURL(f.ID, linkModeThumb, exp)
	}
	exp2 := exp
	f.LinksExpireAt = &exp2
}

// linkRows adds live links to every file in "files" fields of records being returned.
func (h *Handler) linkRows(rows []Row) {
	exp := linkExpiry(time.Now())
	for i := range rows {
		for _, v := range rows[i].Values {
			list, ok := v.([]any)
			if !ok {
				continue
			}
			for _, item := range list {
				m, ok := item.(map[string]any)
				if !ok {
					continue
				}
				id, _ := m["id"].(string)
				ct, hasCT := m["contentType"].(string)
				if id == "" || !hasCT {
					continue
				}
				m["previewUrl"] = h.fileURL(id, linkModePreview, exp)
				m["downloadUrl"] = h.fileURL(id, linkModeDownload, exp)
				if strings.HasPrefix(ct, "image/") && ct != "image/svg+xml" {
					m["thumbUrl"] = h.fileURL(id, linkModeThumb, exp)
				}
			}
		}
	}
}

func (h *Handler) linkRow(r *Row) {
	if r != nil {
		rows := []Row{*r}
		h.linkRows(rows)
	}
}

// ---- the public link ----

// GET /public/files/{fileId}/{mode}?exp=&sig= — no sign-in; the signature is the permission.
func (h *Handler) HandlePublicFile(w http.ResponseWriter, r *http.Request) {
	id, mode := chi.URLParam(r, "fileId"), chi.URLParam(r, "mode")
	if _, err := uuid.Parse(id); err != nil || (mode != linkModePreview && mode != linkModeDownload && mode != linkModeThumb) {
		http.NotFound(w, r)
		return
	}
	exp, err := strconv.ParseInt(r.URL.Query().Get("exp"), 10, 64)
	sig := r.URL.Query().Get("sig")
	if err != nil || sig == "" || !hmac.Equal([]byte(sig), []byte(h.fileSig(id, mode, exp))) {
		publicFileError(w, http.StatusForbidden, "This link isn't valid.")
		return
	}
	if time.Now().Unix() > exp {
		publicFileError(w, http.StatusGone, "This link has expired. Open the file again from the CRM to get a fresh link.")
		return
	}
	var name, ct, key, object string
	var data, thumb []byte
	var created time.Time
	var recordID uuid.UUID
	err = h.store.Pool.QueryRow(r.Context(), `SELECT name, content_type, created_at, COALESCE(storage_key, ''),
		CASE WHEN $2 THEN ''::bytea ELSE data END, thumb, object_key, record_id
		FROM crm.files WHERE id = $1 AND deleted_at IS NULL`, id, mode == linkModeThumb).Scan(&name, &ct, &created, &key, &data, &thumb, &object, &recordID)
	if errors.Is(err, pgx.ErrNoRows) {
		publicFileError(w, http.StatusNotFound, "This file was deleted or replaced.")
		return
	}
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	// A record in the recycle bin takes its files' links with it until it is restored.
	if spec := specFor(object); spec != nil {
		var live bool
		if err := h.store.Pool.QueryRow(r.Context(), `SELECT t.deleted_at IS NULL FROM crm.`+spec.Table+` t WHERE t.id = $1`, recordID).Scan(&live); err == nil && !live {
			publicFileError(w, http.StatusNotFound, "This file's record was deleted.")
			return
		}
	}
	if mode == linkModeThumb {
		if len(thumb) == 0 {
			if !strings.HasPrefix(ct, "image/") || ct == "image/svg+xml" {
				http.NotFound(w, r)
				return
			}
			// Photos stored before thumbnails existed get one now, kept for next time.
			_ = h.store.Pool.QueryRow(r.Context(), `SELECT data FROM crm.files WHERE id = $1`, id).Scan(&data)
			full, err := h.getBlob(r.Context(), data, key)
			if err != nil {
				shared.WriteError(w, r, err)
				return
			}
			if thumb = makeThumb(full, ct); thumb != nil {
				_, _ = h.store.Pool.Exec(r.Context(), `UPDATE crm.files SET thumb = $2 WHERE id = $1`, id, thumb)
			} else {
				thumb = full // a GIF or WebP: the photo itself
				w.Header().Set("Content-Type", ct)
			}
		}
		if w.Header().Get("Content-Type") == "" {
			w.Header().Set("Content-Type", "image/jpeg")
		}
		data = thumb
	} else {
		if data, err = h.getBlob(r.Context(), data, key); err != nil {
			shared.WriteError(w, r, err)
			return
		}
		w.Header().Set("Content-Type", ct)
	}
	disposition := "attachment"
	if mode != linkModeDownload && (mode == linkModeThumb || previewable(ct)) {
		disposition = "inline"
	}
	w.Header().Set("Content-Disposition", contentDisposition(disposition, name))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cross-Origin-Resource-Policy", "cross-origin")
	if ct != "application/pdf" || mode == linkModeDownload {
		// A sandboxed page can't run anything; browsers' PDF viewers refuse to load inside one.
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'")
	}
	maxAge := exp - time.Now().Unix()
	if maxAge > 3600 {
		maxAge = 3600
	}
	w.Header().Set("Cache-Control", fmt.Sprintf("private, max-age=%d", maxAge))
	w.Header().Set("ETag", `"`+id+"-"+mode+`"`)
	// ServeContent answers Range requests (video seeking) and If-None-Match.
	http.ServeContent(w, r, "", created, bytes.NewReader(data))
}

func contentDisposition(kind, name string) string {
	ascii := strings.Map(func(r rune) rune {
		if r < 32 || r > 126 || r == '"' || r == '\\' {
			return '_'
		}
		return r
	}, name)
	return fmt.Sprintf(`%s; filename="%s"; filename*=UTF-8''%s`, kind, ascii, url.PathEscape(name))
}

func publicFileError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, msg)
}

// ---- reading an upload ----

type upload struct {
	data []byte
	name string
	ct   string
}

// readUpload reads and checks the "file" part of a multipart form.
func (h *Handler) readUpload(w http.ResponseWriter, r *http.Request) (*upload, error) {
	limit := h.fileLimit()
	r.Body = http.MaxBytesReader(w, r.Body, int64(limit)+(1<<20))
	tooBig := shared.NewError(http.StatusRequestEntityTooLarge, "too_large", fmt.Sprintf("Files can be at most %d MB.", limit>>20))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		return nil, tooBig
	}
	var file multipart.File
	file, hdr, err := r.FormFile("file")
	if err != nil {
		return nil, shared.Validation(map[string]string{"file": "Choose a file."})
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, int64(limit)+1))
	if err != nil || len(data) == 0 {
		return nil, shared.Validation(map[string]string{"file": "That file couldn't be read."})
	}
	if len(data) > limit {
		return nil, tooBig
	}
	ct := http.DetectContentType(data)
	if declared := hdr.Header.Get("Content-Type"); declared != "" && (ct == "application/octet-stream" || ct == "application/zip" || strings.HasPrefix(ct, "text/plain")) {
		// .docx / .xlsx sniff as zip; .csv as text. Never let a declared type turn a file into HTML.
		if !strings.Contains(declared, "html") && !strings.Contains(declared, "javascript") && !strings.Contains(declared, "svg") {
			ct = declared
		}
	}
	if i := strings.Index(ct, ";"); i > 0 && !strings.HasPrefix(ct, "text/") {
		ct = strings.TrimSpace(ct[:i])
	}
	name := strings.TrimSpace(hdr.Filename)
	if i := strings.LastIndexAny(name, `/\`); i >= 0 {
		name = name[i+1:]
	}
	if name == "" || len(name) > 200 {
		name = "file"
	}
	lower := strings.ToLower(name)
	if blockedFileTypes[ct] || strings.HasSuffix(lower, ".exe") || strings.HasSuffix(lower, ".bat") || strings.HasSuffix(lower, ".sh") ||
		strings.HasSuffix(lower, ".cmd") || strings.HasSuffix(lower, ".msi") || strings.HasSuffix(lower, ".apk") || strings.HasSuffix(lower, ".dll") {
		return nil, shared.Validation(map[string]string{"file": "Programs can't be attached."})
	}
	if strings.HasPrefix(ct, "text/html") {
		ct = "text/plain; charset=utf-8" // kept, but never served as a web page
	}
	return &upload{data: data, name: name, ct: ct}, nil
}

func cleanCategory(s string) (string, error) {
	s = strings.ToLower(strings.TrimSpace(s))
	if s == "" || categoryRe.MatchString(s) {
		return s, nil
	}
	return "", shared.Validation(map[string]string{"category": "Use a short category such as product, document or invoice."})
}

// ---- erasing a file ----

// purgeFile marks a file deleted and erases its bytes and thumbnail. It returns the bucket
// key to remove once the transaction has committed.
func purgeFile(ctx context.Context, tx pgx.Tx, id string) (string, error) {
	var key string
	err := tx.QueryRow(ctx, `UPDATE crm.files f SET deleted_at = COALESCE(f.deleted_at, now()), purged_at = now(), data = ''::bytea, thumb = NULL, is_cover = false, storage_key = NULL
		FROM (SELECT id, COALESCE(storage_key, '') AS old_key FROM crm.files WHERE id = $1 FOR UPDATE) o
		WHERE f.id = o.id RETURNING o.old_key`, id).Scan(&key)
	return key, err
}

// BlobDeleter is a FileStore that can remove objects (the S3 service can).
type BlobDeleter interface {
	DeleteObject(ctx context.Context, key string) error
}

func (h *Handler) dropBlob(key string) {
	if key == "" || h.fileStore == nil {
		return
	}
	d, ok := h.fileStore.(BlobDeleter)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := d.DeleteObject(ctx, key); err != nil {
		slog.Warn("crm file: bucket object not removed", "key", key, "err", err)
	}
}

// ---- replace, cover, share ----

// PUT /files/{fileId} (multipart "file") — a new version of the file in the same place: the
// same field and position, category, document type and cover. The old bytes are erased, so
// its links stop working; the answer carries the new file and its links.
func (h *Handler) handleReplaceFile(w http.ResponseWriter, r *http.Request) {
	old, _, spec, recordID, err := h.fileAccess(r, "update")
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	up, err := h.readUpload(w, r)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	sc := scopeFrom(r.Context())
	if h.fileStore == nil {
		var used int64
		_ = h.store.Pool.QueryRow(r.Context(), `SELECT COALESCE(sum(size_bytes), 0) FROM crm.files WHERE workspace_id = $1 AND deleted_at IS NULL`, sc.WS).Scan(&used)
		if used-int64(old.Size)+int64(len(up.data)) > maxWorkspaceFileBytes {
			shared.WriteError(w, r, shared.NewError(http.StatusInsufficientStorage, "storage_full", "This workspace has used its 250 MB of file storage. Delete old files first."))
			return
		}
	}
	a := actorFromRequest(r, "ui")
	var nf FileInfo
	var oldKey string
	err = h.store.WithTx(r.Context(), func(tx pgx.Tx) error {
		if rec, _, err := h.getRow(r.Context(), tx, sc.WS, spec, recordID, nil); err == nil {
			if err := h.legalDeleteGate(r.Context(), tx, sc.WS, spec.Key, rec); err != nil {
				return err
			}
		}
		var docType, category string
		var cover bool
		if err := tx.QueryRow(r.Context(), `SELECT COALESCE(doc_type, ''), COALESCE(category, ''), is_cover FROM crm.files WHERE id = $1`, old.ID).Scan(&docType, &category, &cover); err != nil {
			return err
		}
		inline, key, err := h.putBlob(r.Context(), sc.WS, up.data, up.ct)
		if err != nil {
			return err
		}
		var fid uuid.UUID
		if err := tx.QueryRow(r.Context(), `INSERT INTO crm.files (workspace_id, object_key, record_id, field_key, name, content_type, size_bytes, data, created_by, doc_type, storage_key, category, is_cover, thumb)
			VALUES ($1, $2, $3, NULLIF($4, ''), $5, $6, $7, $8, $9, NULLIF($10, ''), NULLIF($11, ''), NULLIF($12, ''), $13, $14) RETURNING id`,
			sc.WS, spec.Key, recordID, old.Field, up.name, up.ct, len(up.data), inline, a.ID, docType, key, category, cover, makeThumb(up.data, up.ct)).Scan(&fid); err != nil {
			return err
		}
		if oldKey, err = purgeFile(r.Context(), tx, old.ID); err != nil {
			return err
		}
		if old.Field != "" {
			current, _, err := h.getRow(r.Context(), tx, sc.WS, spec, recordID, nil)
			if err != nil {
				return err
			}
			list, _ := current.Values[old.Field].([]any)
			swapped := false
			for i, item := range list {
				if m, ok := item.(map[string]any); ok && m["id"] == old.ID {
					list[i] = map[string]any{"id": fid.String()}
					swapped = true
				}
			}
			if !swapped {
				list = append(list, map[string]any{"id": fid.String()})
			}
			if _, err := h.updateValues(r.Context(), tx, sc.WS, spec, recordID, a, map[string]any{old.Field: list}, nil, nil); err != nil {
				return err
			}
		}
		nf = FileInfo{ID: fid.String(), Name: up.name, ContentType: up.ct, Size: len(up.data), Field: old.Field, CreatedAt: time.Now(), DocType: docType, Category: category, IsCover: cover}
		return insertActivity(r.Context(), tx, sc.WS, spec.Key, recordID, "file.replaced", "Replaced "+old.Name+" with "+up.name,
			map[string]any{"fileId": fid.String(), "replaced": old.ID, "size": len(up.data)}, a.ID)
	})
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	h.dropBlob(oldKey)
	h.bus.Kick()
	h.withLinks(&nf)
	shared.WriteJSON(w, http.StatusOK, nf)
}

// setCover makes a file its record's one cover photo.
func setCover(ctx context.Context, tx pgx.Tx, ws uuid.UUID, object string, record uuid.UUID, fileID string) error {
	if _, err := tx.Exec(ctx, `UPDATE crm.files SET is_cover = false WHERE workspace_id = $1 AND object_key = $2 AND record_id = $3 AND is_cover AND id <> $4`, ws, object, record, fileID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE crm.files SET is_cover = true WHERE id = $1`, fileID)
	return err
}

// POST /files/{fileId}/share {"days": 7, "mode": "preview"} — a link to send a customer.
func (h *Handler) handleShareFile(w http.ResponseWriter, r *http.Request) {
	f, _, spec, recordID, err := h.fileAccess(r, "read")
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	var in struct {
		Days int    `json:"days"`
		Mode string `json:"mode"`
	}
	if r.ContentLength != 0 {
		if err := shared.DecodeJSON(w, r, &in); err != nil {
			shared.WriteError(w, r, err)
			return
		}
	}
	if in.Days == 0 {
		in.Days = 7
	}
	if in.Days < 1 || in.Days > maxShareDays {
		shared.WriteError(w, r, shared.Validation(map[string]string{"days": fmt.Sprintf("A link can last 1 to %d days.", maxShareDays)}))
		return
	}
	if in.Mode == "" {
		in.Mode = linkModePreview
	}
	if in.Mode != linkModePreview && in.Mode != linkModeDownload {
		shared.WriteError(w, r, shared.Validation(map[string]string{"mode": "Choose preview or download."}))
		return
	}
	exp := time.Now().Add(time.Duration(in.Days) * 24 * time.Hour).Truncate(time.Minute)
	link := h.fileURL(f.ID, in.Mode, exp)
	sc := scopeFrom(r.Context())
	a := actorFromRequest(r, "ui")
	_ = h.store.WithTx(r.Context(), func(tx pgx.Tx) error {
		return insertActivity(r.Context(), tx, sc.WS, spec.Key, recordID, "file.shared", fmt.Sprintf("Made a %d-day link to %s", in.Days, f.Name),
			map[string]any{"fileId": f.ID, "days": in.Days, "mode": in.Mode}, a.ID)
	})
	shared.WriteJSON(w, http.StatusCreated, map[string]any{"url": link, "mode": in.Mode, "expiresAt": exp})
}

// defaultCategory files an upload when the person didn't pick a category.
func defaultCategory(object, field, ct, docType string) string {
	switch {
	case docType != "":
		return "document"
	case strings.HasPrefix(ct, "image/") && coverObjects[object]:
		return "product"
	case strings.HasPrefix(ct, "image/"):
		return "photo"
	case ct == "application/pdf" || fileKind(ct, "") == "document" || fileKind(ct, "") == "spreadsheet":
		return "document"
	case strings.HasPrefix(ct, "video/"):
		return "video"
	}
	return "file"
}
