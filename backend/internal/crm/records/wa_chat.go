package records

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"cardflow-backend/internal/crm/shared"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// WhatsApp chat (D-186). Every business connects its own WhatsApp Business number through
// Meta's Cloud API. Messages to and from a number show on the lead, contact, account or deal
// with that number. Replies arrive at one webhook for all businesses; the receiving number's
// id says which business they belong to. Access tokens are stored encrypted and never sent
// to a browser.

// ---- configuration (names only; values live in the server's environment) ----

func waGraphBase() string {
	b := strings.TrimRight(strings.TrimSpace(os.Getenv("WHATSAPP_GRAPH_URL")), "/")
	if b == "" {
		b = "https://graph.facebook.com"
	}
	v := strings.TrimSpace(os.Getenv("WHATSAPP_GRAPH_VERSION"))
	if v == "" {
		v = "v23.0"
	}
	return b + "/" + v
}

func waAppSecret() string   { return strings.TrimSpace(os.Getenv("META_APP_SECRET")) }
func waAppID() string       { return strings.TrimSpace(os.Getenv("META_APP_ID")) }
func waConfigID() string    { return strings.TrimSpace(os.Getenv("META_ES_CONFIG_ID")) }
func waVerifyToken() string { return strings.TrimSpace(os.Getenv("WHATSAPP_VERIFY_TOKEN")) }

// ---- phone numbers ----

var nonDigit = regexp.MustCompile(`\D`)

// waDigits turns a typed number into WhatsApp's form: country code and number, digits only.
// A 10-digit number is taken as Indian.
func waDigits(raw string) string {
	d := nonDigit.ReplaceAllString(raw, "")
	switch {
	case len(d) == 10:
		return "91" + d
	case len(d) == 11 && d[0] == '0':
		return "91" + d[1:]
	case len(d) == 12 && strings.HasPrefix(d, "00"):
		return d[2:]
	}
	if len(d) < 8 || len(d) > 15 {
		return ""
	}
	return d
}

// ---- the Meta Graph API ----

type waError struct {
	Code    int
	Message string
}

func (e *waError) Error() string {
	if e.Code != 0 {
		return fmt.Sprintf("WhatsApp error %d: %s", e.Code, e.Message)
	}
	return "WhatsApp: " + e.Message
}

var waHTTP = &http.Client{Timeout: 20 * time.Second}

func waCall(ctx context.Context, method, path, token string, body any) (map[string]any, error) {
	var rd io.Reader
	ctype := ""
	switch b := body.(type) {
	case nil:
	case *multipartBody:
		rd, ctype = b.buf, b.ctype
	default:
		raw, _ := json.Marshal(b)
		rd, ctype = bytes.NewReader(raw), "application/json"
	}
	u := path
	if !strings.HasPrefix(path, "http") {
		u = waGraphBase() + "/" + strings.TrimLeft(path, "/")
	}
	req, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return nil, err
	}
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := waHTTP.Do(req)
	if err != nil {
		return nil, &waError{Message: "Couldn't reach WhatsApp. Check the internet connection and try again."}
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 2<<20))
	out := map[string]any{}
	_ = json.Unmarshal(raw, &out)
	if e, ok := out["error"].(map[string]any); ok {
		code, _ := e["code"].(float64)
		msg, _ := e["message"].(string)
		if d, ok := e["error_data"].(map[string]any); ok {
			if det, _ := d["details"].(string); det != "" {
				msg += " — " + det
			}
		}
		return nil, &waError{Code: int(code), Message: msg}
	}
	if res.StatusCode >= 300 {
		return nil, &waError{Message: fmt.Sprintf("unexpected reply (HTTP %d)", res.StatusCode)}
	}
	return out, nil
}

type multipartBody struct {
	buf   *bytes.Buffer
	ctype string
}

func waUploadMedia(ctx context.Context, phoneID, token, name, ctype string, data []byte) (string, error) {
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	_ = w.WriteField("messaging_product", "whatsapp")
	_ = w.WriteField("type", ctype)
	h := make(map[string][]string)
	h["Content-Disposition"] = []string{fmt.Sprintf(`form-data; name="file"; filename="%s"`, strings.ReplaceAll(name, `"`, ""))}
	h["Content-Type"] = []string{ctype}
	part, err := w.CreatePart(h)
	if err != nil {
		return "", err
	}
	_, _ = part.Write(data)
	_ = w.Close()
	out, err := waCall(ctx, http.MethodPost, phoneID+"/media", token, &multipartBody{buf: &buf, ctype: w.FormDataContentType()})
	if err != nil {
		return "", err
	}
	id, _ := out["id"].(string)
	if id == "" {
		return "", &waError{Message: "the file wasn't accepted"}
	}
	return id, nil
}

