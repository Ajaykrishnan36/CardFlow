package access

import (
	"sort"
	"sync"

	"github.com/google/uuid"
)

var (
	supportMu sync.RWMutex
	supportWS = map[uuid.UUID]bool{}
)

// SetSupport marks a workspace as having a connected support source (a connector).
func SetSupport(ws uuid.UUID, code string) {
	supportMu.Lock()
	supportWS[ws] = true
	supportMu.Unlock()
}

func HasSupport(ws uuid.UUID) bool {
	supportMu.RLock()
	defer supportMu.RUnlock()
	return supportWS[ws]
}

// WorkspaceNav is a member's sidebar for one workspace: only modules they may read,
// plus the dashboard when granted (PRD §10.1: an item appears only with read
// permission and an enabled module).
func WorkspaceNav(code string, e *Effective, hasSupport bool) []NavItem {
	base := "/crm/w/" + code
	nav := []NavItem{}
	if e.HasCapability(CapDashboard) {
		nav = append(nav, NavItem{Key: "home", Label: "Dashboard", Path: base + "/home", Icon: "layout-dashboard", Available: true})
		// Everyone's pending work in one list; admins see the whole team (D-189).
		nav = append(nav, NavItem{Key: "work", Label: "Team work", Path: base + "/work", Icon: "list-checks", Available: true})
	}
	icons := map[string]string{"lead": "user-plus", "account": "briefcase", "contact": "contact"}
	for _, o := range CatalogObjects() {
		// Line items are edited from their quote, order or invoice, not from the menu.
		if o.Key == "ticket" || o.App || o.Key == "line_items" {
			continue
		}
		if e.Can(o.Key, "read") {
			if o.Custom {
				nav = append(nav, NavItem{Key: o.Key, Label: o.Label, Path: base + "/" + o.Route, Icon: o.Icon, Group: navGroup(o.Key), Available: true})
				continue
			}
			nav = append(nav, NavItem{Key: o.Module, Label: o.Label, Path: base + "/" + o.Module, Icon: icons[o.Key], Group: "Sales", Available: true})
		}
	}
	// The Upcoming list: what is due, by day, to call and book (D-151).
	if e.Can("due_items", "read") {
		nav = append(nav, NavItem{Key: "upcoming", Label: "Upcoming", Path: base + "/upcoming", Icon: "calendar", Group: "Customer care", Available: true})
	}
	// Forecasts are worked out from opportunities (D-112); the pipeline shows them by stage (D-176).
	if e.Can("opportunities", "read") {
		nav = append(nav, NavItem{Key: "pipeline", Label: "Pipeline", Path: base + "/pipeline", Icon: "funnel", Available: true},
			NavItem{Key: "forecasts", Label: "Forecast", Path: base + "/forecasts", Icon: "trending-up", Group: "Sales", Available: true})
	}
	// An insurance agent's money: cash today, the year by month, five years by policy year (D-184).
	if e.Objects["commissions"].ModuleEnabled && e.Can("commissions", "read") && e.Can("insurance_policies", "read") {
		nav = append(nav, NavItem{Key: "insurance_report", Label: "Insurance report", Path: base + "/insurance/report", Icon: "bar-chart-3", Group: "Insurance", Available: true})
	}
	// An advocate's day: hearings, what wasn't updated, missing documents, deadlines (D-185).
	if e.Objects["court_hearings"].ModuleEnabled && e.Can("court_hearings", "read") {
		nav = append(nav, NavItem{Key: "court_diary", Label: "Court diary", Path: base + "/legal/diary", Icon: "calendar", Group: "Legal", Available: true})
		nav = append(nav, NavItem{Key: "legal_workload", Label: "Workload", Path: base + "/legal/workload", Icon: "users", Group: "Legal", Available: true})
		if e.Can("lead", "read") && !e.OwnOnly("lead") {
			nav = append(nav, NavItem{Key: "unassigned_leads", Label: "Unassigned leads", Path: base + "/leads?queue=unassigned", Icon: "inbox", Group: "Legal", Available: true})
		}
	}
	// Requests waiting for a decision: discounts, refunds, credit notes, write-offs (D-121).
	if e.Can("quotes", "read") || e.Can("invoices", "read") || e.HasCapability(CapApprovals) {
		nav = append(nav, NavItem{Key: "approvals", Label: "Approvals", Path: base + "/approvals", Icon: "badge-check", Group: "Sales operations", Available: true})
	}
	// Scanned business cards (D-98): for anyone who works with leads or contacts.
	if e.Can("lead", "read") || e.Can("contact", "read") {
		nav = append(nav, NavItem{Key: "cards", Label: "Business cards", Path: base + "/cards", Icon: "scan-line", Group: "Sales", Available: true})
	}
	// Accounts with their health and engagement, and their contacts (D-176).
	if e.Can("account", "read") {
		nav = append(nav, NavItem{Key: "customers", Label: "Customer health", Path: base + "/customers", Icon: "heart", Group: "Sales", Available: true})
	}
	// Vendors are accounts of type Vendor or Supplier (D-114): the same records, a filtered list.
	if e.Can("account", "read") {
		nav = append(nav, NavItem{Key: "vendors", Label: "Vendors", Path: base + "/accounts?type=vendor", Icon: "truck", Group: "Purchasing", Available: true})
	}
	// Services are catalog items of type Service (D-114).
	if e.Can("catalog_items", "read") {
		nav = append(nav, NavItem{Key: "services", Label: "Services", Path: base + "/catalog_items?itemType=service", Icon: "wrench", Group: "Products", Available: true})
	}
	// A connected app's support tickets are Cases like in every other product (D-72).
	// The connected app's own data (Business Card Snap): users with their access, and business listings.
	if hasSupport && e.Can("app_user", "read") {
		nav = append(nav, NavItem{Key: "app-users", Label: "App users", Path: base + "/app-users", Icon: "smartphone", Group: "App", Available: true})
	}
	if hasSupport && e.Can("app_business", "read") {
		nav = append(nav, NavItem{Key: "businesses", Label: "Businesses", Path: base + "/businesses", Icon: "store", Group: "App", Available: true})
	}
	// Reports & dashboards run as the viewer, so anyone with the dashboard can use them (D-50).
	if e.HasCapability(CapDashboard) {
		nav = append(nav,
			NavItem{Key: "reports", Label: "Reports", Path: base + "/reports", Icon: "bar-chart-3", Group: "Analytics", Available: true},
			NavItem{Key: "dashboards", Label: "Dashboards", Path: base + "/dashboards", Icon: "layout-grid", Group: "Analytics", Available: true},
		)
	}
	// Automation & outreach (D-63, D-65, D-66).
	if e.HasCapability(CapWorkflows) {
		nav = append(nav, NavItem{Key: "workflows", Label: "Workflows", Path: base + "/workflows", Icon: "workflow", Group: "Automation", Available: true})
	}
	if e.HasCapability(CapCampaigns) {
		nav = append(nav, NavItem{Key: "campaigns", Label: "Email campaigns", Path: base + "/campaigns", Icon: "megaphone", Group: "Automation", Available: true})
	}
	// What each campaign brought in (D-125).
	if e.HasCapability(CapCampaigns) || e.Can("opportunities", "read") {
		nav = append(nav, NavItem{Key: "campaign-results", Label: "Campaign results", Path: base + "/campaign-results", Icon: "megaphone", Group: "Automation", Available: true})
	}
	if e.HasCapability(CapPricing) || e.HasCapability(CapApprovals) {
		nav = append(nav, NavItem{Key: "pricing", Label: "Pricing & approvals", Path: base + "/settings/pricing", Icon: "sliders", Group: "Settings", Available: true})
	}
	if e.HasCapability(CapEmailSend) {
		nav = append(nav, NavItem{Key: "mailboxes", Label: "Email & calendar", Path: base + "/settings/email", Icon: "mail", Group: "Settings", Available: true})
	}
	if e.HasCapability(CapAccessManage) || e.HasCapability(CapMembersManage) {
		nav = append(nav,
			NavItem{Key: "business", Label: "Business profile", Path: base + "/settings/business", Icon: "store", Group: "Settings", Available: true},
			NavItem{Key: "whatsapp", Label: "WhatsApp", Path: base + "/settings/whatsapp", Icon: "message-circle", Group: "Settings", Available: true},
			NavItem{Key: "meta-leads", Label: "Facebook & Instagram leads", Path: base + "/settings/meta-leads", Icon: "megaphone", Group: "Settings", Available: true},
			NavItem{Key: "admin", Label: "Users & access", Path: base + "/settings/access", Icon: "shield-check", Group: "Settings", Available: true},
			NavItem{Key: "teams", Label: "Teams", Path: base + "/settings/teams", Icon: "users", Group: "Settings", Available: true},
		)
	}
	// The business's storage is the whole team's: everyone sees it and anyone can add space (D-209).
	nav = append(nav, NavItem{Key: "storage", Label: "Storage", Path: base + "/settings/storage", Icon: "hard-drive", Group: "Settings", Available: true})
	if e.HasCapability(CapAccessManage) {
		nav = append(nav, NavItem{Key: "sso", Label: "Single sign-on", Path: base + "/settings/sso", Icon: "key-round", Group: "Settings", Available: true})
	}
	// A product's own objects and fields (D-79).
	if e.HasCapability(CapMetadata) {
		nav = append(nav, NavItem{Key: "objects", Label: "Objects & fields", Path: base + "/settings/objects", Icon: "box", Group: "Settings", Available: true})
	}
	// Forms for the business's website that turn into leads (D-146).
	if e.HasCapability(CapMetadata) && e.Can("lead", "create") {
		nav = append(nav, NavItem{Key: "web-forms", Label: "Web forms", Path: base + "/settings/web-forms", Icon: "file-text", Group: "Settings", Available: true})
	}
	if e.HasCapability(CapDeveloper) {
		nav = append(nav, NavItem{Key: "developer", Label: "API & webhooks", Path: base + "/settings/developer", Icon: "code", Group: "Settings", Available: true})
	}
	nav = append(nav, NavItem{Key: "settings", Label: "Profile & security", Path: "/crm/me", Icon: "settings", Group: "Account", Available: true})
	return flowFirst(nav)
}

