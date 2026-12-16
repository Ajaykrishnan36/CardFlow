package records

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"cardflow-backend/internal/crm/access"
	"cardflow-backend/internal/crm/identity"
	"cardflow-backend/internal/crm/platform"
	"cardflow-backend/internal/crm/shared"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Objects defined as data (D-45). Standard objects back the product modules
// (opportunities, tasks, calendar, notes, communications, subscriptions, catalog,
// support cases); the owner adds custom objects the same way. A definition becomes a
// record spec over the view crm.obj_<key>, so list / detail / create / edit / layouts /
// custom fields / permissions / the REST API work exactly as for leads and accounts.

type ObjectField struct {
	Key      string   `json:"key"`
	Label    string   `json:"label"`
	Type     string   `json:"type"`
	Required bool     `json:"required,omitempty"`
	Options  []Option `json:"options,omitempty"`
	Lookup   string   `json:"lookup,omitempty"`
	Unique   bool     `json:"unique,omitempty"`
	HelpText string   `json:"helpText,omitempty"`
	Only     string   `json:"only,omitempty"` // for some trades only (D-174)
}

type ObjectBody struct {
	NameLabel   string         `json:"nameLabel"`
	StatusLabel string         `json:"statusLabel,omitempty"`
	Statuses    []StatusOption `json:"statuses"`
	Fields      []ObjectField  `json:"fields"`
}

type ObjectDefinition struct {
	Key         string `json:"key"`
	Module      string `json:"module"`
	Singular    string `json:"singular"`
	Plural      string `json:"plural"`
	Description string `json:"description"`
	Icon        string `json:"icon"`
	Prefix      string `json:"prefix"`
	ObjectBody
	Standard bool `json:"standard"`
	// WorkspaceID: the product that created it (D-79); empty = platform-wide.
	WorkspaceID   *uuid.UUID `json:"workspaceId,omitempty"`
	WorkspaceName string     `json:"workspaceName,omitempty"`
	Status        string     `json:"status"`
	Records       int        `json:"records"`
	CreatedAt     time.Time  `json:"createdAt"`
	UpdatedAt     time.Time  `json:"updatedAt"`
}

// ObjectIcons are the icons an object can use (the web app maps each to a glyph).
var ObjectIcons = []string{
	"box", "handshake", "check-square", "calendar", "sticky-note", "message-square", "repeat", "package", "life-buoy",
	"folder", "star", "flag", "clipboard", "truck", "graduation-cap", "heart", "home", "wrench", "file-text", "ticket",
	"shopping-cart", "banknote", "building", "users", "briefcase", "map-pin", "car", "stethoscope", "book", "zap", "scale",
}

