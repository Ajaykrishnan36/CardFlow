package records

import (
	"context"
	"log/slog"
	"time"

	"github.com/google/uuid"
)

// waShareProduct sends one product inside the 24-hour window: its cover photo with the name,
// price and details as the caption, or the details as text when it has no JPEG/PNG photo.
func (h *Handler) waShareProduct(ctx context.Context, a *waAccount, by uuid.UUID, phone string, links map[string]string, p *Row, lang string) (string, error) {
	text := waProductText(p, lang)
	if pid, err := uuid.Parse(p.ID); err == nil {
		if img, mime, fname, ok := h.coverImage(ctx, a.WS, "catalog_items", pid); ok {
			caption := text
			if len(caption) > 1000 {
				caption = caption[:1000] + "…"
			}
			if mediaID, err := waUploadMedia(ctx, a.PhoneID, a.token, fname, mime, img); err == nil {
				return h.waSend(ctx, a, by, phone, links, "image", text, "", map[string]any{"type": "image", "image": map[string]any{"id": mediaID, "caption": caption}},
					img, mime, fname, "")
			}
		}
	}
	return h.waSend(ctx, a, by, phone, links, "product", text, "", map[string]any{"type": "text", "text": map[string]any{"body": text, "preview_url": true}}, nil, "", "", "")
}

// waShareQuote sends a quote's PDF inside the 24-hour window.
func (h *Handler) waShareQuote(ctx context.Context, a *waAccount, by uuid.UUID, phone string, links map[string]string, q *Row, lang string) (string, error) {
	pdf, name, caption, err := h.quotePDF(ctx, a.WS, q, lang)
	if err != nil {
		return "", err
	}
	mediaID, err := waUploadMedia(ctx, a.PhoneID, a.token, name, "application/pdf", pdf)
	if err != nil {
		return "", err
	}
	return h.waSend(ctx, a, by, phone, links, "document", caption, "", map[string]any{"type": "document", "document": map[string]any{"id": mediaID, "filename": name, "caption": caption}},
		pdf, "application/pdf", name, q.ID)
}

// hasCoverImage: the record has a photo WhatsApp can take (JPEG or PNG).
func (h *Handler) hasCoverImage(ctx context.Context, ws uuid.UUID, object string, record uuid.UUID) bool {
	var ok bool
	_ = h.store.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM crm.files WHERE workspace_id = $1 AND object_key = $2 AND record_id = $3
		AND deleted_at IS NULL AND content_type IN ('image/jpeg', 'image/png'))`, ws, object, record).Scan(&ok)
	return ok
}

// waQueue keeps a photo or PDF to send when the customer replies (D-202).
func (h *Handler) waQueue(ctx context.Context, ws uuid.UUID, peer, kind string, ref uuid.UUID, lang string, links map[string]string, by uuid.UUID) {
	nz := func(s string) any {
		if s == "" {
			return nil
		}
		return s
	}
	if _, err := h.store.Pool.Exec(ctx, `INSERT INTO crm.whatsapp_pending (workspace_id, peer, kind, ref_id, lang, lead_id, contact_id, account_id, sent_by)
		VALUES ($1, $2, $3, $4, $5, $6::uuid, $7::uuid, $8::uuid, $9)`, ws, peer, kind, ref, lang, nz(links["lead"]), nz(links["contact"]), nz(links["account"]), by); err != nil {
		slog.Warn("whatsapp: couldn't keep a share for the reply", "err", err)
	}
}

// waDeliverPending sends what waited for this customer's reply: the chat is open now. Each
// share is claimed before it is sent, so a repeated webhook never sends it twice.
func (h *Handler) waDeliverPending(a *waAccount, peer string) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	rows, err := h.store.Pool.Query(ctx, `UPDATE crm.whatsapp_pending SET sent_at = now()
		WHERE id IN (SELECT id FROM crm.whatsapp_pending WHERE workspace_id = $1 AND peer = $2 AND sent_at IS NULL AND created_at > now() - interval '7 days'
			ORDER BY created_at FOR UPDATE SKIP LOCKED)
		RETURNING kind, ref_id, lang, COALESCE(lead_id::text, ''), COALESCE(contact_id::text, ''), COALESCE(account_id::text, ''), sent_by, created_at`, a.WS, peer)
	if err != nil {
		return
	}
	type item struct {
		kind, lang, lead, contact, account string
		ref                                uuid.UUID
		by                                 *uuid.UUID
		at                                 time.Time
	}
	items := []item{}
	for rows.Next() {
		var it item
		if rows.Scan(&it.kind, &it.ref, &it.lang, &it.lead, &it.contact, &it.account, &it.by, &it.at) == nil {
			items = append(items, it)
		}
	}
	rows.Close()
	// In the order they were shared.
	for i := 1; i < len(items); i++ {
		for j := i; j > 0 && items[j].at.Before(items[j-1].at); j-- {
			items[j], items[j-1] = items[j-1], items[j]
		}
	}
	for _, it := range items {
		links := map[string]string{"lead": it.lead, "contact": it.contact, "account": it.account}
		by := uuid.Nil
		if it.by != nil {
			by = *it.by
		}
		object := "catalog_items"
		if it.kind == "quote" {
			object = "quotes"
		}
		row, _, err := h.getRow(ctx, h.store.Pool, a.WS, specFor(object), it.ref, nil)
		if err != nil {
			continue
		}
		if it.kind == "quote" {
			_, err = h.waShareQuote(ctx, a, by, peer, links, row, it.lang)
		} else {
			_, err = h.waShareProduct(ctx, a, by, peer, links, row, it.lang)
		}
		if err != nil {
			slog.Warn("whatsapp: couldn't send a waiting share", "kind", it.kind, "err", err)
		}
	}
	if len(items) > 0 {
		h.bus.Kick()
	}
}
