package records

// Ad campaigns in the CRM (D-213). When a business connects Facebook it can share its ad
// accounts too; the CRM then shows every campaign's status, budget, spend, reach, clicks and
// Meta's lead count next to the leads that campaign brought into the CRM and how many of them
// were converted — with a one-click link to the campaign in Ads Manager. The person's
// long-lived Facebook token (about 60 days) is stored encrypted and never sent out; connecting
// again renews it. Campaigns known only from their leads (no ad account shared) still show,
// with the CRM's numbers.

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"cardflow-backend/internal/crm/shared"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

const adsManager = "https://adsmanager.facebook.com/adsmanager/manage/"

func metaFormURL(pageID string) string {
	return "https://business.facebook.com/latest/instant_forms/forms/?asset_id=" + url.QueryEscape(pageID)
}

func adsManagerURL(level, accountID, ids string) string {
	q := url.Values{}
	if accountID != "" {
		q.Set("act", accountID)
	}
	if ids != "" {
		switch level {
		case "campaigns":
			q.Set("selected_campaign_ids", ids)
		case "ads":
			q.Set("selected_ad_ids", ids)
		}
	}
	return adsManager + level + "?" + q.Encode()
}

// metaCampAccount remembers which ad account each campaign is in (workspace|campaign → account).
var metaCampAccount sync.Map

func (h *Handler) metaCampaignAccount(ctx context.Context, ws uuid.UUID, campaignID string) string {
	if v, ok := metaCampAccount.Load(ws.String() + "|" + campaignID); ok {
		return v.(string)
	}
	// One ad account: the campaign is in it.
	var acct string
	var n int
	_ = h.store.Pool.QueryRow(ctx, `SELECT count(*), COALESCE(min(account_id), '') FROM crm.meta_ad_accounts WHERE workspace_id = $1`, ws).Scan(&n, &acct)
	if n == 1 {
		return acct
	}
	return ""
}

func (h *Handler) metaCampaignURL(ctx context.Context, ws uuid.UUID, campaignID string) string {
	if campaignID == "" {
		return ""
	}
	return adsManagerURL("campaigns", h.metaCampaignAccount(ctx, ws, campaignID), campaignID)
}

func (h *Handler) metaAdURL(ctx context.Context, ws uuid.UUID, campaignID, adID string) string {
	if adID == "" {
		return ""
	}
	return adsManagerURL("ads", h.metaCampaignAccount(ctx, ws, campaignID), adID)
}

// metaSaveAdAccounts keeps the ad accounts the person shared, with their token. Returns how many.
func (h *Handler) metaSaveAdAccounts(ctx context.Context, st *metaState, userToken string, expires time.Time) int {
	out, err := metaCall(ctx, http.MethodGet, "me/adaccounts?fields=account_id,name,currency,account_status,business{name}&limit=100", userToken)
	if err != nil {
		return 0
	}
	enc, err := shared.Encrypt(h.cfg.EncryptionKey, []byte(userToken))
	if err != nil {
		return 0
	}
	data, _ := out["data"].([]any)
	n := 0
	for _, d := range data {
		a, _ := d.(map[string]any)
		id, _ := a["account_id"].(string)
		if id == "" {
			continue
		}
		name, _ := a["name"].(string)
		cur, _ := a["currency"].(string)
		status, _ := a["account_status"].(float64)
		biz := ""
		if b, ok := a["business"].(map[string]any); ok {
			biz, _ = b["name"].(string)
		}
		if _, err := h.store.Pool.Exec(ctx, `INSERT INTO crm.meta_ad_accounts (workspace_id, account_id, name, currency, account_status, business_name, token_enc, token_expires, connected_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			ON CONFLICT (workspace_id, account_id) DO UPDATE SET name = EXCLUDED.name, currency = EXCLUDED.currency, account_status = EXCLUDED.account_status,
			  business_name = EXCLUDED.business_name, token_enc = EXCLUDED.token_enc, token_expires = EXCLUDED.token_expires, connected_by = EXCLUDED.connected_by,
			  last_error = '', updated_at = now()`, st.WS, id, name, cur, int(status), biz, enc, expires, st.Me); err == nil {
			n++
		}
	}
	if n > 0 {
		metaCampCache.Range(func(k, _ any) bool {
			if strings.HasPrefix(k.(string), st.WS.String()+"|") {
				metaCampCache.Delete(k)
			}
			return true
		})
		wsID := st.WS
		_ = shared.WriteAudit(ctx, h.store.Pool, shared.AuditEvent{WorkspaceID: &wsID, ActorID: &st.Me, Action: "meta_leads.ad_accounts_connected", EntityType: "meta_ad_account", After: map[string]any{"count": n}})
	}
	return n
}