var (
	objectKeyRe   = regexp.MustCompile(`^[a-z][a-z0-9_]{1,40}$`)
	objFieldKeyRe = regexp.MustCompile(`^[a-z][a-zA-Z0-9]{1,40}$`)
	prefixRe      = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,5}$`)
	reservedKeys  = map[string]bool{"leads": true, "accounts": true, "contacts": true, "users": true, "products": true, "workspaces": true,
		"activities": true, "tickets": true, "meta": true, "objects": true, "support": true, "home": true, "settings": true, "setup": true,
		"dashboard": true, "context": true, "admin": true, "app": true, "businesses": true, "business": true, "cards": true,
		"forecast": true, "forecasts": true, "relationships": true, "finance": true, "vendors": true, "services": true, "menu": true, "listing": true,
		"pricing": true, "approvals": true, "scheduling": true, "currencies": true, "attribution": true, "price-book-entries": true}
	reservedFields = map[string]bool{"id": true, "name": true, "status": true, "code": true, "ownerId": true, "createdAt": true,
		"createdBy": true, "updatedAt": true, "updatedBy": true, "version": true, "custom": true, "title": true}
	reservedPrefixes = map[string]bool{"L": true, "A": true, "C": true}
	tones            = map[string]bool{"neutral": true, "primary": true, "success": true, "warning": true, "danger": true}
)

// ---- standard objects (seeded once; the owner may edit them afterwards) ----

func st(value, label, tone string) StatusOption { return StatusOption{Option{value, label}, tone} }
func of(key, label, typ string) ObjectField     { return ObjectField{Key: key, Label: label, Type: typ} }
func ofLookup(key, label, target string) ObjectField {
	return ObjectField{Key: key, Label: label, Type: "lookup", Lookup: target}
}

// listColumnsFor replaces the default list columns (the first few fields) where those
// hide what matters: an appointment list shows who is coming and who is assigned.
var listColumnsFor = map[string][]string{
	"appointments":          {"status", "startsAt", "contactId", "itemId", "resourceId"},
	"instalments":           {"status", "dueDate", "amount", "paidAmount", "contactId", "quoteId"},
	"catalog_entries":       {"status", "itemId", "variant", "colours", "engine", "mileage"},
	"vehicle_stock":         {"status", "itemId", "colour", "vin", "location", "bookingId"},
	"vehicle_bookings":      {"status", "contactId", "itemId", "colour", "promisedDate", "vehicleId"},
	"test_rides":            {"status", "scheduledAt", "contactId", "leadId", "itemId", "assignedTo"},
	"vehicle_registrations": {"status", "contactId", "assetId", "registrationNumber", "rtoOffice"},
	"service_dues":          {"status", "assetId", "contactId", "kind", "dueDate", "dueKm"},
	"odometer_readings":     {"assetId", "reading", "readingDate", "source"},
	"vehicle_exchanges":     {"status", "contactId", "makeModel", "expectedPrice", "offeredPrice", "validUntil"},
	"finance_applications":  {"status", "bookingId", "lenderId", "loanAmount", "emi", "tenureMonths"},
	"stock_transfers":       {"status", "vehicleId", "fromLocation", "toLocation", "sentOn"},
	"insurance_policies":    {"status", "contactId", "insurerId", "policyNumber", "premium", "endDate"},
	"premium_dues":          {"status", "policyId", "contactId", "dueDate", "amount", "paidOn"},
	"commissions":           {"status", "policyId", "insurerId", "policyYear", "expectedAmount", "receivedAmount"},
}

func ofSelect(key, label string, o []Option) ObjectField {
	return ObjectField{Key: key, Label: label, Type: "select", Options: o}
}
func ofReq(f ObjectField) ObjectField { f.Required = true; return f }

func standardObjects() []ObjectDefinition {
	priority := opts("high", "High", "normal", "Normal", "low", "Low")
	return []ObjectDefinition{
		{Key: "opportunities", Module: "opportunities", Singular: "Opportunity", Plural: "Opportunities", Icon: "handshake", Prefix: "OPP",
			Description: "Deals in your pipeline: stage, amount and expected close date.",
			ObjectBody: ObjectBody{NameLabel: "Opportunity name", StatusLabel: "Stage", Statuses: []StatusOption{
				st("prospecting", "Prospecting", "neutral"), st("qualification", "Qualification", "primary"), st("proposal", "Proposal", "primary"),
				st("negotiation", "Negotiation", "warning"), st("closed_won", "Closed won", "success"), st("closed_lost", "Closed lost", "danger")},
				Fields: []ObjectField{
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Primary contact", "contacts"),
					of("amount", "Amount", "currency"), of("probability", "Probability", "percent"), ofReq(of("closeDate", "Close date", "date")),
					ofSelect("type", "Type", opts("new_business", "New business", "existing_business", "Existing business", "renewal", "Renewal")),
					ofSelect("leadSource", "Lead source", sources), of("nextStep", "Next step", "text"), of("description", "Description", "richtext")}}},
		{Key: "tasks", Module: "tasks", Singular: "Task", Plural: "Tasks", Icon: "check-square", Prefix: "TSK",
			Description: "To-dos with a due date, priority and the record they're about.",
			ObjectBody: ObjectBody{NameLabel: "Subject", StatusLabel: "Status", Statuses: []StatusOption{
				st("not_started", "Not started", "neutral"), st("in_progress", "In progress", "primary"), st("waiting", "Waiting on someone", "warning"),
				st("completed", "Completed", "success"), st("deferred", "Deferred", "neutral")},
				Fields: []ObjectField{
					of("dueDate", "Due date", "date"), ofSelect("priority", "Priority", priority),
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"), ofLookup("leadId", "Lead", "leads"),
					ofLookup("opportunityId", "Opportunity", "opportunities"), of("description", "Comments", "richtext")}}},
		{Key: "events", Module: "calendar", Singular: "Event", Plural: "Calendar events", Icon: "calendar", Prefix: "EVT",
			Description: "Meetings, calls and visits with a time and place.",
			ObjectBody: ObjectBody{NameLabel: "Subject", StatusLabel: "Status", Statuses: []StatusOption{
				st("planned", "Planned", "primary"), st("held", "Held", "success"), st("cancelled", "Cancelled", "danger")},
				Fields: []ObjectField{
					ofReq(of("startsAt", "Starts", "datetime")), of("endsAt", "Ends", "datetime"), of("location", "Location", "text"),
					of("meetingLink", "Meeting link", "url"), ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"),
					ofLookup("leadId", "Lead", "leads"), of("description", "Description", "richtext")}}},
		{Key: "notes", Module: "notes", Singular: "Note", Plural: "Notes", Icon: "sticky-note", Prefix: "NTE",
			Description: "Notes attached to an account, contact, lead or opportunity.",
			ObjectBody: ObjectBody{NameLabel: "Title", Statuses: []StatusOption{},
				Fields: []ObjectField{
					ofReq(of("body", "Note", "richtext")), ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"),
					ofLookup("leadId", "Lead", "leads"), ofLookup("opportunityId", "Opportunity", "opportunities")}}},
		{Key: "communications", Module: "communications", Singular: "Communication", Plural: "Communications", Icon: "message-square", Prefix: "COM",
			Description: "A log of emails, SMS, WhatsApp messages and calls with customers.",
			ObjectBody: ObjectBody{NameLabel: "Subject", StatusLabel: "Status", Statuses: []StatusOption{
				st("logged", "Logged", "neutral"), st("sent", "Sent", "success"), st("received", "Received", "primary"), st("failed", "Failed", "danger")},
				Fields: []ObjectField{
					ofReq(ofSelect("channel", "Channel", opts("email", "Email", "sms", "SMS", "whatsapp", "WhatsApp", "call", "Call", "meeting", "Meeting"))),
					ofSelect("direction", "Direction", opts("outbound", "Outbound", "inbound", "Inbound")), of("occurredAt", "When", "datetime"),
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"), ofLookup("leadId", "Lead", "leads"),
					of("body", "Message", "textarea")}}},
		{Key: "subscriptions", Module: "subscriptions", Singular: "Subscription", Plural: "Subscriptions", Icon: "repeat", Prefix: "SUB",
			Description: "Plans your customers are on: amount, billing period and renewal.",
			ObjectBody: ObjectBody{NameLabel: "Subscription name", StatusLabel: "Status", Statuses: []StatusOption{
				st("trial", "Trial", "primary"), st("active", "Active", "success"), st("past_due", "Past due", "warning"),
				st("cancelled", "Cancelled", "danger"), st("expired", "Expired", "neutral")},
				Fields: []ObjectField{
					ofReq(ofLookup("accountId", "Account", "accounts")), ofLookup("contactId", "Contact", "contacts"), of("plan", "Plan", "text"),
					of("amount", "Amount", "currency"),
					ofSelect("billingPeriod", "Billing period", opts("monthly", "Monthly", "quarterly", "Quarterly", "yearly", "Yearly", "one_time", "One-time")),
					of("startDate", "Start date", "date"), of("endDate", "End date", "date"), of("autoRenew", "Renews automatically", "boolean"),
					of("description", "Notes", "textarea")}}},
		{Key: "catalog_items", Module: "catalog", Singular: "Product", Plural: "Products", Icon: "package", Prefix: "ITM",
			Description: "The products and services you sell: each one once, with its details and price. Price books, quotes, stock and assets pick from here.",
			ObjectBody: ObjectBody{NameLabel: "Product name", StatusLabel: "Status", Statuses: []StatusOption{
				st("active", "Active", "success"), st("inactive", "Inactive", "neutral")},
				Fields: []ObjectField{
					of("sku", "SKU", "text"), of("unitPrice", "Unit price", "currency"), of("unit", "Unit", "text"), of("category", "Category", "text"),
					of("taxRate", "Tax rate", "percent"), of("description", "Description", "textarea")}}},
		{Key: "cases", Module: "tickets", Singular: "Case", Plural: "Cases", Icon: "life-buoy", Prefix: "CS",
			Description: "Customer support requests from first contact to resolution.",
			ObjectBody: ObjectBody{NameLabel: "Subject", StatusLabel: "Status", Statuses: []StatusOption{
				st("new", "New", "primary"), st("working", "Working", "warning"), st("escalated", "Escalated", "danger"),
				st("resolved", "Resolved", "success"), st("closed", "Closed", "neutral")},
				Fields: []ObjectField{
					ofSelect("priority", "Priority", opts("high", "High", "medium", "Medium", "low", "Low")),
					ofSelect("origin", "Origin", opts("email", "Email", "phone", "Phone", "web", "Web", "chat", "Chat", "app", "App")),
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"),
					of("description", "Description", "richtext"), of("resolution", "Resolution", "richtext")}}},

		// ---- finance (D-96): money in and money out of the business ----
		{Key: "income", Module: "finance", Singular: "Income", Plural: "Income", Icon: "banknote", Prefix: "INC",
			Description: "Money the business received: amount, date, category and who it came from.",
			ObjectBody: ObjectBody{NameLabel: "Title", StatusLabel: "Status", Statuses: []StatusOption{
				st("received", "Received", "success"), st("pending", "Pending", "warning"), st("cancelled", "Cancelled", "neutral")},
				Fields: []ObjectField{
					ofReq(of("amount", "Amount", "currency")), ofReq(of("date", "Date", "date")),
					ofSelect("category", "Category", opts("sales", "Sales", "service", "Service", "subscription", "Subscription", "interest", "Interest", "other", "Other")),
					ofSelect("paymentMethod", "Payment method", paymentMethods),
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"), ofLookup("opportunityId", "Opportunity", "opportunities"),
					of("reference", "Reference", "text"), ofSelect("recurring", "Repeats", recurrence), of("description", "Notes", "textarea")}}},
		{Key: "expenses", Module: "finance", Singular: "Expense", Plural: "Expenses", Icon: "banknote", Prefix: "EXP",
			Description: "Money the business spent: amount, date, category and who was paid.",
			ObjectBody: ObjectBody{NameLabel: "Title", StatusLabel: "Status", Statuses: []StatusOption{
				st("paid", "Paid", "success"), st("pending", "Pending", "warning"), st("cancelled", "Cancelled", "neutral")},
				Fields: []ObjectField{
					ofReq(of("amount", "Amount", "currency")), ofReq(of("date", "Date", "date")),
					ofSelect("category", "Category", opts("rent", "Rent", "salary", "Salaries", "travel", "Travel", "marketing", "Marketing", "supplies", "Supplies",
						"utilities", "Utilities", "software", "Software", "tax", "Taxes", "other", "Other")),
					of("vendor", "Paid to", "text"), ofSelect("paymentMethod", "Payment method", paymentMethods),
					ofLookup("accountId", "Account", "accounts"), of("reference", "Reference", "text"),
					ofSelect("recurring", "Repeats", recurrence), of("description", "Notes", "textarea")}}},

		// ---- quotes, orders and invoices (D-97) ----
		{Key: "price_books", Module: "sales_docs", Singular: "Price book", Plural: "Price books", Icon: "book", Prefix: "PB",
			Description: "A named price list: which catalog items it covers and at what price.",
			ObjectBody: ObjectBody{NameLabel: "Price book name", StatusLabel: "Status", Statuses: []StatusOption{
				st("active", "Active", "success"), st("inactive", "Inactive", "neutral")},
				Fields: []ObjectField{of("validFrom", "Valid from", "date"), of("validTo", "Valid to", "date"), of("description", "Description", "textarea")}}},
		{Key: "quotes", Module: "sales_docs", Singular: "Quote", Plural: "Quotes", Icon: "file-text", Prefix: "QT",
			Description: "A priced offer to a customer, with its items and totals.",
			ObjectBody: ObjectBody{NameLabel: "Quote name", StatusLabel: "Status", Statuses: []StatusOption{
				st("draft", "Draft", "neutral"), st("sent", "Sent", "primary"), st("accepted", "Accepted", "success"),
				st("declined", "Declined", "danger"), st("expired", "Expired", "neutral")},
				Fields: []ObjectField{
					// Insurance agents (catalogue J6): the agent's commission on each quote; never on the customer's copy.
					{Key: "commissionYear1", Label: "Your commission, year 1", Type: "currency", Only: "insurance"},
					{Key: "commissionRateYear1", Label: "Commission rate, year 1", Type: "percent", Only: "insurance"},
					{Key: "commissionRenewal", Label: "Your commission, each renewal year", Type: "currency", Only: "insurance"},
					{Key: "commissionRateRenewal", Label: "Commission rate, renewal years", Type: "percent", Only: "insurance"},
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"), ofLookup("opportunityId", "Opportunity", "opportunities"),
					ofLookup("priceBookId", "Price book", "price_books"), of("quoteDate", "Quote date", "date"), of("validUntil", "Valid until", "date"),
					of("subtotal", "Subtotal", "currency"), of("discount", "Discount", "currency"), of("tax", "Tax", "currency"), of("total", "Total", "currency"),
					of("terms", "Terms", "textarea"), of("description", "Notes", "textarea")}}},
		{Key: "sales_orders", Module: "sales_docs", Singular: "Sales order", Plural: "Sales orders", Icon: "shopping-cart", Prefix: "SO",
			Description: "A confirmed order from a customer.",
			ObjectBody: ObjectBody{NameLabel: "Order name", StatusLabel: "Status", Statuses: []StatusOption{
				st("draft", "Draft", "neutral"), st("confirmed", "Confirmed", "primary"), st("shipped", "Shipped", "warning"),
				st("delivered", "Delivered", "success"), st("cancelled", "Cancelled", "danger")},
				Fields: []ObjectField{
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"), ofLookup("opportunityId", "Opportunity", "opportunities"),
					ofLookup("quoteId", "Quote", "quotes"), of("orderDate", "Order date", "date"), of("deliveryDate", "Delivery date", "date"),
					of("subtotal", "Subtotal", "currency"), of("tax", "Tax", "currency"), of("total", "Total", "currency"), of("description", "Notes", "textarea")}}},
		{Key: "invoices", Module: "sales_docs", Singular: "Invoice", Plural: "Invoices", Icon: "file-text", Prefix: "INV",
			Description: "A bill sent to a customer and what has been paid against it.",
			ObjectBody: ObjectBody{NameLabel: "Invoice name", StatusLabel: "Status", Statuses: []StatusOption{
				st("draft", "Draft", "neutral"), st("sent", "Sent", "primary"), st("partially_paid", "Partially paid", "warning"),
				st("paid", "Paid", "success"), st("overdue", "Overdue", "danger"), st("void", "Void", "neutral")},
				Fields: []ObjectField{
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"), ofLookup("orderId", "Sales order", "sales_orders"),
					of("invoiceDate", "Invoice date", "date"), of("dueDate", "Due date", "date"),
					of("subtotal", "Subtotal", "currency"), of("tax", "Tax", "currency"), of("total", "Total", "currency"), of("amountPaid", "Amount paid", "currency"),
					of("description", "Notes", "textarea")}}},
		{Key: "purchase_orders", Module: "sales_docs", Singular: "Purchase order", Plural: "Purchase orders", Icon: "truck", Prefix: "PO",
			Description: "An order the business placed with a supplier.",
			ObjectBody: ObjectBody{NameLabel: "Order name", StatusLabel: "Status", Statuses: []StatusOption{
				st("draft", "Draft", "neutral"), st("ordered", "Ordered", "primary"), st("received", "Received", "success"), st("cancelled", "Cancelled", "danger")},
				Fields: []ObjectField{
					of("vendor", "Supplier", "text"), ofLookup("accountId", "Supplier account", "accounts"), of("orderDate", "Order date", "date"),
					of("expectedDate", "Expected on", "date"), of("total", "Total", "currency"), of("description", "Notes", "textarea")}}},
		{Key: "line_items", Module: "sales_docs", Singular: "Line item", Plural: "Line items", Icon: "clipboard", Prefix: "LI",
			Description: "One priced line on a quote, order, invoice, opportunity or price book.",
			ObjectBody: ObjectBody{NameLabel: "Item", Statuses: []StatusOption{},
				Fields: []ObjectField{
					ofLookup("itemId", "Catalog item", "catalog_items"), of("quantity", "Quantity", "number"), of("unitPrice", "Unit price", "currency"),
					of("discountPercent", "Discount", "percent"), of("total", "Line total", "currency"),
					ofLookup("opportunityId", "Opportunity", "opportunities"), ofLookup("quoteId", "Quote", "quotes"), ofLookup("orderId", "Sales order", "sales_orders"),
					ofLookup("invoiceId", "Invoice", "invoices"), ofLookup("priceBookId", "Price book", "price_books")}}},

		// ---- service knowledge (D-97) ----
		{Key: "solutions", Module: "knowledge", Singular: "Article", Plural: "Knowledge base", Icon: "book", Prefix: "KB",
			Description: "Answers and how-tos the team reuses when solving cases.",
			ObjectBody: ObjectBody{NameLabel: "Title", StatusLabel: "Status", Statuses: []StatusOption{
				st("draft", "Draft", "neutral"), st("published", "Published", "success"), st("archived", "Archived", "neutral")},
				Fields: []ObjectField{of("category", "Category", "text"), ofReq(of("body", "Answer", "richtext")), of("keywords", "Keywords", "text")}}},

		// ---- enterprise model (D-111…D-116) ----
		// Money received against invoices. The invoice's paid amount and balance are
		// worked out from these records (crm.payment_allocations), never typed in.
		{Key: "payments", Module: "finance", Singular: "Payment", Plural: "Payments", Icon: "banknote", Prefix: "PAY",
			Description: "Money received from customers, applied to one or more invoices.",
			ObjectBody: ObjectBody{NameLabel: "Payment", StatusLabel: "Status", Statuses: []StatusOption{
				st("pending", "Pending", "warning"), st("authorized", "Authorized", "primary"), st("paid", "Paid", "success"),
				st("failed", "Failed", "danger"), st("partially_refunded", "Partially refunded", "warning"), st("refunded", "Refunded", "neutral"),
				st("cancelled", "Cancelled", "neutral")},
				Fields: []ObjectField{
					ofReq(of("amount", "Amount", "currency")), ofReq(of("paymentDate", "Payment date", "date")),
					ofSelect("paymentMethod", "Payment method", paymentMethods), of("reference", "Reference number", "text"),
					ofLookup("invoiceId", "Invoice", "invoices"), ofLookup("orderId", "Sales order", "sales_orders"),
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"),
					of("currency", "Currency", "text"), of("externalId", "External transaction ID", "text"),
					of("refundedAmount", "Refunded", "currency"), of("allocatedAmount", "Applied to invoices", "currency"),
					of("unappliedAmount", "Not yet applied", "currency"), of("notes", "Notes", "textarea")}}},
		{Key: "contracts", Module: "sales_docs", Singular: "Contract", Plural: "Contracts", Icon: "file-text", Prefix: "CON",
			Description: "Agreements with customers and vendors: term, value and renewal.",
			ObjectBody: ObjectBody{NameLabel: "Contract name", StatusLabel: "Status", Statuses: []StatusOption{
				st("draft", "Draft", "neutral"), st("active", "Active", "success"), st("expiring", "Expiring", "warning"),
				st("renewed", "Renewed", "primary"), st("expired", "Expired", "danger"), st("cancelled", "Cancelled", "neutral")},
				Fields: []ObjectField{
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"),
					ofReq(of("startDate", "Start date", "date")), ofReq(of("endDate", "End date", "date")), of("renewalDate", "Renewal date", "date"),
					of("contractValue", "Contract value", "currency"), of("currency", "Currency", "text"),
					of("autoRenew", "Renews automatically", "boolean"), of("renewalNoticeDays", "Renewal notice (days)", "number"),
					ofLookup("opportunityId", "Opportunity", "opportunities"), ofLookup("quoteId", "Quote", "quotes"),
					ofLookup("orderId", "Sales order", "sales_orders"), ofLookup("subscriptionId", "Subscription", "subscriptions"),
					of("terms", "Terms", "textarea"), of("description", "Description", "textarea")}}},
		{Key: "assets", Module: "catalog", Singular: "Asset", Plural: "Assets", Icon: "box", Prefix: "AST",
			Description: "What a customer owns or has installed: the product, serial number and warranty.",
			ObjectBody: ObjectBody{NameLabel: "Asset name", StatusLabel: "Status", Statuses: []StatusOption{
				st("active", "Active", "success"), st("installed", "Installed", "primary"), st("inactive", "Inactive", "neutral"),
				st("under_repair", "Under repair", "warning"), st("retired", "Retired", "neutral"), st("cancelled", "Cancelled", "danger")},
				Fields: []ObjectField{
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"),
					ofLookup("itemId", "Product or service", "catalog_items"), of("serialNumber", "Serial number", "text"),
					of("quantity", "Quantity", "number"), of("price", "Price", "currency"),
					of("purchaseDate", "Purchase date", "date"), of("installDate", "Installation date", "date"),
					of("warrantyStart", "Warranty starts", "date"), of("warrantyEnd", "Warranty ends", "date"),
					of("location", "Location", "text"), ofLookup("parentAssetId", "Part of", "assets"),
					ofLookup("contractId", "Contract", "contracts"), ofLookup("subscriptionId", "Subscription", "subscriptions"),
					of("description", "Description", "textarea")}}},
		{Key: "sla_policies", Module: "tickets", Singular: "SLA policy", Plural: "SLA policies", Icon: "zap", Prefix: "SLA",
			Description: "How fast cases must be answered and solved, by priority.",
			ObjectBody: ObjectBody{NameLabel: "Policy name", StatusLabel: "Status", Statuses: []StatusOption{
				st("active", "Active", "success"), st("inactive", "Inactive", "neutral")},
				Fields: []ObjectField{
					ofSelect("priority", "Applies to priority", opts("any", "Any priority", "critical", "Critical", "high", "High", "medium", "Medium", "low", "Low")),
					ofReq(of("firstResponseMinutes", "First response within (minutes)", "number")),
					ofReq(of("resolutionMinutes", "Resolution within (minutes)", "number")),
					{Key: "businessHoursOnly", Label: "Count business hours only", Type: "boolean", HelpText: "Off = the clock runs day and night."},
					{Key: "businessStart", Label: "Business day starts", Type: "text", HelpText: "24-hour time, e.g. 09:00"},
					{Key: "businessEnd", Label: "Business day ends", Type: "text", HelpText: "24-hour time, e.g. 18:00"},
					{Key: "workDays", Label: "Working days", Type: "multiselect", Options: opts("mon", "Monday", "tue", "Tuesday", "wed", "Wednesday", "thu", "Thursday", "fri", "Friday", "sat", "Saturday", "sun", "Sunday")},
					{Key: "holidays", Label: "Holidays", Type: "textarea", HelpText: "Dates the clock doesn't run, one per line or comma-separated: 2026-12-25"},
					{Key: "autoEscalate", Label: "Escalate the case when breached", Type: "boolean"},
					{Key: "isDefault", Label: "Use when no entitlement applies", Type: "boolean"},
					of("description", "Description", "textarea")}}},
		{Key: "entitlements", Module: "tickets", Singular: "Entitlement", Plural: "Entitlements", Icon: "ticket", Prefix: "ENT",
			Description: "The support a customer is entitled to: level, hours and the SLA that applies.",
			ObjectBody: ObjectBody{NameLabel: "Entitlement name", StatusLabel: "Status", Statuses: []StatusOption{
				st("active", "Active", "success"), st("inactive", "Inactive", "neutral"), st("expired", "Expired", "danger")},
				Fields: []ObjectField{
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"),
					ofLookup("contractId", "Contract", "contracts"), ofLookup("slaPolicyId", "SLA policy", "sla_policies"),
					ofSelect("supportLevel", "Support level", opts("basic", "Basic", "premium", "Premium", "enterprise", "24x7 Enterprise")),
					of("startDate", "Start date", "date"), of("endDate", "End date", "date"),
					ofLookup("itemId", "Product or service", "catalog_items"), ofLookup("assetId", "Asset", "assets"),
					of("supportHours", "Support hours", "text"),
					{Key: "channels", Label: "Channels", Type: "multiselect", Options: opts("email", "Email", "phone", "Phone", "chat", "Chat", "web", "Web", "onsite", "On site")},
					of("casesIncluded", "Cases included", "number"), of("description", "Description", "textarea")}}},
		// Customer-facing bookings for a service. General scheduling stays in Calendar events.
		{Key: "appointments", Module: "calendar", Singular: "Appointment", Plural: "Appointments", Icon: "calendar", Prefix: "APT",
			Description: "Bookings with customers for a service: who, when, where and how it went.",
			ObjectBody: ObjectBody{NameLabel: "Subject", StatusLabel: "Status", Statuses: []StatusOption{
				st("scheduled", "Scheduled", "primary"), st("confirmed", "Confirmed", "primary"), st("in_progress", "In progress", "warning"),
				st("completed", "Completed", "success"), st("cancelled", "Cancelled", "danger"), st("no_show", "No show", "danger"),
				st("rescheduled", "Rescheduled", "neutral")},
				Fields: []ObjectField{
					ofReq(of("startsAt", "Starts", "datetime")), of("endsAt", "Ends", "datetime"), of("timezone", "Time zone", "text"),
					ofLookup("contactId", "Contact", "contacts"), ofLookup("accountId", "Account", "accounts"),
					ofLookup("itemId", "Service", "catalog_items"), ofLookup("assignedTo", "Assigned to", "users"),
					of("location", "Location", "text"), of("meetingLink", "Meeting link", "url"),
					ofSelect("reminderMinutes", "Reminder", opts("0", "At start", "10", "10 minutes before", "30", "30 minutes before", "60", "1 hour before", "1440", "1 day before")),
					ofLookup("opportunityId", "Opportunity", "opportunities"), ofLookup("caseId", "Case", "cases"),
					of("notes", "Notes", "textarea"), of("cancellationReason", "Cancellation reason", "text"),
					ofLookup("rescheduledFrom", "Rescheduled from", "appointments")}}},

		// ---- commercial, sales-execution and service model (D-118…D-127) ----
		// A sales territory. The tree is parentTerritoryId; who and which accounts belong
		// to it is crm.territory_assignments.
		{Key: "territories", Module: "opportunities", Singular: "Territory", Plural: "Territories", Icon: "map-pin", Prefix: "TER",
			Description: "Sales territories as a tree: regions, states, areas or segments, with their accounts and people.",
			ObjectBody: ObjectBody{NameLabel: "Territory name", StatusLabel: "Status", Statuses: []StatusOption{
				st("active", "Active", "success"), st("inactive", "Inactive", "neutral")},
				Fields: []ObjectField{
					of("territoryCode", "Short code", "text"), ofLookup("parentTerritoryId", "Parent territory", "territories"),
					ofSelect("territoryType", "Type", opts("global", "Global", "region", "Region", "country", "Country", "state", "State", "area", "Area", "segment", "Segment", "industry", "Industry")),
					ofLookup("managerId", "Manager", "users"), of("priority", "Priority", "number"),
					of("effectiveFrom", "Effective from", "date"), of("effectiveTo", "Effective to", "date"), of("description", "Description", "textarea")}}},
		// Money given back on a payment. The payment's refunded amount is the sum of its
		// succeeded refunds; which invoices lose it is crm.refund_allocations.
		{Key: "refunds", Module: "finance", Singular: "Refund", Plural: "Refunds", Icon: "banknote", Prefix: "RF",
			Description: "Money returned to a customer against a payment they made.",
			ObjectBody: ObjectBody{NameLabel: "Refund", StatusLabel: "Status", Statuses: []StatusOption{
				st("pending", "Pending approval", "warning"), st("processing", "Processing", "primary"), st("succeeded", "Succeeded", "success"),
				st("failed", "Failed", "danger"), st("cancelled", "Cancelled", "neutral")},
				Fields: []ObjectField{
					ofReq(ofLookup("paymentId", "Payment", "payments")), ofReq(of("amount", "Amount", "currency")), of("currency", "Currency", "text"),
					ofReq(of("refundDate", "Refund date", "date")), of("reason", "Reason", "text"), of("reference", "Reference number", "text"),
					of("externalId", "External transaction ID", "text"), ofLookup("accountId", "Account", "accounts"), of("notes", "Notes", "textarea")}}},
		// A credit given to a customer, applied to invoices through crm.credit_allocations.
		{Key: "credit_notes", Module: "finance", Singular: "Credit note", Plural: "Credit notes", Icon: "file-text", Prefix: "CN",
			Description: "Credit given to a customer: applied to an invoice, or kept on account for a later one.",
			ObjectBody: ObjectBody{NameLabel: "Credit note", StatusLabel: "Status", Statuses: []StatusOption{
				st("draft", "Draft", "neutral"), st("pending_approval", "Pending approval", "warning"), st("issued", "Issued", "primary"),
				st("partially_applied", "Partially applied", "warning"), st("applied", "Fully applied", "success"), st("cancelled", "Cancelled", "neutral")},
				Fields: []ObjectField{
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"), ofLookup("invoiceId", "Invoice", "invoices"),
					of("issueDate", "Issue date", "date"), of("currency", "Currency", "text"),
					of("subtotal", "Subtotal", "currency"), of("tax", "Tax", "currency"), ofReq(of("total", "Total", "currency")),
					of("appliedAmount", "Applied", "currency"), of("remainingAmount", "Remaining", "currency"),
					of("reason", "Reason", "text"), of("description", "Notes", "textarea")}}},
		// An extra charge on an invoice already issued.
		{Key: "debit_notes", Module: "finance", Singular: "Debit note", Plural: "Debit notes", Icon: "file-text", Prefix: "DN",
			Description: "An additional charge to a customer on an invoice that was already issued.",
			ObjectBody: ObjectBody{NameLabel: "Debit note", StatusLabel: "Status", Statuses: []StatusOption{
				st("draft", "Draft", "neutral"), st("pending_approval", "Pending approval", "warning"), st("issued", "Issued", "primary"), st("cancelled", "Cancelled", "neutral")},
				Fields: []ObjectField{
					ofReq(ofLookup("invoiceId", "Invoice", "invoices")), ofLookup("accountId", "Account", "accounts"),
					of("issueDate", "Issue date", "date"), of("currency", "Currency", "text"), ofReq(of("total", "Amount", "currency")),
					of("reason", "Reason", "text"), of("description", "Notes", "textarea")}}},
		// A write-off or other correction to what an invoice still owes.
		{Key: "adjustments", Module: "finance", Singular: "Adjustment", Plural: "Adjustments", Icon: "clipboard", Prefix: "ADJ",
			Description: "Write-offs and corrections to what an invoice still owes, each with a reason.",
			ObjectBody: ObjectBody{NameLabel: "Adjustment", StatusLabel: "Status", Statuses: []StatusOption{
				st("draft", "Draft", "neutral"), st("pending_approval", "Pending approval", "warning"), st("approved", "Approved", "success"),
				st("rejected", "Rejected", "danger"), st("cancelled", "Cancelled", "neutral")},
				Fields: []ObjectField{
					ofReq(ofLookup("invoiceId", "Invoice", "invoices")), ofLookup("accountId", "Account", "accounts"),
					ofSelect("adjustmentType", "Type", opts("write_off", "Write-off", "rounding", "Rounding", "discount", "Late discount", "other", "Other")),
					ofReq(of("amount", "Amount", "currency")), of("currency", "Currency", "text"), of("adjustmentDate", "Date", "date"),
					ofReq(of("reason", "Reason", "text")), of("reference", "Reference", "text"), of("description", "Notes", "textarea")}}},
		// Work to be done for a customer, usually from a case.
		{Key: "work_orders", Module: "tickets", Singular: "Work order", Plural: "Work orders", Icon: "wrench", Prefix: "WO",
			Description: "Work to carry out for a customer: what, where, when, by whom and what it cost.",
			ObjectBody: ObjectBody{NameLabel: "Subject", StatusLabel: "Status", Statuses: []StatusOption{
				st("new", "New", "primary"), st("planned", "Planned", "primary"), st("scheduled", "Scheduled", "primary"), st("in_progress", "In progress", "warning"),
				st("on_hold", "On hold", "neutral"), st("completed", "Completed", "success"), st("cancelled", "Cancelled", "danger")},
				Fields: []ObjectField{
					ofSelect("priority", "Priority", opts("critical", "Critical", "high", "High", "medium", "Medium", "low", "Low")),
					ofLookup("accountId", "Account", "accounts"), ofLookup("contactId", "Contact", "contacts"), ofLookup("caseId", "Case", "cases"),
					ofLookup("assetId", "Asset", "assets"), ofLookup("contractId", "Contract", "contracts"), ofLookup("entitlementId", "Entitlement", "entitlements"),
					ofLookup("resourceId", "Assigned resource", "service_resources"), ofLookup("territoryId", "Service territory", "territories"),
					of("scheduledStart", "Scheduled start", "datetime"), of("scheduledEnd", "Scheduled end", "datetime"),
					of("actualStart", "Actual start", "datetime"), of("actualEnd", "Actual end", "datetime"), of("location", "Location", "text"),
					of("estimatedCost", "Estimated cost", "currency"), of("actualCost", "Actual cost", "currency"), of("total", "Billable total", "currency"),
					ofLookup("invoiceId", "Invoice", "invoices"), of("description", "Description", "richtext"), of("completionNotes", "Completion notes", "textarea")}}},
		// A person, crew or outside provider who can be booked for work and appointments.
		{Key: "service_resources", Module: "tickets", Singular: "Service resource", Plural: "Service resources", Icon: "truck", Prefix: "RES",
			Description: "Technicians, crews and outside providers that can be booked: skills, working hours and capacity.",
			ObjectBody: ObjectBody{NameLabel: "Resource name", StatusLabel: "Status", Statuses: []StatusOption{
				st("active", "Active", "success"), st("inactive", "Inactive", "neutral")},
				Fields: []ObjectField{
					ofSelect("resourceType", "Type", opts("technician", "Technician", "employee", "Employee", "crew", "Crew", "external", "External provider")),
					ofLookup("userId", "User", "users"), of("skills", "Skills (comma separated)", "text"), ofLookup("territoryId", "Service territory", "territories"),
					of("workStart", "Working hours start (HH:MM)", "text"), of("workEnd", "Working hours end (HH:MM)", "text"),
					of("workDays", "Working days (mon,tue,…)", "text"), of("holidays", "Days off (YYYY-MM-DD, comma separated)", "textarea"),
					of("capacity", "Jobs at the same time", "number"), of("phone", "Phone", "phone"), of("homeLocation", "Base location", "text"),
					of("description", "Notes", "textarea")}}},
		// Time a resource can't be booked (leave, training, travel).
		{Key: "resource_absences", Module: "tickets", Singular: "Resource absence", Plural: "Resource absences", Icon: "calendar", Prefix: "ABS",
			Description: "Periods when a service resource can't be booked.",
			ObjectBody: ObjectBody{NameLabel: "Reason", Statuses: []StatusOption{},
				Fields: []ObjectField{
					ofReq(ofLookup("resourceId", "Resource", "service_resources")), ofReq(of("startsAt", "From", "datetime")), ofReq(of("endsAt", "Until", "datetime")),
					of("description", "Notes", "textarea")}}},
	}
}

// standardUpgrades (D-111…D-116) add fields, statuses and choices to standard objects that
// already exist in a database. Nothing existing is renamed or removed.
type objectUpgrade struct {
	fields   []ObjectField
	statuses []StatusOption
	options  map[string][]Option // field key → choices to add
}

func standardUpgrades() map[string]objectUpgrade {
	return map[string]objectUpgrade{
		"catalog_items": {fields: []ObjectField{
			ofSelect("itemType", "Type", opts("product", "Product", "service", "Service")),
			ofSelect("billingFrequency", "Billed", opts("one_time", "One time", "hourly", "Hourly", "monthly", "Monthly", "quarterly", "Quarterly", "yearly", "Yearly")),
			of("durationMinutes", "Duration (minutes)", "number"),
		}},
		"cases": {
			fields: []ObjectField{
				ofLookup("assetId", "Asset", "assets"), ofLookup("contractId", "Contract", "contracts"),
				ofLookup("entitlementId", "Entitlement", "entitlements"), ofLookup("itemId", "Product or service", "catalog_items"),
				ofLookup("slaPolicyId", "SLA policy", "sla_policies"),
				of("firstResponseDueAt", "First response by", "datetime"), of("firstRespondedAt", "First responded", "datetime"),
				of("slaBreached", "SLA breached", "boolean"), of("escalatedAt", "Escalated on", "datetime"),
			},
			statuses: []StatusOption{st("assigned", "Assigned", "primary"), st("pending", "Pending customer", "neutral")},
			options:  map[string][]Option{"priority": opts("critical", "Critical")},
		},
		"invoices": {fields: []ObjectField{
			of("balanceDue", "Balance due", "currency"), ofLookup("contractId", "Contract", "contracts"),
			ofLookup("subscriptionId", "Subscription", "subscriptions"), ofLookup("opportunityId", "Opportunity", "opportunities"),
		}},
		"subscriptions":   {fields: []ObjectField{ofLookup("contractId", "Contract", "contracts"), ofLookup("itemId", "Product or service", "catalog_items")}},
		"tasks":           {fields: []ObjectField{ofLookup("contractId", "Contract", "contracts"), ofLookup("assetId", "Asset", "assets")}},
		"opportunities":   {fields: []ObjectField{of("territory", "Territory", "text")}},
		"expenses":        {fields: []ObjectField{ofLookup("purchaseOrderId", "Purchase order", "purchase_orders")}},
		"purchase_orders": {fields: []ObjectField{ofLookup("contractId", "Contract", "contracts")}},
		"line_items":      {fields: []ObjectField{ofLookup("contractId", "Contract", "contracts")}},
	}
}

// upgradeStandardObjects applies each batch of upgrades once (marker in crm.connector_state).
func upgradeStandardObjects(ctx context.Context, tx pgx.Tx) error {
	if err := applyObjectUpgrades(ctx, tx, "objects:enterprise-v1", standardUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:commercial-v1", commercialUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:dealership-v1", dealershipUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:dealership-v2", dealershipMoreUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:common-v1", commonOpsUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:links-v1", linkUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:serials-v1", serialUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:flow-v1", flowUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:flow-v2", map[string]objectUpgrade{
		"instalments": {fields: []ObjectField{ofLookup("quoteId", "Quote", "quotes")}},
	}); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:trade-v1", tradeUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:stock-link-v1", stockLinkUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:legal-v2", legalUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:legal-v3", legalAcceptUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:legal-v4", legalBlueprintUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:legal-v5", legalConflictOptions()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:legal-v6", legalExtraUpgrades()); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:furniture-v1", furnitureUpgrades()); err != nil {
		return err
	}
	// Product photos (D-193): taken on the phone or added on the desktop; the first is the cover.
	if err := applyObjectUpgrades(ctx, tx, "objects:photos-v1", map[string]objectUpgrade{
		"catalog_items": {fields: []ObjectField{of("photos", "Photos", "files")}},
	}); err != nil {
		return err
	}
	if err := applyObjectUpgrades(ctx, tx, "objects:insurance-v2", insuranceUpgrades()); err != nil {
		return err
	}
	if err := markTradeOnly(ctx, tx); err != nil {
		return err
	}
	return productsLabel(ctx, tx)
}

// flowUpgrades (D-170): what the customer happy flow adds — money taken against a quote,
// the balance task, and service tickets.
func flowUpgrades() map[string]objectUpgrade {
	return map[string]objectUpgrade{
		"quotes":   {fields: []ObjectField{of("amountPaid", "Paid so far", "currency"), of("balanceDue", "Balance due", "currency")}},
		"payments": {fields: []ObjectField{ofLookup("quoteId", "Quote", "quotes"), ofLookup("opportunityId", "Opportunity", "opportunities")}},
		"tasks":    {fields: []ObjectField{ofLookup("quoteId", "Quote", "quotes")}},
		"cases":    {options: map[string][]Option{"category": opts("service", "Service")}},
	}
}

// productsLabel (once): the catalog is the product list, so it is called Products — unless
// the business renamed it already.
func productsLabel(ctx context.Context, tx pgx.Tx) error {
	const marker = "objects:products-label-v1"
	tag, err := tx.Exec(ctx, `INSERT INTO crm.connector_state (key, value) VALUES ($1, '{"done":true}') ON CONFLICT (key) DO NOTHING`, marker)
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE crm.object_definitions SET singular = 'Product', plural = 'Products',
		definition = jsonb_set(definition, '{nameLabel}', '"Product name"'), updated_at = now()
		WHERE key = 'catalog_items' AND is_standard AND singular = 'Catalog item' AND plural = 'Catalog'`)
	return err
}