func waDownloadMedia(ctx context.Context, mediaID, token string) ([]byte, string, error) {
	meta, err := waCall(ctx, http.MethodGet, mediaID, token, nil)
	if err != nil {
		return nil, "", err
	}
	link, _ := meta["url"].(string)
	mime, _ := meta["mime_type"].(string)
	if link == "" {
		return nil, "", &waError{Message: "no download link"}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := waHTTP.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	return data, mime, err
}

// ---- the business's connected number ----

type waAccount struct {
	ID, WS                                        uuid.UUID
	PhoneID, WabaID, Display, Name, Status, Error string
	Via                                           string
	Subscribed                                    bool
	Templates                                     []waTemplate
	token                                         string
	ConnectedBy                                   *uuid.UUID
}

type waTemplate struct {
	Name     string `json:"name"`
	Language string `json:"language"`
	Category string `json:"category"`
	Status   string `json:"status"`
	Params   int    `json:"params"`
}

const waAccountCols = `id, workspace_id, phone_number_id, waba_id, display_phone, business_name, status, last_error, connected_via, webhook_subscribed, templates, token_enc, connected_by`

func (h *Handler) scanWaAccount(row pgx.Row) (*waAccount, error) {
	var a waAccount
	var tpl []byte
	var enc []byte
	if err := row.Scan(&a.ID, &a.WS, &a.PhoneID, &a.WabaID, &a.Display, &a.Name, &a.Status, &a.Error, &a.Via, &a.Subscribed, &tpl, &enc, &a.ConnectedBy); err != nil {
		return nil, err
	}
	_ = json.Unmarshal(tpl, &a.Templates)
	if raw, err := shared.Decrypt(h.cfg.EncryptionKey, enc); err == nil {
		a.token = string(raw)
	}
	return &a, nil
}

func (h *Handler) waAccountFor(ctx context.Context, q querier, ws uuid.UUID) (*waAccount, error) {
	return h.scanWaAccount(q.QueryRow(ctx, `SELECT `+waAccountCols+` FROM crm.whatsapp_accounts WHERE workspace_id = $1`, ws))
}

// waSync reads the number's name and the approved templates.
func (h *Handler) waSync(ctx context.Context, a *waAccount) {
	info, err := waCall(ctx, http.MethodGet, a.PhoneID+"?fields=display_phone_number,verified_name", a.token, nil)
	status, lastErr := "connected", ""
	if err != nil {
		status, lastErr = "needs_attention", err.Error()
	} else {
		if v, _ := info["display_phone_number"].(string); v != "" {
			a.Display = v
		}
		if v, _ := info["verified_name"].(string); v != "" {
			a.Name = v
		}
	}
	tpls := []waTemplate{}
	if a.WabaID != "" && err == nil {
		if out, terr := waCall(ctx, http.MethodGet, a.WabaID+"/message_templates?fields=name,language,category,status,components&limit=200", a.token, nil); terr == nil {
			list, _ := out["data"].([]any)
			for _, it := range list {
				m, _ := it.(map[string]any)
				t := waTemplate{}
				t.Name, _ = m["name"].(string)
				t.Language, _ = m["language"].(string)
				t.Category, _ = m["category"].(string)
				t.Status, _ = m["status"].(string)
				comps, _ := m["components"].([]any)
				for _, c := range comps {
					cm, _ := c.(map[string]any)
					if s, _ := cm["type"].(string); strings.EqualFold(s, "BODY") {
						text, _ := cm["text"].(string)
						t.Params = strings.Count(text, "{{")
					}
				}
				if t.Name != "" {
					tpls = append(tpls, t)
				}
			}
		}
	}
	raw, _ := json.Marshal(tpls)
	a.Templates, a.Status, a.Error = tpls, status, lastErr
	_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.whatsapp_accounts SET display_phone = $2, business_name = $3, status = $4, last_error = $5, templates = $6, last_checked_at = now(), updated_at = now() WHERE id = $1`,
		a.ID, a.Display, a.Name, status, lastErr, raw)
}

// waSave connects (or reconnects) a business's number after checking the token works.
func (h *Handler) waSave(ctx context.Context, sc *Scope, me uuid.UUID, via, phoneID, wabaID, token, pin string) (*waAccount, error) {
	phoneID, wabaID, token = strings.TrimSpace(phoneID), strings.TrimSpace(wabaID), strings.TrimSpace(token)
	fe := map[string]string{}
	if !regexp.MustCompile(`^\d{5,30}$`).MatchString(phoneID) {
		fe["phoneNumberId"] = "Enter the phone number ID (digits) from Meta's API Setup page."
	}
	if wabaID != "" && !regexp.MustCompile(`^\d{5,30}$`).MatchString(wabaID) {
		fe["wabaId"] = "The WhatsApp Business Account ID is digits only."
	}
	if len(token) < 20 {
		fe["token"] = "Paste the access token from Meta."
	}
	if len(fe) > 0 {
		return nil, shared.Validation(fe)
	}
	if _, err := waCall(ctx, http.MethodGet, phoneID+"?fields=display_phone_number", token, nil); err != nil {
		return nil, shared.Validation(map[string]string{"token": "Meta didn't accept these details: " + err.Error()})
	}
	var other uuid.UUID
	if err := h.store.Pool.QueryRow(ctx, `SELECT workspace_id FROM crm.whatsapp_accounts WHERE phone_number_id = $1 AND workspace_id <> $2`, phoneID, sc.WS).Scan(&other); err == nil {
		return nil, shared.Validation(map[string]string{"phoneNumberId": "This WhatsApp number is already connected to another business."})
	}
	enc, err := shared.Encrypt(h.cfg.EncryptionKey, []byte(token))
	if err != nil {
		return nil, err
	}
	var pinEnc []byte
	if pin != "" {
		pinEnc, _ = shared.Encrypt(h.cfg.EncryptionKey, []byte(pin))
	}
	if _, err := h.store.Pool.Exec(ctx, `INSERT INTO crm.whatsapp_accounts (workspace_id, phone_number_id, waba_id, token_enc, pin_enc, connected_via, connected_by, status)
		VALUES ($1, $2, $3, $4, $5, $6, $7, 'connected')
		ON CONFLICT (workspace_id) DO UPDATE SET phone_number_id = EXCLUDED.phone_number_id, waba_id = EXCLUDED.waba_id, token_enc = EXCLUDED.token_enc,
		  pin_enc = COALESCE(EXCLUDED.pin_enc, crm.whatsapp_accounts.pin_enc), connected_via = EXCLUDED.connected_via, connected_by = EXCLUDED.connected_by,
		  status = 'connected', last_error = '', updated_at = now()`, sc.WS, phoneID, wabaID, enc, pinEnc, via, me); err != nil {
		return nil, err
	}
	a, err := h.waAccountFor(ctx, h.store.Pool, sc.WS)
	if err != nil {
		return nil, err
	}
	// Replies for this number come to our webhook.
	if wabaID != "" {
		if _, err := waCall(ctx, http.MethodPost, wabaID+"/subscribed_apps", token, map[string]any{}); err == nil {
			a.Subscribed = true
			_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.whatsapp_accounts SET webhook_subscribed = true WHERE id = $1`, a.ID)
		}
	}
	h.waSync(ctx, a)
	waEnsureTemplates(ctx, a)
	h.waSync(ctx, a)
	_ = shared.WriteAudit(ctx, h.store.Pool, shared.AuditEvent{WorkspaceID: &sc.WS, ActorID: &me, Action: "whatsapp.connected", EntityType: "whatsapp", After: map[string]any{"via": via, "phone": a.Display}})
	return a, nil
}

// ---- settings: status, connect, disconnect ----

