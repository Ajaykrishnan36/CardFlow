package e2e

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeLeadsGraph stands in for Meta for lead ads: one Page, one form, leads by id.
type fakeLeadsGraph struct {
	mu         sync.Mutex
	subscribed bool
	leads      map[string]map[string]any
}

const fakePageToken = "page-token-sakthi-0001"

func (f *fakeLeadsGraph) handler(t *testing.T) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/v23.0/")
		auth := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		ok := func(v any) { _ = json.NewEncoder(w).Encode(v) }
		fail := func(msg string) {
			w.WriteHeader(400)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": 190, "message": msg}})
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		switch {
		case path == "oauth/access_token" && r.URL.Query().Get("code") == "good-code":
			ok(map[string]any{"access_token": "short-user-token"})
		case path == "oauth/access_token" && r.URL.Query().Get("fb_exchange_token") != "":
			ok(map[string]any{"access_token": "long-user-token"})
		case path == "oauth/access_token":
			fail("Invalid verification code")
		case path == "me/accounts":
			if auth != "long-user-token" {
				fail("bad user token")
				return
			}
			ok(map[string]any{"data": []any{map[string]any{"id": "5550001", "name": "Sakthi Hero Page", "access_token": fakePageToken}}})
		// The ad account shared with the sign-in (D-213).
		case auth == "long-user-token" && path == "me/adaccounts":
			ok(map[string]any{"data": []any{map[string]any{"account_id": "777", "name": "Sakthi Ads", "currency": "INR", "account_status": 1}}})
		case auth == "long-user-token" && path == "act_777/campaigns":
			ok(map[string]any{"data": []any{
				map[string]any{"id": "120000111", "name": "New Year Glamour", "objective": "OUTCOME_LEADS", "effective_status": "ACTIVE", "status": "ACTIVE", "daily_budget": "50000", "account_id": "777"},
				map[string]any{"id": "120000222", "name": "Old Splendor", "objective": "OUTCOME_LEADS", "effective_status": "PAUSED", "status": "PAUSED", "account_id": "777"},
			}})
		case auth == "long-user-token" && path == "act_777/insights":
			ok(map[string]any{"data": []any{map[string]any{"campaign_id": "120000111", "spend": "1500.50", "impressions": "20000", "reach": "9000", "clicks": "410",
				"actions": []any{map[string]any{"action_type": "lead", "value": "6"}, map[string]any{"action_type": "link_click", "value": "400"}}}}})
		case auth == "long-user-token" && path == "120000111":
			ok(map[string]any{"id": "120000111", "name": "New Year Glamour", "effective_status": "ACTIVE", "account_id": "777"})
		case auth == "long-user-token" && path == "120000111/ads":
			ok(map[string]any{"data": []any{map[string]any{"id": "ad9", "name": "Glamour reel", "effective_status": "ACTIVE", "adset": map[string]any{"name": "Coimbatore 18-35"}}}})
		case auth == "long-user-token" && path == "120000111/insights":
			ok(map[string]any{"data": []any{map[string]any{"ad_id": "ad9", "date_start": "2026-12-30", "spend": "700", "reach": "4000", "clicks": "200", "actions": []any{map[string]any{"action_type": "lead", "value": "3"}}}}})
		case auth != fakePageToken:
			fail("Invalid OAuth access token")
		case path == "5550001/subscribed_apps":
			f.subscribed = r.Method == http.MethodPost
			ok(map[string]any{"success": true})
		case path == "5550001/leadgen_forms":
			ok(map[string]any{"data": []any{map[string]any{"id": "form77", "name": "Glamour test ride", "status": "ACTIVE"}}})
		case path == "form77/leads":
			var data []any
			for id := range f.leads {
				data = append(data, map[string]any{"id": id})
			}
			ok(map[string]any{"data": data})
		default:
			if l, found := f.leads[path]; found {
				ok(l)
				return
			}
			fail("unknown object " + path)
		}
	})
}