// allStandardObjects is the general CRM plus the industry packs.
func allStandardObjects() []ObjectDefinition {
	all := append(standardObjects(), dealershipObjects()...)
	all = append(all, dealershipMoreObjects()...)
	all = append(all, insuranceObjects()...)
	all = append(all, packMoreObjects()...)
	all = append(all, careObjects()...)
	all = append(all, commonOpsObjects()...)
	all = append(all, catalogObjects()...)
	all = append(all, legalObjects()...)
	return append(all, consentObject())
}

// commercialUpgrades (D-118…D-127): the fields the commercial and service model adds to
// objects that already exist.
func commercialUpgrades() map[string]objectUpgrade {
	money := func(base string) []ObjectField {
		return []ObjectField{of("currency", "Currency", "text"), of("exchangeRate", "Exchange rate", "number"), of(base, "Amount in base currency", "currency")}
	}
	approval := ofSelect("approvalStatus", "Approval", opts("not_required", "Not required", "pending", "Pending", "approved", "Approved", "rejected", "Rejected"))
	return map[string]objectUpgrade{
		"opportunities": {fields: append([]ObjectField{ofLookup("territoryId", "Sales territory", "territories")}, money("baseAmount")...)},
		"quotes": {fields: append([]ObjectField{of("discountPercent", "Largest discount", "percent"), approval, of("quoteVersion", "Version", "number"),
			ofLookup("previousQuoteId", "Previous version", "quotes")}, money("baseTotal")...)},
		"sales_orders": {fields: append([]ObjectField{of("discount", "Discount", "currency"), ofLookup("priceBookId", "Price book", "price_books")}, money("baseTotal")...)},
		"invoices": {fields: append([]ObjectField{of("discount", "Discount", "currency"), ofLookup("priceBookId", "Price book", "price_books"),
			ofLookup("quoteId", "Quote", "quotes"), ofLookup("workOrderId", "Work order", "work_orders"),
			of("creditedAmount", "Credited", "currency"), of("debitedAmount", "Debit notes", "currency"), of("writtenOffAmount", "Written off", "currency"),
			of("finalizedAt", "Finalized on", "datetime")}, money("baseTotal")...)},
		"payments":  {fields: []ObjectField{of("exchangeRate", "Exchange rate", "number"), of("baseAmount", "Amount in base currency", "currency")}},
		"expenses":  {fields: money("baseAmount")},
		"income":    {fields: money("baseAmount")},
		"contracts": {fields: []ObjectField{of("exchangeRate", "Exchange rate", "number"), of("baseValue", "Value in base currency", "currency"), ofLookup("priceBookId", "Price book", "price_books")}},
		"price_books": {fields: []ObjectField{of("currency", "Currency", "text"), of("isDefault", "Default price book", "boolean"),
			ofLookup("accountId", "Only for this customer", "accounts")}},
		"line_items": {fields: []ObjectField{
			of("listPrice", "List price", "currency"), of("discountAmount", "Discount amount", "currency"), of("taxRate", "Tax rate", "percent"),
			of("taxAmount", "Tax", "currency"), of("unitCost", "Unit cost", "currency"), of("priceBookEntryId", "Price book entry", "text"),
			of("pricingNote", "How it was priced", "text"), ofLookup("bundleLineId", "Part of bundle line", "line_items"),
			ofLookup("workOrderId", "Work order", "work_orders"), ofLookup("creditNoteId", "Credit note", "credit_notes"),
			of("startDate", "Starts", "date"), of("endDate", "Ends", "date"),
			ofSelect("billingFrequency", "Billed", opts("one_time", "One time", "hourly", "Hourly", "monthly", "Monthly", "quarterly", "Quarterly", "yearly", "Yearly")),
			of("durationMinutes", "Duration (minutes)", "number"), of("sortOrder", "Order", "number"),
		}},
		"catalog_items": {fields: []ObjectField{
			of("family", "Product family", "text"), of("isBundle", "Sold as a bundle", "boolean"), of("cost", "Cost", "currency"),
			of("serviceCategory", "Service category", "text"), of("skillsRequired", "Skills needed (comma separated)", "text"),
			of("capacity", "Bookings at the same time", "number"),
			ofSelect("serviceLocation", "Where it is delivered", opts("on_site", "At the customer", "in_store", "At our place", "remote", "Remote")),
			of("workOrderEligible", "Can be put on a work order", "boolean"),
		}},
		"appointments": {fields: []ObjectField{
			ofLookup("resourceId", "Resource", "service_resources"), ofLookup("workOrderId", "Work order", "work_orders"),
			of("durationMinutes", "Duration (minutes)", "number"),
			ofSelect("bookingSource", "Booked through", opts("staff", "Staff", "phone", "Phone", "web", "Website", "app", "App", "walk_in", "Walk-in")),
		}},
		"sla_policies": {fields: []ObjectField{
			of("assignmentMinutes", "Assign within (minutes)", "number"), of("customerUpdateMinutes", "Update the customer every (minutes)", "number"),
			of("warnPercent", "Warn at (% of time used)", "number"), ofLookup("escalateTo", "Escalate to", "users"),
		}},
		"entitlements": {fields: []ObjectField{
			of("hoursIncluded", "Service hours included", "number"), of("casesUsed", "Cases used", "number"), of("hoursUsed", "Hours used", "number"),
			ofSelect("overagePolicy", "When the allowance is used up", opts("allow", "Allow and flag", "block", "Block new cases")),
		}},
		"cases":  {fields: []ObjectField{of("assignedAt", "Assigned on", "datetime"), of("lastCustomerUpdateAt", "Customer last updated", "datetime"), of("entitlementExceeded", "Over entitlement", "boolean")}},
		"assets": {fields: []ObjectField{ofLookup("workOrderId", "Last work order", "work_orders"), of("replacedOn", "Replaced on", "date")}},
	}
}