func waView(a *waAccount) map[string]any {
	if a == nil {
		return map[string]any{"connected": false}
	}
	approved := []waTemplate{}
	for _, t := range a.Templates {
		if strings.EqualFold(t.Status, "APPROVED") {
			approved = append(approved, t)
		}
	}
	return map[string]any{"connected": true, "status": a.Status, "displayPhone": a.Display, "businessName": a.Name, "connectedVia": a.Via,
		"webhookSubscribed": a.Subscribed, "lastError": a.Error, "templates": approved, "messageTemplate": waMsgTplStatus(a)}
}

func (h *Handler) handleWaStatus(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	a, err := h.waAccountFor(r.Context(), h.store.Pool, sc.WS)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		shared.WriteError(w, r, err)
		return
	}
	out := waView(a)
	out["canManage"] = canEditBusiness(sc)
	out["webhookReady"] = waAppSecret() != "" && waVerifyToken() != ""
	if waAppID() != "" && waConfigID() != "" {
		base := waGraphBase()
		out["embeddedSignup"] = map[string]string{"appId": waAppID(), "configId": waConfigID(), "version": base[strings.LastIndex(base, "/")+1:]}
	}
	shared.WriteJSON(w, http.StatusOK, out)
}

func (h *Handler) handleWaConnect(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	if !canEditBusiness(sc) {
		shared.WriteError(w, r, errForbidden)
		return
	}
	var in struct {
		PhoneNumberID string `json:"phoneNumberId"`
		WabaID        string `json:"wabaId"`
		Token         string `json:"token"`
		Code          string `json:"code"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&in); err != nil {
		shared.WriteError(w, r, shared.Validation(map[string]string{"token": "Send the connection details."}))
		return
	}
	ctx := r.Context()
	via, pin := "manual", ""
	if in.Code != "" {
		// Embedded Signup: the code from Meta's pop-up becomes the business's own token.
		if waAppID() == "" || waAppSecret() == "" {
			shared.WriteError(w, r, shared.Validation(map[string]string{"code": "The platform's Meta app isn't set up on this server yet."}))
			return
		}
		q := url.Values{"client_id": {waAppID()}, "client_secret": {waAppSecret()}, "code": {in.Code}}
		out, err := waCall(ctx, http.MethodGet, waGraphBase()+"/oauth/access_token?"+q.Encode(), "", nil)
		if err != nil {
			shared.WriteError(w, r, shared.Validation(map[string]string{"code": "Meta didn't complete the sign-in: " + err.Error()}))
			return
		}
		in.Token, _ = out["access_token"].(string)
		via = "embedded_signup"
		n, _ := rand.Int(rand.Reader, big.NewInt(900000))
		pin = fmt.Sprintf("%06d", n.Int64()+100000)
		if _, err := waCall(ctx, http.MethodPost, strings.TrimSpace(in.PhoneNumberID)+"/register", in.Token, map[string]any{"messaging_product": "whatsapp", "pin": pin}); err != nil {
			var we *waError
			// Already registered numbers say so; anything else stops here.
			if !errors.As(err, &we) || !strings.Contains(strings.ToLower(we.Message), "already") {
				shared.WriteError(w, r, shared.Validation(map[string]string{"code": "Meta couldn't register the number: " + err.Error()}))
				return
			}
		}
	}
	a, err := h.waSave(ctx, sc, actor(r), via, in.PhoneNumberID, in.WabaID, in.Token, pin)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusOK, waView(a))
}

func (h *Handler) handleWaCheck(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	a, err := h.waAccountFor(r.Context(), h.store.Pool, sc.WS)
	if err != nil {
		shared.WriteError(w, r, shared.NotFound("whatsapp_not_connected"))
		return
	}
	h.waSync(r.Context(), a)
	waEnsureTemplates(r.Context(), a)
	h.waSync(r.Context(), a)
	shared.WriteJSON(w, http.StatusOK, waView(a))
}

func (h *Handler) handleWaDisconnect(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	if !canEditBusiness(sc) {
		shared.WriteError(w, r, errForbidden)
		return
	}
	if _, err := h.store.Pool.Exec(r.Context(), `DELETE FROM crm.whatsapp_accounts WHERE workspace_id = $1`, sc.WS); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	me := actor(r)
	_ = shared.WriteAudit(r.Context(), h.store.Pool, shared.AuditEvent{WorkspaceID: &sc.WS, ActorID: &me, Action: "whatsapp.disconnected", EntityType: "whatsapp"})
	shared.WriteJSON(w, http.StatusOK, map[string]any{"connected": false})
}

// ---- a record's chat ----

// waRecordPhone: the number a record is reached on, and the people it links a message to.
func (h *Handler) waRecordPhone(ctx context.Context, ws uuid.UUID, object string, row *Row) (phone string, links map[string]string) {
	links = map[string]string{}
	pick := func(r *Row) string { return firstNonEmpty(waDigits(r.text("mobile")), waDigits(r.text("phone"))) }
	switch object {
	case "leads":
		links["lead"] = row.ID
		return pick(row), links
	case "contacts":
		links["contact"] = row.ID
		if row.has("accountId") {
			links["account"] = row.text("accountId")
		}
		return pick(row), links
	case "accounts":
		links["account"] = row.ID
		if p := pick(row); p != "" {
			return p, links
		}
		var m, p, cid string
		_ = h.store.Pool.QueryRow(ctx, `SELECT COALESCE(mobile, ''), COALESCE(phone, ''), id::text FROM crm.contacts WHERE workspace_id = $1 AND account_id::text = $2 AND deleted_at IS NULL
			ORDER BY (COALESCE(mobile, phone, '') = '') , created_at LIMIT 1`, ws, row.ID).Scan(&m, &p, &cid)
		if cid != "" {
			links["contact"] = cid
		}
		return firstNonEmpty(waDigits(m), waDigits(p)), links
	default: // a deal, quote or anything that names a contact or an account
		if id := row.id("contactId"); id != uuid.Nil {
			if c, _, err := h.getRow(ctx, h.store.Pool, ws, specFor("contacts"), id, nil); err == nil {
				p, l := h.waRecordPhone(ctx, ws, "contacts", c)
				return p, l
			}
		}
		if id := row.id("accountId"); id != uuid.Nil {
			if a, _, err := h.getRow(ctx, h.store.Pool, ws, specFor("accounts"), id, nil); err == nil {
				return h.waRecordPhone(ctx, ws, "accounts", a)
			}
		}
	}
	return "", links
}

type waMessageOut struct {
	ID        string `json:"id"`
	Direction string `json:"direction"`
	Kind      string `json:"kind"`
	Body      string `json:"body"`
	Template  string `json:"template,omitempty"`
	MediaName string `json:"mediaName,omitempty"`
	HasMedia  bool   `json:"hasMedia"`
	Status    string `json:"status"`
	ErrorCode int    `json:"errorCode,omitempty"`
	ErrorText string `json:"errorText,omitempty"`
	At        string `json:"at"`
	By        string `json:"by,omitempty"`
}

func (h *Handler) waChatScope(w http.ResponseWriter, r *http.Request) (*Scope, string, *Row, bool) {
	sc := scopeFrom(r.Context())
	object := chi.URLParam(r, "object")
	spec := specFor(object)
	if spec == nil || !sc.Can(object, "read") {
		shared.WriteError(w, r, errForbidden)
		return nil, "", nil, false
	}
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		shared.WriteError(w, r, shared.NotFound("record_not_found"))
		return nil, "", nil, false
	}
	row, _, err := h.getRow(r.Context(), h.store.Pool, sc.WS, spec, id, ownerFilter(r, spec))
	if err != nil {
		shared.WriteError(w, r, err)
		return nil, "", nil, false
	}
	return sc, object, row, true
}

func (h *Handler) waWindow(ctx context.Context, ws uuid.UUID, peer string) (open bool, ends time.Time) {
	var last *time.Time
	_ = h.store.Pool.QueryRow(ctx, `SELECT max(created_at) FROM crm.whatsapp_messages WHERE workspace_id = $1 AND peer = $2 AND direction = 'in'`, ws, peer).Scan(&last)
	if last == nil {
		return false, time.Time{}
	}
	ends = last.Add(24 * time.Hour)
	return time.Now().Before(ends), ends
}

func (h *Handler) handleWaChat(w http.ResponseWriter, r *http.Request) {
	sc, object, row, ok := h.waChatScope(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	a, aerr := h.waAccountFor(ctx, h.store.Pool, sc.WS)
	phone, _ := h.waRecordPhone(ctx, sc.WS, object, row)
	out := map[string]any{"connected": aerr == nil, "phone": "", "messages": []waMessageOut{}}
	if aerr == nil && waMsgTplStatus(a) != "APPROVED" {
		// While Meta reviews the message template, look again every two minutes.
		var due bool
		_ = h.store.Pool.QueryRow(ctx, `UPDATE crm.whatsapp_accounts SET last_checked_at = now() WHERE id = $1 AND COALESCE(last_checked_at, 'epoch') < now() - interval '2 minutes' RETURNING true`, a.ID).Scan(&due)
		if due {
			go func(a *waAccount) {
				c, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				defer cancel()
				h.waSync(c, a)
			}(a)
		}
	}
	if aerr == nil {
		out["account"] = map[string]any{"displayPhone": a.Display, "status": a.Status, "templates": waView(a)["templates"], "messageTemplate": waMsgTplStatus(a)}
	}
	if phone == "" {
		shared.WriteJSON(w, http.StatusOK, out)
		return
	}
	out["phone"] = "+" + phone
	rows, err := h.store.Pool.Query(ctx, `SELECT m.id::text, m.direction, m.kind, m.body, m.template_name, m.media_name, m.media IS NOT NULL, m.status, COALESCE(m.error_code, 0), m.error_text,
		m.created_at, COALESCE(i.display_name, '') FROM crm.whatsapp_messages m LEFT JOIN crm.identities i ON i.id = m.sent_by
		WHERE m.workspace_id = $1 AND m.peer = $2 ORDER BY m.created_at DESC LIMIT 200`, sc.WS, phone)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	defer rows.Close()
	msgs := []waMessageOut{}
	notOn := false
	for rows.Next() {
		var m waMessageOut
		var at time.Time
		if err := rows.Scan(&m.ID, &m.Direction, &m.Kind, &m.Body, &m.Template, &m.MediaName, &m.HasMedia, &m.Status, &m.ErrorCode, &m.ErrorText, &at, &m.By); err != nil {
			shared.WriteError(w, r, err)
			return
		}
		m.At = at.Format(time.RFC3339)
		msgs = append(msgs, m)
	}
	// Newest first from the query; the chat reads oldest first.
	for i, j := 0, len(msgs)-1; i < j; i, j = i+1, j-1 {
		msgs[i], msgs[j] = msgs[j], msgs[i]
	}
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].Direction == "in" || (msgs[i].Direction == "out" && msgs[i].Status != "failed") {
			break
		}
		if msgs[i].ErrorCode == 131026 {
			notOn = true
			break
		}
	}
	open, ends := h.waWindow(ctx, sc.WS, phone)
	out["messages"] = msgs
	out["windowOpen"] = open
	if open {
		out["windowEndsAt"] = ends.Format(time.RFC3339)
	}
	out["notOnWhatsApp"] = notOn
	shared.WriteJSON(w, http.StatusOK, out)
}

// waSend sends one message and keeps it; the returned row shows its status.
func (h *Handler) waSend(ctx context.Context, a *waAccount, by uuid.UUID, peer string, links map[string]string, kind, body, template string, payload map[string]any, media []byte, mediaType, mediaName, quoteID string) (string, error) {
	payload["messaging_product"] = "whatsapp"
	payload["recipient_type"] = "individual"
	payload["to"] = peer
	out, err := waCall(ctx, http.MethodPost, a.PhoneID+"/messages", a.token, payload)
	wamid, status, code, errText := "", "sent", 0, ""
	if err != nil {
		status, errText = "failed", err.Error()
		var we *waError
		if errors.As(err, &we) {
			code = we.Code
			errText = waFriendly(we.Code, we.Message)
		}
	} else if list, _ := out["messages"].([]any); len(list) > 0 {
		m, _ := list[0].(map[string]any)
		wamid, _ = m["id"].(string)
	}
	nz := func(s string) any {
		if s == "" {
			return nil
		}
		return s
	}
	var mediaArg any
	if len(media) > 0 {
		mediaArg = media
	}
	var id string
	if qerr := h.store.Pool.QueryRow(ctx, `INSERT INTO crm.whatsapp_messages (workspace_id, wa_message_id, direction, peer, kind, body, template_name, media, media_type, media_name, status, error_code, error_text,
		lead_id, contact_id, account_id, quote_id, sent_by, status_at)
		VALUES ($1, $2, 'out', $3, $4, $5, $6, $7, $8, $9, $10, NULLIF($11, 0), $12, $13::uuid, $14::uuid, $15::uuid, $16::uuid, $17, now()) RETURNING id::text`,
		a.WS, nz(wamid), peer, kind, body, template, mediaArg, mediaType, mediaName, status, code, errText, nz(links["lead"]), nz(links["contact"]), nz(links["account"]), nz(quoteID), by).Scan(&id); qerr != nil {
		return "", qerr
	}
	h.bus.Kick()
	if err != nil {
		return id, shared.Validation(map[string]string{"message": "WhatsApp didn't send it: " + errText})
	}
	return id, nil
}

// The CRM's own message template (D-186): lets a business write first, or after 24 hours,
// with ordinary text. Meta must approve it once per WhatsApp account.
const waMessageTemplate = "cogniz_message"

// waMessageTemplateTa: the same template in Tamil (D-188).
const waMessageTemplateTa = "cogniz_message_ta"

func waEnsureTemplates(ctx context.Context, a *waAccount) {
	if a.WabaID == "" {
		return
	}
	have := map[string]bool{}
	for _, t := range a.Templates {
		have[t.Name] = true
	}
	if !have[waMessageTemplateTa] {
		_, _ = waCall(ctx, http.MethodPost, a.WabaID+"/message_templates", a.token, map[string]any{
			"name": waMessageTemplateTa, "language": "ta", "category": "UTILITY",
			"components": []any{map[string]any{"type": "BODY",
				"text":    "வணக்கம் {{1}}, {{2}} இடமிருந்து உங்களுக்கு ஒரு புதிய செய்தி:\n\n{{3}}\n\nஉரையாடலைத் தொடர இந்தச் செய்திக்குப் பதிலளிக்கவும்.",
				"example": map[string]any{"body_text": []any{[]string{"ராஜலட்சுமி", "சக்தி ஹீரோ மோட்டார்ஸ்", "உங்கள் மதிப்பீடு தயாராக உள்ளது."}}}}},
		})
	}
	if have[waMessageTemplate] {
		return
	}
	_, _ = waCall(ctx, http.MethodPost, a.WabaID+"/message_templates", a.token, map[string]any{
		"name": waMessageTemplate, "language": "en", "category": "UTILITY",
		"components": []any{map[string]any{"type": "BODY",
			"text":    "Hello {{1}}, you have a new message from {{2}}:\n\n{{3}}\n\nReply to this message to continue the conversation.",
			"example": map[string]any{"body_text": []any{[]string{"Rajalakshmi", "Sakthi Hero Motors", "Your quotation for the Splendor Plus is ready."}}}}},
	})
}

func (h *Handler) handleWaSend(w http.ResponseWriter, r *http.Request) {
	sc, object, row, ok := h.waChatScope(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	a, err := h.waAccountFor(ctx, h.store.Pool, sc.WS)
	if err != nil {
		shared.WriteError(w, r, shared.Validation(map[string]string{"message": "Unlock WhatsApp first: Settings › WhatsApp."}))
		return
	}
	var in struct {
		Text       string   `json:"text"`
		Template   string   `json:"template"`
		Language   string   `json:"language"`
		Params     []string `json:"params"`
		QuoteID    string   `json:"quoteId"`
		ProductID  string   `json:"productId"`
		ProductIDs []string `json:"productIds"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&in); err != nil {
		shared.WriteError(w, r, shared.Validation(map[string]string{"message": "Type a message."}))
		return
	}
	phone, links := h.waRecordPhone(ctx, sc.WS, object, row)
	if phone == "" {
		shared.WriteError(w, r, shared.Validation(map[string]string{"message": "Add a mobile number to this record first."}))
		return
	}
	open, _ := h.waWindow(ctx, sc.WS, phone)
	me := actor(r)
	b, _ := businessOf(ctx, h.store.Pool, sc.WS)
	who := strings.TrimSpace(firstNonEmpty(row.text("firstName"), row.Title, "there"))
	lang := h.clientLang(ctx, sc.WS, row)
	// sendText: free text inside the 24 hours; outside them, through the CRM's approved template.
	sendText := func(kind, text, quoteID string) (string, error) {
		if open {
			return h.waSend(ctx, a, me, phone, links, kind, text, "", map[string]any{"type": "text", "text": map[string]any{"body": text, "preview_url": true}}, nil, "", "", quoteID)
		}
		var tpl *waTemplate
		for i, t := range a.Templates {
			if t.Name == waMessageTemplate && tpl == nil {
				tpl = &a.Templates[i]
			}
			// A client who prefers Tamil gets the Tamil template once Meta approves it.
			if lang == "ta" && t.Name == waMessageTemplateTa && strings.EqualFold(t.Status, "APPROVED") {
				tpl = &a.Templates[i]
			}
		}
		if tpl == nil || !strings.EqualFold(tpl.Status, "APPROVED") {
			msg := "The customer hasn't messaged in the last 24 hours, so WhatsApp needs an approved template. Your message template is waiting for Meta's approval; use \"Start chat\" with another template until then."
			if tpl != nil && strings.EqualFold(tpl.Status, "REJECTED") {
				msg = "Meta rejected the message template. Start the chat with another approved template."
			}
			return "", shared.Validation(map[string]string{"message": msg})
		}
		flat := strings.Join(strings.Fields(text), " ")
		if len(flat) > 900 {
			flat = flat[:900] + "…"
		}
		params := []any{map[string]string{"type": "text", "text": who}, map[string]string{"type": "text", "text": firstNonEmpty(b.name, "us")}, map[string]string{"type": "text", "text": flat}}
		return h.waSend(ctx, a, me, phone, links, kind, text, tpl.Name, map[string]any{"type": "template", "template": map[string]any{
			"name": tpl.Name, "language": map[string]string{"code": tpl.Language}, "components": []any{map[string]any{"type": "body", "parameters": params}}}}, nil, "", "", quoteID)
	}
	// Products: one id, or several (up to 10) sent together.
	pids := []uuid.UUID{}
	for _, s := range append([]string{in.ProductID}, in.ProductIDs...) {
		if s == "" {
			continue
		}
		pid, err := uuid.Parse(s)
		if err != nil || !sc.Can("catalog_items", "read") {
			shared.WriteError(w, r, errForbidden)
			return
		}
		dup := false
		for _, x := range pids {
			dup = dup || x == pid
		}
		if !dup {
			pids = append(pids, pid)
		}
	}
	if len(pids) > 10 {
		shared.WriteError(w, r, shared.Validation(map[string]string{"message": "Send up to 10 products at a time."}))
		return
	}
	switch {
	case in.QuoteID != "":
		qid, err := uuid.Parse(in.QuoteID)
		if err != nil || !sc.Can("quotes", "read") {
			shared.WriteError(w, r, errForbidden)
			return
		}
		q, _, err := h.getRow(ctx, h.store.Pool, sc.WS, specFor("quotes"), qid, ownerFilter(r, specFor("quotes")))
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		if !open {
			// A file can't go first: tell them it's ready; the PDF is sent by itself when they reply (D-202).
			_, _, caption, err := h.quotePDF(ctx, sc.WS, q, lang)
			if err != nil {
				shared.WriteError(w, r, err)
				return
			}
			note := caption + ". Reply to this message and we'll send you the PDF."
			if lang == "ta" {
				note = caption + tamil["replyPDF"]
			}
			id, err := sendText("text", note, q.ID)
			if err == nil {
				h.waQueue(ctx, sc.WS, phone, "quote", qid, lang, links, me)
			}
			h.waRespond(w, r, id, err)
			return
		}
		id, err := h.waShareQuote(ctx, a, me, phone, links, q, lang)
		h.waRespond(w, r, id, err)
	case len(pids) > 0:
		prods := []*Row{}
		for _, pid := range pids {
			p, _, err := h.getRow(ctx, h.store.Pool, sc.WS, specFor("catalog_items"), pid, nil)
			if err != nil {
				shared.WriteError(w, r, err)
				return
			}
			prods = append(prods, p)
		}
		if open {
			// Each product as its photo with name and price as the caption: WhatsApp shows them as an album (D-193, D-202).
			lastID := ""
			for _, p := range prods {
				id, err := h.waShareProduct(ctx, a, me, phone, links, p, lang)
				if err != nil {
					h.waRespond(w, r, id, err)
					return
				}
				lastID = id
			}
			h.waRespond(w, r, lastID, nil)
			return
		}
		// Outside the 24 hours only the template can go: the list now, the photos when they reply.
		text := ""
		withPhoto := []uuid.UUID{}
		if len(prods) == 1 {
			text = waProductText(prods[0], lang)
		} else {
			lines := []string{}
			for i, p := range prods {
				l := fmt.Sprintf("%d. %s", i+1, p.Title)
				if p.num("unitPrice") > 0 {
					l += " - Rs. " + inrGroup(Cents(int64(p.num("unitPrice")*100+0.5)))
				}
				lines = append(lines, l)
			}
			text = strings.Join(lines, "\n")
		}
		for _, p := range prods {
			if pid, err := uuid.Parse(p.ID); err == nil && h.hasCoverImage(ctx, sc.WS, "catalog_items", pid) {
				withPhoto = append(withPhoto, pid)
			}
		}
		if len(withPhoto) > 0 {
			if lang == "ta" {
				text += "\n\n" + tamil["replyPhotos"]
			} else {
				text += "\n\nReply to this message and we'll send you the photos."
			}
		}
		id, err := sendText("product", text, "")
		if err == nil {
			for _, pid := range withPhoto {
				h.waQueue(ctx, sc.WS, phone, "product", pid, lang, links, me)
			}
		}
		h.waRespond(w, r, id, err)
	case in.Template != "":
		var tpl *waTemplate
		for i, t := range a.Templates {
			if t.Name == in.Template && (in.Language == "" || t.Language == in.Language) && strings.EqualFold(t.Status, "APPROVED") {
				tpl = &a.Templates[i]
				break
			}
		}
		if tpl == nil {
			shared.WriteError(w, r, shared.Validation(map[string]string{"template": "Pick an approved template."}))
			return
		}
		comp := []any{}
		if tpl.Params > 0 {
			params := []any{}
			for i := 0; i < tpl.Params; i++ {
				v := ""
				if i < len(in.Params) {
					v = strings.Join(strings.Fields(in.Params[i]), " ")
				}
				if v == "" {
					shared.WriteError(w, r, shared.Validation(map[string]string{"params": fmt.Sprintf("This template needs %d value(s).", tpl.Params)}))
					return
				}
				params = append(params, map[string]string{"type": "text", "text": v})
			}
			comp = append(comp, map[string]any{"type": "body", "parameters": params})
		}
		t := map[string]any{"name": tpl.Name, "language": map[string]string{"code": tpl.Language}}
		if len(comp) > 0 {
			t["components"] = comp
		}
		id, err := h.waSend(ctx, a, me, phone, links, "template", "Template: "+strings.ReplaceAll(tpl.Name, "_", " ")+waParamText(in.Params), tpl.Name, map[string]any{"type": "template", "template": t}, nil, "", "", "")
		h.waRespond(w, r, id, err)
	default:
		text := strings.TrimSpace(in.Text)
		if text == "" || len(text) > 4096 {
			shared.WriteError(w, r, shared.Validation(map[string]string{"message": "Type a message (up to 4096 characters)."}))
			return
		}
		id, err := sendText("text", text, "")
		h.waRespond(w, r, id, err)
	}
}