func (f *fakeLeadsGraph) add(id, name, phone, platform string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.leads[id] = map[string]any{"id": id, "created_time": "2026-12-31T10:00:00+0000", "form_id": "form77", "platform": platform,
		"campaign_name": "New Year Glamour", "campaign_id": "120000111", "ad_id": "ad9", "ad_name": "Glamour reel", "adset_name": "Coimbatore 18-35",
		"field_data": []any{
			map[string]any{"name": "full_name", "values": []any{name}},
			map[string]any{"name": "phone_number", "values": []any{phone}},
			map[string]any{"name": "city", "values": []any{"Coimbatore"}},
			map[string]any{"name": "which_bike_are_you_looking_for?", "values": []any{"Glamour 125"}},
		}}
}

// Facebook & Instagram lead ads (D-212): connect a Page through Facebook sign-in, leads arrive
// by webhook with their source, campaign and form; the same number adds to the lead; the
// catch-up check finds what the webhook missed; another business can't take the Page.
func TestMetaLeadAds(t *testing.T) {
	fake := &fakeLeadsGraph{leads: map[string]map[string]any{}}
	srv := httptest.NewServer(fake.handler(t))
	defer srv.Close()
	const secret = "test-app-secret-leads"
	for k, v := range map[string]string{"WHATSAPP_GRAPH_URL": srv.URL, "WHATSAPP_GRAPH_VERSION": "v23.0", "META_APP_SECRET": secret, "META_APP_ID": "1234567890",
		"META_LEADS_CONFIG_ID": "999888777", "META_VERIFY_TOKEN": "leads-verify-1"} {
		old, had := os.LookupEnv(k)
		_ = os.Setenv(k, v)
		defer func(k, old string, had bool) {
			if had {
				_ = os.Setenv(k, old)
			} else {
				_ = os.Unsetenv(k)
			}
		}(k, old, had)
	}
	boss := signIn(t, freshPhone(), "Leads Owner")
	ws := newBusiness(t, boss, "Lead Ads Motors")
	other := signIn(t, freshPhone(), "Other Owner")
	wsB := newBusiness(t, other, "Other Motors")
	a, b := crmAPI+"/w/"+ws, crmAPI+"/w/"+wsB

	// Meta checks the webhook address.
	res, err := http.Get(baseURL + crmAPI + "/public/meta/webhook?hub.mode=subscribe&hub.verify_token=leads-verify-1&hub.challenge=77")
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("webhook verification: %v %v", err, res)
	}
	res.Body.Close()

	st := call(t, "GET", a+"/meta-leads", boss, nil)
	want(t, st, 200, "status")
	if st.at("ready") != true || len(st.list("pages")) != 0 || st.at("canEdit") != true {
		t.Fatalf("ready, nothing connected: %s", st.Raw)
	}
	// "Connect Facebook" gives Meta's sign-in address with our app, configuration and a sealed state.
	con := call(t, "POST", a+"/meta-leads/connect", boss, map[string]any{"back": "/" + ws + "/settings/meta-leads"})
	want(t, con, 200, "connect url")
	u, _ := url.Parse(con.str("url"))
	if u.Host != "www.facebook.com" || u.Query().Get("config_id") != "999888777" || u.Query().Get("client_id") != "1234567890" || u.Query().Get("state") == "" {
		t.Fatalf("sign-in address: %s", con.Raw)
	}
	state := u.Query().Get("state")
	noFollow := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	back := func(q string) string {
		res, err := noFollow.Get(baseURL + crmAPI + "/public/meta/leads/callback?" + q)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.Header.Get("Location")
	}
	if loc := back("state=" + url.QueryEscape(state) + "&code=bad-code"); !strings.Contains(loc, "error=") {
		t.Fatalf("a bad code goes back with the reason: %s", loc)
	}
	if loc := back("state=forged&code=good-code"); loc != "" {
		t.Fatalf("a forged state goes nowhere: %s", loc)
	}
	if loc := back("state=" + url.QueryEscape(state) + "&code=good-code"); !strings.Contains(loc, "/"+ws+"/settings/meta-leads?connected=1") {
		t.Fatalf("connected and back on the settings page: %s", loc)
	}
	st = call(t, "GET", a+"/meta-leads", boss, nil)
	pages := st.list("pages")
	if len(pages) != 1 || strings.Contains(st.Raw, fakePageToken) {
		t.Fatalf("one Page, token never shown: %s", st.Raw)
	}
	pg := pages[0].(map[string]any)
	forms, _ := pg["forms"].([]any)
	if pg["name"] != "Sakthi Hero Page" || pg["subscribed"] != true || len(forms) != 1 {
		t.Fatalf("page subscribed with its form: %s", st.Raw)
	}

	// Another business can't take the same Page.
	con2 := call(t, "POST", b+"/meta-leads/connect", other, map[string]any{})
	u2, _ := url.Parse(con2.str("url"))
	if loc := back("state=" + url.QueryEscape(u2.Query().Get("state")) + "&code=good-code"); !strings.Contains(loc, "error=") || !strings.Contains(loc, "another+business") {
		t.Fatalf("Page already taken: %s", loc)
	}

	// A lead arrives by webhook: wrong signatures are refused, the right one saves the lead.
	fake.add("lead-001", "Murugan Selvam", "+91 98400 12345", "fb")
	body, _ := json.Marshal(map[string]any{"object": "page", "entry": []any{map[string]any{"id": "5550001", "time": 1, "changes": []any{
		map[string]any{"field": "leadgen", "value": map[string]any{"leadgen_id": "lead-001", "page_id": "5550001", "form_id": "form77", "created_time": 1}}}}}})
	post := func(sig string) int {
		req, _ := http.NewRequest("POST", baseURL+crmAPI+"/public/meta/webhook", bytes.NewReader(body))
		req.Header.Set("X-Hub-Signature-256", sig)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	if c := post("sha256=deadbeef"); c != 401 {
		t.Fatalf("unsigned webhook refused: %d", c)
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	if c := post("sha256=" + hex.EncodeToString(mac.Sum(nil))); c != 200 {
		t.Fatalf("signed webhook: %d", c)
	}
	var leadID string
	for i := 0; i < 50 && leadID == ""; i++ {
		time.Sleep(100 * time.Millisecond)
		for _, e := range call(t, "GET", a+"/meta-leads", boss, nil).list("recent") {
			m := e.(map[string]any)
			if m["id"] == "lead-001" && m["status"] == "done" {
				leadID, _ = m["leadId"].(string)
			}
		}
	}
	if leadID == "" {
		t.Fatalf("lead saved: %s", call(t, "GET", a+"/meta-leads", boss, nil).Raw)
	}
	v := get(t, boss, ws, "leads", leadID)
	if v["source"] != "facebook_ad" || v["lastName"] != "Selvam" || v["city"] != "Coimbatore" || v["adCampaign"] != "New Year Glamour" || v["adForm"] != "Glamour test ride" ||
		!strings.Contains(v["description"].(string), "Which bike are you looking for?: Glamour 125") {
		t.Fatalf("lead with source, campaign, form and the custom answer: %v", v)
	}
	// Meta sends the same lead again: nothing new.
	if c := post("sha256=" + hex.EncodeToString(mac.Sum(nil))); c != 200 {
		t.Fatalf("repeat webhook: %d", c)
	}

	// The webhook missed two leads; "Check for new leads" finds them. One is an Instagram lead
	// from the same mobile number: it adds to the lead already there.
	fake.add("lead-002", "Murugan S", "9840012345", "ig")
	fake.add("lead-003", "Priya Raman", "9790011122", "ig")
	chk := call(t, "POST", a+"/meta-leads/pages/5550001/check", boss, map[string]any{})
	want(t, chk, 200, "check now")
	if chk.at("found") != float64(2) || chk.at("leadsTotal") != float64(3) {
		t.Fatalf("two found, three in all: %s", chk.Raw)
	}
	var priya string
	for _, e := range chk.list("recent") {
		m := e.(map[string]any)
		if m["id"] == "lead-003" {
			priya, _ = m["leadId"].(string)
		}
		if m["id"] == "lead-002" && m["leadId"] != leadID {
			t.Fatalf("same number goes on the same lead: %v", m)
		}
	}
	if pv := get(t, boss, ws, "leads", priya); pv["source"] != "instagram_ad" {
		t.Fatalf("Instagram lead: %v", pv)
	}

	// Campaigns (D-213): status, budget and Meta's numbers from the shared ad account, next to
	// the leads each campaign brought into the CRM, with a link to the campaign in Ads Manager.
	cs := call(t, "GET", a+"/meta-leads/campaigns?range=all", boss, nil)
	want(t, cs, 200, "campaigns")
	camps := cs.list("campaigns")
	if len(camps) != 2 || len(cs.list("accounts")) != 1 {
		t.Fatalf("two campaigns from one ad account: %s", cs.Raw)
	}
	c0 := camps[0].(map[string]any)
	if c0["id"] != "120000111" || c0["effectiveStatus"] != "ACTIVE" || c0["spend"] != 1500.5 || c0["metaLeads"] != float64(6) || c0["crmLeads"] != float64(3) ||
		c0["dailyBudget"] != float64(500) || !strings.Contains(c0["url"].(string), "selected_campaign_ids=120000111") || !strings.Contains(c0["url"].(string), "act=777") {
		t.Fatalf("running campaign first, with its numbers and Ads Manager link: %v", c0)
	}
	if c1 := camps[1].(map[string]any); c1["effectiveStatus"] != "PAUSED" || c1["crmLeads"] != float64(0) {
		t.Fatalf("paused campaign: %v", c1)
	}
	for _, e := range call(t, "GET", a+"/meta-leads", boss, nil).list("recent") {
		if m := e.(map[string]any); !strings.Contains(m["campaignUrl"].(string), "selected_campaign_ids=120000111") {
			t.Fatalf("each lead links to its campaign: %v", m)
		}
	}
	cd := call(t, "GET", a+"/meta-leads/campaigns/120000111?range=all", boss, nil)
	want(t, cd, 200, "one campaign")
	if len(cd.list("ads")) != 1 || len(cd.list("leads")) != 3 {
		t.Fatalf("its ads and its leads: %s", cd.Raw)
	}
	// The other business signed in with the same Facebook login, so it may see that ad
	// account's campaigns — but never this business's leads.
	if r := call(t, "GET", b+"/meta-leads/campaigns/120000111?range=all", other, nil); r.Status == 200 && len(r.list("leads")) != 0 {
		t.Fatalf("another business sees no leads of ours: %s", r.Raw)
	}
	for _, c := range call(t, "GET", b+"/meta-leads/campaigns?range=all", other, nil).list("campaigns") {
		if c.(map[string]any)["crmLeads"] != float64(0) {
			t.Fatalf("another business's CRM numbers are its own: %v", c)
		}
	}
	// The bike / product a form is about: only a real product id is taken; clearing works.
	if r := call(t, "PUT", a+"/meta-leads/forms/form77/item", boss, map[string]any{"object": "accounts", "id": "x"}); r.Status != 422 {
		t.Fatalf("bad product refused: %d", r.Status)
	}
	want(t, call(t, "PUT", a+"/meta-leads/forms/form77/item", boss, map[string]any{"id": ""}), 200, "clear the form's product")

	// Meta's testing tool sends placeholders ("<test lead: dummy data for phone_number>"):
	// the lead is still saved, with what was sent kept in its description.
	fake.add("lead-004", "<test lead: dummy data for full_name>", "<test lead: dummy data for phone_number>", "fb")
	chk = call(t, "POST", a+"/meta-leads/pages/5550001/check", boss, map[string]any{})
	if chk.at("found") != float64(1) {
		t.Fatalf("placeholder lead found: %s", chk.Raw)
	}
	for _, e := range chk.list("recent") {
		if m := e.(map[string]any); m["id"] == "lead-004" {
			if m["status"] != "done" {
				t.Fatalf("placeholder lead saved: %v", m)
			}
			if d := get(t, boss, ws, "leads", m["leadId"].(string)); !strings.Contains(fmt.Sprint(d["description"]), "dummy data for phone_number") {
				t.Fatalf("what was sent is kept: %v", d)
			}
		}
	}

	// The other business sees none of it and can't touch the Page.
	if s := call(t, "GET", b+"/meta-leads", other, nil); len(s.list("pages")) != 0 || len(s.list("recent")) != 0 {
		t.Fatalf("kept apart: %s", s.Raw)
	}
	if r := call(t, "DELETE", b+"/meta-leads/pages/5550001", other, nil); r.Status != 404 {
		t.Fatalf("another business can't disconnect: %d", r.Status)
	}
	// Disconnect stops the Page's alerts.
	want(t, call(t, "DELETE", a+"/meta-leads/pages/5550001", boss, nil), 200, "disconnect")
	if fake.subscribed {
		t.Fatal("alerts turned off at Meta")
	}
}