func applyObjectUpgrades(ctx context.Context, tx pgx.Tx, marker string, upgrades map[string]objectUpgrade) error {
	var done bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM crm.connector_state WHERE key = $1)`, marker).Scan(&done); err != nil || done {
		return err
	}
	for key, up := range upgrades {
		var raw []byte
		err := tx.QueryRow(ctx, `SELECT definition FROM crm.object_definitions WHERE key = $1 AND is_standard`, key).Scan(&raw)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		var stored ObjectBody
		if json.Unmarshal(raw, &stored) != nil {
			continue
		}
		changed := false
		have := map[string]int{}
		for i, f := range stored.Fields {
			have[f.Key] = i
		}
		for _, f := range up.fields {
			if _, ok := have[f.Key]; !ok {
				stored.Fields = append(stored.Fields, f)
				changed = true
			}
		}
		for field, add := range up.options {
			i, ok := have[field]
			if !ok {
				continue
			}
			known := map[string]bool{}
			for _, o := range stored.Fields[i].Options {
				known[o.Value] = true
			}
			for _, o := range add {
				if !known[o.Value] {
					// Critical sorts first: a new top choice goes to the front.
					stored.Fields[i].Options = append([]Option{o}, stored.Fields[i].Options...)
					changed = true
				}
			}
		}
		knownStatus := map[string]bool{}
		for _, s := range stored.Statuses {
			knownStatus[s.Value] = true
		}
		for _, s := range up.statuses {
			if !knownStatus[s.Value] {
				stored.Statuses = append(stored.Statuses, s)
				changed = true
			}
		}
		if changed {
			out, _ := json.Marshal(stored)
			if _, err := tx.Exec(ctx, `UPDATE crm.object_definitions SET definition = $2, updated_at = now() WHERE key = $1`, key, out); err != nil {
				return err
			}
		}
	}
	_, err := tx.Exec(ctx, `INSERT INTO crm.connector_state (key, value) VALUES ($1, '{"done":true}') ON CONFLICT (key) DO NOTHING`, marker)
	return err
}

// standardFieldAdditions are fields added to standard objects after they first shipped
// (D-97). Each batch is applied to stored definitions once (see addStandardFields), so a
// field an owner later removes on purpose stays removed.
func standardFieldAdditions() map[string][]ObjectField {
	return map[string][]ObjectField{
		"opportunities": {
			ofSelect("pipeline", "Pipeline", opts("sales", "Sales", "renewals", "Renewals", "partners", "Partners")),
			ofSelect("forecastCategory", "Forecast category", opts("pipeline", "Pipeline", "best_case", "Best case", "commit", "Commit", "closed", "Closed", "omitted", "Omitted")),
			of("lostReason", "Lost reason", "text"), ofLookup("priceBookId", "Price book", "price_books"),
		},
		"tasks": {
			ofSelect("recurrence", "Repeats", recurrence), of("reminderAt", "Remind me", "datetime"), ofLookup("caseId", "Case", "cases"),
		},
		"events": {
			of("attendees", "Attendees", "text"), ofSelect("reminderMinutes", "Reminder", opts("0", "At start", "10", "10 minutes before", "30", "30 minutes before", "60", "1 hour before", "1440", "1 day before")),
			ofSelect("kind", "Type", opts("meeting", "Meeting", "call", "Call", "visit", "Visit", "follow_up", "Follow-up")),
			ofLookup("opportunityId", "Opportunity", "opportunities"), ofLookup("caseId", "Case", "cases"),
		},
		"cases": {
			ofSelect("category", "Category", opts("question", "Question", "problem", "Problem", "feature_request", "Feature request", "billing", "Billing", "other", "Other")),
			of("slaDueAt", "Respond by", "datetime"), of("closedAt", "Closed on", "datetime"), ofLookup("solutionId", "Knowledge article", "solutions"),
		},
		"communications": {
			of("durationMinutes", "Duration (minutes)", "number"), ofLookup("opportunityId", "Opportunity", "opportunities"), ofLookup("caseId", "Case", "cases"),
		},
		"catalog_items": {
			of("cost", "Cost", "currency"),
		},
	}
}

var (
	paymentMethods = opts("cash", "Cash", "upi", "UPI", "bank_transfer", "Bank transfer", "card", "Card", "cheque", "Cheque", "other", "Other")
	recurrence     = opts("none", "Doesn't repeat", "weekly", "Weekly", "monthly", "Monthly", "quarterly", "Quarterly", "yearly", "Yearly")
)

// addStandardFields appends the field additions to stored standard definitions, once
// (marker in crm.connector_state). Existing fields and their values are never touched.
func addStandardFields(ctx context.Context, tx pgx.Tx) error {
	const marker = "objects:standard-fields-v2"
	var done bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM crm.connector_state WHERE key = $1)`, marker).Scan(&done); err != nil || done {
		return err
	}
	for key, add := range standardFieldAdditions() {
		var raw []byte
		err := tx.QueryRow(ctx, `SELECT definition FROM crm.object_definitions WHERE key = $1 AND is_standard`, key).Scan(&raw)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		var stored ObjectBody
		if json.Unmarshal(raw, &stored) != nil {
			continue
		}
		have := map[string]bool{}
		for _, f := range stored.Fields {
			have[f.Key] = true
		}
		changed := false
		for _, f := range add {
			if !have[f.Key] {
				stored.Fields = append(stored.Fields, f)
				changed = true
			}
		}
		if changed {
			out, _ := json.Marshal(stored)
			if _, err := tx.Exec(ctx, `UPDATE crm.object_definitions SET definition = $2, updated_at = now() WHERE key = $1`, key, out); err != nil {
				return err
			}
		}
	}
	_, err := tx.Exec(ctx, `INSERT INTO crm.connector_state (key, value) VALUES ($1, '{"done":true}') ON CONFLICT (key) DO NOTHING`, marker)
	return err
}