// The sidebar starts with the customer journey in the order it happens (D-170), then the
// products and stock it sells from, then the follow-ups; everything else keeps its place.
var flowGroups = []struct {
	name string
	keys []string
}{
	{"Customer journey", []string{"leads", "contacts", "accounts", "customers", "opportunities", "test_rides", "quotes", "finance_applications", "payments",
		"invoices", "vehicle_bookings", "assets", "cases", "service_dues"}},
	{"Products & stock", []string{"catalog_items", "catalog_entries", "services", "price_books", "vehicle_stock", "stock_lots", "stock_moves"}},
	{"Follow-ups", []string{"tasks", "appointments", "events", "upcoming", "notes", "communications", "cards"}},
}

var overview = map[string]bool{"home": true, "pipeline": true, "forecasts": true}

func flowFirst(nav []NavItem) []NavItem {
	rank := map[string]int{}
	group := map[string]string{}
	n := 0
	for _, g := range flowGroups {
		for _, k := range g.keys {
			n++
			rank[k], group[k] = n, g.name
		}
	}
	var head, flow, rest []NavItem
	for _, it := range nav {
		switch {
		case overview[it.Key]:
			it.Group = ""
			head = append(head, it) // the dashboard, pipeline and forecast stay on top (D-176)
		case it.Group == "" && len(flow) == 0 && len(rest) == 0:
			head = append(head, it)
		case rank[it.Key] > 0:
			it.Group = group[it.Key]
			flow = append(flow, it)
		default:
			rest = append(rest, it)
		}
	}
	sort.SliceStable(flow, func(i, j int) bool { return rank[flow[i].Key] < rank[flow[j].Key] })
	return append(append(head, flow...), rest...)
}

