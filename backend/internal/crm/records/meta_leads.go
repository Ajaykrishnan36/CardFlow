package records

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"cardflow-backend/internal/crm/shared"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Facebook & Instagram lead ads (D-212). A business connects its Facebook Pages with
// "Connect Facebook" (Facebook Login for Business). From then on every lead from the
// Pages' instant forms — on Facebook or Instagram — becomes a lead in that business within
// seconds: Meta calls our webhook, we fetch the lead with the Page's token and save it with
// its source, campaign, ad and form. A check every few minutes catches anything the webhook
// missed, and connecting brings in the forms' leads from the last 90 days. The same lead is
// never saved twice, and the same mobile number adds to the lead already there.
//
// A Page belongs to one business. Page tokens are stored encrypted and never sent out.

// metaLeadsConfigID is the Facebook Login for Business configuration that asks for the
// lead permissions. Not a secret. The platform's test app has a built-in one, so the test
// set-up works without another server setting; META_LEADS_CONFIG_ID overrides it.
func metaLeadsConfigID() string {
	if v := strings.TrimSpace(os.Getenv("META_LEADS_CONFIG_ID")); v != "" {
		return v
	}
	if waAppID() == "1153315614228058" { // "Cogniz CRM Test" → "Cogniz Lead Ads"
		return "2279146712634970"
	}
	return ""
}

// metaVerifyToken answers Meta's webhook check. Without a setting it is made from the app
// secret, so every server with the secret has one and nobody has to copy it anywhere.
func metaVerifyToken() string {
	if v := strings.TrimSpace(os.Getenv("META_VERIFY_TOKEN")); v != "" {
		return v
	}
	if v := waVerifyToken(); v != "" {
		return v
	}
	if s := waAppSecret(); s != "" {
		m := hmac.New(sha256.New, []byte(s))
		m.Write([]byte("cogniz-meta-leads-webhook"))
		return hex.EncodeToString(m.Sum(nil))[:32]
	}
	return ""
}

func (h *Handler) metaWebhookURL() string {
	if v := strings.TrimSpace(os.Getenv("META_WEBHOOK_URL")); v != "" {
		return v
	}
	return strings.TrimRight(h.cfg.BaseURL, "/") + "/api/crm/v1/public/meta/webhook"
}

// metaHook remembers whether Meta has our webhook for new Page leads.
var metaHook struct {
	sync.Mutex
	ok  bool
	err string
	at  time.Time
}

// metaEnsureWebhook tells Meta to send every connected Page's new leads to this server
// (app subscription, object "page", field "leadgen"). Meta checks the address at once, so
// it only works on a server Meta can reach (https).
func (h *Handler) metaEnsureWebhook(ctx context.Context) {
	cb := h.metaWebhookURL()
	if waAppID() == "" || waAppSecret() == "" || !strings.HasPrefix(cb, "https://") {
		return
	}
	metaHook.Lock()
	defer metaHook.Unlock()
	if metaHook.ok && time.Since(metaHook.at) < 6*time.Hour {
		return
	}
	q := url.Values{"object": {"page"}, "callback_url": {cb}, "fields": {"leadgen"}, "verify_token": {metaVerifyToken()}, "include_values": {"true"}}
	_, err := metaCall(ctx, http.MethodPost, waAppID()+"/subscriptions?"+q.Encode(), waAppID()+"|"+waAppSecret())
	metaHook.at = time.Now()
	metaHook.ok = err == nil
	metaHook.err = ""
	if err != nil {
		metaHook.err = err.Error()
		slog.Warn("meta lead ads: couldn't register the webhook with Meta", "callback", cb, "error", err)
	} else {
		slog.Info("meta lead ads: webhook registered with Meta", "callback", cb)
	}
}

const metaCallbackPath = "/api/crm/v1/public/meta/leads/callback"

func (h *Handler) metaRedirectURL() string {
	if v := strings.TrimSpace(os.Getenv("META_LEADS_REDIRECT_URL")); v != "" {
		return v
	}
	return strings.TrimRight(h.cfg.BaseURL, "/") + metaCallbackPath
}

func metaReady() bool { return waAppID() != "" && waAppSecret() != "" && metaLeadsConfigID() != "" }

// metaCall is a Graph API call whose errors read as Facebook's, not WhatsApp's.
func metaCall(ctx context.Context, method, path, token string) (map[string]any, error) {
	out, err := waCall(ctx, method, path, token, nil)
	var we *waError
	if errors.As(err, &we) {
		if we.Code != 0 {
			return nil, fmt.Errorf("Facebook error %d: %s", we.Code, we.Message)
		}
		return nil, errors.New("Facebook: " + strings.Replace(we.Message, "WhatsApp", "Facebook", 1))
	}
	return out, err
}

// Lead fields that say where an ad lead came from; every business's leads have them.
var metaLeadFields = []Field{
	text("adCampaign", "Ad campaign", ""),
	text("adName", "Ad", ""),
	text("adForm", "Lead form", ""),
}

func init() {
	for _, f := range metaLeadFields {
		f.Standard = true
		leadSpec.Fields = append(leadSpec.Fields, f)
	}
}

// ---- pages ----

type metaPage struct {
	ID          uuid.UUID
	WS          uuid.UUID
	PageID      string
	Name        string
	Picture     string
	Token       string
	Subscribed  bool
	Status      string
	Error       string
	ConnectedBy *uuid.UUID
	LastLeadAt  *time.Time
	LastSyncAt  *time.Time
}