// ---- registry ----

var registry = struct {
	sync.RWMutex
	defs  map[string]*ObjectDefinition
	specs map[string]*objectSpec
}{defs: map[string]*ObjectDefinition{}, specs: map[string]*objectSpec{}}

// specFor is the record spec of any object: built-in or defined as data (active only).
func specFor(key string) *objectSpec {
	if s := specs[key]; s != nil {
		return s
	}
	registry.RLock()
	defer registry.RUnlock()
	return registry.specs[key]
}

// dynamicSpecs lists the active objects defined as data, in module-catalog order.
func dynamicSpecs() []*objectSpec {
	registry.RLock()
	defer registry.RUnlock()
	out := make([]*objectSpec, 0, len(registry.specs))
	for _, s := range registry.specs {
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].order < out[j].order || (out[i].order == out[j].order && out[i].Plural < out[j].Plural)
	})
	return out
}

func definitionFor(key string) *ObjectDefinition {
	registry.RLock()
	defer registry.RUnlock()
	return registry.defs[key]
}

func moduleOrder(module string) int {
	for i, m := range platform.ModuleCatalog {
		if m.Key == module {
			return i
		}
	}
	return 1000
}

func buildSpec(d *ObjectDefinition) *objectSpec {
	name := req(text("name", d.NameLabel, "name"))
	if name.Label == "" {
		name.Label = "Name"
	}
	// A built-in record that is about a customer or a product names itself (D-170): the
	// name is filled in from what was picked, so nobody types "Quote for Senthil".
	if d.Standard && !namedByHand[d.Key] {
		name.Required = false
		name.HelpText = "Leave empty: it is named from the customer and product you pick."
	}
	fields := []Field{name}
	hasStatus := len(d.Statuses) > 0
	if hasStatus {
		label := d.StatusLabel
		if label == "" {
			label = "Status"
		}
		fields = append(fields, sel("status", label, "status", statusOptions(d.Statuses)))
	}
	search := []string{"t.name", "t.code"}
	var main, long, highlights, listCols []string
	main = append(main, "name")
	if hasStatus {
		main = append(main, "status")
		highlights = append(highlights, "status")
		listCols = append(listCols, "status")
	}
	for _, f := range d.Fields {
		fields = append(fields, Field{Key: f.Key, Label: f.Label, Type: f.Type, Required: f.Required, Options: f.Options, Lookup: f.Lookup, Unique: f.Unique, HelpText: f.HelpText, Only: f.Only})
		switch f.Type {
		case "text", "email", "phone":
			search = append(search, "t.custom->>'"+f.Key+"'")
		}
		if f.Type == "textarea" || f.Type == "richtext" {
			long = append(long, f.Key)
			continue
		}
		main = append(main, f.Key)
		if len(highlights) < 5 && f.Type != "multiselect" {
			highlights = append(highlights, f.Key)
		}
		if len(listCols) < 5 {
			listCols = append(listCols, f.Key)
		}
	}
	highlights = append(highlights, "ownerId")
	if cols, ok := listColumnsFor[d.Key]; ok {
		listCols = append([]string{}, cols...)
	}
	listCols = append(listCols, "ownerId", "createdAt")
	sections := []Section{{ID: "main", Title: d.Singular + " information", Columns: 2, Fields: main}}
	if len(long) > 0 {
		sections = append(sections, Section{ID: "details", Title: "Details", Columns: 1, Fields: long})
	}
	sections = append(sections, systemSection)
	s := &objectSpec{
		Key: d.Key, Table: "obj_" + d.Key, Singular: d.Singular, Plural: d.Plural, Prefix: d.Prefix,
		TitleSQL: "t.name", SearchSQL: search, Fields: withSystem(fields...), ListColumns: listCols,
		Layout: Layout{Highlights: highlights, Sections: sections}, Icon: d.Icon, Custom: true, order: moduleOrder(d.Module),
	}
	if hasStatus {
		s.StatusField, s.Statuses = "status", d.Statuses
	}
	return s
}

// viewDDL creates the per-object view the record engine reads and writes. The key is
// validated by objectKeyRe (and the table's CHECK), so it is safe in SQL.
func viewDDL(key string) []string {
	return []string{
		`CREATE OR REPLACE VIEW crm.obj_` + key + ` AS SELECT * FROM crm.object_records WHERE object_key = '` + key + `' WITH CASCADED CHECK OPTION`,
		`ALTER VIEW crm.obj_` + key + ` ALTER COLUMN object_key SET DEFAULT '` + key + `'`,
	}
}

