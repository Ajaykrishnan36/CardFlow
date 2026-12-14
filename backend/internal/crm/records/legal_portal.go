package records

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"cardflow-backend/internal/crm/shared"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// The client portal (D-188): a private link for one matter. The client sees the next hearing,
// updates the advocate approved for them, the documents still needed, uploads files and signs
// documents with a typed name. Nothing privileged or internal ever reaches it.

const portalDays = 90

// POST /legal_matters/{id}/portal-link — a new link for this matter's client.
func (h *Handler) handlePortalLink(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	spec := specFor("legal_matters")
	if spec == nil || !sc.Can("legal_matters", "update") {
		shared.WriteError(w, r, errForbidden)
		return
	}
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		shared.WriteError(w, r, shared.NotFound("record_not_found"))
		return
	}
	token, err := shared.RandomToken(24)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	var expires time.Time
	err = h.store.WithTx(r.Context(), func(tx pgx.Tx) error {
		if _, _, err := h.getRow(r.Context(), tx, sc.WS, spec, id, ownerFilter(r, spec)); err != nil {
			return err
		}
		if err := tx.QueryRow(r.Context(), `INSERT INTO crm.doc_shares (workspace_id, object_key, record_id, token_hash, created_by, expires_at)
			VALUES ($1, 'legal_matters', $2, $3, $4, now() + make_interval(days => $5)) RETURNING expires_at`, sc.WS, id, shared.HashToken(token), actor(r), portalDays).Scan(&expires); err != nil {
			return err
		}
		return insertActivity(r.Context(), tx, sc.WS, "legal_matters", id, "portal.link", "Client portal link created", nil, ptrUUID(actor(r)))
	})
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusCreated, map[string]any{"url": "/p/" + token, "expiresAt": expires})
}

// portalMatter resolves a link to its business and matter, or says it has expired.
func (h *Handler) portalMatter(r *http.Request, count bool) (ws, matter uuid.UUID, err error) {
	q := `SELECT workspace_id, record_id FROM crm.doc_shares WHERE token_hash = $1 AND object_key = 'legal_matters' AND expires_at > now()`
	if count {
		q = `UPDATE crm.doc_shares SET opens = opens + 1, last_opened_at = now() WHERE token_hash = $1 AND object_key = 'legal_matters' AND expires_at > now() RETURNING workspace_id, record_id`
	}
	if err := h.store.Pool.QueryRow(r.Context(), q, shared.HashToken(chi.URLParam(r, "token"))).Scan(&ws, &matter); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ws, matter, shared.NotFound("link_expired")
		}
		return ws, matter, err
	}
	return ws, matter, nil
}

var portalStatus = map[string]string{"new": "Started", "documentation": "Collecting documents", "preparation": "Being prepared", "filed": "Filed in court", "hearing": "Hearings going on",
	"awaiting_judgment": "Awaiting judgment", "judgment": "Judgment received", "appeal": "Appeal", "settled": "Settled", "closed": "Closed", "active": "In progress", "on_hold": "On hold"}

