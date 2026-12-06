package e2e

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"net/textproto"
	"strings"
	"testing"
	"time"
)

// Phone layout v2 (D-193): the role Homes' data, search by phone and vehicle number, monthly
// targets and product photo covers.
func TestMobileHome(t *testing.T) {
	boss := signIn(t, freshPhone(), "Showroom Owner")
	made := call(t, "POST", crmAPI+"/businesses", boss, map[string]any{"name": "Pulse Motors", "industry": "Automotive", "businessType": "Bike"})
	want(t, made, 201, "create the bike showroom")
	ws := made.str("business", "code")
	base := crmAPI + "/w/" + ws
	staff := func(name, role string) (string, string) {
		phone := freshPhone()
		want(t, call(t, "POST", base+"/admin/members", boss, map[string]any{"displayName": name, "phone": phone, "roleKey": role}), 201, "add "+name)
		in := signInAt(t, phone, ws)
		want(t, in, 200, name+" signs in")
		tok := in.str("token")
		return tok, call(t, "GET", crmAPI+"/me", tok, nil).str("identity", "id")
	}
	sales, salesID := staff("Vignesh Sales", "SALES_STAFF")
	service, _ := staff("Manoj Service", "SERVICE_STAFF")

	// Two leads brought by the sales person, one by the owner.
	create(t, sales, ws, "leads", map[string]any{"lastName": "Ravi Kumar", "mobile": "+91 98401 23456"})
	create(t, sales, ws, "leads", map[string]any{"lastName": "Meena S", "mobile": "9840099999"})
	create(t, boss, ws, "leads", map[string]any{"lastName": "Walk-in", "mobile": "9000011111"})

	// Sales staff: their own numbers only — no business money, no team list.
	s := call(t, "GET", base+"/mobile/home?range=month", sales, nil)
	want(t, s, 200, "sales staff Home")
	if got := s.at("mine", "leads"); got == nil || got.([]any)[0].(float64) != 2 {
		t.Fatalf("sales staff brought 2 leads this month: %v", got)
	}
	if s.at("metrics") != nil || s.at("team") != nil || s.at("manager") != false {
		t.Fatalf("staff must not get the business numbers or the team: %s", truncate(s.Raw, 400))
	}

	// The owner: the whole business, the team, unassigned leads.
	o := call(t, "GET", base+"/mobile/home?range=month", boss, nil)
	want(t, o, 200, "owner Home")
	if got := o.at("metrics", "newLeads"); got == nil || got.([]any)[0].(float64) != 3 {
		t.Fatalf("3 new leads in the business: %s", truncate(o.Raw, 400))
	}
	found := false
	for _, m := range o.list("team") {
		x := m.(map[string]any)
		if x["id"] == salesID && num2(x["leads"]) == 2 {
			found = true
		}
	}
	if !found {
		t.Fatalf("the team shows Vignesh with 2 leads: %s", truncate(o.Raw, 600))
	}
	for _, r := range []string{"today", "last_month", "year"} {
		want(t, call(t, "GET", base+"/mobile/home?range="+r, boss, nil), 200, "range "+r)
	}

	// Search finds a phone number however it is typed, and a vehicle number with or without spaces.
	for _, q := range []string{"9840123456", "98401 23456", "+919840123456"} {
		res := call(t, "GET", base+"/search?q="+url.QueryEscape(q)+"&limit=5", boss, nil)
		if !strings.Contains(res.Raw, "Ravi Kumar") {
			t.Fatalf("search %q finds Ravi Kumar: %s", q, truncate(res.Raw, 300))
		}
	}
	create(t, boss, ws, "assets", map[string]any{"name": "Splendor+ Black", "registrationNumber": "TN09AB1234"})
	if res := call(t, "GET", base+"/search?q=TN%2009%20AB%201234&limit=5", boss, nil); !strings.Contains(res.Raw, "Splendor+ Black") {
		t.Fatalf("vehicle number with spaces: %s", truncate(res.Raw, 300))
	}

	// Targets: only the owner or an admin sets one; the sales Home then shows it.
	month := time.Now().In(time.FixedZone("IST", 19800)).Format("2006-01")
	want(t, call(t, "PUT", base+"/mobile/targets", sales, map[string]any{"memberId": salesID, "month": month, "units": 99}), 403, "staff can't set targets")
	mustRefuse(t, "a month is needed", call(t, "PUT", base+"/mobile/targets", boss, map[string]any{"memberId": salesID, "month": "Dec", "units": 20}), "month")
	want(t, call(t, "PUT", base+"/mobile/targets", boss, map[string]any{"memberId": salesID, "month": month, "units": 20}), 200, "set a target")
	if s := call(t, "GET", base+"/mobile/home", sales, nil); num2(s.at("mine", "target", "units")) != 20 {
		t.Fatalf("target 20 on the sales Home: %s", truncate(s.Raw, 300))
	}

	// Service staff: their own job cards for today.
	job := create(t, service, ws, "work_orders", map[string]any{"name": "General service", "scheduledStart": time.Now().UTC().Format(time.RFC3339)})
	j := call(t, "GET", base+"/mobile/home", service, nil)
	want(t, j, 200, "service Home")
	if num2(j.at("jobs", "assigned")) < 1 || !strings.Contains(j.Raw, job) {
		t.Fatalf("the job card is on the service Home: %s", truncate(j.Raw, 400))
	}
	want(t, edit(t, service, ws, "work_orders", job, map[string]any{"status": "in_progress"}), 200, "start the job")
	if j := call(t, "GET", base+"/mobile/home", service, nil); num2(j.at("jobs", "now")) != 1 {
		t.Fatalf("one job in the bay now: %s", truncate(j.Raw, 300))
	}

	// Product photos: the first image is the cover.
	bike := create(t, boss, ws, "catalog_items", map[string]any{"name": "Splendor+ XTEC", "unitPrice": 79911})
	if m := call(t, "GET", base+"/crm/meta/catalog_items", boss, nil); !strings.Contains(m.Raw, `"photos"`) {
		t.Fatal("products have a Photos field")
	}
	photo := uploadImage(t, boss, base+"/crm/catalog_items/"+bike+"/files", "photos")
	c := call(t, "GET", base+"/mobile/covers?object=catalog_items&ids="+bike, sales, nil)
	want(t, c, 200, "covers")
	if c.str("data", bike) != photo {
		t.Fatalf("cover of the bike: %s", c.Raw)
	}
	want(t, call(t, "GET", base+"/mobile/covers?object=leads&ids="+bike, boss, nil), 403, "covers only for product-like lists")
}

// uploadImage attaches a tiny PNG to a record's field and returns the file id.
func uploadImage(t *testing.T, token, path, field string) string {
	t.Helper()
	png := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0, 0, 13, 'I', 'H', 'D', 'R', 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89,
		0, 0, 0, 13, 'I', 'D', 'A', 'T', 0x78, 0x9c, 0x63, 0xf8, 0x0f, 0, 0, 1, 1, 0, 5, 0x18, 0xd8, 0x4d, 0, 0, 0, 0, 'I', 'E', 'N', 'D', 0xae, 0x42, 0x60, 0x82}
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	hdr := textproto.MIMEHeader{}
	hdr.Set("Content-Disposition", `form-data; name="file"; filename="bike.png"`)
	hdr.Set("Content-Type", "image/png")
	part, _ := w.CreatePart(hdr)
	_, _ = part.Write(png)
	_ = w.WriteField("field", field)
	_ = w.Close()
	req, _ := http.NewRequest("POST", baseURL+path, &body)
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.Header.Set("X-Session-Transport", "bearer")
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	if res.StatusCode >= 300 {
		t.Fatalf("upload: %d %s", res.StatusCode, truncate(string(raw), 200))
	}
	var out struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(raw, &out)
	return out.ID
}
