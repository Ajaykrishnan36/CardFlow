package e2e

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

type memStore struct {
	mu   sync.Mutex
	objs map[string][]byte
}

func (m *memStore) PutObject(_ context.Context, key string, data []byte, _ string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.objs[key] = append([]byte(nil), data...)
	return nil
}

func (m *memStore) GetObject(_ context.Context, key string) ([]byte, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.objs[key]
	if !ok {
		return nil, "", fmt.Errorf("missing")
	}
	return d, "application/octet-stream", nil
}

// D-188: confidentiality, workload, escalation, vakalatnama, Tamil, DPDP, time, in-house
// requests, the client portal with typed signatures, and files kept in a bucket.
func TestLegalExtras(t *testing.T) {
	boss := signIn(t, freshPhone(), "Main Advocate")
	made := call(t, "POST", crmAPI+"/businesses", boss, map[string]any{"name": "Extras Chambers", "industry": "Legal services", "businessType": "Law firm"})
	want(t, made, 201, "create the firm")
	ws := made.str("business", "code")
	base := crmAPI + "/w/" + ws
	day := func(n int) string { return time.Now().AddDate(0, 0, n).Format("2006-01-02") }
	member := func(name, role string) (string, string) {
		phone := freshPhone()
		want(t, call(t, "POST", base+"/admin/members", boss, map[string]any{"displayName": name, "email": fmt.Sprintf("%s-%s@example.com", strings.ReplaceAll(strings.ToLower(name), " ", ""), strings.ToLower(ws)),
			"phone": phone, "roleKey": role, "method": "invite", "userType": "team_member"}), 201, "invite "+name)
		in := signInAt(t, phone, ws)
		want(t, in, 200, name+" signs in")
		return in.str("token"), call(t, "GET", crmAPI+"/me", in.str("token"), nil).str("identity", "id")
	}
	seniorA, _ := member("Senior A", "SENIOR_ADVOCATE")
	juniorA1, a1ID := member("Junior A1", "JUNIOR_ADVOCATE")
	_, a2ID := member("Junior A2", "JUNIOR_ADVOCATE")
	books, _ := member("Accounts D", "LEGAL_ACCOUNTS")
	requester, _ := member("Plant Manager", "LEGAL_REQUESTER")

	// Confidentiality: a Restricted client is hidden from search for people not on its matters.
	create(t, boss, ws, "accounts", map[string]any{"name": "Hushhush Holdings", "confidentiality": "restricted"})
	create(t, boss, ws, "accounts", map[string]any{"name": "Openbook Traders"})
	if r := call(t, "GET", base+"/search?q=Holdings", books, nil); strings.Contains(r.Raw, "Hushhush") {
		t.Fatalf("a restricted client is hidden from search: %s", truncate(r.Raw, 200))
	}
	if r := call(t, "GET", base+"/search?q=Openbook", books, nil); !strings.Contains(r.Raw, "Openbook") {
		t.Fatalf("a normal client is found: %s", truncate(r.Raw, 200))
	}
	if r := call(t, "GET", base+"/search?q=Holdings", boss, nil); !strings.Contains(r.Raw, "Hushhush") {
		t.Fatal("the main advocate still finds it")
	}

	// A matter for a Tamil-speaking client, with A1 as primary under Senior A.
	client := create(t, boss, ws, "contacts", map[string]any{"firstName": "Murugan", "lastName": "K", "mobile": "+919811133301", "email": "murugan@example.com", "preferredLanguage": "tamil"})
	matter := create(t, boss, ws, "legal_matters", map[string]any{"name": "Murugan land case", "contactId": client, "caseKind": "property", "status": "new", "feeAgreed": 30000})
	create(t, boss, ws, "advocate_assignments", map[string]any{"name": "A1", "matterId": matter, "advocateId": a1ID, "assignmentRole": "primary"})
	create(t, boss, ws, "client_requirements", map[string]any{"name": "Patta", "matterId": matter, "need": "required"})
	req2 := create(t, boss, ws, "client_requirements", map[string]any{"name": "Sale deed", "matterId": matter, "need": "required"})

	// Tamil: the document request reads in Tamil.
	rq := call(t, "POST", base+"/legal_matters/"+matter+"/request-documents", boss, nil)
	want(t, rq, 200, "request documents")
	if !strings.Contains(rq.str("message"), "ஆவணங்களைப்") {
		t.Fatalf("the request is in Tamil: %s", rq.str("message"))
	}

	// Vakalatnama: appearing without one filed needs a reason.
	h1 := create(t, boss, ws, "court_hearings", map[string]any{"name": "First", "matterId": matter, "hearingAt": time.Now().Add(-2 * time.Hour).UTC().Format(time.RFC3339), "status": "scheduled"})
	mustRefuse(t, "appearing without a filed vakalatnama", edit(t, boss, ws, "court_hearings", h1, map[string]any{"status": "attended"}), "vakalatnamaOverride")
	want(t, edit(t, boss, ws, "court_hearings", h1, map[string]any{"status": "attended", "vakalatnamaOverride": "Filed in court today; copy awaited."}), 200, "override with a reason")

	// Workload: A1 has one open matter.
	wl := call(t, "GET", base+"/legal/workload", boss, nil)
	want(t, wl, 200, "workload")
	found := false
	for _, r := range wl.list("rows") {
		if x := r.(map[string]any); x["id"] == a1ID && num2(x["openMatters"]) == 1 {
			found = true
		}
	}
	if !found {
		t.Fatalf("A1's workload: %s", truncate(wl.Raw, 300))
	}

	// Escalation: overdue 3 days goes to A1, then Senior A, then the main advocate, once each.
	create(t, boss, ws, "legal_deadlines", map[string]any{"name": "Reply to notice", "matterId": matter, "rule": "custom", "triggerDate": day(-10), "dueDate": day(-3)})
	crmMod.Sweep(context.Background())
	crmMod.Sweep(context.Background())
	for who, tok := range map[string]string{"A1": juniorA1, "Senior A": seniorA, "main advocate": boss} {
		if n := strings.Count(call(t, "GET", base+"/notifications?limit=100", tok, nil).Raw, "Reply to notice"); n != 1 {
			t.Fatalf("escalation reaches %s once: %d", who, n)
		}
	}

	// Time: 90 billable minutes at ₹2,000/h; the matter adds it up.
	create(t, juniorA1, ws, "time_entries", map[string]any{"name": "Drafted plaint", "matterId": matter, "minutes": 90, "billable": true, "rate": 2000, "activity": "drafting"})
	if m := get(t, boss, ws, "legal_matters", matter); num2(m["timeMinutes"]) != 90 || num2(m["timeValue"]) != 3000 || num2(m["derivedProfit"]) != -3000 {
		t.Fatalf("time and derived profit: %v %v %v", m["timeMinutes"], m["timeValue"], m["derivedProfit"])
	}

	// DPDP breach log: report due 72 hours after it is found; closing needs every date.
	found2 := time.Now().Add(-time.Hour).UTC().Truncate(time.Second)
	if r := call(t, "POST", base+"/crm/data_breaches", juniorA1, map[string]any{"values": map[string]any{"name": "x", "discoveredAt": found2.Format(time.RFC3339), "whatHappened": "x"}}); r.Status < 400 {
		t.Fatal("only the main advocate keeps the breach log")
	}
	br := create(t, boss, ws, "data_breaches", map[string]any{"name": "Laptop lost", "discoveredAt": found2.Format(time.RFC3339), "whatHappened": "Office laptop stolen from a car."})
	if due, _ := time.Parse(time.RFC3339, fmt.Sprint(get(t, boss, ws, "data_breaches", br)["reportDueAt"])); !due.Equal(found2.Add(72 * time.Hour)) {
		t.Fatalf("report due in 72 hours: %v", due)
	}
	mustRefuse(t, "closing without informing the Board", edit(t, boss, ws, "data_breaches", br, map[string]any{"status": "closed"}), "boardInformedAt")

	// Erasure: notice first; erasing within 48 hours is refused.
	other := create(t, boss, ws, "contacts", map[string]any{"lastName": "Former client", "email": "former@example.com"})
	pr := create(t, boss, ws, "privacy_requests", map[string]any{"kind": "erasure", "contactId": other})
	want(t, edit(t, boss, ws, "privacy_requests", pr, map[string]any{"status": "verified"}), 200, "verify")
	if p := get(t, boss, ws, "privacy_requests", pr); p["eraseAfter"] == nil || p["noticeSentTo"] != "former@example.com" {
		t.Fatalf("notice given and dated: %v", p)
	}
	mustRefuse(t, "erasing before 48 hours", edit(t, boss, ws, "privacy_requests", pr, map[string]any{"status": "completed"}), "status")

	// In-house request: the requester sees only their own; accepting opens an internal matter.
	lr := create(t, requester, ws, "legal_requests", map[string]any{"name": "Review vendor NDA", "details": "Vendor wants a 3-year NDA.", "department": "Purchase", "neededBy": day(5)})
	if r := call(t, "GET", base+"/crm/legal_matters", requester, nil); r.Status == 200 && strings.Contains(r.Raw, "Murugan") {
		t.Fatal("a requester sees no client matters")
	}
	mustRefuse(t, "accepting without counsel", edit(t, boss, ws, "legal_requests", lr, map[string]any{"status": "triaged"}), "counselId")
	want(t, edit(t, boss, ws, "legal_requests", lr, map[string]any{"status": "triaged", "counselId": a2ID}), 200, "accept")
	im := get(t, boss, ws, "legal_requests", lr)["matterId"]
	if im == nil || get(t, boss, ws, "legal_matters", fmt.Sprint(im))["matterType"] != "internal" {
		t.Fatalf("an internal matter: %v", im)
	}

	// Client portal: next hearing, only approved non-privileged updates, upload against the
	// checklist, typed signature that dates the engagement letter.
	create(t, boss, ws, "court_hearings", map[string]any{"name": "Next", "matterId": matter, "hearingAt": time.Now().AddDate(0, 0, 5).UTC().Format(time.RFC3339), "status": "scheduled", "courtName": "District Court"})
	create(t, boss, ws, "case_updates", map[string]any{"name": "u1", "matterId": matter, "clientSummary": "Case filed; next date fixed.", "approvedForClient": true})
	create(t, boss, ws, "case_updates", map[string]any{"name": "u2", "matterId": matter, "internalSummary": "Weak on limitation", "clientSummary": "Strategy note", "privileged": true})
	letter := create(t, boss, ws, "legal_documents", map[string]any{"name": "Engagement letter", "matterId": matter, "category": "agreement", "needsClientSignature": true})
	link := call(t, "POST", base+"/legal_matters/"+matter+"/portal-link", boss, nil)
	want(t, link, 201, "portal link")
	token := strings.TrimPrefix(link.str("url"), "/p/")
	pv := call(t, "GET", crmAPI+"/public/portal/"+token, "", nil)
	want(t, pv, 200, "client opens the portal")
	if !strings.Contains(pv.Raw, "Case filed") || strings.Contains(pv.Raw, "Strategy note") || strings.Contains(pv.Raw, "limitation") || pv.at("nextHearing") == nil {
		t.Fatalf("only approved updates and the next hearing: %s", truncate(pv.Raw, 400))
	}
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, _ := mw.CreateFormFile("file", "saledeed.pdf")
	_, _ = part.Write([]byte("%PDF-1.4 sale deed copy"))
	_ = mw.WriteField("requirementId", req2)
	_ = mw.Close()
	res, err := http.Post(baseURL+crmAPI+"/public/portal/"+token+"/upload", mw.FormDataContentType(), &body)
	if err != nil || res.StatusCode != 201 {
		raw, _ := io.ReadAll(res.Body)
		t.Fatalf("client uploads: %v %d %s", err, res.StatusCode, raw)
	}
	res.Body.Close()
	if get(t, boss, ws, "client_requirements", req2)["status"] != "received" {
		t.Fatal("the checklist item is received")
	}
	sign := func(name string) resp {
		raw, _ := json.Marshal(map[string]any{"documentId": letter, "name": name, "agree": true})
		r, _ := http.Post(baseURL+crmAPI+"/public/portal/"+token+"/sign", "application/json", bytes.NewReader(raw))
		b, _ := io.ReadAll(r.Body)
		r.Body.Close()
		return resp{Status: r.StatusCode, Raw: string(b)}
	}
	want(t, sign("Murugan K"), 200, "client signs")
	if d := get(t, boss, ws, "legal_documents", letter); d["clientSignedName"] != "Murugan K" || d["clientSignedAt"] == nil {
		t.Fatalf("signature recorded: %v", d)
	}
	if get(t, boss, ws, "legal_matters", matter)["engagementSignedOn"] != day(0) {
		t.Fatal("the engagement letter date is set")
	}
	if r := sign("Murugan K"); r.Status != 422 {
		t.Fatalf("signing twice: %d", r.Status)
	}
	if r := call(t, "GET", crmAPI+"/public/portal/not-a-real-token", "", nil); r.Status != 404 {
		t.Fatalf("a wrong link: %d", r.Status)
	}

	// Files in a bucket: stored encrypted there, read back the same.
	store := &memStore{objs: map[string][]byte{}}
	crmMod.SetFileStore(store)
	defer crmMod.SetFileStore(nil)
	ev := create(t, boss, ws, "legal_documents", map[string]any{"name": "CCTV still", "matterId": matter, "category": "evidence"})
	fid := legalUpload(t, boss, base+"/crm/legal_documents/"+ev+"/files")
	store.mu.Lock()
	n, plain := len(store.objs), false
	for _, v := range store.objs {
		plain = plain || bytes.Contains(v, []byte("test order"))
	}
	store.mu.Unlock()
	if n != 1 || plain {
		t.Fatalf("one encrypted object in the bucket: %d %v", n, plain)
	}
	if r := call(t, "GET", base+"/files/"+fid, boss, nil); r.Status != 200 || !strings.Contains(r.Raw, "test order") {
		t.Fatalf("read back from the bucket: %d %s", r.Status, truncate(r.Raw, 60))
	}
}