// LoadObjects seeds the standard objects (first run), makes sure every object has its
// view, and loads the registry.
func (h *Handler) LoadObjects(ctx context.Context) error {
	err := h.store.WithTx(ctx, func(tx pgx.Tx) error {
		for _, d := range allStandardObjects() {
			raw, _ := json.Marshal(d.ObjectBody)
			if _, err := tx.Exec(ctx, `
				INSERT INTO crm.object_definitions (key, module, singular, plural, description, icon, prefix, definition, is_standard)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true) ON CONFLICT DO NOTHING`,
				d.Key, d.Module, d.Singular, d.Plural, d.Description, d.Icon, d.Prefix, raw); err != nil {
				return err
			}
			if err := addMissingStandardOptions(ctx, tx, d); err != nil {
				return err
			}
		}
		if err := addStandardFields(ctx, tx); err != nil {
			return err
		}
		if err := upgradeStandardObjects(ctx, tx); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT key FROM crm.object_definitions`)
		if err != nil {
			return err
		}
		var keys []string
		for rows.Next() {
			var k string
			if err := rows.Scan(&k); err != nil {
				rows.Close()
				return err
			}
			keys = append(keys, k)
		}
		rows.Close()
		for _, k := range keys {
			if !objectKeyRe.MatchString(k) {
				continue
			}
			for _, ddl := range viewDDL(k) {
				if _, err := tx.Exec(ctx, ddl); err != nil {
					return fmt.Errorf("object view %s: %w", k, err)
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if err := h.reloadObjects(ctx); err != nil {
		return err
	}
	keys := []string{}
	for _, d := range dealershipObjects() {
		keys = append(keys, d.Key)
	}
	if err := h.grantPackAccess(ctx, "access:dealership-v1", keys); err != nil {
		return err
	}
	if err := h.grantPackAccess(ctx, "access:consents-v1", []string{"consents"}); err != nil {
		return err
	}
	more := []string{}
	for _, d := range append(dealershipMoreObjects(), insuranceObjects()...) {
		more = append(more, d.Key)
	}
	if err := h.grantPackAccess(ctx, "access:packs-v2", more); err != nil {
		return err
	}
	v3 := []string{}
	for _, d := range packMoreObjects() {
		v3 = append(v3, d.Key)
	}
	if err := h.grantPackAccess(ctx, "access:packs-v3", v3); err != nil {
		return err
	}
	// Moving the real-estate objects to their new names must never stop the CRM from
	// starting: if it can't be done, say so and carry on with the old names.
	if err := h.retirePackNames(ctx); err != nil {
		slog.Error("crm: real-estate objects not moved to their new names; they keep the old ones", "error", err)
	}
	if err := h.grantPackAccess(ctx, "access:packs-v4", []string{"property_units", "property_visits"}); err != nil {
		return err
	}
	insMore := []string{}
	for _, d := range insuranceMoreObjects() {
		insMore = append(insMore, d.Key)
	}
	if err := h.grantPackAccess(ctx, "access:insurance-v2", insMore); err != nil {
		return err
	}
	legMore := []string{}
	for _, d := range legalMoreObjects() {
		legMore = append(legMore, d.Key)
	}
	if err := h.grantPackAccess(ctx, "access:legal-v2", legMore); err != nil {
		return err
	}
	if err := h.grantPackAccess(ctx, "access:legal-v3", []string{"ethical_walls", "deadline_templates"}); err != nil {
		return err
	}
	if err := h.grantPackAccess(ctx, "access:legal-v4", []string{"data_breaches", "time_entries", "legal_requests"}); err != nil {
		return err
	}
	if err := h.grantPackAccess(ctx, "access:furniture-v1", []string{"product_categories"}); err != nil {
		return err
	}
	furnitureHandler = h
	common := []string{}
	for _, d := range append(careObjects(), commonOpsObjects()...) {
		common = append(common, d.Key)
	}
	if err := h.grantPackAccess(ctx, "access:common-v1", common); err != nil {
		return err
	}
	if err := h.grantPackAccess(ctx, "access:catalog-v1", []string{"catalog_entries"}); err != nil {
		return err
	}
	if err := h.grantPackAccess(ctx, "access:legal-v1", []string{"legal_matters", "court_hearings"}); err != nil {
		return err
	}
	// Vehicles from before D-178 get their stock lines and movements; a failure is logged, not fatal.
	if err := h.backfillVehicleStock(ctx); err != nil {
		slog.Error("crm: vehicles not added to the common stock", "error", err)
	}
	return nil
}

func (h *Handler) listDefinitions(ctx context.Context, q querier) ([]*ObjectDefinition, error) {
	rows, err := q.Query(ctx, `
		SELECT d.key, d.module, d.singular, d.plural, d.description, d.icon, d.prefix, d.definition, d.is_standard, d.status,
		       d.created_at, d.updated_at,
		       (SELECT count(*) FROM crm.object_records r WHERE r.object_key = d.key AND r.deleted_at IS NULL),
		       d.workspace_id, COALESCE(w.name, '')
		FROM crm.object_definitions d LEFT JOIN crm.workspaces w ON w.id = d.workspace_id
		ORDER BY d.is_standard DESC, d.created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*ObjectDefinition{}
	for rows.Next() {
		d := &ObjectDefinition{}
		var raw []byte
		if err := rows.Scan(&d.Key, &d.Module, &d.Singular, &d.Plural, &d.Description, &d.Icon, &d.Prefix, &raw, &d.Standard, &d.Status,
			&d.CreatedAt, &d.UpdatedAt, &d.Records, &d.WorkspaceID, &d.WorkspaceName); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(raw, &d.ObjectBody)
		if d.Statuses == nil {
			d.Statuses = []StatusOption{}
		}
		if d.Fields == nil {
			d.Fields = []ObjectField{}
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// reloadObjects rebuilds the registry, the access catalog and the module catalog.
func (h *Handler) reloadObjects(ctx context.Context) error {
	defs, err := h.listDefinitions(ctx, h.store.Pool)
	if err != nil {
		return err
	}
	byKey := map[string]*ObjectDefinition{}
	specsByKey := map[string]*objectSpec{}
	catalog := []access.CatalogObject{}
	modules := []platform.ModuleInfo{}
	for _, d := range defs {
		byKey[d.Key] = d
		if d.Status != "active" {
			continue
		}
		specsByKey[d.Key] = buildSpec(d)
		catalog = append(catalog, access.CatalogObject{
			Key: d.Key, Label: d.Plural, Module: d.Module, Actions: access.RecordActions(),
			Custom: true, Route: d.Key, Icon: d.Icon, WorkspaceID: d.WorkspaceID,
		})
		// A product's own objects aren't modules the owner can put in other setups.
		if !d.Standard && d.WorkspaceID == nil {
			modules = append(modules, platform.ModuleInfo{Key: d.Module, Label: d.Plural, Description: d.Description, Group: "Custom objects",
				Available: true, Custom: true, Objects: []string{d.Key}})
		}
	}
	registry.Lock()
	registry.defs, registry.specs = byKey, specsByKey
	registry.Unlock()
	// The same order in every product's sidebar: the module catalog's (Salesforce-like) order.
	packIndex := map[string]int{}
	for i, d := range append(append(append(dealershipObjects(), dealershipMoreObjects()...), insuranceObjects()...), packMoreObjects()...) {
		packIndex[d.Key] = i + 1
	}
	sort.SliceStable(catalog, func(i, j int) bool {
		if a, b := moduleOrder(catalog[i].Module), moduleOrder(catalog[j].Module); a != b {
			return a < b
		}
		// Within a pack, the order the work happens in: stock, booking, ride, registration, service.
		return packIndex[catalog[i].Key] < packIndex[catalog[j].Key]
	})
	access.SetCustomObjects(catalog)
	// Standard modules are available when their object is active; custom objects are modules of their own.
	avail := map[string][]string{}
	for _, d := range defs {
		if d.Standard && d.Status == "active" {
			avail[d.Module] = append(avail[d.Module], d.Key)
		}
	}
	platform.SetObjectModules(avail, modules)
	return nil
}

// ---- owner API: /platform/objects ----

type objectInput struct {
	Key         *string         `json:"key"`
	Singular    *string         `json:"singular"`
	Plural      *string         `json:"plural"`
	Description *string         `json:"description"`
	Icon        *string         `json:"icon"`
	Prefix      *string         `json:"prefix"`
	NameLabel   *string         `json:"nameLabel"`
	StatusLabel *string         `json:"statusLabel"`
	Statuses    *[]StatusOption `json:"statuses"`
	Fields      *[]ObjectField  `json:"fields"`
}

// pluralize suggests an English plural: Property → Properties, Class → Classes.
func pluralize(w string) string {
	l := strings.ToLower(w)
	switch {
	case len(l) > 1 && strings.HasSuffix(l, "y") && !strings.ContainsRune("aeiou", rune(l[len(l)-2])):
		return w[:len(w)-1] + "ies"
	case strings.HasSuffix(l, "s") || strings.HasSuffix(l, "x") || strings.HasSuffix(l, "z") || strings.HasSuffix(l, "ch") || strings.HasSuffix(l, "sh"):
		return w + "es"
	}
	return w + "s"
}

func camelKey(label string) string {
	var b strings.Builder
	up := false
	for _, r := range strings.TrimSpace(label) {
		switch {
		case unicode.IsLetter(r) && r < 128 || unicode.IsDigit(r):
			if b.Len() == 0 {
				if unicode.IsDigit(r) {
					b.WriteString("f")
				}
				b.WriteRune(unicode.ToLower(r))
			} else if up {
				b.WriteRune(unicode.ToUpper(r))
			} else {
				b.WriteRune(r)
			}
			up = false
		default:
			up = b.Len() > 0
		}
	}
	k := b.String()
	if len(k) > 40 {
		k = k[:40]
	}
	return k
}

func autoPrefix(plural string, taken map[string]bool) string {
	letters := []rune{}
	for _, r := range strings.ToUpper(plural) {
		if r >= 'A' && r <= 'Z' {
			letters = append(letters, r)
		}
	}
	base := "OBJ"
	if len(letters) >= 3 {
		base = string(letters[:3])
	}
	if !taken[base] && !reservedPrefixes[base] {
		return base
	}
	for i := 2; i < 100; i++ {
		p := fmt.Sprintf("%s%d", base, i)
		if len(p) <= 6 && !taken[p] {
			return p
		}
	}
	return "X" + strings.ToUpper(strings.ReplaceAll(time.Now().Format("150405"), ":", ""))[:5]
}

// validateObject applies in to d (create when d.Key == "") and checks it.
func (h *Handler) validateObject(ctx context.Context, d *ObjectDefinition, in objectInput, creating bool) error {
	fe := map[string]string{}
	trim := func(p *string) string {
		if p == nil {
			return ""
		}
		return strings.TrimSpace(*p)
	}
	if in.Singular != nil || creating {
		d.Singular = trim(in.Singular)
		if d.Singular == "" || len(d.Singular) > 60 {
			fe["singular"] = "Enter a name up to 60 characters, e.g. Project."
		}
	}
	if in.Plural != nil || creating {
		d.Plural = trim(in.Plural)
		if d.Plural == "" && d.Singular != "" {
			d.Plural = pluralize(d.Singular)
		}
		if len(d.Plural) > 60 {
			fe["plural"] = "Use at most 60 characters."
		}
	}
	if in.Description != nil {
		d.Description = trim(in.Description)
		if len(d.Description) > 300 {
			fe["description"] = "Use at most 300 characters."
		}
	}
	if in.Icon != nil || creating {
		d.Icon = trim(in.Icon)
		if d.Icon == "" {
			d.Icon = "box"
		}
		known := false
		for _, i := range ObjectIcons {
			known = known || i == d.Icon
		}
		if !known {
			fe["icon"] = "Pick one of the icons."
		}
	}
	if in.NameLabel != nil || creating {
		d.NameLabel = trim(in.NameLabel)
		if d.NameLabel == "" {
			d.NameLabel = d.Singular + " name"
		}
		if len(d.NameLabel) > 60 {
			fe["nameLabel"] = "Use at most 60 characters."
		}
	}
	if in.StatusLabel != nil {
		d.StatusLabel = trim(in.StatusLabel)
	}
	if in.Statuses != nil {
		seen := map[string]bool{}
		out := []StatusOption{}
		for _, s := range *in.Statuses {
			s.Label = strings.TrimSpace(s.Label)
			s.Value = strings.TrimSpace(s.Value)
			if s.Value == "" {
				s.Value = snakeKey(s.Label)
			}
			if !tones[s.Tone] {
				s.Tone = "neutral"
			}
			if s.Label == "" || s.Value == "" || len(s.Label) > 60 || seen[s.Value] {
				fe["statuses"] = "Every status needs a unique name (up to 60 characters)."
				continue
			}
			seen[s.Value] = true
			out = append(out, s)
		}
		if len(out) > 30 {
			fe["statuses"] = "Use at most 30 statuses."
		}
		d.Statuses = out
	}
	if in.Fields != nil {
		seen := map[string]bool{}
		out := []ObjectField{}
		for i, f := range *in.Fields {
			f.Label = strings.TrimSpace(f.Label)
			if f.Key == "" {
				f.Key = camelKey(f.Label)
			}
			path := fmt.Sprintf("fields.%d", i)
			switch {
			case f.Label == "" || len(f.Label) > 80:
				fe[path] = "Every field needs a label (up to 80 characters)."
			case !objFieldKeyRe.MatchString(f.Key) || reservedFields[f.Key]:
				fe[path] = fmt.Sprintf("%q can't be used as a field name here — try another label.", f.Label)
			case seen[f.Key]:
				fe[path] = fmt.Sprintf("Field %q is listed twice.", f.Label)
			case !customTypes[f.Type] && f.Type != "lookup":
				fe[path] = fmt.Sprintf("Pick a type for %q.", f.Label)
			}
			if f.Unique && !uniqueTypes[f.Type] {
				f.Unique = false
			}
			if isLinkType(f.Type) {
				if f.Lookup != "users" && specFor(f.Lookup) == nil && f.Lookup != d.Key {
					fe[path] = fmt.Sprintf("Pick which object %q links to.", f.Label)
				}
			} else {
				f.Lookup = ""
			}
			if f.Type == "select" || f.Type == "multiselect" {
				o, msg := validateOptions(f.Type, f.Options)
				if msg != "" {
					fe[path] = f.Label + ": " + msg
				}
				f.Options = o
			} else {
				f.Options = nil
			}
			f.HelpText = strings.TrimSpace(f.HelpText)
			if len(f.HelpText) > 300 {
				fe[path] = "Keep help text under 300 characters."
			}
			seen[f.Key] = true
			out = append(out, f)
		}
		if len(out) > 100 {
			fe["fields"] = "Use at most 100 fields."
		}
		d.Fields = out
	}
	if creating {
		defs, err := h.listDefinitions(ctx, h.store.Pool)
		if err != nil {
			return err
		}
		keys, prefixes := map[string]bool{}, map[string]bool{}
		for _, x := range defs {
			keys[x.Key], prefixes[x.Prefix] = true, true
		}
		d.Key = trim(in.Key)
		if d.Key == "" {
			d.Key = snakeKey(d.Plural)
		}
		// Object keys are unique across the platform, but one business must not be blocked by
		// (or learn of) an object another business made: its key and prefix get a free variant.
		if d.WorkspaceID != nil && objectKeyRe.MatchString(d.Key) {
			theirs := func(match func(x *ObjectDefinition) bool) bool {
				for _, x := range defs {
					if match(x) {
						// Another business's object — or an industry pack's, which this business
						// may never see — must not block the name.
						return (x.WorkspaceID != nil && *x.WorkspaceID != *d.WorkspaceID) || (x.Standard && access.IndustryPacks[x.Module] != nil)
					}
				}
				return false
			}
			if base := d.Key; theirs(func(x *ObjectDefinition) bool { return x.Key == base }) {
				for n := 2; keys[d.Key] || platform.IsModuleKey(d.Key); n++ {
					d.Key = fmt.Sprintf("%s_%d", base, n)
				}
			}
			if p := strings.ToUpper(trim(in.Prefix)); p != "" && theirs(func(x *ObjectDefinition) bool { return x.Prefix == p }) {
				in.Prefix = nil
			}
		}
		switch {
		case !objectKeyRe.MatchString(d.Key) || reservedKeys[d.Key]:
			fe["key"] = "Use lowercase letters, numbers and underscores (e.g. projects); some names are reserved."
		case keys[d.Key] || platform.IsModuleKey(d.Key):
			fe["key"] = "An object or module with this API name already exists."
		}
		d.Prefix = strings.ToUpper(trim(in.Prefix))
		if d.Prefix == "" {
			d.Prefix = autoPrefix(d.Plural, prefixes)
		}
		if !prefixRe.MatchString(d.Prefix) || reservedPrefixes[d.Prefix] {
			fe["prefix"] = "Use 2–6 capital letters or digits, starting with a letter (e.g. PRJ)."
		} else if prefixes[d.Prefix] {
			fe["prefix"] = "Another object already uses this record ID prefix."
		}
		d.Module = d.Key
		if d.Statuses == nil {
			d.Statuses = []StatusOption{}
		}
		if d.Fields == nil {
			d.Fields = []ObjectField{}
		}
	}
	if len(fe) > 0 {
		return shared.Validation(fe)
	}
	return nil
}

func (h *Handler) handleListObjects(w http.ResponseWriter, r *http.Request) {
	defs, err := h.listDefinitions(r.Context(), h.store.Pool)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{"data": defs, "icons": ObjectIcons, "lookupTargets": h.lookupTargets()})
}

type lookupTarget struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

func (h *Handler) lookupTargets() []lookupTarget {
	out := []lookupTarget{{"accounts", "Accounts"}, {"contacts", "Contacts"}, {"leads", "Leads"}, {"users", "Users"}}
	for _, s := range dynamicSpecs() {
		out = append(out, lookupTarget{s.Key, s.Plural})
	}
	return out
}

func (h *Handler) isLookupTarget(key string) bool {
	for _, t := range h.lookupTargets() {
		if t.Key == key {
			return true
		}
	}
	return false
}

func (h *Handler) findDefinition(ctx context.Context, key string) (*ObjectDefinition, error) {
	defs, err := h.listDefinitions(ctx, h.store.Pool)
	if err != nil {
		return nil, err
	}
	for _, d := range defs {
		if d.Key == key {
			return d, nil
		}
	}
	return nil, shared.NotFound("object_not_found")
}

func (h *Handler) handleGetObject(w http.ResponseWriter, r *http.Request) {
	d, err := h.findDefinition(r.Context(), chi.URLParam(r, "key"))
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusOK, d)
}

func (h *Handler) handleCreateObject(w http.ResponseWriter, r *http.Request) {
	h.createObject(w, r, nil)
}

// createObject: ws set = an object the product creates for itself (D-79).
func (h *Handler) createObject(w http.ResponseWriter, r *http.Request, ws *uuid.UUID) {
	ctx := r.Context()
	var in objectInput
	if err := shared.DecodeJSON(w, r, &in); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	d := &ObjectDefinition{Status: "active", WorkspaceID: ws}
	if err := h.validateObject(ctx, d, in, true); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	actor := identity.SessionFrom(ctx).IdentityID
	raw, _ := json.Marshal(d.ObjectBody)
	err := h.store.WithTx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			INSERT INTO crm.object_definitions (key, module, singular, plural, description, icon, prefix, definition, created_by, workspace_id)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, d.Key, d.Module, d.Singular, d.Plural, d.Description, d.Icon, d.Prefix, raw, actor, ws); err != nil {
			return err
		}
		for _, ddl := range viewDDL(d.Key) {
			if _, err := tx.Exec(ctx, ddl); err != nil {
				return err
			}
		}
		// "Admin access" means every record of the business, so a business's own new object
		// belongs to it at once; other sets get it when an admin adds it (as in Salesforce).
		if ws != nil {
			if _, err := tx.Exec(ctx, `
				UPDATE crm.permission_sets
				SET rules = jsonb_set(jsonb_set(rules, ARRAY['objects', $2::text], '["read","create","update","delete","import"]'::jsonb, true),
				                      ARRAY['rows', $2::text], '{"scope":"workspace"}'::jsonb, true),
				    updated_at = now()
				WHERE workspace_id = $1 AND system_key = 'ADMIN' AND rules ? 'objects' AND rules ? 'rows'`, *ws, d.Key); err != nil {
				return err
			}
		}
		meta := identity.Meta(r)
		return shared.WriteAudit(ctx, tx, shared.AuditEvent{WorkspaceID: ws, ActorID: &actor, Action: "object.created", EntityType: "object",
			After: map[string]any{"key": d.Key, "label": d.Plural, "fields": len(d.Fields)}, IP: meta.IP, RequestID: meta.RequestID})
	})
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	if err := h.reloadObjects(ctx); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	out, err := h.findDefinition(ctx, d.Key)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusCreated, out)
}