// waProductText: a product's name, price and description as a WhatsApp message.
func waProductText(p *Row, lang string) string {
	price, code := "Price", "Code"
	if lang == "ta" {
		price, code = tamil["price"], tamil["code"]
	}
	lines := []string{"*" + p.Title + "*"}
	if p.num("unitPrice") > 0 {
		lines = append(lines, price+": Rs. "+inrGroup(Cents(int64(p.num("unitPrice")*100+0.5))))
	}
	if v := p.text("sku"); v != "" {
		lines = append(lines, code+": "+v)
	}
	if v := strings.TrimSpace(p.text("description")); v != "" {
		lines = append(lines, "", v)
	}
	return strings.Join(lines, "\n")
}

func waParamText(p []string) string {
	if len(p) == 0 {
		return ""
	}
	return " (" + strings.Join(p, ", ") + ")"
}

func (h *Handler) waRespond(w http.ResponseWriter, r *http.Request, id string, err error) {
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusCreated, map[string]any{"id": id})
}

// GET /whatsapp/media/{id} — a file sent or received in a chat of this business.
func (h *Handler) handleWaMedia(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "mid"))
	if err != nil {
		shared.WriteError(w, r, shared.NotFound("file_not_found"))
		return
	}
	var data []byte
	var ctype, name string
	var lead, contact, account *uuid.UUID
	if err := h.store.Pool.QueryRow(r.Context(), `SELECT media, media_type, media_name, lead_id, contact_id, account_id FROM crm.whatsapp_messages WHERE id = $1 AND workspace_id = $2 AND media IS NOT NULL`,
		id, sc.WS).Scan(&data, &ctype, &name, &lead, &contact, &account); err != nil {
		shared.WriteError(w, r, shared.NotFound("file_not_found"))
		return
	}
	// Only someone who can see the record the message belongs to.
	seen := false
	for _, l := range []struct {
		object string
		id     *uuid.UUID
	}{{"leads", lead}, {"contacts", contact}, {"accounts", account}} {
		if l.id != nil && sc.Can(l.object, "read") {
			if _, _, err := h.getRow(r.Context(), h.store.Pool, sc.WS, specFor(l.object), *l.id, ownerFilter(r, specFor(l.object))); err == nil {
				seen = true
				break
			}
		}
	}
	if !seen {
		shared.WriteError(w, r, shared.NotFound("file_not_found"))
		return
	}
	if ctype == "" {
		ctype = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`inline; filename="%s"`, strings.ReplaceAll(firstNonEmpty(name, "file"), `"`, "")))
	w.Header().Set("Content-Security-Policy", "sandbox")
	w.Header().Set("Cache-Control", "private, max-age=300")
	_, _ = w.Write(data)
}

