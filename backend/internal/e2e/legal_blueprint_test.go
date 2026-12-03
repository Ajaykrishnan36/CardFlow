package e2e

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

// The validation blueprint's acceptance checks (D-187) that TestLawyerCRMAcceptance does not
// already cover: the negative, permission and audit cells of T-01 to T-26.
func TestLegalBlueprintChecks(t *testing.T) {
	boss := signIn(t, freshPhone(), "Main Advocate")
	made := call(t, "POST", crmAPI+"/businesses", boss, map[string]any{"name": "Blueprint Chambers", "industry": "Legal services", "businessType": "Law firm"})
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
		tok := in.str("token")
		return tok, call(t, "GET", crmAPI+"/me", tok, nil).str("identity", "id")
	}
	seniorA, seniorAID := member("Senior A", "SENIOR_ADVOCATE")
	juniorA1, juniorA1ID := member("Junior A1", "JUNIOR_ADVOCATE")
	juniorA2, juniorA2ID := member("Junior A2", "JUNIOR_ADVOCATE")
	juniorB1, _ := member("Junior B1", "JUNIOR_ADVOCATE")
	clerk, _ := member("Clerk C", "LEGAL_ASSISTANT")
	books, _ := member("Accounts D", "LEGAL_ACCOUNTS")
	list := func(tok, object string) []any {
		r := call(t, "GET", base+"/crm/"+object+"?limit=200", tok, nil)
		if r.Status != 200 {
			return nil
		}
		return r.list("data")
	}
	vals := func(x any) map[string]any { return x.(map[string]any)["values"].(map[string]any) }

	// T-01: an enquiry needs a way to reach the person.
	mustRefuse(t, "T-01 lead with no mobile or email", call(t, "POST", base+"/crm/leads", boss, map[string]any{"values": map[string]any{"lastName": "Nobody", "source": "phone"}}), "mobile")

	// T-03: a retired service can't be picked.
	old := create(t, boss, ws, "catalog_items", map[string]any{"name": "Old Service", "unitPrice": 1000, "status": "inactive"})
	mustRefuse(t, "T-03 retired service", call(t, "POST", base+"/crm/case_intakes", boss, map[string]any{"values": map[string]any{"name": "x", "serviceId": old}}), "serviceId")

	// T-07: GSTIN format.
	mustRefuse(t, "T-07 bad GSTIN", call(t, "POST", base+"/crm/accounts", boss, map[string]any{"values": map[string]any{"name": "Bad Co", "gstin": "12345"}}), "gstin")
	client := create(t, boss, ws, "accounts", map[string]any{"name": "Existing Client Ltd", "gstin": "33ABCDE1234F1Z5", "pan": "ABCDE1234F"})

	// T-04: a match with an existing client waits for the main advocate; the junior who owns the
	// intake can't decide it; a decision is final and is never deleted.
	lead := create(t, juniorA1, ws, "leads", map[string]any{"firstName": "Meena", "lastName": "R", "mobile": "+919811122201", "source": "phone"})
	intake := create(t, juniorA1, ws, "case_intakes", map[string]any{"name": "Dispute with Existing Client", "leadId": lead, "opponents": "Existing Client Ltd"})
	if s := get(t, boss, ws, "case_intakes", intake)["conflictStatus"]; s != "review_required" {
		t.Fatalf("T-04 a match needs review: %v", s)
	}
	checkID := ""
	for _, c := range list(boss, "conflict_checks") {
		if vals(c)["intakeId"] == intake {
			checkID = c.(map[string]any)["id"].(string)
		}
	}
	if r := edit(t, juniorA1, ws, "conflict_checks", checkID, map[string]any{"status": "clear", "decisionReason": "fine"}); r.Status == 200 {
		t.Fatal("T-04 a junior can't decide a conflict check")
	}
	mustRefuse(t, "T-04 waiver needs a reason", edit(t, boss, ws, "conflict_checks", checkID, map[string]any{"status": "waived"}), "decisionReason")
	want(t, edit(t, boss, ws, "conflict_checks", checkID, map[string]any{"status": "waived", "decisionReason": "Different matter; client consented in writing."}), 200, "T-04 waive")
	mustRefuse(t, "T-04 decision is final", edit(t, boss, ws, "conflict_checks", checkID, map[string]any{"status": "conflict_found", "decisionReason": "changed my mind"}), "status")
	if r := call(t, "DELETE", base+"/crm/conflict_checks/"+checkID, boss, nil); r.Status != 422 {
		t.Fatalf("T-04 a decision is never deleted: %d", r.Status)
	}
	// Existing-client path: linking a deal needs a decided check.
	i2 := create(t, boss, ws, "case_intakes", map[string]any{"name": "Second issue", "accountId": client, "opponents": "Someone New"})
	opp := create(t, boss, ws, "opportunities", map[string]any{"name": "Existing Client – advice", "accountId": client, "status": "qualification", "amount": 10000, "closeDate": day(20)})
	mustRefuse(t, "T-04 undecided intake can't become a deal", edit(t, boss, ws, "case_intakes", i2, map[string]any{"opportunityId": opp}), "opportunityId")

	// The matter: A1 primary, under Senior A.
	contact := create(t, boss, ws, "contacts", map[string]any{"lastName": "Signatory", "accountId": client, "mobile": "+919811122202"})
	matter := create(t, boss, ws, "legal_matters", map[string]any{"name": "Existing Client v. Supplier", "contactId": contact, "accountId": client, "caseKind": "contract", "status": "new", "feeAgreed": 50000, "description": "Privileged strategy note"})
	create(t, boss, ws, "advocate_assignments", map[string]any{"name": "A1", "matterId": matter, "advocateId": juniorA1ID, "assignmentRole": "primary"})

	// T-05: a new party on a live matter re-runs the search and tells the primary advocate.
	create(t, juniorA1, ws, "case_parties", map[string]any{"name": "Existing Client Ltd", "matterId": matter, "partyRole": "witness"})
	found := false
	for _, c := range list(boss, "conflict_checks") {
		if v := vals(c); v["matterId"] == matter && (v["status"] == "review_required" || v["status"] == "pending") {
			found = true
		}
	}
	if !found {
		t.Fatal("T-05 a conflict check for the new party")
	}
	if n := call(t, "GET", base+"/notifications?limit=50", juniorA1, nil).Raw; !strings.Contains(n, "Conflict check for a new party") {
		t.Fatalf("T-05 the primary advocate is told: %s", truncate(n, 300))
	}

	// T-13/T-15: what A1 adds belongs to the matter, the matter shows in A1's picker, and B1 sees
	// it nowhere: list, search, picker, export, report rows or by URL.
	doc := create(t, juniorA1, ws, "legal_documents", map[string]any{"name": "A1's draft plaint", "matterId": matter, "category": "court_filing"})
	if get(t, boss, ws, "legal_documents", doc)["ownerId"] == juniorA1ID {
		t.Fatal("T-13 a document belongs to the matter's owner, not the junior who added it")
	}
	fileID := legalUpload(t, juniorA1, base+"/crm/legal_documents/"+doc+"/files")
	if r := call(t, "GET", base+"/lookup/legal_matters?q=Supplier", juniorA1, nil); !strings.Contains(r.Raw, matter) {
		t.Fatalf("T-13 A1 can pick the assigned matter: %s", truncate(r.Raw, 200))
	}
	want(t, call(t, "GET", base+"/crm/legal_matters/"+matter, seniorA, nil), 200, "T-13 Senior A sees the junior's matter")
	for what, path := range map[string]string{"URL": "/crm/legal_matters/" + matter, "list": "/crm/legal_matters?limit=50", "search": "/search?q=Supplier", "picker": "/lookup/legal_matters?q=Supplier",
		"export": "/crm/legal_matters/export", "documents": "/crm/legal_documents?limit=50"} {
		if r := call(t, "GET", base+path, juniorB1, nil); strings.Contains(r.Raw, "Supplier") || strings.Contains(r.Raw, "draft plaint") {
			t.Fatalf("T-13 B1 must not see it by %s: %s", what, truncate(r.Raw, 200))
		}
	}
	rep := call(t, "POST", base+"/reports/run", juniorB1, map[string]any{"object": "legal_matters", "columns": []string{"name"}})
	if strings.Contains(rep.Raw, "Supplier") {
		t.Fatalf("T-13 B1's report rows: %s", truncate(rep.Raw, 200))
	}
	// T-14: B1 opening A1's file is refused.
	if r := call(t, "GET", base+"/files/"+fileID, juniorB1, nil); r.Status == 200 {
		t.Fatal("T-14 B1 can't open the file")
	}
	// T-15: after reassignment A1 loses even what A1 added.
	create(t, boss, ws, "advocate_assignments", map[string]any{"name": "A2", "matterId": matter, "advocateId": juniorA2ID, "assignmentRole": "primary", "reassignmentReason": "A1 moved teams"})
	for what, path := range map[string]string{"matter": "/crm/legal_matters/" + matter, "own document": "/crm/legal_documents/" + doc, "file": "/files/" + fileID} {
		if r := call(t, "GET", base+path, juniorA1, nil); r.Status == 200 {
			t.Fatalf("T-15 A1 loses %s after reassignment", what)
		}
	}
	want(t, call(t, "GET", base+"/crm/legal_documents/"+doc, juniorA2, nil), 200, "T-15 A2 has the document")

	// T-16: the clerk sees no fees; accounts sees no case notes or hearings.
	if m := call(t, "GET", base+"/crm/legal_matters/"+matter, clerk, nil); m.Status == 200 && strings.Contains(m.Raw, "feeAgreed") {
		t.Fatalf("T-16 the clerk sees no fee: %s", truncate(m.Raw, 300))
	}
	if m := call(t, "GET", base+"/crm/legal_matters/"+matter, books, nil); strings.Contains(m.Raw, "Privileged strategy note") {
		t.Fatal("T-16 accounts sees no case notes")
	}
	if r := call(t, "GET", base+"/crm/court_hearings", books, nil); r.Status == 200 {
		t.Fatal("T-16 accounts can't open hearings")
	}

	// T-17: an ethical wall keeps Senior A out despite the role; only the main advocate sets it.
	if r := call(t, "POST", base+"/crm/ethical_walls", juniorA2, map[string]any{"values": map[string]any{"name": "x", "matterId": matter, "userId": seniorAID, "reason": "x"}}); r.Status < 400 {
		t.Fatal("T-17 a junior can't set a wall")
	}
	wall := create(t, boss, ws, "ethical_walls", map[string]any{"name": "Former employer", "matterId": matter, "userId": seniorAID, "reason": "Senior A used to work for the supplier."})
	for what, path := range map[string]string{"matter": "/crm/legal_matters/" + matter, "document": "/crm/legal_documents/" + doc} {
		if r := call(t, "GET", base+path, seniorA, nil); r.Status == 200 {
			t.Fatalf("T-17 the wall keeps Senior A out of the %s", what)
		}
	}
	if r := call(t, "GET", base+"/crm/legal_matters?limit=50", seniorA, nil); strings.Contains(r.Raw, "Supplier") {
		t.Fatal("T-17 not in Senior A's list either")
	}
	want(t, edit(t, boss, ws, "ethical_walls", wall, map[string]any{"status": "lifted"}), 200, "lift the wall")
	want(t, call(t, "GET", base+"/crm/legal_matters/"+matter, seniorA, nil), 200, "T-17 lifted: Senior A sees it again")

	// T-08: a superseded quote can't be edited.
	q1 := create(t, boss, ws, "quotes", map[string]any{"name": "Fee quote", "accountId": client, "status": "draft"})
	rv := call(t, "POST", base+"/quotes/"+q1+"/revise", boss, nil)
	want(t, rv, 201, "revise")
	mustRefuse(t, "T-08 superseded is locked", edit(t, boss, ws, "quotes", q1, map[string]any{"name": "Changed"}), "status")

	// T-10: re-saving a won deal makes no second matter.
	won := create(t, boss, ws, "opportunities", map[string]any{"name": "Won deal", "accountId": client, "contactId": contact, "status": "qualification", "amount": 20000, "closeDate": day(10)})
	want(t, edit(t, boss, ws, "opportunities", won, map[string]any{"status": "closed_won"}), 200, "win")
	want(t, edit(t, boss, ws, "opportunities", won, map[string]any{"description": "re-saved"}), 200, "re-save")
	n := 0
	for _, m := range list(boss, "legal_matters") {
		if vals(m)["opportunityId"] == won {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("T-10 exactly one matter per won deal: %d", n)
	}

	// T-20: whoever added a document can't verify it; someone else can, and the checklist ticks.
	req := create(t, boss, ws, "client_requirements", map[string]any{"name": "Agreement copy", "matterId": matter, "need": "required"})
	agreement := create(t, juniorA2, ws, "legal_documents", map[string]any{"name": "Agreement", "matterId": matter, "category": "agreement"})
	want(t, edit(t, boss, ws, "client_requirements", req, map[string]any{"documentId": agreement}), 200, "link the checklist")
	mustRefuse(t, "T-20 uploader verifying", edit(t, juniorA2, ws, "legal_documents", agreement, map[string]any{"status": "verified"}), "status")
	want(t, edit(t, boss, ws, "legal_documents", agreement, map[string]any{"status": "verified"}), 200, "T-20 another person verifies")
	if s := call(t, "GET", base+"/crm/client_requirements/"+req, boss, nil).str("status"); s != "verified" && get(t, boss, ws, "client_requirements", req)["status"] != "verified" {
		t.Fatalf("T-20 the checklist ticks")
	}

	// T-21: an advance paid on a draft invoice makes it part paid, not Draft.
	inv := create(t, boss, ws, "invoices", map[string]any{"name": "Advance invoice", "total": 50000, "status": "draft", "accountId": client})
	pay := create(t, boss, ws, "payments", map[string]any{"name": "Advance", "amount": 20000, "paymentDate": day(0), "status": "paid", "accountId": client})
	want(t, call(t, "POST", base+"/payments/"+pay+"/allocations", boss, map[string]any{"invoiceId": inv, "amount": 20000}), 200, "allocate the advance")
	if s := call(t, "GET", base+"/crm/invoices/"+inv, boss, nil).str("status"); s == "draft" {
		t.Fatalf("T-21 an invoice with money received isn't Draft: %s", s)
	}

	// T-24: a deadline from the firm's rule is Unconfirmed until confirmed; a change keeps the old
	// date and needs a reason; deadlines are never deleted.
	create(t, boss, ws, "deadline_templates", map[string]any{"name": "S.138 demand notice", "ruleKey": "ni138_notice", "periodDays": 30, "source": "NI Act s.138(b)", "lastCheckedOn": day(0), "status": "active"})
	dl := create(t, juniorA2, ws, "legal_deadlines", map[string]any{"name": "Demand notice", "matterId": matter, "rule": "ni138_notice", "triggerDate": day(-3)})
	d := get(t, boss, ws, "legal_deadlines", dl)
	if d["dueDate"] != day(27) || d["confirmed"] != false {
		t.Fatalf("T-24 computed from the firm's rule and unconfirmed: %v %v", d["dueDate"], d["confirmed"])
	}
	want(t, edit(t, juniorA2, ws, "legal_deadlines", dl, map[string]any{"confirmed": true}), 200, "T-24 advocate confirms")
	if get(t, boss, ws, "legal_deadlines", dl)["confirmedBy"] != juniorA2ID {
		t.Fatal("T-24 who confirmed is kept")
	}
	mustRefuse(t, "T-24 change without a reason", edit(t, juniorA2, ws, "legal_deadlines", dl, map[string]any{"dueDate": day(25)}), "changeReason")
	want(t, edit(t, juniorA2, ws, "legal_deadlines", dl, map[string]any{"dueDate": day(25), "changeReason": "Return memo received earlier than noted."}), 200, "T-24 change with reason")
	if h := fmt.Sprint(get(t, boss, ws, "legal_deadlines", dl)["history"]); !strings.Contains(h, day(27)) || !strings.Contains(h, day(25)) {
		t.Fatalf("T-24 the old date is kept: %s", h)
	}
	if r := call(t, "DELETE", base+"/crm/legal_deadlines/"+dl, boss, nil); r.Status != 422 {
		t.Fatalf("T-24 a deadline is never deleted: %d", r.Status)
	}

	// T-25: campaigns are off for a law firm.
	if r := call(t, "POST", base+"/campaigns", boss, map[string]any{"name": "Promo", "subject": "Hi", "bodyHtml": "<p>x</p>"}); r.Status != 403 || !strings.Contains(r.Raw, "campaigns_off") {
		t.Fatalf("T-25 campaigns refused: %d %s", r.Status, truncate(r.Raw, 200))
	}

	// T-26: a client with a live matter can't be erased.
	pr := create(t, boss, ws, "privacy_requests", map[string]any{"kind": "erasure", "contactId": contact})
	want(t, edit(t, boss, ws, "privacy_requests", pr, map[string]any{"status": "verified"}), 200, "verify who asks")
	mustRefuse(t, "T-26 live matter blocks erasure", edit(t, boss, ws, "privacy_requests", pr, map[string]any{"status": "completed"}), "legalHold")

	// Reopening a closed matter needs a reason.
	small := create(t, boss, ws, "legal_matters", map[string]any{"name": "Advice only", "contactId": contact, "caseKind": "other", "status": "new"})
	want(t, edit(t, boss, ws, "legal_matters", small, map[string]any{"status": "closed", "closureReason": "advice_complete", "outcome": "Advice given"}), 200, "close")
	mustRefuse(t, "reopen without a reason", edit(t, boss, ws, "legal_matters", small, map[string]any{"status": "new"}), "reopenReason")
	want(t, edit(t, boss, ws, "legal_matters", small, map[string]any{"status": "new", "reopenReason": "Client wants a notice sent."}), 200, "reopen with a reason")

	// Core: a task's reminder reaches its owner once.
	task := create(t, boss, ws, "tasks", map[string]any{"name": "Call the client back", "dueDate": day(0), "status": "not_started", "reminderAt": time.Now().Add(-2 * time.Minute).UTC().Format(time.RFC3339)})
	_ = task
	crmMod.Sweep(context.Background())
	crmMod.Sweep(context.Background())
	if n := strings.Count(call(t, "GET", base+"/notifications?limit=100", boss, nil).Raw, "Reminder: Call the client back"); n != 1 {
		t.Fatalf("task reminder exactly once: %d", n)
	}
}