func (h *Handler) handleUpdateObject(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	d, err := h.findDefinition(ctx, chi.URLParam(r, "key"))
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	var in objectInput
	if err := shared.DecodeJSON(w, r, &in); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	if in.Key != nil && strings.TrimSpace(*in.Key) != d.Key || in.Prefix != nil && strings.ToUpper(strings.TrimSpace(*in.Prefix)) != d.Prefix {
		shared.WriteError(w, r, shared.Validation(map[string]string{"key": "The API name and record ID prefix can't change after the object is created."}))
		return
	}
	if err := h.validateObject(ctx, d, in, false); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	actor := identity.SessionFrom(ctx).IdentityID
	raw, _ := json.Marshal(d.ObjectBody)
	err = h.store.WithTx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			UPDATE crm.object_definitions SET singular = $2, plural = $3, description = $4, icon = $5, definition = $6, updated_at = now()
			WHERE key = $1`, d.Key, d.Singular, d.Plural, d.Description, d.Icon, raw); err != nil {
			return err
		}
		meta := identity.Meta(r)
		return shared.WriteAudit(ctx, tx, shared.AuditEvent{ActorID: &actor, Action: "object.updated", EntityType: "object",
			After: map[string]any{"key": d.Key, "label": d.Plural, "fields": len(d.Fields)}, IP: meta.IP, RequestID: meta.RequestID})
	})
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	if err := h.reloadObjects(ctx); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	out, err := h.findDefinition(ctx, d.Key)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusOK, out)
}

// Archiving hides the object everywhere (its records stay); restoring brings it back.
func (h *Handler) setObjectStatus(status string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		key := chi.URLParam(r, "key")
		actor := identity.SessionFrom(ctx).IdentityID
		err := h.store.WithTx(ctx, func(tx pgx.Tx) error {
			tag, err := tx.Exec(ctx, `UPDATE crm.object_definitions SET status = $2, updated_at = now() WHERE key = $1`, key, status)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return shared.NotFound("object_not_found")
			}
			meta := identity.Meta(r)
			return shared.WriteAudit(ctx, tx, shared.AuditEvent{ActorID: &actor, Action: "object." + map[string]string{"archived": "archived", "active": "restored"}[status],
				EntityType: "object", After: map[string]any{"key": key}, IP: meta.IP, RequestID: meta.RequestID})
		})
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		if err := h.reloadObjects(ctx); err != nil {
			shared.WriteError(w, r, err)
			return
		}
		out, err := h.findDefinition(ctx, key)
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		shared.WriteJSON(w, http.StatusOK, out)
	}
}

func (h *Handler) objectRoutes(r chi.Router) {
	r.Get("/platform/objects", h.handleListObjects)
	r.Post("/platform/objects", h.handleCreateObject)
	r.Get("/platform/objects/{key}", h.handleGetObject)
	r.Patch("/platform/objects/{key}", h.handleUpdateObject)
	r.Post("/platform/objects/{key}/archive", h.setObjectStatus("archived"))
	r.Post("/platform/objects/{key}/restore", h.setObjectStatus("active"))
	r.Get("/platform/workspaces/{id}/fields", h.handleOwnerFieldCatalog)
}

// relatedObjects lists, for a record, the records of every enabled object with a lookup
// to it (an account's opportunities, tasks, notes…), one related list per lookup field.
func (h *Handler) relatedObjects(ctx context.Context, ws string, target, id string, enabled func(*objectSpec) bool) ([]RelatedList, error) {
	out := []RelatedList{}
	for _, s := range dynamicSpecs() {
		if !enabled(s) {
			continue
		}
		var lookups []Field
		for _, f := range s.Fields {
			if f.Type == "lookup" && f.Lookup == target && f.column == "" {
				lookups = append(lookups, f)
			}
		}
		for _, f := range lookups {
			label := s.Plural
			if len(lookups) > 1 {
				label = s.Plural + " (" + f.Label + ")"
			}
			status := "''"
			if s.StatusField != "" {
				status = "COALESCE(t.status, '')"
			}
			subtitle, subType, subLabel := "''", "", ""
			for _, g := range s.Fields {
				if g.column == "" && (g.Type == "date" || g.Type == "datetime" || g.Type == "currency") {
					subtitle, subType, subLabel = "COALESCE(t.custom->>'"+g.Key+"', '')", g.Type, g.Label
					break
				}
			}
			l, err := h.relatedList(ctx, s.Key+":"+f.Key, label, s.Key, `
				SELECT t.id::text, t.code, t.name, `+subtitle+`, `+status+` FROM crm.`+s.Table+` t
				WHERE t.workspace_id = $2 AND t.custom->>'`+f.Key+`' = $1 AND t.deleted_at IS NULL
				ORDER BY t.created_at DESC LIMIT 50`, id, ws)
			if err != nil {
				return nil, err
			}
			l.SubtitleType, l.SubtitleLabel = subType, subLabel
			out = append(out, l)
		}
	}
	return out, nil
}

// ---- field catalog for the field-access editor (D-46) ----

type catalogField struct {
	Key      string `json:"key"`
	Label    string `json:"label"`
	Type     string `json:"type"`
	Standard bool   `json:"standard"`
	// Locked fields (required ones, the record ID) are always available and can't be restricted.
	Locked bool `json:"locked"`
}

type catalogObject struct {
	Key    string         `json:"key"`    // permission key (lead, account… or the object key)
	Object string         `json:"object"` // record API key (leads, accounts…)
	Label  string         `json:"label"`
	Fields []catalogField `json:"fields"`
}

// fieldCatalog lists the fields of every record object switched on in a workspace.
func (h *Handler) fieldCatalog(ctx context.Context, wsID uuid.UUID) ([]catalogObject, error) {
	modules, err := access.WorkspaceModules(ctx, h.store.Pool, wsID)
	if err != nil {
		return nil, err
	}
	all := []*objectSpec{specs["leads"], specs["accounts"], specs["contacts"]}
	all = append(all, dynamicSpecs()...)
	moduleOf := map[string]string{}
	for _, o := range access.CatalogObjects() {
		moduleOf[o.Key] = o.Module
	}
	out := []catalogObject{}
	for _, s := range all {
		perm := permKey(s.Key)
		if !modules[moduleOf[perm]] {
			continue
		}
		fields, err := allFieldsRaw(ctx, h.store.Pool, wsID, s)
		if err != nil {
			return nil, err
		}
		co := catalogObject{Key: perm, Object: s.Key, Label: s.Plural, Fields: []catalogField{}}
		for _, f := range fields {
			co.Fields = append(co.Fields, catalogField{Key: f.Key, Label: f.Label, Type: f.Type, Standard: f.Standard,
				Locked: f.Required || f.Key == "code"})
		}
		out = append(out, co)
	}
	return out, nil
}

func (h *Handler) handleWorkspaceFieldCatalog(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	if !sc.Owner && !sc.Eff.HasCapability(access.CapAccessManage) && !sc.Eff.HasCapability(access.CapMembersManage) {
		shared.WriteError(w, r, errForbidden)
		return
	}
	list, err := h.fieldCatalog(r.Context(), sc.WS)
	respond(w, r, http.StatusOK, map[string]any{"data": list}, err)
}

func (h *Handler) handleOwnerFieldCatalog(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		shared.WriteError(w, r, shared.NotFound("workspace_not_found"))
		return
	}
	list, err := h.fieldCatalog(r.Context(), id)
	respond(w, r, http.StatusOK, map[string]any{"data": list}, err)
}

// addMissingStandardOptions adds pick-list options that a newer release added to a
// standard object (e.g. Case origin "App") to the stored definition. Additive only:
// options the owner renamed or added are kept.
func addMissingStandardOptions(ctx context.Context, tx pgx.Tx, d ObjectDefinition) error {
	var raw []byte
	if err := tx.QueryRow(ctx, `SELECT definition FROM crm.object_definitions WHERE key = $1 AND is_standard`, d.Key).Scan(&raw); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		return err
	}
	var stored ObjectBody
	if err := json.Unmarshal(raw, &stored); err != nil {
		return nil
	}
	changed := false
	for _, want := range d.Fields {
		if len(want.Options) == 0 && want.Type != "richtext" {
			continue
		}
		for i := range stored.Fields {
			f := &stored.Fields[i]
			if f.Key != want.Key {
				continue
			}
			// Long text that became rich text (D-75): old plain values still show as they are.
			if want.Type == "richtext" && f.Type == "textarea" {
				f.Type = "richtext"
				changed = true
			}
			if f.Type != "select" && f.Type != "multiselect" {
				continue
			}
			have := map[string]bool{}
			for _, o := range f.Options {
				have[o.Value] = true
			}
			for _, o := range want.Options {
				if !have[o.Value] {
					f.Options = append(f.Options, o)
					changed = true
				}
			}
		}
	}
	if !changed {
		return nil
	}
	out, _ := json.Marshal(stored)
	_, err := tx.Exec(ctx, `UPDATE crm.object_definitions SET definition = $2, updated_at = now() WHERE key = $1`, d.Key, out)
	return err
}

// ---- product API: /w/{code}/objects (D-79) ----
// A product's customizers (metadata.manage) create and edit objects that belong to the
// product. They can't touch platform-wide or other products' objects.

func (h *Handler) workspaceObjectRoutes(r chi.Router) {
	r.Get("/objects", h.handleListWorkspaceObjects)
	r.Post("/objects", func(w http.ResponseWriter, r *http.Request) {
		sc, ok := h.requireCustomizer(w, r)
		if !ok {
			return
		}
		ws := sc.WS
		h.createObject(w, r, &ws)
	})
	r.Get("/objects/{key}", h.ownObject(h.handleGetObject))
	r.Patch("/objects/{key}", h.ownObject(h.handleUpdateObject))
	r.Post("/objects/{key}/archive", h.ownObject(h.setObjectStatus("archived")))
	r.Post("/objects/{key}/restore", h.ownObject(h.setObjectStatus("active")))
}

func (h *Handler) requireCustomizer(w http.ResponseWriter, r *http.Request) (*Scope, bool) {
	sc := scopeFrom(r.Context())
	if sc == nil || sc.IsPlatformWS || apiKeyFrom(r.Context()) != nil || !sc.CanCustomize() {
		shared.WriteError(w, r, shared.Forbidden("forbidden", "You need the “Customize page layouts & fields” permission."))
		return nil, false
	}
	return sc, true
}

// ownObject allows only this product's own objects.
func (h *Handler) ownObject(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		sc, ok := h.requireCustomizer(w, r)
		if !ok {
			return
		}
		d, err := h.findDefinition(r.Context(), chi.URLParam(r, "key"))
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		if d.WorkspaceID == nil || *d.WorkspaceID != sc.WS {
			shared.WriteError(w, r, shared.Forbidden("not_your_object", "Only objects this product created can be changed here."))
			return
		}
		next(w, r)
	}
}

func (h *Handler) handleListWorkspaceObjects(w http.ResponseWriter, r *http.Request) {
	sc, ok := h.requireCustomizer(w, r)
	if !ok {
		return
	}
	defs, err := h.listDefinitions(r.Context(), h.store.Pool)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	own := []*ObjectDefinition{}
	for _, d := range defs {
		if d.WorkspaceID != nil && *d.WorkspaceID == sc.WS {
			own = append(own, d)
		}
	}
	targets := []lookupTarget{}
	for _, t := range h.lookupTargets() {
		if s := specFor(t.Key); s == nil || !s.Custom || sc.Enabled(t.Key) {
			targets = append(targets, t)
		}
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{"data": own, "icons": ObjectIcons, "lookupTargets": targets})
}

// standardObject reports whether a key is the built-in object of that name, and not a
// business's own object that happened to take the name first.
func standardObject(key string) bool {
	registry.RLock()
	defer registry.RUnlock()
	d := registry.defs[key]
	return d != nil && d.Standard
}

// retirePackNames moves the real-estate objects off their first names (D-150). A
// business could already own an object called "properties" or "site_visits", which kept
// the pack's object from being created; the pack now uses names no business can take.
// Where the built-in object did get the old name, its records — with their notes,
// files, views, layouts and history — move to the new name, and the old one is
// archived. A business's own object under the old name is never touched.
func (h *Handler) retirePackNames(ctx context.Context) error {
	moves := map[string]string{"properties": "property_units", "site_visits": "property_visits"}
	tables := []string{"object_records", "activities", "approval_requests", "favorites", "files", "record_team_members", "message_links",
		"views", "layouts", "field_defaults", "field_definitions", "validation_rules", "reports", "campaigns", "card_links"}
	moved := false
	err := h.store.WithTx(ctx, func(tx pgx.Tx) error {
		for from, to := range moves {
			var standard bool
			err := tx.QueryRow(ctx, `SELECT is_standard FROM crm.object_definitions WHERE key = $1 AND status <> 'archived'`, from).Scan(&standard)
			if errors.Is(err, pgx.ErrNoRows) || (err == nil && !standard) {
				continue
			}
			if err != nil {
				return err
			}
			// The new object takes over the old one's definition and its code prefix, so record
			// numbers carry on (PRP-000003 follows PRP-000002). The old one keeps a parked prefix.
			var prefix string
			if err := tx.QueryRow(ctx, `SELECT prefix FROM crm.object_definitions WHERE key = $1 FOR UPDATE`, from).Scan(&prefix); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE crm.object_definitions SET prefix = left(prefix, 4) || 'X', updated_at = now() WHERE key = $1`, from); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO crm.object_definitions (key, module, singular, plural, description, icon, prefix, definition, is_standard, status)
				SELECT $2, module, singular, plural, description, icon, $3, definition, true, 'active' FROM crm.object_definitions WHERE key = $1
				ON CONFLICT (key) DO UPDATE SET prefix = EXCLUDED.prefix, status = 'active', updated_at = now()`, from, to, prefix); err != nil {
				return err
			}
			for _, ddl := range viewDDL(to) {
				if _, err := tx.Exec(ctx, ddl); err != nil {
					return err
				}
			}
			for _, t := range tables {
				if _, err := tx.Exec(ctx, `UPDATE crm.`+t+` SET object_key = $2 WHERE object_key = $1`, from, to); err != nil {
					return fmt.Errorf("moving %s in %s: %w", from, t, err)
				}
			}
			// Lookups on other records that pointed at the old object now name the new one.
			if _, err := tx.Exec(ctx, `UPDATE crm.object_definitions SET status = 'archived', updated_at = now() WHERE key = $1 AND is_standard`, from); err != nil {
				return err
			}
			moved = true
		}
		return nil
	})
	if err != nil {
		return err
	}
	// Built-in objects whose saved definition still links to an old name (Holds & bookings
	// → Unit) link to the new one. Safe to run every start-up; a business's own fields are
	// left alone, since "site_visits" may be that business's own object.
	relinked := int64(0)
	for from, to := range moves {
		tag, err := h.store.Pool.Exec(ctx, `
			UPDATE crm.object_definitions SET definition = jsonb_set(definition, '{fields}', (
			       SELECT jsonb_agg(CASE WHEN f->>'lookup' = $1 THEN f || jsonb_build_object('lookup', $2::text) ELSE f END)
			       FROM jsonb_array_elements(definition->'fields') f)), updated_at = now()
			 WHERE is_standard AND definition->'fields' @> jsonb_build_array(jsonb_build_object('lookup', $1::text))`, from, to)
		if err != nil {
			return err
		}
		relinked += tag.RowsAffected()
	}
	if !moved && relinked == 0 {
		return nil
	}
	return h.reloadObjects(ctx)
}