// navGroups: the sidebar section of each object (D-117). Anything not listed (a
// business's own objects) goes under CRM.
var navGroups = map[string]string{
	"opportunities": "Sales", "tasks": "Sales", "events": "Sales", "notes": "Sales", "communications": "Sales",
	"catalog_items": "Products", "catalog_entries": "Products", "price_books": "Products", "assets": "Products",
	"quotes": "Sales operations", "sales_orders": "Sales operations", "invoices": "Sales operations", "contracts": "Sales operations",
	"subscriptions": "Sales operations",
	"cases":         "Service", "appointments": "Service", "entitlements": "Service", "sla_policies": "Service", "solutions": "Service",
	"purchase_orders": "Purchasing",
	"income":          "Finance", "expenses": "Finance", "payments": "Finance", "refunds": "Finance", "credit_notes": "Finance",
	"debit_notes": "Finance", "adjustments": "Finance",
	"consents":      "Sales",
	"vehicle_stock": "Dealership", "vehicle_bookings": "Dealership", "test_rides": "Dealership", "vehicle_registrations": "Dealership",
	"service_dues": "Dealership", "odometer_readings": "Dealership",
	"vehicle_exchanges": "Dealership", "finance_applications": "Dealership", "stock_transfers": "Dealership",
	"commission_rules": "Insurance", "insurance_claims": "Insurance",
	"salon_products": "Salon", "product_usage": "Salon", "makeup_kits": "Salon", "kit_bookings": "Salon", "client_packages": "Salon",
	"legal_matters": "Legal", "court_hearings": "Legal", "case_intakes": "Legal", "conflict_checks": "Legal", "client_requirements": "Legal", "legal_documents": "Legal",
	"advocate_assignments": "Legal", "legal_deadlines": "Legal", "legal_notices": "Legal", "case_updates": "Legal", "case_parties": "Legal", "accident_details": "Legal", "property_details": "Legal",
	"family_details": "Legal", "criminal_details": "Legal", "contract_details": "Legal", "service_scopes": "Legal setup", "service_requirements": "Legal setup", "courts": "Legal setup", "advocate_profiles": "Legal setup",
	"product_categories": "Products", "ethical_walls": "Legal setup", "data_breaches": "Legal setup", "time_entries": "Legal", "legal_requests": "Legal", "deadline_templates": "Legal setup", "payment_milestones": "Legal money", "legal_invoices": "Legal money", "legal_payments": "Legal money", "case_expenses": "Legal money",
	"property_units": "Real estate", "property_bookings": "Real estate", "property_visits": "Real estate",
	"privacy_requests": "Sales",
	"care_schedules":   "Customer care", "due_items": "Customer care", "call_logs": "Customer care", "memberships": "Customer care",
	"stock_lots": "Operations", "stock_moves": "Operations", "item_reservations": "Operations", "checklist_templates": "Operations",
	"checklist_items": "Operations", "doc_revisions": "Operations", "business_branches": "Operations",
	"instalments": "Sales operations", "payout_entries": "Sales operations",
	"insurance_policies": "Insurance", "premium_dues": "Insurance", "commissions": "Insurance",
	"policy_years": "Insurance", "fact_finds": "Insurance", "premium_rates": "Insurance", "premium_calcs": "Insurance", "statement_lines": "Insurance",
	"commission_invoices": "Insurance", "sales_plans": "Insurance", "agent_licences": "Insurance", "consent_requests": "Insurance",
	"book_batches": "Insurance", "book_rows": "Insurance",
	"territories": "Sales operations", "work_orders": "Service", "service_resources": "Service", "resource_absences": "Service",
}

// navGroup is the sidebar section of an object.
func navGroup(key string) string {
	if g, ok := navGroups[key]; ok {
		return g
	}
	return "CRM"
}

// IsRecordGroup reports whether a sidebar section lists record objects (an app's menu
// may hide those; settings and analytics always stay).
func IsRecordGroup(g string) bool {
	switch g {
	case "CRM", "App", "Sales", "Customer journey", "Products & stock", "Follow-ups", "Customer care", "Operations", "Dealership", "Insurance", "Legal", "Legal setup", "Legal money", "Salon", "Real estate", "Products", "Sales operations", "Service", "Purchasing", "Finance":
		return true
	}
	return false
}

// DefaultMembership picks the membership a member lands in: the first customer
// workspace, otherwise the platform team. nil when there are none.
func DefaultMembership(ms []Membership) *Membership {
	for i := range ms {
		if !ms[i].IsPlatformWorkspace {
			return &ms[i]
		}
	}
	if len(ms) > 0 {
		return &ms[0]
	}
	return nil
}
