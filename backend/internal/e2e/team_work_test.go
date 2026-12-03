package e2e

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// Team work (D-189): an admin sees everyone's pending work and any member's list; staff see
// only their own.
func TestTeamWork(t *testing.T) {
	boss := signIn(t, freshPhone(), "Owner")
	ws := newBusiness(t, boss, "Work Motors")
	base := crmAPI + "/w/" + ws
	day := func(n int) string { return time.Now().AddDate(0, 0, n).Format("2006-01-02") }
	invite := func(name, role string) (string, string) {
		phone := freshPhone()
		want(t, call(t, "POST", base+"/admin/members", boss, map[string]any{"displayName": name, "email": fmt.Sprintf("%s-%s@example.com", strings.ToLower(strings.ReplaceAll(name, " ", "")), strings.ToLower(ws)),
			"phone": phone, "roleKey": role, "method": "invite", "userType": "team_member"}), 201, "invite "+name)
		in := signInAt(t, phone, ws)
		want(t, in, 200, name+" signs in")
		return in.str("token"), call(t, "GET", crmAPI+"/me", in.str("token"), nil).str("identity", "id")
	}
	sales, salesID := invite("Sales Ravi", "SALES_STAFF")
	service, serviceID := invite("Service Kumar", "SERVICE_STAFF")

	create(t, sales, ws, "tasks", map[string]any{"name": "Call Priya about Splendor", "dueDate": day(-1), "status": "not_started"})
	create(t, sales, ws, "tasks", map[string]any{"name": "Send quote to Arun", "dueDate": day(0), "status": "not_started"})
	create(t, sales, ws, "leads", map[string]any{"lastName": "Arun", "mobile": "+919811144401", "nextFollowUpAt": time.Now().Add(time.Hour).UTC().Format(time.RFC3339)})
	create(t, service, ws, "tasks", map[string]any{"name": "Wash and deliver TN09 1234", "dueDate": day(0), "status": "not_started"})
	create(t, sales, ws, "tasks", map[string]any{"name": "Done already", "dueDate": day(0), "status": "completed"})

	all := call(t, "GET", base+"/work", boss, nil)
	want(t, all, 200, "admin opens team work")
	if all.at("canSeeTeam") != true {
		t.Fatal("the admin sees the team")
	}
	counts := map[string][3]float64{}
	for _, m := range all.list("members") {
		x := m.(map[string]any)
		counts[x["id"].(string)] = [3]float64{num2(x["overdue"]), num2(x["today"]), num2(x["week"])}
	}
	if c := counts[salesID]; c[0] != 1 || c[1] < 2 {
		t.Fatalf("sales: 1 overdue, 2 today (task + follow-up): %v", c)
	}
	if c := counts[serviceID]; c[1] != 1 {
		t.Fatalf("service: 1 today: %v", c)
	}
	one := call(t, "GET", base+"/work?member="+salesID, boss, nil)
	if !strings.Contains(one.Raw, "Call Priya") || !strings.Contains(one.Raw, "Lead follow-up") || strings.Contains(one.Raw, "Done already") || strings.Contains(one.Raw, "TN09") {
		t.Fatalf("the admin opens the salesperson's list: %s", truncate(one.Raw, 400))
	}
	own := call(t, "GET", base+"/work", service, nil)
	if own.at("canSeeTeam") == true || !strings.Contains(own.Raw, "TN09") || strings.Contains(own.Raw, "Call Priya") {
		t.Fatalf("staff see only their own: %s", truncate(own.Raw, 300))
	}
	if r := call(t, "GET", base+"/work?member="+salesID, service, nil); r.Status != 403 {
		t.Fatalf("staff can't open a colleague's list: %d", r.Status)
	}
}