type metaAdAccount struct {
	ID, Name, Currency, Business, Token, Error string
	Status                                     int
	Expires                                    *time.Time
}

func (h *Handler) metaAdAccounts(ctx context.Context, ws uuid.UUID) ([]*metaAdAccount, error) {
	rows, err := h.store.Pool.Query(ctx, `SELECT account_id, name, currency, account_status, business_name, token_enc, token_expires, last_error
		FROM crm.meta_ad_accounts WHERE workspace_id = $1 ORDER BY name`, ws)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*metaAdAccount
	for rows.Next() {
		a := &metaAdAccount{}
		var enc []byte
		if err := rows.Scan(&a.ID, &a.Name, &a.Currency, &a.Status, &a.Business, &enc, &a.Expires, &a.Error); err != nil {
			return nil, err
		}
		if tok, err := shared.Decrypt(h.cfg.EncryptionKey, enc); err == nil {
			a.Token = string(tok)
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// metaRange turns the page's range into Meta's date preset and the start for the CRM's own counts.
func metaRange(v string) (key, preset string, since time.Time) {
	now := time.Now()
	switch v {
	case "today":
		y, m, d := now.Date()
		return v, "today", time.Date(y, m, d, 0, 0, 0, 0, now.Location())
	case "7d":
		return v, "last_7d", now.AddDate(0, 0, -7)
	case "90d":
		return v, "last_90d", now.AddDate(0, 0, -90)
	case "all":
		return v, "maximum", time.Time{}
	default:
		return "30d", "last_30d", now.AddDate(0, 0, -30)
	}
}

func num(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case string:
		f, _ := strconv.ParseFloat(x, 64)
		return f
	}
	return 0
}

// metaLeadActions is Meta's lead count from an insights row's actions.
func metaLeadActions(row map[string]any) float64 {
	acts, _ := row["actions"].([]any)
	best := 0.0
	for _, a := range acts {
		m, _ := a.(map[string]any)
		t, _ := m["action_type"].(string)
		if t == "lead" || t == "onsite_conversion.lead_grouped" || t == "leadgen_grouped" || t == "leadgen.other" {
			best = math.Max(best, num(m["value"]))
		}
	}
	return best
}

type metaStats struct {
	Spend       float64 `json:"spend"`
	Impressions float64 `json:"impressions"`
	Reach       float64 `json:"reach"`
	Clicks      float64 `json:"clicks"`
	MetaLeads   float64 `json:"metaLeads"`
	CostPerLead float64 `json:"costPerLead"`
	CRMLeads    int     `json:"crmLeads"`
	Converted   int     `json:"converted"`
}

func (s *metaStats) fromInsights(row map[string]any) {
	s.Spend = num(row["spend"])
	s.Impressions = num(row["impressions"])
	s.Reach = num(row["reach"])
	s.Clicks = num(row["clicks"])
	s.MetaLeads = metaLeadActions(row)
}

func (s *metaStats) finish() {
	if s.MetaLeads > 0 {
		s.CostPerLead = math.Round(s.Spend/s.MetaLeads*100) / 100
	} else if s.CRMLeads > 0 && s.Spend > 0 {
		s.CostPerLead = math.Round(s.Spend/float64(s.CRMLeads)*100) / 100
	}
}

type metaCampaignView struct {
	metaStats
	ID              string     `json:"id"`
	Name            string     `json:"name"`
	AccountID       string     `json:"accountId"`
	AccountName     string     `json:"accountName"`
	Currency        string     `json:"currency"`
	Objective       string     `json:"objective"`
	Status          string     `json:"status"`
	EffectiveStatus string     `json:"effectiveStatus"`
	DailyBudget     float64    `json:"dailyBudget"`
	LifetimeBudget  float64    `json:"lifetimeBudget"`
	StartTime       string     `json:"startTime"`
	StopTime        string     `json:"stopTime"`
	LastLeadAt      *time.Time `json:"lastLeadAt"`
	FromLeadsOnly   bool       `json:"fromLeadsOnly"`
	URL             string     `json:"url"`
}

type metaCached struct {
	at   time.Time
	data map[string]any
}

var metaCampCache sync.Map

const campaignFields = "id,name,objective,status,effective_status,daily_budget,lifetime_budget,start_time,stop_time,account_id"

func (c *metaCampaignView) fromCampaign(m map[string]any, a *metaAdAccount) {
	c.ID, _ = m["id"].(string)
	c.Name, _ = m["name"].(string)
	c.Objective, _ = m["objective"].(string)
	c.Status, _ = m["status"].(string)
	c.EffectiveStatus, _ = m["effective_status"].(string)
	c.DailyBudget = num(m["daily_budget"]) / 100
	c.LifetimeBudget = num(m["lifetime_budget"]) / 100
	c.StartTime, _ = m["start_time"].(string)
	c.StopTime, _ = m["stop_time"].(string)
	c.AccountID, c.AccountName, c.Currency = a.ID, a.Name, a.Currency
	c.URL = adsManagerURL("campaigns", a.ID, c.ID)
}

// crmCampaignCounts: per campaign, the leads it brought into the CRM since a moment and how many were converted.
func (h *Handler) crmCampaignCounts(ctx context.Context, ws uuid.UUID, since time.Time, campaignID string) map[string]*metaCampaignView {
	out := map[string]*metaCampaignView{}
	rows, err := h.store.Pool.Query(ctx, `SELECT e.campaign_id, max(e.campaign), count(*), count(*) FILTER (WHERE l.status = 'converted'), max(e.received_at)
		FROM crm.meta_lead_events e LEFT JOIN crm.leads l ON l.id = e.lead_id
		WHERE e.workspace_id = $1 AND e.status = 'done' AND e.campaign_id <> '' AND e.received_at >= $2 AND ($3 = '' OR e.campaign_id = $3)
		GROUP BY e.campaign_id`, ws, since, campaignID)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		c := &metaCampaignView{}
		var last time.Time
		if rows.Scan(&c.ID, &c.Name, &c.CRMLeads, &c.Converted, &last) == nil {
			c.LastLeadAt = &last
			out[c.ID] = c
		}
	}
	return out
}

func (h *Handler) metaAccountError(ctx context.Context, ws uuid.UUID, a *metaAdAccount, err error) {
	a.Error = ""
	if err != nil {
		a.Error = err.Error()
	}
	_, _ = h.store.Pool.Exec(ctx, `UPDATE crm.meta_ad_accounts SET last_error = $3, updated_at = now() WHERE workspace_id = $1 AND account_id = $2`, ws, a.ID, a.Error)
}

func accountView(a *metaAdAccount) map[string]any {
	return map[string]any{"id": a.ID, "name": a.Name, "currency": a.Currency, "status": a.Status, "business": a.Business,
		"error": a.Error, "expiresAt": a.Expires, "url": adsManagerURL("campaigns", a.ID, "")}
}

// GET /meta-leads/campaigns?range=today|7d|30d|90d|all[&refresh=1]
func (h *Handler) handleMetaCampaigns(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	if !canEditBusiness(sc) {
		shared.WriteError(w, r, errForbidden)
		return
	}
	ctx := r.Context()
	rng, preset, since := metaRange(r.URL.Query().Get("range"))
	key := sc.WS.String() + "|" + rng
	if v, ok := metaCampCache.Load(key); ok && r.URL.Query().Get("refresh") == "" {
		if c := v.(metaCached); time.Since(c.at) < 3*time.Minute {
			shared.WriteJSON(w, http.StatusOK, c.data)
			return
		}
	}
	accounts, err := h.metaAdAccounts(ctx, sc.WS)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	crm := h.crmCampaignCounts(ctx, sc.WS, since, "")
	camps := map[string]*metaCampaignView{}
	accViews := []map[string]any{}
	currency := ""
	for _, a := range accounts {
		if currency == "" {
			currency = a.Currency
		}
		list, err := metaCall(ctx, http.MethodGet, "act_"+a.ID+"/campaigns?fields="+campaignFields+"&limit=200", a.Token)
		if err != nil {
			h.metaAccountError(ctx, sc.WS, a, err)
			accViews = append(accViews, accountView(a))
			continue
		}
		data, _ := list["data"].([]any)
		for _, d := range data {
			m, _ := d.(map[string]any)
			c := &metaCampaignView{}
			c.fromCampaign(m, a)
			if c.ID != "" {
				camps[c.ID] = c
				metaCampAccount.Store(sc.WS.String()+"|"+c.ID, a.ID)
			}
		}
		ins, err := metaCall(ctx, http.MethodGet, "act_"+a.ID+"/insights?level=campaign&date_preset="+preset+"&fields=campaign_id,spend,impressions,reach,clicks,actions&limit=500", a.Token)
		if err == nil {
			rows, _ := ins["data"].([]any)
			for _, d := range rows {
				m, _ := d.(map[string]any)
				id, _ := m["campaign_id"].(string)
				if c := camps[id]; c != nil {
					c.fromInsights(m)
				}
			}
		}
		h.metaAccountError(ctx, sc.WS, a, nil)
		accViews = append(accViews, accountView(a))
	}
	// The CRM's own numbers, and campaigns known only from their leads.
	for id, k := range crm {
		c := camps[id]
		if c == nil {
			k.FromLeadsOnly = true
			k.Currency = currency
			k.URL = h.metaCampaignURL(ctx, sc.WS, id)
			camps[id] = k
			continue
		}
		c.CRMLeads, c.Converted, c.LastLeadAt = k.CRMLeads, k.Converted, k.LastLeadAt
	}
	list := make([]*metaCampaignView, 0, len(camps))
	total := metaStats{}
	active := 0
	for _, c := range camps {
		c.finish()
		list = append(list, c)
		total.Spend += c.Spend
		total.Impressions += c.Impressions
		total.Reach += c.Reach
		total.Clicks += c.Clicks
		total.MetaLeads += c.MetaLeads
		total.CRMLeads += c.CRMLeads
		total.Converted += c.Converted
		if c.EffectiveStatus == "ACTIVE" {
			active++
		}
	}
	total.finish()
	rank := func(c *metaCampaignView) int {
		switch c.EffectiveStatus {
		case "ACTIVE":
			return 0
		case "", "IN_PROCESS", "WITH_ISSUES", "PENDING_REVIEW":
			return 1
		}
		return 2
	}
	sort.SliceStable(list, func(i, j int) bool {
		if rank(list[i]) != rank(list[j]) {
			return rank(list[i]) < rank(list[j])
		}
		if list[i].Spend != list[j].Spend {
			return list[i].Spend > list[j].Spend
		}
		return list[i].CRMLeads > list[j].CRMLeads
	})
	out := map[string]any{"range": rng, "accounts": accViews, "campaigns": list, "totals": total, "active": active, "currency": currency,
		"fetchedAt": time.Now(), "adsManagerUrl": adsManager + "campaigns"}
	metaCampCache.Store(key, metaCached{at: time.Now(), data: out})
	shared.WriteJSON(w, http.StatusOK, out)
}

// GET /meta-leads/campaigns/{campaignId}?range= — one campaign: its ads, day by day, and its leads.
func (h *Handler) handleMetaCampaign(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	if !canEditBusiness(sc) {
		shared.WriteError(w, r, errForbidden)
		return
	}
	ctx := r.Context()
	id := chi.URLParam(r, "campaignId")
	if strings.Trim(id, "0123456789") != "" || id == "" {
		shared.WriteError(w, r, shared.NotFound("meta_campaign_not_found"))
		return
	}
	rng, preset, since := metaRange(r.URL.Query().Get("range"))
	accounts, err := h.metaAdAccounts(ctx, sc.WS)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	var camp *metaCampaignView
	var acct *metaAdAccount
	for _, a := range accounts {
		m, err := metaCall(ctx, http.MethodGet, id+"?fields="+campaignFields, a.Token)
		if err != nil {
			continue
		}
		if got, _ := m["account_id"].(string); got == a.ID {
			camp = &metaCampaignView{}
			camp.fromCampaign(m, a)
			acct = a
			break
		}
	}
	crm := h.crmCampaignCounts(ctx, sc.WS, since, id)
	if camp == nil {
		k := crm[id]
		if k == nil {
			// Known from leads outside the range?
			var name string
			if err := h.store.Pool.QueryRow(ctx, `SELECT campaign FROM crm.meta_lead_events WHERE workspace_id = $1 AND campaign_id = $2 LIMIT 1`, sc.WS, id).Scan(&name); err != nil {
				shared.WriteError(w, r, shared.NotFound("meta_campaign_not_found"))
				return
			}
			k = &metaCampaignView{ID: id, Name: name}
		}
		camp = k
		camp.FromLeadsOnly = true
		camp.URL = h.metaCampaignURL(ctx, sc.WS, id)
	} else if k := crm[id]; k != nil {
		camp.CRMLeads, camp.Converted, camp.LastLeadAt = k.CRMLeads, k.Converted, k.LastLeadAt
	}
	ads := []map[string]any{}
	days := []map[string]any{}
	if acct != nil {
		statuses := map[string]map[string]any{}
		if out, err := metaCall(ctx, http.MethodGet, id+"/ads?fields=id,name,effective_status,adset{name}&limit=100", acct.Token); err == nil {
			data, _ := out["data"].([]any)
			for _, d := range data {
				m, _ := d.(map[string]any)
				adID, _ := m["id"].(string)
				adset := ""
				if s, ok := m["adset"].(map[string]any); ok {
					adset, _ = s["name"].(string)
				}
				statuses[adID] = map[string]any{"id": adID, "name": m["name"], "status": m["effective_status"], "adSet": adset, "url": adsManagerURL("ads", acct.ID, adID)}
			}
		}
		if out, err := metaCall(ctx, http.MethodGet, id+"/insights?level=ad&date_preset="+preset+"&fields=ad_id,ad_name,adset_name,spend,impressions,reach,clicks,actions&limit=200", acct.Token); err == nil {
			data, _ := out["data"].([]any)
			for _, d := range data {
				m, _ := d.(map[string]any)
				adID, _ := m["ad_id"].(string)
				v := statuses[adID]
				if v == nil {
					v = map[string]any{"id": adID, "name": m["ad_name"], "adSet": m["adset_name"], "url": adsManagerURL("ads", acct.ID, adID)}
					statuses[adID] = v
				}
				s := metaStats{}
				s.fromInsights(m)
				s.finish()
				v["stats"] = s
			}
		}
		if out, err := metaCall(ctx, http.MethodGet, id+"/insights?time_increment=1&date_preset="+preset+"&fields=spend,impressions,reach,clicks,actions&limit=120", acct.Token); err == nil {
			data, _ := out["data"].([]any)
			for _, d := range data {
				m, _ := d.(map[string]any)
				days = append(days, map[string]any{"date": m["date_start"], "spend": num(m["spend"]), "impressions": num(m["impressions"]), "clicks": num(m["clicks"]), "leads": metaLeadActions(m)})
			}
		}
		if out, err := metaCall(ctx, http.MethodGet, id+"/insights?date_preset="+preset+"&fields=spend,impressions,reach,clicks,actions", acct.Token); err == nil {
			if data, _ := out["data"].([]any); len(data) > 0 {
				m, _ := data[0].(map[string]any)
				camp.fromInsights(m)
			}
		}
		for _, v := range statuses {
			ads = append(ads, v)
		}
		sort.Slice(ads, func(i, j int) bool { return fmt.Sprint(ads[i]["name"]) < fmt.Sprint(ads[j]["name"]) })
	}
	// Ads that brought leads, from the leads themselves (no ad account shared).
	leads := []map[string]any{}
	rows, err := h.store.Pool.Query(ctx, `SELECT e.lead_id, e.name, e.ad_name, e.ad_id, e.platform, e.received_at, COALESCE(l.status, ''), COALESCE(i.display_name, '')
		FROM crm.meta_lead_events e LEFT JOIN crm.leads l ON l.id = e.lead_id LEFT JOIN crm.identities i ON i.id = l.owner_id
		WHERE e.workspace_id = $1 AND e.campaign_id = $2 AND e.status = 'done' AND e.received_at >= $3 ORDER BY e.received_at DESC LIMIT 100`, sc.WS, id, since)
	if err == nil {
		for rows.Next() {
			var leadID *uuid.UUID
			var name, ad, adID, platform, status, owner string
			var at time.Time
			if rows.Scan(&leadID, &name, &ad, &adID, &platform, &at, &status, &owner) == nil {
				leads = append(leads, map[string]any{"leadId": leadID, "name": name, "ad": ad, "adId": adID, "platform": platform, "receivedAt": at, "status": status, "owner": owner})
			}
		}
		rows.Close()
	}
	camp.finish()
	shared.WriteJSON(w, http.StatusOK, map[string]any{"range": rng, "campaign": camp, "ads": ads, "days": days, "leads": leads})
}

// PUT /meta-leads/forms/{formId}/item {object, id, label} — the bike / product a form is about.
func (h *Handler) handleMetaFormItem(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	if !canEditBusiness(sc) {
		shared.WriteError(w, r, errForbidden)
		return
	}
	var in struct {
		Object string `json:"object"`
		ID     string `json:"id"`
		Label  string `json:"label"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<12)).Decode(&in); err != nil {
		shared.WriteError(w, r, shared.Validation(map[string]string{"id": "Choose a product."}))
		return
	}
	if in.ID == "" {
		in.Object, in.Label = "", ""
	} else if in.Object != "products" && in.Object != "catalog_items" {
		shared.WriteError(w, r, shared.Validation(map[string]string{"id": "Choose a product."}))
		return
	} else if _, err := uuid.Parse(in.ID); err != nil {
		shared.WriteError(w, r, shared.Validation(map[string]string{"id": "Choose a product."}))
		return
	}
	if len(in.Label) > 200 {
		in.Label = in.Label[:200]
	}
	tag, err := h.store.Pool.Exec(r.Context(), `UPDATE crm.meta_lead_forms SET item_object = $3, item_id = $4, item_label = $5 WHERE form_id = $1 AND workspace_id = $2`,
		chi.URLParam(r, "formId"), sc.WS, in.Object, in.ID, strings.TrimSpace(in.Label))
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

// DELETE /meta-leads/ad-accounts/{accountId} — stop showing this ad account's campaigns.
func (h *Handler) handleMetaAdAccountRemove(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	if !canEditBusiness(sc) {
		shared.WriteError(w, r, errForbidden)
		return
	}
	tag, err := h.store.Pool.Exec(r.Context(), `DELETE FROM crm.meta_ad_accounts WHERE workspace_id = $1 AND account_id = $2`, sc.WS, chi.URLParam(r, "accountId"))
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		shared.WriteError(w, r, shared.NotFound("meta_ad_account_not_found"))
		return
	}
	metaCampCache.Range(func(k, _ any) bool {
		if strings.HasPrefix(k.(string), sc.WS.String()+"|") {
			metaCampCache.Delete(k)
		}
		return true
	})
	_ = shared.WriteAudit(r.Context(), h.store.Pool, audit(r, sc.WS, "meta_leads.ad_account_removed", "meta_ad_account", nil, map[string]any{"account": chi.URLParam(r, "accountId")}, nil))
	shared.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// fieldLabel is a field's label in the object, or its key.
func fieldLabel(spec *objectSpec, key string) string {
	for _, f := range spec.Fields {
		if f.Key == key {
			return f.Label
		}
	}
	return key
}
