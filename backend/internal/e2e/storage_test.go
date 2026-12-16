package e2e

import (
	"bytes"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"testing"
	"time"

	"cardflow-backend/internal/crm/billing"
)

// File storage per business (D-198): free space for every business (set by the owner); more
// is a yearly plan — 500 MB, 1 GB or 10 GB — bought with Razorpay or recorded by the owner;
// renewing queues the next year; an upload that doesn't fit is refused; only Super Admins and
// Admins buy; one business can never reach another business's files.
func TestStoragePlans(t *testing.T) {
	owner := ownerSignIn(t)
	prices := map[string]int{"1m": 499, "3m": 1399, "6m": 2599, "12m": 4799}
	plans := map[string]int{"500mb": 200, "1gb": 350, "10gb": 2000}
	// 1 MB free makes "full" easy to reach; put the real settings back afterwards.
	want(t, call(t, "PUT", crmAPI+"/platform/billing", owner, map[string]any{"enabled": true, "prices": prices, "freeStorageMB": 1, "storagePrices": plans}), 200, "owner sets storage")
	defer call(t, "PUT", crmAPI+"/platform/billing", owner, map[string]any{"enabled": true, "prices": prices, "freeStorageMB": 100, "storagePrices": map[string]int{"500mb": 199, "1gb": 349, "10gb": 1999}})
	want(t, call(t, "PUT", crmAPI+"/platform/billing", owner, map[string]any{"enabled": true, "prices": prices, "freeStorageMB": -5}), 422, "a negative free space")
	want(t, call(t, "PUT", crmAPI+"/platform/billing", owner, map[string]any{"enabled": true, "prices": prices, "storagePrices": map[string]int{"1gb": 0}}), 422, "a zero plan price")

	boss := signIn(t, freshPhone(), "Storage Boss")
	made := call(t, "POST", crmAPI+"/businesses", boss, map[string]any{"name": "Storage Motors", "industry": "Automotive", "businessType": "Bike"})
	want(t, made, 201, "create the business")
	ws := made.str("business", "code")
	base := crmAPI + "/w/" + ws

	st := call(t, "GET", base+"/billing/storage", boss, nil)
	want(t, st, 200, "storage overview")
	pl := st.list("plans")
	if num2(st.at("storage", "limitBytes")) != 1<<20 || st.at("canBuy") != true || len(pl) != 3 || num2(pl[0].(map[string]any)["price"]) != 200 || pl[2].(map[string]any)["mb"].(float64) != 10240 {
		t.Fatalf("1 MB free, three plans, the boss may buy: %s", truncate(st.Raw, 600))
	}

	lead := create(t, boss, ws, "leads", map[string]any{"lastName": "Space Test", "mobile": freshPhone()})
	path := base + "/crm/leads/" + lead + "/files"
	blob := func(n int) []byte { return bytes.Repeat([]byte("%PDF-1.4 storage test "), n/22+1)[:n] }
	first := uploadFile(t, boss, path, "half.pdf", "application/pdf", blob(600<<10), nil)
	if r := uploadRaw(t, boss, "POST", path, "more.pdf", blob(600<<10)); r.status != 507 || !bytes.Contains(r.body, []byte("Settings → Storage")) {
		t.Fatalf("a file that doesn't fit is refused: %d %s", r.status, r.body)
	}
	// Replacing counts only the difference.
	if r := uploadRaw(t, boss, "PUT", base+"/files/"+first["id"].(string), "half-v2.pdf", blob(700<<10)); r.status != 200 {
		t.Fatalf("a replace that fits: %d %s", r.status, r.body)
	}
	st = call(t, "GET", base+"/billing/storage", boss, nil)
	if num2(st.at("storage", "usedBytes")) != 700<<10 || num2(st.at("storage", "files")) != 1 {
		t.Fatalf("used space counts live files only: %s", truncate(st.Raw, 400))
	}

	// Staff can see the space but not buy it.
	staffPhone := freshPhone()
	want(t, call(t, "POST", base+"/admin/members", boss, map[string]any{"displayName": "Store Staff", "phone": staffPhone, "roleKey": "SALES_STAFF"}), 201, "add staff")
	in := signInAt(t, staffPhone, ws)
	want(t, in, 200, "staff signs in")
	staff := in.str("token")
	// The space is the whole team's: anyone in the business can add to it (D-209).
	if s := call(t, "GET", base+"/billing/storage", staff, nil); s.at("canBuy") != true {
		t.Fatalf("staff can buy storage too: %s", truncate(s.Raw, 300))
	}

	// Buying the 500 MB plan with Razorpay: ₹200, and once paid the space is 500 MB for a year.
	fake := &fakeRazorpay{amounts: map[string]int64{}, n: int(time.Now().UnixNano() % 1e12)}
	srv := httptest.NewServer(fake)
	defer srv.Close()
	b := crmMod.Billing()
	// With payments switched on the (unpaid) members would be asked to pay, so payments are on
	// only while ordering.
	paymentsOn := func() {
		b.UseConfig(billing.Config{KeyID: "rzp_test_e2e", KeySecret: "e2e-secret", WebhookSecret: "e2e-hook", APIBase: srv.URL})
	}
	paymentsOn()
	defer b.UseConfig(billing.Config{})
	want(t, call(t, "POST", base+"/billing/storage/orders", boss, map[string]any{"plan": "gold"}), 422, "an unknown plan")
	payAs := func(who, plan, payment string) {
		t.Helper()
		o := call(t, "POST", base+"/billing/storage/orders", who, map[string]any{"plan": plan})
		want(t, o, 201, "order "+plan)
		order := o.str("orderId")
		if fake.amounts[order] != int64(plans[plan])*100 {
			t.Fatalf("%s at ₹%d a year: %d paise", plan, plans[plan], fake.amounts[order])
		}
		want(t, call(t, "POST", base+"/billing/verify", who, map[string]any{"razorpay_order_id": order, "razorpay_payment_id": payment, "razorpay_signature": sign("e2e-secret", order+"|"+payment)}), 200, "pay for "+plan)
	}
	pay := func(plan, payment string) { t.Helper(); payAs(boss, plan, payment) }
	// The sales staff member buys the first plan; the Super Admin sees it, and who bought it.
	payAs(staff, "500mb", "pay_store1")
	st = call(t, "GET", base+"/billing/storage", boss, nil)
	packs := st.list("storage", "packs")
	if num2(st.at("storage", "limitBytes")) != 500<<20 || len(packs) != 1 || packs[0].(map[string]any)["state"] != "active" || st.at("storage", "current", "plan") != "500mb" {
		t.Fatalf("the 500 MB plan is active: %s", truncate(st.Raw, 600))
	}
	if st.at("storage", "current", "boughtBy") != "Store Staff" {
		t.Fatalf("everyone sees who bought the team's plan: %s", truncate(st.Raw, 600))
	}
	firstEnd := packs[0].(map[string]any)["endsAt"].(string)
	b.UseConfig(billing.Config{})
	if r := uploadRaw(t, boss, "POST", path, "more.pdf", blob(600<<10)); r.status != 201 {
		t.Fatalf("with more space the upload goes through: %d %s", r.status, r.body)
	}
	// Renewing early queues the next year after this one — no days lost.
	paymentsOn()
	pay("500mb", "pay_store2")
	st = call(t, "GET", base+"/billing/storage", boss, nil)
	packs = st.list("storage", "packs")
	if len(packs) != 2 || packs[0].(map[string]any)["state"] != "upcoming" || packs[0].(map[string]any)["startsAt"] != firstEnd || num2(st.at("storage", "limitBytes")) != 500<<20 {
		t.Fatalf("the renewal starts when the current year ends: %s", truncate(st.Raw, 800))
	}
	// Upgrading to 1 GB starts now.
	pay("1gb", "pay_store3")
	st = call(t, "GET", base+"/billing/storage", boss, nil)
	if num2(st.at("storage", "limitBytes")) != 1<<30 || st.at("storage", "current", "plan") != "1gb" {
		t.Fatalf("the 1 GB upgrade is active now: %s", truncate(st.Raw, 600))
	}
	b.UseConfig(billing.Config{})

	// The owner records a 10 GB plan paid in cash for another business, and sees storage orders.
	other := signIn(t, freshPhone(), "Cash Boss")
	ows := newBusiness(t, other, "Cash Storage Ltd")
	want(t, call(t, "POST", crmAPI+"/platform/billing/storage", owner, map[string]any{"code": ows, "plan": "10gb", "method": "cash", "amount": 1500}), 200, "owner records cash storage")
	want(t, call(t, "POST", crmAPI+"/platform/billing/storage", owner, map[string]any{"code": ows, "plan": "1gb", "method": "barter"}), 422, "an unknown method")
	want(t, call(t, "POST", crmAPI+"/platform/billing/storage", owner, map[string]any{"code": ows, "plan": "2gb", "method": "cash"}), 422, "an unknown plan")
	want(t, call(t, "POST", crmAPI+"/platform/billing/storage", boss, map[string]any{"code": ows, "plan": "1gb", "method": "free"}), 403, "only the owner grants")
	os := call(t, "GET", crmAPI+"/w/"+ows+"/billing/storage", other, nil)
	if num2(os.at("storage", "limitBytes")) != 10<<30 {
		t.Fatalf("the cash plan counts: %s", truncate(os.Raw, 400))
	}
	ob := call(t, "GET", crmAPI+"/platform/billing", owner, nil)
	if num2(ob.at("freeStorageMB")) != 1 || len(ob.list("storagePlans")) != 3 {
		t.Fatalf("the owner sees the storage settings: %s", truncate(ob.Raw, 300))
	}
	found := 0
	for _, x := range ob.list("orders") {
		if m := x.(map[string]any); m["kind"] == "storage" && m["status"] == "paid" && (m["code"] == ws || m["code"] == ows) {
			found++
		}
	}
	if found != 4 {
		t.Fatalf("all four storage payments are listed: %d", found)
	}

	// Isolation: the other business can't read, change, replace or delete this business's file,
	// not even through its own URL, and its storage use doesn't include it.
	fid := uploadFile(t, boss, path, "private.pdf", "application/pdf", blob(4000), nil)["id"].(string)
	for _, u := range []string{base + "/files/" + fid, crmAPI + "/w/" + ows + "/files/" + fid} {
		if r := call(t, "GET", u, other, nil); r.Status != 403 && r.Status != 404 {
			t.Fatalf("another business reads a file: %s → %d", u, r.Status)
		}
	}
	if r := call(t, "DELETE", crmAPI+"/w/"+ows+"/files/"+fid, other, nil); r.Status != 404 {
		t.Fatalf("another business deletes a file: %d", r.Status)
	}
	if r := uploadRaw(t, other, "PUT", crmAPI+"/w/"+ows+"/files/"+fid, "evil.pdf", blob(1000)); r.status != 404 {
		t.Fatalf("another business replaces a file: %d %s", r.status, r.body)
	}
	if os = call(t, "GET", crmAPI+"/w/"+ows+"/billing/storage", other, nil); num2(os.at("storage", "usedBytes")) != 0 {
		t.Fatalf("storage is counted per business: %s", truncate(os.Raw, 300))
	}
	if r := call(t, "GET", base+"/files/"+fid, boss, nil); r.Status != 200 {
		t.Fatalf("the file is untouched for its own business: %d", r.Status)
	}
}

type rawResp struct {
	status int
	body   []byte
}

// uploadRaw uploads without failing the test, to check refusals.
func uploadRaw(t *testing.T, token, method, path, name string, data []byte) rawResp {
	t.Helper()
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	hdr := textproto.MIMEHeader{}
	hdr.Set("Content-Disposition", `form-data; name="file"; filename="`+name+`"`)
	hdr.Set("Content-Type", "application/pdf")
	part, _ := w.CreatePart(hdr)
	_, _ = part.Write(data)
	_ = w.Close()
	req, _ := http.NewRequest(method, baseURL+path, &body)
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.Header.Set("X-Session-Transport", "bearer")
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	return rawResp{res.StatusCode, raw}
}