const metaPageCols = `id, workspace_id, page_id, page_name, picture_url, token_enc, subscribed, status, last_error, connected_by, last_lead_at, last_sync_at`

func (h *Handler) scanMetaPage(row pgx.Row) (*metaPage, error) {
	p := &metaPage{}
	var enc []byte
	if err := row.Scan(&p.ID, &p.WS, &p.PageID, &p.Name, &p.Picture, &enc, &p.Subscribed, &p.Status, &p.Error, &p.ConnectedBy, &p.LastLeadAt, &p.LastSyncAt); err != nil {
		return nil, err
	}
	if tok, err := shared.Decrypt(h.cfg.EncryptionKey, enc); err == nil {
		p.Token = string(tok)
	}
	return p, nil
}

func (h *Handler) metaPages(ctx context.Context, where string, args ...any) ([]*metaPage, error) {
	rows, err := h.store.Pool.Query(ctx, `SELECT `+metaPageCols+` FROM crm.meta_lead_pages WHERE `+where+` ORDER BY page_name`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*metaPage
	for rows.Next() {
		p, err := h.scanMetaPage(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (h *Handler) metaPageByID(ctx context.Context, pageID string) (*metaPage, error) {
	return h.scanMetaPage(h.store.Pool.QueryRow(ctx, `SELECT `+metaPageCols+` FROM crm.meta_lead_pages WHERE page_id = $1`, pageID))
}

func (h *Handler) metaPageError(ctx context.Context, p *metaPage, err error) {
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.meta_lead_pages SET last_error = $2, updated_at = now() WHERE id = $1`, p.ID, msg)
}

// metaSyncForms refreshes the Page's instant forms.
func (h *Handler) metaSyncForms(ctx context.Context, p *metaPage) error {
	out, err := metaCall(ctx, http.MethodGet, p.PageID+"/leadgen_forms?fields=id,name,status&limit=100", p.Token)
	if err != nil {
		return err
	}
	data, _ := out["data"].([]any)
	for _, d := range data {
		f, _ := d.(map[string]any)
		id, _ := f["id"].(string)
		if id == "" {
			continue
		}
		name, _ := f["name"].(string)
		status, _ := f["status"].(string)
		_, _ = h.store.Pool.Exec(ctx, `INSERT INTO crm.meta_lead_forms (form_id, workspace_id, page_id, name, status) VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (form_id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id, page_id = EXCLUDED.page_id, name = EXCLUDED.name, status = EXCLUDED.status`,
			id, p.WS, p.PageID, name, status)
	}
	return nil
}

// ---- connect: Facebook Login for Business, server side ----

type metaState struct {
	// Origin: the CRM address the person started from; they come back there.
	Origin string    `json:"o"`
	WS     uuid.UUID `json:"w"`
	Code   string    `json:"c"`
	Me     uuid.UUID `json:"m"`
	Back   string    `json:"b"`
	Exp    int64     `json:"e"`
}

func (h *Handler) sealState(s metaState) (string, error) {
	raw, _ := json.Marshal(s)
	sealed, err := shared.Encrypt(h.cfg.EncryptionKey, raw)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(sealed), nil
}

func (h *Handler) openState(v string) (*metaState, error) {
	sealed, err := base64.RawURLEncoding.DecodeString(v)
	if err != nil {
		return nil, err
	}
	raw, err := shared.Decrypt(h.cfg.EncryptionKey, sealed)
	if err != nil {
		return nil, err
	}
	s := &metaState{}
	if err := json.Unmarshal(raw, s); err != nil {
		return nil, err
	}
	if time.Now().Unix() > s.Exp {
		return nil, errors.New("expired")
	}
	return s, nil
}

// POST /meta-leads/connect → the Facebook sign-in address for this business.
func (h *Handler) handleMetaConnect(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	if !canEditBusiness(sc) {
		shared.WriteError(w, r, errForbidden)
		return
	}
	if !metaReady() {
		shared.WriteError(w, r, shared.Validation(map[string]string{"meta": "Facebook lead ads aren't set up on this server yet."}))
		return
	}
	var in struct {
		Back   string `json:"back"`
		Origin string `json:"origin"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, 1<<12)).Decode(&in)
	origin := ""
	if u, err := url.Parse(strings.TrimSpace(in.Origin)); err == nil && u.Host != "" && u.Path == "" &&
		(u.Scheme == "https" || (u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1"))) {
		origin = u.Scheme + "://" + u.Host
	}
	// Only a path inside the CRM, so the sign-in can't send anyone elsewhere.
	back := in.Back
	if !strings.HasPrefix(back, "/") || strings.HasPrefix(back, "//") {
		back = ""
	}
	state, err := h.sealState(metaState{Origin: origin, WS: sc.WS, Code: sc.Code, Me: actor(r), Back: back, Exp: time.Now().Add(20 * time.Minute).Unix()})
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	q := url.Values{
		"client_id":                      {waAppID()},
		"config_id":                      {metaLeadsConfigID()},
		"redirect_uri":                   {h.metaRedirectURL()},
		"response_type":                  {"code"},
		"override_default_response_type": {"true"},
		"state":                          {state},
	}
	ver := strings.TrimSpace(os.Getenv("WHATSAPP_GRAPH_VERSION"))
	if ver == "" {
		ver = "v23.0"
	}
	shared.WriteJSON(w, http.StatusOK, map[string]string{"url": "https://www.facebook.com/" + ver + "/dialog/oauth?" + q.Encode()})
}

// GET /public/meta/leads/callback — Facebook sends the person back here after sign-in.
func (h *Handler) HandleMetaCallback(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	st, err := h.openState(q.Get("state"))
	if err != nil {
		formPage(w, http.StatusBadRequest, "Link expired", `<p>This sign-in link has expired. Go back to the CRM and press “Connect Facebook” again.</p>`)
		return
	}
	back := st.Back
	if back == "" {
		back = "/" + st.Code + "/settings/meta-leads"
		if st.Code == "platform" {
			back = "/crm/owner/meta-leads"
		}
	}
	done := func(params url.Values) {
		sep := "?"
		if strings.Contains(back, "?") {
			sep = "&"
		}
		home := st.Origin
		if home == "" {
			home = strings.TrimRight(h.cfg.BaseURL, "/")
		}
		http.Redirect(w, r, home+back+sep+params.Encode(), http.StatusFound)
	}
	if e := q.Get("error_description"); e != "" || q.Get("code") == "" {
		if e == "" {
			e = "Facebook sign-in was cancelled."
		}
		done(url.Values{"error": {e}})
		return
	}
	ctx := r.Context()
	h.metaEnsureWebhook(ctx)
	n, err := h.metaConnectPages(ctx, st, q.Get("code"))
	if err != nil {
		done(url.Values{"error": {err.Error()}})
		return
	}
	done(url.Values{"connected": {fmt.Sprint(n)}})
}

// metaConnectPages turns the sign-in code into Page tokens and connects every Page given.
func (h *Handler) metaConnectPages(ctx context.Context, st *metaState, code string) (int, error) {
	tq := url.Values{"client_id": {waAppID()}, "client_secret": {waAppSecret()}, "redirect_uri": {h.metaRedirectURL()}, "code": {code}}
	out, err := metaCall(ctx, http.MethodGet, waGraphBase()+"/oauth/access_token?"+tq.Encode(), "")
	if err != nil {
		return 0, fmt.Errorf("Facebook didn't complete the sign-in: %v", err)
	}
	userToken, _ := out["access_token"].(string)
	if userToken == "" {
		return 0, errors.New("Facebook didn't complete the sign-in.")
	}
	// A long-lived user token gives Page tokens that don't expire.
	lq := url.Values{"grant_type": {"fb_exchange_token"}, "client_id": {waAppID()}, "client_secret": {waAppSecret()}, "fb_exchange_token": {userToken}}
	expires := time.Now().Add(time.Hour)
	if out, err := metaCall(ctx, http.MethodGet, waGraphBase()+"/oauth/access_token?"+lq.Encode(), ""); err == nil {
		if t, _ := out["access_token"].(string); t != "" {
			userToken = t
			expires = time.Now().AddDate(0, 0, 60)
			if s, ok := out["expires_in"].(float64); ok && s > 0 {
				expires = time.Now().Add(time.Duration(s) * time.Second)
			}
		}
	}
	// The ad accounts shared too: their campaigns show in the CRM.
	accounts := h.metaSaveAdAccounts(ctx, st, userToken, expires)
	acc, err := metaCall(ctx, http.MethodGet, "me/accounts?fields=id,name,access_token,picture{url}&limit=100", userToken)
	if err != nil {
		return 0, fmt.Errorf("Couldn't read your Facebook Pages: %v", err)
	}
	data, _ := acc["data"].([]any)
	if len(data) == 0 && accounts > 0 {
		return 0, nil
	}
	if len(data) == 0 {
		return 0, errors.New("No Facebook Page was shared. Press “Connect Facebook” again and tick the Pages whose leads you want.")
	}
	n := 0
	var lastErr error
	for _, d := range data {
		pg, _ := d.(map[string]any)
		pageID, _ := pg["id"].(string)
		token, _ := pg["access_token"].(string)
		name, _ := pg["name"].(string)
		pic := ""
		if pm, ok := pg["picture"].(map[string]any); ok {
			if pd, ok := pm["data"].(map[string]any); ok {
				pic, _ = pd["url"].(string)
			}
		}
		if pageID == "" || token == "" {
			continue
		}
		if err := h.metaSavePage(ctx, st, pageID, name, pic, token); err != nil {
			lastErr = err
			continue
		}
		n++
	}
	if n == 0 && lastErr != nil {
		return 0, lastErr
	}
	return n, nil
}

func (h *Handler) metaSavePage(ctx context.Context, st *metaState, pageID, name, pic, token string) error {
	var other uuid.UUID
	if err := h.store.Pool.QueryRow(ctx, `SELECT workspace_id FROM crm.meta_lead_pages WHERE page_id = $1 AND workspace_id <> $2`, pageID, st.WS).Scan(&other); err == nil {
		return fmt.Errorf("The Page “%s” is already connected to another business.", name)
	}
	enc, err := shared.Encrypt(h.cfg.EncryptionKey, []byte(token))
	if err != nil {
		return err
	}
	if _, err := h.store.Pool.Exec(ctx, `INSERT INTO crm.meta_lead_pages (workspace_id, page_id, page_name, picture_url, token_enc, connected_by, status)
		VALUES ($1, $2, $3, $4, $5, $6, 'connected')
		ON CONFLICT (page_id) DO UPDATE SET page_name = EXCLUDED.page_name, picture_url = EXCLUDED.picture_url, token_enc = EXCLUDED.token_enc,
		  connected_by = EXCLUDED.connected_by, status = 'connected', last_error = '', updated_at = now()`, st.WS, pageID, name, pic, enc, st.Me); err != nil {
		return err
	}
	p, err := h.metaPageByID(ctx, pageID)
	if err != nil {
		return err
	}
	// New leads on this Page come to our webhook.
	if _, err := metaCall(ctx, http.MethodPost, pageID+"/subscribed_apps?subscribed_fields=leadgen", token); err != nil {
		h.metaPageError(ctx, p, fmt.Errorf("Couldn't turn on new-lead alerts: %v", err))
	} else {
		_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.meta_lead_pages SET subscribed = true WHERE id = $1`, p.ID)
	}
	if err := h.metaSyncForms(ctx, p); err != nil {
		h.metaPageError(ctx, p, err)
	}
	wsID := st.WS
	_ = shared.WriteAudit(ctx, h.store.Pool, shared.AuditEvent{WorkspaceID: &wsID, ActorID: &st.Me, Action: "meta_leads.page_connected", EntityType: "meta_page", After: map[string]any{"page": name, "pageId": pageID}})
	// The forms' leads from the last 90 days come in now, in the background.
	go func() {
		bg, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		defer cancel()
		h.metaCatchUp(bg, p, time.Now().AddDate(0, 0, -90))
	}()
	return nil
}

// ---- receiving leads ----

// metaQueue records a lead Meta told us about; false when it was already known.
func (h *Handler) metaQueue(ctx context.Context, p *metaPage, leadgenID, formID, via string) bool {
	tag, err := h.store.Pool.Exec(ctx, `INSERT INTO crm.meta_lead_events (leadgen_id, workspace_id, page_id, form_id, via) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
		leadgenID, p.WS, p.PageID, formID, via)
	if err == nil && tag.RowsAffected() == 1 {
		return true
	}
	// A lead that couldn't be saved before (and ran out of automatic retries) gets another
	// go when someone checks the Page, or when the catch-up check sees it again.
	tag, err = h.store.Pool.Exec(ctx, `UPDATE crm.meta_lead_events SET status = 'new', tries = 0 WHERE leadgen_id = $1 AND workspace_id = $2 AND status = 'failed'`, leadgenID, p.WS)
	return err == nil && tag.RowsAffected() == 1
}

var metaLeadLocks sync.Map

// metaProcess fetches a queued lead from Meta and saves it in the business.
func (h *Handler) metaProcess(ctx context.Context, leadgenID string) {
	if _, busy := metaLeadLocks.LoadOrStore(leadgenID, true); busy {
		return
	}
	defer metaLeadLocks.Delete(leadgenID)
	var pageID, status string
	if err := h.store.Pool.QueryRow(ctx, `SELECT page_id, status FROM crm.meta_lead_events WHERE leadgen_id = $1`, leadgenID).Scan(&pageID, &status); err != nil || status == "done" {
		return
	}
	p, err := h.metaPageByID(ctx, pageID)
	fail := func(err error) {
		_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.meta_lead_events SET status = 'failed', error = $2, tries = tries + 1, processed_at = now() WHERE leadgen_id = $1`, leadgenID, err.Error())
	}
	if err != nil {
		fail(errors.New("The Page isn't connected any more."))
		return
	}
	lead, err := metaCall(ctx, http.MethodGet, leadgenID+"?fields=created_time,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,platform,is_organic", p.Token)
	if err != nil {
		fail(err)
		h.metaPageError(ctx, p, err)
		return
	}
	if err := h.metaSaveLead(ctx, p, leadgenID, lead); err != nil {
		fail(err)
		return
	}
	h.bus.Kick()
}

// metaLead is what Meta sends for one lead, turned into CRM words.
type metaLead struct {
	Name, First, Last, Phone, Email, City, State, Zip, Country, Company, Title string
	Extra                                                                      []string
	Platform, Campaign, AdName, AdSet, FormID                                  string
	CampaignID, AdSetID, AdID                                                  string
	Organic                                                                    bool
	Created                                                                    *time.Time
}

func readMetaLead(v map[string]any) metaLead {
	l := metaLead{}
	l.Platform, _ = v["platform"].(string)
	l.Campaign, _ = v["campaign_name"].(string)
	l.AdName, _ = v["ad_name"].(string)
	l.AdSet, _ = v["adset_name"].(string)
	l.CampaignID, _ = v["campaign_id"].(string)
	l.AdSetID, _ = v["adset_id"].(string)
	l.AdID, _ = v["ad_id"].(string)
	l.FormID, _ = v["form_id"].(string)
	l.Organic, _ = v["is_organic"].(bool)
	if s, _ := v["created_time"].(string); s != "" {
		for _, layout := range []string{"2006-01-02T15:04:05-0700", time.RFC3339} {
			if t, err := time.Parse(layout, s); err == nil {
				l.Created = &t
				break
			}
		}
	}
	data, _ := v["field_data"].([]any)
	for _, d := range data {
		f, _ := d.(map[string]any)
		name, _ := f["name"].(string)
		vals, _ := f["values"].([]any)
		var parts []string
		for _, x := range vals {
			if s := strings.TrimSpace(fmt.Sprint(x)); s != "" {
				parts = append(parts, s)
			}
		}
		val := strings.Join(parts, ", ")
		if val == "" {
			continue
		}
		switch strings.ToLower(name) {
		case "full_name", "name":
			l.Name = val
		case "first_name":
			l.First = val
		case "last_name":
			l.Last = val
		case "phone_number", "phone", "mobile", "mobile_number", "whatsapp_number":
			if l.Phone == "" {
				l.Phone = val
			}
		case "email", "work_email":
			if l.Email == "" {
				l.Email = val
			}
		case "city":
			l.City = val
		case "state", "province":
			l.State = val
		case "zip_code", "post_code", "postal_code", "zip":
			l.Zip = val
		case "country":
			l.Country = val
		case "company_name", "company":
			l.Company = val
		case "job_title":
			l.Title = val
		default:
			// A custom question: "what_bike_do_you_want?" → "What bike do you want?"
			q := strings.ReplaceAll(strings.TrimSpace(name), "_", " ")
			if q != "" {
				q = strings.ToUpper(q[:1]) + q[1:]
			}
			l.Extra = append(l.Extra, q+": "+val)
		}
	}
	if l.Name == "" {
		l.Name = strings.TrimSpace(l.First + " " + l.Last)
	}
	return l
}

func (l metaLead) source() string {
	if strings.EqualFold(l.Platform, "ig") || strings.EqualFold(l.Platform, "instagram") {
		return "instagram_ad"
	}
	return "facebook_ad"
}

func (l metaLead) sourceName() string {
	if l.source() == "instagram_ad" {
		return "Instagram"
	}
	return "Facebook"
}

func (h *Handler) metaSaveLead(ctx context.Context, p *metaPage, leadgenID string, raw map[string]any) error {
	l := readMetaLead(raw)
	formID := l.FormID
	var formName, itemObject, itemID, itemLabel string
	var owner *uuid.UUID
	if formID != "" {
		_ = h.store.Pool.QueryRow(ctx, `SELECT name, owner_id, item_object, item_id, item_label FROM crm.meta_lead_forms WHERE form_id = $1`, formID).
			Scan(&formName, &owner, &itemObject, &itemID, &itemLabel)
	}
	if owner == nil {
		owner = p.ConnectedBy
	}
	// The form's owner must still be in the business; else whoever connected the Page.
	if owner != nil {
		var ok bool
		_ = h.store.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM crm.memberships WHERE workspace_id = $1 AND identity_id = $2 AND status = 'active')`, p.WS, *owner).Scan(&ok)
		if !ok && p.ConnectedBy != nil && *owner != *p.ConnectedBy {
			owner = p.ConnectedBy
		}
	}
	name := l.Name
	if name == "" {
		name = "Facebook lead"
	}
	digits := digitsOnly(l.Phone)
	if len(digits) > 10 {
		digits = digits[len(digits)-10:]
	}
	origin := l.sourceName() + " lead form"
	if formName != "" {
		origin += " “" + formName + "”"
	}
	note := joinNonEmpty("\n", prefixed("Interested in: ", itemLabel), strings.Join(l.Extra, "\n"), prefixed("Campaign: ", l.Campaign), prefixed("Ad set: ", l.AdSet), prefixed("Ad: ", l.AdName))
	if l.Organic {
		note = joinNonEmpty("\n", note, "Came from the form without an ad (organic).")
	}
	spec := specFor("leads")
	sys := actorInfo{Kind: "system", Source: "meta_lead_ads"}
	var leadID uuid.UUID
	err := h.store.WithTx(ctx, func(tx pgx.Tx) error {
		found := errors.New("none")
		if len(digits) >= 8 {
			found = tx.QueryRow(ctx, `SELECT id FROM crm.leads WHERE workspace_id = $1 AND deleted_at IS NULL AND status <> 'converted'
				AND (right(regexp_replace(COALESCE(phone, ''), '\D', '', 'g'), 10) = $2 OR right(regexp_replace(COALESCE(mobile, ''), '\D', '', 'g'), 10) = $2)
				ORDER BY created_at DESC LIMIT 1`, p.WS, digits).Scan(&leadID)
		} else if l.Email != "" {
			found = tx.QueryRow(ctx, `SELECT id FROM crm.leads WHERE workspace_id = $1 AND deleted_at IS NULL AND status <> 'converted' AND lower(email) = lower($2)
				ORDER BY created_at DESC LIMIT 1`, p.WS, l.Email).Scan(&leadID)
		}
		if found == nil {
			// The same person again: the enquiry goes on the lead already there.
			return insertActivity(ctx, tx, p.WS, "leads", leadID, "note.added", "Enquired again through "+origin, map[string]any{"body": note, "source": l.source()}, nil)
		}
		if !errors.Is(found, pgx.ErrNoRows) && found.Error() != "none" {
			return found
		}
		first, last := l.First, l.Last
		if last == "" {
			first, last = "", name
			if i := strings.LastIndex(name, " "); i > 0 {
				first, last = name[:i], name[i+1:]
			}
		}
		values := map[string]any{"firstName": first, "lastName": last, "phone": l.Phone, "email": l.Email, "source": l.source(), "status": "new",
			"city": l.City, "state": l.State, "postalCode": l.Zip, "country": l.Country, "organization": l.Company, "title": l.Title,
			"description": joinNonEmpty("\n", "From "+origin+".", note), "adCampaign": l.Campaign, "adName": l.AdName, "adForm": formName}
		if owner != nil {
			values["ownerId"] = owner.String()
		}
		// The bike / product the form is about.
		if itemID != "" {
			if itemObject == "products" {
				values["productId"] = itemID
			} else if itemObject == "catalog_items" {
				values["preferredItemId"] = itemID
			}
		}
		clean(values)
		if values["email"] != nil && !strings.Contains(l.Email, "@") {
			delete(values, "email")
		}
		row, err := h.createRecord(ctx, tx, p.WS, spec, sys, values)
		// A field the CRM won't take (a phone with letters, Meta's test placeholders, a bike
		// that was deleted) mustn't lose the lead: save it without those fields and keep what
		// was sent in the description.
		for try := 0; err != nil && try < 2; try++ {
			var ve *shared.Error
			if !errors.As(err, &ve) || len(ve.FieldErrors) == 0 {
				break
			}
			var kept []string
			for k := range ve.FieldErrors {
				if v, ok := values[k]; ok {
					if k != "productId" && k != "preferredItemId" {
						kept = append(kept, fmt.Sprintf("%s: %v", fieldLabel(spec, k), v))
					}
					delete(values, k)
				}
			}
			if len(kept) == 0 {
				break
			}
			if _, ok := values["lastName"]; !ok {
				values["lastName"] = "Facebook lead"
			}
			sort.Strings(kept)
			values["description"] = joinNonEmpty("\n", fmt.Sprint(values["description"]), "As sent: "+strings.Join(kept, "; "))
			row, err = h.createRecord(ctx, tx, p.WS, spec, sys, values)
		}
		if err != nil {
			return err
		}
		leadID = row.uuid()
		return nil
	})
	if err != nil {
		return err
	}
	_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.meta_lead_events SET status = 'done', error = '', lead_id = $2, name = $3, platform = $4, campaign = $5, ad_name = $6,
		form_id = COALESCE(NULLIF($7, ''), form_id), lead_created_at = $8, tries = tries + 1, processed_at = now(),
		campaign_id = $9, adset_id = $10, ad_id = $11 WHERE leadgen_id = $1`,
		leadgenID, leadID, name, l.sourceName(), l.Campaign, l.AdName, formID, l.Created, l.CampaignID, l.AdSetID, l.AdID)
	_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.meta_lead_pages SET last_lead_at = now(), last_error = '' WHERE id = $1`, p.ID)
	if formID != "" {
		_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.meta_lead_forms SET leads = leads + 1, last_lead_at = now() WHERE form_id = $1`, formID)
	}
	return nil
}

// metaCatchUp asks Meta for every lead of the Page's forms since a moment, and saves new ones.
func (h *Handler) metaCatchUp(ctx context.Context, p *metaPage, since time.Time) int {
	if err := h.metaSyncForms(ctx, p); err != nil {
		h.metaPageError(ctx, p, err)
		return 0
	}
	rows, err := h.store.Pool.Query(ctx, `SELECT form_id FROM crm.meta_lead_forms WHERE page_id = $1`, p.PageID)
	if err != nil {
		return 0
	}
	var forms []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			forms = append(forms, id)
		}
	}
	rows.Close()
	filter, _ := json.Marshal([]map[string]any{{"field": "time_created", "operator": "GREATER_THAN", "value": since.Unix()}})
	n := 0
	for _, f := range forms {
		path := f + "/leads?fields=id&limit=100&filtering=" + url.QueryEscape(string(filter))
		for page := 0; page < 20 && path != ""; page++ {
			out, err := metaCall(ctx, http.MethodGet, path, p.Token)
			if err != nil {
				h.metaPageError(ctx, p, err)
				break
			}
			data, _ := out["data"].([]any)
			for _, d := range data {
				m, _ := d.(map[string]any)
				if id, _ := m["id"].(string); id != "" && h.metaQueue(ctx, p, id, f, "check") {
					h.metaProcess(ctx, id)
					n++
				}
			}
			path = ""
			if pg, ok := out["paging"].(map[string]any); ok {
				path, _ = pg["next"].(string)
			}
		}
	}
	_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.meta_lead_pages SET last_sync_at = now() WHERE id = $1`, p.ID)
	return n
}

// metaLoop: every few minutes, retry leads that failed and check each Page for leads the
// webhook didn't bring.
func (h *Handler) metaLoop() {
	t := time.NewTicker(5 * time.Minute)
	defer t.Stop()
	for range t.C {
		h.metaTick()
	}
}

func (h *Handler) metaTick() {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	if metaReady() {
		h.metaEnsureWebhook(ctx)
	}
	rows, err := h.store.Pool.Query(ctx, `SELECT leadgen_id FROM crm.meta_lead_events WHERE status IN ('new', 'failed') AND tries < 6 ORDER BY received_at LIMIT 50`)
	if err == nil {
		var ids []string
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				ids = append(ids, id)
			}
		}
		rows.Close()
		for _, id := range ids {
			h.metaProcess(ctx, id)
		}
	}
	pages, err := h.metaPages(ctx, `status = 'connected'`)
	if err != nil {
		return
	}
	for _, p := range pages {
		since := time.Now().Add(-1 * time.Hour)
		if p.LastSyncAt != nil && p.LastSyncAt.Before(since) {
			since = p.LastSyncAt.Add(-10 * time.Minute)
		}
		h.metaCatchUp(ctx, p, since)
	}
}