// GET /public/portal/{token}
func (h *Handler) HandlePortal(w http.ResponseWriter, r *http.Request) {
	ws, mid, err := h.portalMatter(r, true)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	ctx := r.Context()
	var business, title, status string
	if err := h.store.Pool.QueryRow(ctx, `SELECT w.name, m.name, COALESCE(m.status, '') FROM crm.object_records m JOIN crm.workspaces w ON w.id = m.workspace_id
		WHERE m.id = $1 AND m.workspace_id = $2 AND m.deleted_at IS NULL`, mid, ws).Scan(&business, &title, &status); err != nil {
		shared.WriteError(w, r, shared.NotFound("link_expired"))
		return
	}
	out := map[string]any{"business": business, "matter": title, "status": firstNonEmpty(portalStatus[status], "In progress")}
	var at, court, purpose string
	if h.store.Pool.QueryRow(ctx, `SELECT custom->>'hearingAt', COALESCE(custom->>'courtName', ''), COALESCE(custom->>'purpose', '') FROM crm.object_records
		WHERE workspace_id = $1 AND object_key = 'court_hearings' AND deleted_at IS NULL AND status = 'scheduled' AND custom->>'matterId' = $2
		  AND NULLIF(custom->>'hearingAt', '')::timestamptz >= now() ORDER BY custom->>'hearingAt' LIMIT 1`, ws, mid.String()).Scan(&at, &court, &purpose) == nil {
		out["nextHearing"] = map[string]string{"at": at, "court": court, "purpose": purpose}
	}
	list := func(sql string, cols int) []map[string]string {
		res := []map[string]string{}
		rows, err := h.store.Pool.Query(ctx, sql, ws, mid.String())
		if err != nil {
			return res
		}
		defer rows.Close()
		for rows.Next() {
			v := make([]string, cols)
			ptr := make([]any, cols)
			for i := range v {
				ptr[i] = &v[i]
			}
			if rows.Scan(ptr...) == nil {
				res = append(res, map[string]string{"id": v[0], "a": v[1], "b": v[2], "c": v[3]})
			}
		}
		return res
	}
	// Only updates the advocate approved for the client, never privileged ones.
	out["updates"] = list(`SELECT id::text, to_char(created_at, 'YYYY-MM-DD'), COALESCE(custom->>'clientSummary', ''), '' FROM crm.object_records
		WHERE workspace_id = $1 AND object_key = 'case_updates' AND deleted_at IS NULL AND custom->>'matterId' = $2
		  AND custom->>'approvedForClient' = 'true' AND COALESCE(custom->>'privileged', '') <> 'true' ORDER BY created_at DESC LIMIT 30`, 4)
	out["documents"] = list(`SELECT id::text, name, COALESCE(status, ''), COALESCE(custom->>'need', '') FROM crm.object_records
		WHERE workspace_id = $1 AND object_key = 'client_requirements' AND deleted_at IS NULL AND custom->>'matterId' = $2 ORDER BY created_at`, 4)
	out["toSign"] = list(`SELECT id::text, name, COALESCE(custom->>'clientSignedAt', ''), COALESCE(custom->>'clientSignedName', '') FROM crm.object_records
		WHERE workspace_id = $1 AND object_key = 'legal_documents' AND deleted_at IS NULL AND custom->>'matterId' = $2 AND custom->>'needsClientSignature' = 'true'
		  AND COALESCE(custom->>'confidentiality', 'normal') <> 'privileged' ORDER BY created_at`, 4)
	shared.WriteJSON(w, http.StatusOK, out)
}

var portalTypes = map[string]bool{"application/pdf": true, "image/jpeg": true, "image/png": true, "image/webp": true, "image/heic": true}

// POST /public/portal/{token}/upload — a document from the client (PDF or photo, up to 10 MB).
func (h *Handler) HandlePortalUpload(w http.ResponseWriter, r *http.Request) {
	ws, mid, err := h.portalMatter(r, false)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	limit := h.fileLimit()
	r.Body = http.MaxBytesReader(w, r.Body, int64(limit)+(1<<20))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		shared.WriteError(w, r, shared.NewError(http.StatusRequestEntityTooLarge, "too_large", "Files can be at most 10 MB."))
		return
	}
	file, hdr, err := r.FormFile("file")
	if err != nil {
		shared.WriteError(w, r, shared.Validation(map[string]string{"file": "Choose a file."}))
		return
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, int64(limit)+1))
	if err != nil || len(data) == 0 || len(data) > limit {
		shared.WriteError(w, r, shared.Validation(map[string]string{"file": "Send a PDF or photo up to 10 MB."}))
		return
	}
	ct := http.DetectContentType(data)
	if !portalTypes[ct] {
		shared.WriteError(w, r, shared.Validation(map[string]string{"file": "Only PDF or photos (JPG, PNG) can be sent here."}))
		return
	}
	name := strings.TrimSpace(hdr.Filename)
	if i := strings.LastIndexAny(name, `/\`); i >= 0 {
		name = name[i+1:]
	}
	if name == "" || len(name) > 200 {
		name = "document"
	}
	reqID := strings.TrimSpace(r.FormValue("requirementId"))
	ctx := r.Context()
	if h.roomFor(ctx, ws, int64(len(data)), 0) != nil {
		shared.WriteError(w, r, shared.NewError(http.StatusInsufficientStorage, "storage_full", "Your lawyer's office can't take more files right now. Please call them or try again later."))
		return
	}
	err = h.store.WithTx(ctx, func(tx pgx.Tx) error {
		m, _, err := h.getRow(ctx, tx, ws, specFor("legal_matters"), mid, nil)
		if err != nil {
			return err
		}
		label := name
		if reqID != "" {
			var n string
			if tx.QueryRow(ctx, `SELECT name FROM crm.object_records WHERE id::text = $1 AND workspace_id = $2 AND object_key = 'client_requirements' AND custom->>'matterId' = $3`, reqID, ws, mid.String()).Scan(&n) != nil {
				return shared.Validation(map[string]string{"requirementId": "Pick one of the documents listed."})
			}
			label = n
		}
		doc, err := h.legalMake(ctx, tx, ws, "legal_documents", map[string]any{"name": label + " (from client)", "matterId": mid.String(), "sourceOf": "client", "status": "received", "ownerId": m.text("ownerId")})
		if err != nil {
			return err
		}
		inline, key, err := h.putBlob(ctx, ws, data, ct)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO crm.files (workspace_id, object_key, record_id, name, content_type, size_bytes, data, storage_key) VALUES ($1, 'legal_documents', $2, $3, $4, $5, $6, NULLIF($7, ''))`,
			ws, doc.uuid(), name, ct, len(data), inline, key); err != nil {
			return err
		}
		if reqID != "" {
			if _, err := tx.Exec(ctx, `UPDATE crm.object_records SET status = 'received', custom = custom || jsonb_build_object('documentId', $3::text, 'receivedOn', $4::text), updated_at = now()
				WHERE id::text = $1 AND workspace_id = $2`, reqID, ws, doc.ID, today()); err != nil {
				return err
			}
		}
		if err := h.syncMatterTeam(ctx, tx, ws, mid.String()); err != nil {
			return err
		}
		if to := firstNonEmpty(m.text("primaryAdvocateId"), m.text("ownerId")); to != "" {
			if b, ok := businessOf(ctx, tx, ws); ok {
				h.notify(ctx, tx, ws, uuid.MustParse(to), "legal.portal_upload", "Client sent a document", label+" — "+m.Title, b.link("legal_documents/"+doc.ID), nil)
			}
		}
		return insertActivity(ctx, tx, ws, "legal_matters", mid, "portal.upload", "The client sent "+label+" through the portal", map[string]any{"ip": r.Header.Get("X-Forwarded-For")}, nil)
	})
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	h.bus.Kick()
	shared.WriteJSON(w, http.StatusCreated, map[string]any{"received": true})
}