// ---- the webhook: replies and delivery ticks from Meta ----

// GET /public/whatsapp/webhook — Meta checks the URL with the verify token.
func (h *Handler) HandleWaWebhookVerify(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	want := waVerifyToken()
	if want == "" || q.Get("hub.mode") != "subscribe" || !hmac.Equal([]byte(q.Get("hub.verify_token")), []byte(want)) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	w.Header().Set("Content-Type", "text/plain")
	_, _ = w.Write([]byte(q.Get("hub.challenge")))
}

// POST /public/whatsapp/webhook — signed by Meta with the app secret.
func (h *Handler) HandleWaWebhook(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	secret := waAppSecret()
	if err != nil || secret == "" {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(raw)
	want := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	if !hmac.Equal([]byte(r.Header.Get("X-Hub-Signature-256")), []byte(want)) {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	var ev struct {
		Entry []struct {
			Changes []struct {
				Field string          `json:"field"`
				Value json.RawMessage `json:"value"`
			} `json:"changes"`
		} `json:"entry"`
	}
	if json.Unmarshal(raw, &ev) != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 25*time.Second)
	defer cancel()
	for _, e := range ev.Entry {
		for _, c := range e.Changes {
			if c.Field == "messages" {
				h.waProcess(ctx, c.Value)
			}
		}
	}
	h.bus.Kick()
	w.WriteHeader(http.StatusOK)
}

type waIncoming struct {
	Metadata struct {
		PhoneNumberID string `json:"phone_number_id"`
	} `json:"metadata"`
	Contacts []struct {
		WaID    string `json:"wa_id"`
		Profile struct {
			Name string `json:"name"`
		} `json:"profile"`
	} `json:"contacts"`
	Messages []map[string]any `json:"messages"`
	Statuses []struct {
		ID          string `json:"id"`
		Status      string `json:"status"`
		RecipientID string `json:"recipient_id"`
		Errors      []struct {
			Code      int    `json:"code"`
			Title     string `json:"title"`
			Message   string `json:"message"`
			ErrorData struct {
				Details string `json:"details"`
			} `json:"error_data"`
		} `json:"errors"`
	} `json:"statuses"`
}

func (h *Handler) waOnce(ctx context.Context, key string) bool {
	tag, err := h.store.Pool.Exec(ctx, `INSERT INTO crm.whatsapp_events (event_key) VALUES ($1) ON CONFLICT DO NOTHING`, key)
	return err == nil && tag.RowsAffected() == 1
}

func (h *Handler) waProcess(ctx context.Context, raw json.RawMessage) {
	var v waIncoming
	if json.Unmarshal(raw, &v) != nil || v.Metadata.PhoneNumberID == "" {
		return
	}
	// The receiving number decides the business, never anything else in the request.
	a, err := h.scanWaAccount(h.store.Pool.QueryRow(ctx, `SELECT `+waAccountCols+` FROM crm.whatsapp_accounts WHERE phone_number_id = $1`, v.Metadata.PhoneNumberID))
	if err != nil {
		return
	}
	names := map[string]string{}
	for _, c := range v.Contacts {
		names[c.WaID] = c.Profile.Name
	}
	rank := map[string]int{"sent": 1, "delivered": 2, "read": 3, "failed": 4}
	for _, s := range v.Statuses {
		if s.ID == "" || !h.waOnce(ctx, "st:"+s.ID+":"+s.Status) {
			continue
		}
		code, text := 0, ""
		if len(s.Errors) > 0 {
			code = s.Errors[0].Code
			text = firstNonEmpty(s.Errors[0].ErrorData.Details, s.Errors[0].Message, s.Errors[0].Title)
			text = waFriendly(code, text)
		}
		// Ticks only move forward; a failure always shows.
		_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.whatsapp_messages SET status = $3, error_code = COALESCE(NULLIF($4, 0), error_code), error_text = CASE WHEN $5 = '' THEN error_text ELSE $5 END, status_at = now()
			WHERE workspace_id = $1 AND wa_message_id = $2 AND ($3 = 'failed' OR COALESCE(array_position(ARRAY['sent','delivered','read'], status), 0) < $6)`,
			a.WS, s.ID, s.Status, code, text, rank[s.Status])
	}
	for _, m := range v.Messages {
		id, _ := m["id"].(string)
		from, _ := m["from"].(string)
		if id == "" || from == "" || !h.waOnce(ctx, "msg:"+id) {
			continue
		}
		peer := waDigits(from)
		kind, _ := m["type"].(string)
		body, mediaName, mediaType := "", "", ""
		var media []byte
		part := func(key string) map[string]any { p, _ := m[key].(map[string]any); return p }
		switch kind {
		case "text":
			body, _ = part("text")["body"].(string)
		case "image", "document", "audio", "video", "sticker":
			p := part(kind)
			body, _ = p["caption"].(string)
			mediaName, _ = p["filename"].(string)
			if mid, _ := p["id"].(string); mid != "" {
				if data, mime, err := waDownloadMedia(ctx, mid, a.token); err == nil {
					media, mediaType = data, mime
				}
			}
			if mediaName == "" {
				mediaName = kind
			}
		case "button":
			body, _ = part("button")["text"].(string)
		case "interactive":
			p := part("interactive")
			for _, k := range []string{"button_reply", "list_reply"} {
				if br, ok := p[k].(map[string]any); ok {
					body, _ = br["title"].(string)
				}
			}
		case "reaction":
			body, _ = part("reaction")["emoji"].(string)
		case "location":
			p := part("location")
			body = fmt.Sprintf("Location: %v, %v", p["latitude"], p["longitude"])
		default:
			body = "[" + kind + " message]"
		}
		lead, contact, account := h.waMatch(ctx, a, peer, names[from])
		nz := func(s string) any {
			if s == "" {
				return nil
			}
			return s
		}
		var mediaArg any
		if len(media) > 0 {
			mediaArg = media
		}
		// Shown in the order they arrive; Meta's own time is only to the second.
		ts := time.Now()
		_, _ = h.store.Pool.Exec(ctx, `INSERT INTO crm.whatsapp_messages (workspace_id, wa_message_id, direction, peer, peer_name, kind, body, media, media_type, media_name, status, lead_id, contact_id, account_id, created_at)
			VALUES ($1, $2, 'in', $3, $4, $5, $6, $7, $8, $9, 'received', $10::uuid, $11::uuid, $12::uuid, $13) ON CONFLICT DO NOTHING`,
			a.WS, id, peer, names[from], kind, body, mediaArg, mediaType, mediaName, nz(lead), nz(contact), nz(account), ts)
		h.waNotify(ctx, a, lead, contact, firstNonEmpty(names[from], "+"+peer), body)
		// The customer wrote, so the chat is open: send the photos and PDFs that waited (D-202).
		go h.waDeliverPending(a, peer)
	}
}

// waMatch finds who wrote: a contact first, then a lead; an unknown number becomes a new lead.
func (h *Handler) waMatch(ctx context.Context, a *waAccount, peer, name string) (lead, contact, account string) {
	tail := peer
	if len(tail) > 10 {
		tail = tail[len(tail)-10:]
	}
	match := func(col string) string {
		return `right(regexp_replace(COALESCE(` + col + `, ''), '\D', '', 'g'), 10) = $2`
	}
	_ = h.store.Pool.QueryRow(ctx, `SELECT id::text, COALESCE(account_id::text, '') FROM crm.contacts WHERE workspace_id = $1 AND deleted_at IS NULL AND (`+match("mobile")+` OR `+match("phone")+`) ORDER BY updated_at DESC LIMIT 1`,
		a.WS, tail).Scan(&contact, &account)
	_ = h.store.Pool.QueryRow(ctx, `SELECT id::text FROM crm.leads WHERE workspace_id = $1 AND deleted_at IS NULL AND (`+match("mobile")+` OR `+match("phone")+`)
		ORDER BY (status = 'converted'), updated_at DESC LIMIT 1`, a.WS, tail).Scan(&lead)
	if lead != "" || contact != "" {
		return
	}
	vals := map[string]any{"lastName": firstNonEmpty(strings.TrimSpace(name), "WhatsApp +"+peer), "mobile": "+" + peer, "source": "whatsapp", "description": "Started a chat on WhatsApp."}
	if a.ConnectedBy != nil {
		vals["ownerId"] = a.ConnectedBy.String()
	}
	_ = h.store.WithTx(ctx, func(tx pgx.Tx) error {
		row, err := h.createRecord(ctx, tx, a.WS, specFor("leads"), systemActor("whatsapp"), vals)
		if err == nil {
			lead = row.ID
		}
		return err
	})
	return
}

func (h *Handler) waNotify(ctx context.Context, a *waAccount, lead, contact, who, body string) {
	b, ok := businessOf(ctx, h.store.Pool, a.WS)
	if !ok {
		return
	}
	var owner *uuid.UUID
	link := ""
	if contact != "" {
		_ = h.store.Pool.QueryRow(ctx, `SELECT owner_id FROM crm.contacts WHERE id::text = $1`, contact).Scan(&owner)
		link = b.link("contacts/" + contact)
	} else if lead != "" {
		_ = h.store.Pool.QueryRow(ctx, `SELECT owner_id FROM crm.leads WHERE id::text = $1`, lead).Scan(&owner)
		link = b.link("leads/" + lead)
	}
	if owner == nil {
		owner = a.ConnectedBy
	}
	if owner != nil {
		if len(body) > 140 {
			body = body[:140] + "…"
		}
		h.notify(ctx, h.store.Pool, a.WS, *owner, "whatsapp.message", "WhatsApp from "+who, body, link, nil)
	}
}

// waMsgTplStatus: APPROVED, PENDING, REJECTED, or "" when the template isn't there yet.
func waMsgTplStatus(a *waAccount) string {
	for _, t := range a.Templates {
		if t.Name == waMessageTemplate {
			return strings.ToUpper(t.Status)
		}
	}
	return ""
}

// waFriendly turns Meta's common errors into plain words.
func waFriendly(code int, msg string) string {
	switch code {
	case 131030:
		return "Meta's free test number can only message numbers on its test list (up to 5). Add this number in Meta › WhatsApp › API Setup › Manage phone number list, or connect your own business number."
	case 131026:
		return "Not on WhatsApp, or WhatsApp couldn't deliver to this number."
	case 131047:
		return "More than 24 hours since the customer's last message: start again with a template."
	case 190:
		return "WhatsApp access has expired. Open Settings › WhatsApp and reconnect."
	}
	return msg
}