var metaLoopOnce sync.Once

// StartMetaLeads begins the regular check; the server calls it once.
func (h *Handler) StartMetaLeads() {
	metaLoopOnce.Do(func() {
		go func() {
			defer func() {
				if v := recover(); v != nil {
					slog.Error("meta lead ads check stopped", "panic", v)
				}
			}()
			// Once the server is answering, make sure Meta sends new leads here.
			time.Sleep(20 * time.Second)
			if metaReady() {
				ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				h.metaEnsureWebhook(ctx)
				cancel()
			}
			h.metaLoop()
		}()
	})
}

// ---- the webhook ----

// GET /public/meta/webhook — Meta checks the address with the verify token.
func (h *Handler) HandleMetaWebhookVerify(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	want := metaVerifyToken()
	if want == "" || q.Get("hub.mode") != "subscribe" || !hmac.Equal([]byte(q.Get("hub.verify_token")), []byte(want)) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	w.Header().Set("Content-Type", "text/plain")
	_, _ = w.Write([]byte(q.Get("hub.challenge")))
}

// POST /public/meta/webhook — new leads, signed by Meta with the app secret. The Page's id
// decides the business, never anything else in the request.
func (h *Handler) HandleMetaWebhook(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, 2<<20))
	secret := waAppSecret()
	if err != nil || secret == "" {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(raw)
	if !hmac.Equal([]byte(r.Header.Get("X-Hub-Signature-256")), []byte("sha256="+hex.EncodeToString(mac.Sum(nil)))) {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	var ev struct {
		Object string `json:"object"`
		Entry  []struct {
			ID      string `json:"id"`
			Changes []struct {
				Field string `json:"field"`
				Value struct {
					LeadgenID string `json:"leadgen_id"`
					PageID    string `json:"page_id"`
					FormID    string `json:"form_id"`
				} `json:"value"`
			} `json:"changes"`
		} `json:"entry"`
	}
	if json.Unmarshal(raw, &ev) != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	var queued []string
	for _, e := range ev.Entry {
		for _, c := range e.Changes {
			if c.Field != "leadgen" || c.Value.LeadgenID == "" {
				continue
			}
			pageID := c.Value.PageID
			if pageID == "" {
				pageID = e.ID
			}
			p, err := h.metaPageByID(ctx, pageID)
			if err != nil {
				continue
			}
			if h.metaQueue(ctx, p, c.Value.LeadgenID, c.Value.FormID, "webhook") {
				queued = append(queued, c.Value.LeadgenID)
			}
		}
	}
	// Answer Meta at once; the leads are fetched right after.
	w.WriteHeader(http.StatusOK)
	if len(queued) > 0 {
		go func() {
			bg, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
			defer cancel()
			for _, id := range queued {
				h.metaProcess(bg, id)
			}
		}()
	}
}

// ---- settings ----

func (h *Handler) metaStatus(ctx context.Context, sc *Scope) (map[string]any, error) {
	pages, err := h.metaPages(ctx, `workspace_id = $1`, sc.WS)
	if err != nil {
		return nil, err
	}
	type formView struct {
		ID         string     `json:"id"`
		Name       string     `json:"name"`
		Status     string     `json:"status"`
		OwnerID    *uuid.UUID `json:"ownerId"`
		OwnerName  string     `json:"ownerName"`
		ItemObject string     `json:"itemObject"`
		ItemID     string     `json:"itemId"`
		ItemLabel  string     `json:"itemLabel"`
		URL        string     `json:"url"`
		Leads      int        `json:"leads"`
		LastLeadAt *time.Time `json:"lastLeadAt"`
	}
	pageViews := []map[string]any{}
	for _, p := range pages {
		forms := []formView{}
		rows, err := h.store.Pool.Query(ctx, `SELECT f.form_id, f.name, f.status, f.owner_id, COALESCE(i.display_name, ''), f.leads, f.last_lead_at, f.item_object, f.item_id, f.item_label
			FROM crm.meta_lead_forms f LEFT JOIN crm.identities i ON i.id = f.owner_id WHERE f.page_id = $1 ORDER BY f.name`, p.PageID)
		if err == nil {
			for rows.Next() {
				var f formView
				if rows.Scan(&f.ID, &f.Name, &f.Status, &f.OwnerID, &f.OwnerName, &f.Leads, &f.LastLeadAt, &f.ItemObject, &f.ItemID, &f.ItemLabel) == nil {
					f.URL = metaFormURL(p.PageID)
					forms = append(forms, f)
				}
			}
			rows.Close()
		}
		pageViews = append(pageViews, map[string]any{"pageId": p.PageID, "name": p.Name, "picture": p.Picture, "subscribed": p.Subscribed,
			"status": p.Status, "lastError": p.Error, "lastLeadAt": p.LastLeadAt, "lastSyncAt": p.LastSyncAt, "forms": forms, "url": "https://www.facebook.com/" + p.PageID,
			"formsUrl": metaFormURL(p.PageID), "leadsUrl": "https://business.facebook.com/latest/leads_center?asset_id=" + p.PageID})
	}
	recent := []map[string]any{}
	rows, err := h.store.Pool.Query(ctx, `SELECT e.leadgen_id, e.status, e.error, e.lead_id, e.name, e.platform, e.campaign, e.ad_name, e.via, e.received_at,
			COALESCE(p.page_name, ''), COALESCE(f.name, ''), e.campaign_id, e.ad_id
		FROM crm.meta_lead_events e LEFT JOIN crm.meta_lead_pages p ON p.page_id = e.page_id LEFT JOIN crm.meta_lead_forms f ON f.form_id = e.form_id
		WHERE e.workspace_id = $1 ORDER BY e.received_at DESC LIMIT 25`, sc.WS)
	if err == nil {
		for rows.Next() {
			var id, status, errText, name, platform, campaign, ad, via, page, form, campaignID, adID string
			var leadID *uuid.UUID
			var at time.Time
			if rows.Scan(&id, &status, &errText, &leadID, &name, &platform, &campaign, &ad, &via, &at, &page, &form, &campaignID, &adID) == nil {
				recent = append(recent, map[string]any{"id": id, "status": status, "error": errText, "leadId": leadID, "name": name, "platform": platform,
					"campaign": campaign, "ad": ad, "via": via, "receivedAt": at, "page": page, "form": form,
					"campaignId": campaignID, "adId": adID, "campaignUrl": h.metaCampaignURL(ctx, sc.WS, campaignID), "adUrl": h.metaAdURL(ctx, sc.WS, campaignID, adID)})
			}
		}
		rows.Close()
	}
	var total, today int
	_ = h.store.Pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE status = 'done'), count(*) FILTER (WHERE status = 'done' AND received_at > now() - interval '1 day')
		FROM crm.meta_lead_events WHERE workspace_id = $1`, sc.WS).Scan(&total, &today)
	metaHook.Lock()
	hookOK, hookErr := metaHook.ok, metaHook.err
	metaHook.Unlock()
	var adAccounts int
	_ = h.store.Pool.QueryRow(ctx, `SELECT count(*) FROM crm.meta_ad_accounts WHERE workspace_id = $1`, sc.WS).Scan(&adAccounts)
	return map[string]any{"ready": metaReady(), "canEdit": canEditBusiness(sc), "pages": pageViews, "recent": recent, "adAccounts": adAccounts,
		"leadsTotal": total, "leadsToday": today, "webhookReady": hookOK, "webhookError": hookErr}, nil
}

func (h *Handler) handleMetaStatus(w http.ResponseWriter, r *http.Request) {
	out, err := h.metaStatus(r.Context(), scopeFrom(r.Context()))
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusOK, out)
}

func (h *Handler) metaOwnPage(w http.ResponseWriter, r *http.Request) (*Scope, *metaPage, bool) {
	sc := scopeFrom(r.Context())
	if !canEditBusiness(sc) {
		shared.WriteError(w, r, errForbidden)
		return nil, nil, false
	}
	p, err := h.metaPageByID(r.Context(), chi.URLParam(r, "pageId"))
	if err != nil || p.WS != sc.WS {
		shared.WriteError(w, r, shared.NotFound("meta_page_not_found"))
		return nil, nil, false
	}
	return sc, p, true
}

// POST /meta-leads/pages/{pageId}/check — look for new leads now.
func (h *Handler) handleMetaCheck(w http.ResponseWriter, r *http.Request) {
	sc, p, ok := h.metaOwnPage(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	if !p.Subscribed {
		if _, err := metaCall(ctx, http.MethodPost, p.PageID+"/subscribed_apps?subscribed_fields=leadgen", p.Token); err == nil {
			_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.meta_lead_pages SET subscribed = true WHERE id = $1`, p.ID)
		}
	}
	since := time.Now().AddDate(0, 0, -90)
	n := h.metaCatchUp(ctx, p, since)
	out, err := h.metaStatus(ctx, sc)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	out["found"] = n
	shared.WriteJSON(w, http.StatusOK, out)
}