// POST /public/portal/{token}/sign — the client signs a document by typing their full name.
// This is a typed electronic acceptance, recorded with time, IP, browser and the file's hash; it
// is not an Aadhaar eSign.
func (h *Handler) HandlePortalSign(w http.ResponseWriter, r *http.Request) {
	ws, mid, err := h.portalMatter(r, false)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	var in struct {
		DocumentID string `json:"documentId"`
		Name       string `json:"name"`
		Agree      bool   `json:"agree"`
	}
	if err := shared.DecodeJSONLimit(w, r, &in, 1<<14); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	in.Name = strings.Join(strings.Fields(in.Name), " ")
	if len(in.Name) < 3 || !in.Agree {
		shared.WriteError(w, r, shared.Validation(map[string]string{"name": "Type your full name and tick that you agree."}))
		return
	}
	ctx := r.Context()
	err = h.store.WithTx(ctx, func(tx pgx.Tx) error {
		did, err := uuid.Parse(in.DocumentID)
		if err != nil {
			return shared.NotFound("record_not_found")
		}
		doc, _, err := h.getRow(ctx, tx, ws, specFor("legal_documents"), did, nil)
		if err != nil || doc.text("matterId") != mid.String() || !isTrue(doc.Values["needsClientSignature"]) {
			return shared.NotFound("record_not_found")
		}
		if doc.has("clientSignedAt") {
			return shared.Validation(map[string]string{"documentId": "This document is already signed."})
		}
		var data []byte
		var key string
		_ = tx.QueryRow(ctx, `SELECT data, COALESCE(storage_key, '') FROM crm.files WHERE workspace_id = $1 AND object_key = 'legal_documents' AND record_id = $2 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`, ws, did).Scan(&data, &key)
		if b, err := h.getBlob(ctx, data, key); err == nil {
			data = b
		}
		sum := sha256.Sum256(data)
		set := map[string]any{"clientSignedName": in.Name, "clientSignedAt": time.Now().Format(time.RFC3339), "clientSignedIp": firstNonEmpty(r.Header.Get("X-Forwarded-For"), r.RemoteAddr),
			"clientSignedAgent": firstNonEmpty(r.UserAgent(), "unknown")}
		if len(data) > 0 {
			set["fileHash"] = hex.EncodeToString(sum[:])
		}
		if _, err := h.legalSet(ctx, tx, ws, "legal_documents", doc, set); err != nil {
			return err
		}
		if c := doc.text("category"); c == "agreement" || c == "vakalatnama" {
			m, _, err := h.getRow(ctx, tx, ws, specFor("legal_matters"), mid, nil)
			if err == nil {
				key := "engagementSignedOn"
				if c == "vakalatnama" {
					key = "vakalatnamaSignedOn"
				}
				if !m.has(key) {
					if _, err := h.legalSet(ctx, tx, ws, "legal_matters", m, map[string]any{key: today()}); err != nil {
						return err
					}
				}
			}
		}
		return insertActivity(ctx, tx, ws, "legal_matters", mid, "portal.signed", in.Name+" signed "+doc.Title+" in the portal", map[string]any{"documentId": doc.ID}, nil)
	})
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{"signed": true})
}