// PUT /meta-leads/forms/{formId} {ownerId} — who gets this form's leads.
func (h *Handler) handleMetaForm(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	if !canEditBusiness(sc) {
		shared.WriteError(w, r, errForbidden)
		return
	}
	var in struct {
		OwnerID string `json:"ownerId"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<12)).Decode(&in); err != nil {
		shared.WriteError(w, r, shared.Validation(map[string]string{"ownerId": "Choose a person."}))
		return
	}
	ctx := r.Context()
	var owner *uuid.UUID
	if in.OwnerID != "" {
		id, err := uuid.Parse(in.OwnerID)
		var ok bool
		if err == nil {
			_ = h.store.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM crm.memberships WHERE workspace_id = $1 AND identity_id = $2 AND status = 'active')`, sc.WS, id).Scan(&ok)
		}
		if !ok {
			shared.WriteError(w, r, shared.Validation(map[string]string{"ownerId": "That person isn't in this business."}))
			return
		}
		owner = &id
	}
	tag, err := h.store.Pool.Exec(ctx, `UPDATE crm.meta_lead_forms SET owner_id = $3 WHERE form_id = $1 AND workspace_id = $2`, chi.URLParam(r, "formId"), sc.WS, owner)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		shared.WriteError(w, r, shared.NotFound("meta_form_not_found"))
		return
	}
	h.handleMetaStatus(w, r)
}

// DELETE /meta-leads/pages/{pageId} — stop taking this Page's leads.
func (h *Handler) handleMetaDisconnect(w http.ResponseWriter, r *http.Request) {
	sc, p, ok := h.metaOwnPage(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	_, _ = metaCall(ctx, http.MethodDelete, p.PageID+"/subscribed_apps", p.Token)
	if _, err := h.store.Pool.Exec(ctx, `DELETE FROM crm.meta_lead_pages WHERE id = $1`, p.ID); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	_, _ = h.store.Pool.Exec(ctx, `DELETE FROM crm.meta_lead_forms WHERE page_id = $1 AND workspace_id = $2`, p.PageID, sc.WS)
	_ = shared.WriteAudit(ctx, h.store.Pool, audit(r, sc.WS, "meta_leads.page_disconnected", "meta_page", nil, map[string]any{"page": p.Name}, nil))
	h.handleMetaStatus(w, r)
}
