package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"cardflow-backend/internal/crm/shared"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ---- Product configuration (versioned; PRD §2.3, §13.2 product_versions.config) ----

type Option struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type UserType struct {
	Key          string   `json:"key"`
	Label        string   `json:"label"`
	Description  string   `json:"description,omitempty"`
	AllowedRoles []string `json:"allowedRoles"`
}

type RoleTemplate struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	Enabled bool   `json:"enabled"`
}

type Stage struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Probability int    `json:"probability"`
}

type ProductConfig struct {
	AccentColor    string         `json:"accentColor"`
	Modules        []string       `json:"modules"`
	UserTypes      []UserType     `json:"userTypes"`
	Roles          []RoleTemplate `json:"roles"`
	LeadStatuses   []Option       `json:"leadStatuses"`
	PipelineStages []Stage        `json:"pipelineStages"`
	Conversion     struct {
		CreateContact     bool `json:"createContact"`
		CreateOpportunity bool `json:"createOpportunity"`
		RequireQualified  bool `json:"requireQualified"`
	} `json:"conversion"`
	LoginMethods struct {
		Password bool `json:"password"`
		OTP      bool `json:"otp"`   // email sign-in code or link
		Phone    bool `json:"phone"` // code sent to the person's mobile number (D-93)
		// PhoneAsked marks configs saved since phone sign-in exists. Older ones allow it
		// wherever a password or an email code is allowed (not for SSO-only products).
		PhoneAsked bool `json:"phoneAsked"`
		Google     bool `json:"google"`
		Microsoft  bool `json:"microsoft"`
		LinkedIn   bool `json:"linkedin"`
		SSO        bool `json:"sso"` // the product's SAML or OpenID Connect identity provider
		// Enforced marks configs saved since sign-in methods are enforced (D-64). Older
		// configs only enforced the password, and an email code always worked too.
		Enforced bool `json:"enforced"`
	} `json:"loginMethods"`
	SelfRegistration bool `json:"selfRegistration"`
	Integrations     struct {
		APIAccess bool `json:"apiAccess"`
		Webhooks  bool `json:"webhooks"`
	} `json:"integrations"`
}

type ModuleInfo struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Description string `json:"description"`
	Group       string `json:"group"`
	// Available: the module works today (its objects exist). Objects lists the record
	// objects it switches on; Custom marks the owner's own objects (D-45). Hidden
	// modules belong to a connected app and aren't offered to other products.
	Available bool     `json:"available"`
	Objects   []string `json:"objects,omitempty"`
	Custom    bool     `json:"custom,omitempty"`
	Hidden    bool     `json:"hidden,omitempty"`
}

// ModuleCatalog lists the shared modules a product can switch on. Products are
// metadata over these modules — never product-specific code (PRD §14.3, §17.1).
var ModuleCatalog = []ModuleInfo{
	{Key: "leads", Label: "Leads", Description: "Capture, qualify, score and convert prospects.", Group: "Sales", Available: true, Objects: []string{"leads"}},
	{Key: "accounts", Label: "Accounts", Description: "Organisations and individuals you do business with.", Group: "Sales", Available: true, Objects: []string{"accounts"}},
	{Key: "contacts", Label: "Contacts", Description: "People linked to one or more accounts.", Group: "Sales", Available: true, Objects: []string{"contacts"}},
	{Key: "opportunities", Label: "Opportunities", Description: "Pipelines, stages, amounts and forecasts.", Group: "Sales"},
	{Key: "tasks", Label: "Tasks", Description: "Assignable to-dos with due dates and priorities.", Group: "Productivity"},
	{Key: "calendar", Label: "Calendar", Description: "Meetings and events linked to records.", Group: "Productivity"},
	{Key: "notes", Label: "Notes", Description: "Notes on any account, contact, lead or opportunity.", Group: "Productivity"},
	{Key: "files", Label: "Files", Description: "Attachments on records.", Group: "Productivity"},
	{Key: "communications", Label: "Communications", Description: "A log of emails, SMS, WhatsApp messages and calls.", Group: "Engagement"},
	{Key: "care", Label: "Customer care", Description: "Recurring schedules, the Upcoming list (overdue, today, next days), calls with outcomes, and the next cycle.", Group: "Sales"},
	{Key: "memberships", Label: "Memberships & packages", Description: "Memberships and session packages with validity, freezes and renewals.", Group: "Commerce"},
	{Key: "inventory", Label: "Stock", Description: "Stock by item, place and batch, with expiry, holds, reservations and movements.", Group: "Commerce"},
	{Key: "reservations", Label: "Reservations", Description: "Book any item, room, vehicle or equipment for a time, never twice.", Group: "Service"},
	{Key: "checklists", Label: "Checklists & sign-off", Description: "Checklists that must be done before a stage, and versioned documents with customer approval.", Group: "Productivity"},
	{Key: "dealership", Label: "Dealership", Description: "For bike and car dealers: vehicle stock by VIN, bookings, test rides, registrations and the service schedule.", Group: "Industry packs"},
	{Key: "insurance", Label: "Insurance", Description: "For insurance agents: policies, the premium schedule, renewals and commission expected against received.", Group: "Industry packs"},
	{Key: "salon", Label: "Salon", Description: "For beauty parlours: product stock with batch and expiry, kits and their bookings, client packages.", Group: "Industry packs"},
	{Key: "legal", Label: "Legal", Description: "For advocates, lawyers and law firms: client matters with court and case number, hearings with the next date, and reminders the day before.", Group: "Industry packs"},
	{Key: "furniture", Label: "Furniture", Description: "For furniture showrooms: products with sizes, materials and warranty per part, variants, categories, and roles for sales, service and delivery.", Group: "Industry packs"},
	{Key: "real_estate", Label: "Real estate", Description: "For developers and brokers: units and listings, holds and bookings, site visits.", Group: "Industry packs"},
	{Key: "forms", Label: "Forms", Description: "Multi-step public and internal forms.", Group: "Engagement"},
	{Key: "submissions", Label: "Submissions", Description: "Form submissions with review and approvals.", Group: "Engagement"},
	{Key: "tickets", Label: "Cases", Description: "Customer support cases from first contact to resolution — including tickets from a connected app.", Group: "Service"},
	{Key: "subscriptions", Label: "Subscriptions", Description: "Plans, amounts, billing periods and renewals.", Group: "Commerce"},
	{Key: "catalog", Label: "Catalog", Description: "The products and services you sell, with prices.", Group: "Commerce"},
	{Key: "sales_docs", Label: "Quotes, orders & invoices", Description: "Price books, quotes, sales orders, invoices and purchase orders with their line items.", Group: "Commerce"},
	{Key: "finance", Label: "Finance", Description: "Income and expenses, with totals and net income on the dashboard.", Group: "Finance"},
	{Key: "knowledge", Label: "Knowledge base", Description: "Articles the team reuses when solving cases.", Group: "Service"},
	{Key: "cards", Label: "Business cards", Description: "Scan a business card and save it as a lead or contact.", Group: "Sales", Available: true},
	{Key: "workflows", Label: "Workflows", Description: "Triggers, conditions and automated actions.", Group: "Automation"},
	{Key: "reports", Label: "Reports", Description: "Dashboards, charts and scheduled exports.", Group: "Insights"},
	{Key: "directory", Label: "Business directory", Description: "The connected app's business listings.", Group: "Connected app", Available: true, Hidden: true},
	{Key: "app_users", Label: "App users", Description: "The connected app's users and their access.", Group: "Connected app", Available: true, Hidden: true},
}

var (
	objModulesMu  sync.RWMutex
	objModules    = map[string][]string{} // standard module → its objects (active)
	customModules []ModuleInfo
)

// SetObjectModules is called by the record engine whenever object definitions change.
func SetObjectModules(standard map[string][]string, custom []ModuleInfo) {
	objModulesMu.Lock()
	objModules, customModules = standard, custom
	objModulesMu.Unlock()
}

// AllModules is the module catalog as it stands: built-in modules (available when their
// objects exist) followed by the owner's custom objects.
func AllModules() []ModuleInfo {
	objModulesMu.RLock()
	defer objModulesMu.RUnlock()
	out := make([]ModuleInfo, 0, len(ModuleCatalog)+len(customModules))
	for _, m := range ModuleCatalog {
		if objs, ok := objModules[m.Key]; ok {
			m.Available, m.Objects = true, append(append([]string{}, m.Objects...), objs...)
		}
		out = append(out, m)
	}
	return append(out, customModules...)
}

// IsModuleKey reports whether a key is taken by a module.
func IsModuleKey(key string) bool {
	for _, m := range AllModules() {
		if m.Key == key {
			return true
		}
	}
	return false
}

var systemRoleKeys = []string{"SUPER_ADMIN", "ADMIN", "STAFF", "END_USER"}

var systemRoleLabels = map[string]string{
	"SUPER_ADMIN": "Super Admin", "ADMIN": "Admin", "STAFF": "Staff", "END_USER": "End user",
}

// DefaultProductConfig is the starting draft for a new product.
func DefaultProductConfig() ProductConfig {
	c := ProductConfig{
		AccentColor: "#4F46E5",
		Modules:     []string{"leads", "accounts", "contacts", "opportunities", "tasks", "notes", "files", "tickets", "reports"},
		UserTypes: []UserType{
			{Key: "customer", Label: "Customer", Description: "People who buy from the workspace.", AllowedRoles: []string{"END_USER"}},
			{Key: "team_member", Label: "Team member", Description: "Staff who work leads and accounts.", AllowedRoles: []string{"ADMIN", "STAFF"}},
		},
		LeadStatuses: []Option{
			{"new", "New"}, {"working", "Working"}, {"qualified", "Qualified"}, {"converted", "Converted"}, {"lost", "Closed lost"},
		},
		PipelineStages: []Stage{
			{"prospecting", "Prospecting", 10}, {"qualification", "Qualification", 25}, {"proposal", "Proposal", 50},
			{"negotiation", "Negotiation", 75}, {"closed_won", "Closed won", 100}, {"closed_lost", "Closed lost", 0},
		},
	}
	for _, k := range systemRoleKeys {
		c.Roles = append(c.Roles, RoleTemplate{Key: k, Label: systemRoleLabels[k], Enabled: true})
	}
	c.Conversion.CreateContact = true
	c.Conversion.CreateOpportunity = false
	c.LoginMethods.Password = true
	c.LoginMethods.OTP = true
	c.LoginMethods.Phone = true
	c.LoginMethods.PhoneAsked = true
	c.LoginMethods.Enforced = true
	return c
}

// normalize fills gaps (older drafts, partial client payloads) so every stored config
// has the full shape, and enforces invariants the UI shows as locked.
func (c *ProductConfig) normalize() {
	d := DefaultProductConfig()
	if c.AccentColor == "" {
		c.AccentColor = d.AccentColor
	}
	if c.Modules == nil {
		c.Modules = []string{}
	}
	if c.UserTypes == nil {
		c.UserTypes = []UserType{}
	}
	for i := range c.UserTypes {
		if c.UserTypes[i].AllowedRoles == nil {
			c.UserTypes[i].AllowedRoles = []string{}
		}
	}
	// Roles: always the four system roles in order; Super Admin can't be disabled.
	byKey := map[string]RoleTemplate{}
	for _, r := range c.Roles {
		byKey[r.Key] = r
	}
	c.Roles = c.Roles[:0]
	for _, k := range systemRoleKeys {
		r, ok := byKey[k]
		if !ok {
			r = RoleTemplate{Key: k, Label: systemRoleLabels[k], Enabled: true}
		}
		if strings.TrimSpace(r.Label) == "" {
			r.Label = systemRoleLabels[k]
		}
		r.Key = k
		if k == "SUPER_ADMIN" {
			r.Enabled = true
		}
		c.Roles = append(c.Roles, r)
	}
	// Statuses and stages are no longer edited in the setup wizard (D-85); they seed the
	// Leads/Opportunities pick-lists at publish and are edited per object afterwards. Keep
	// sensible defaults whenever a config leaves them empty so publish never blocks on them.
	if len(c.LeadStatuses) == 0 {
		c.LeadStatuses = d.LeadStatuses
	}
	if len(c.PipelineStages) == 0 {
		c.PipelineStages = d.PipelineStages
	}
	if !c.LoginMethods.Enforced {
		// Keep what worked before enforcement: password and email code.
		if c.LoginMethods.Password || (!c.LoginMethods.Google && !c.LoginMethods.LinkedIn) {
			c.LoginMethods.Password, c.LoginMethods.OTP = true, true
		}
		c.LoginMethods.Enforced = true
	}
	if !c.LoginMethods.PhoneAsked {
		c.LoginMethods.Phone = c.LoginMethods.Password || c.LoginMethods.OTP
		c.LoginMethods.PhoneAsked = true
	}
	lm := c.LoginMethods
	if !lm.Password && !lm.OTP && !lm.Phone && !lm.Google && !lm.Microsoft && !lm.LinkedIn && !lm.SSO {
		c.LoginMethods.Password = true // a product always has a way in
	}
}

var (
	productKeyRe = regexp.MustCompile(`^[a-z][a-z0-9_]{2,40}$`)
	optionKeyRe  = regexp.MustCompile(`^[a-z][a-z0-9_]{0,40}$`)
	hexColorRe   = regexp.MustCompile(`^#[0-9A-Fa-f]{6}$`)
)

// Validate returns publish-blocking problems keyed by wizard section.
func (c ProductConfig) Validate() map[string]string {
	f := map[string]string{}
	known := map[string]bool{}
	for _, m := range AllModules() {
		known[m.Key] = true
	}
	if len(c.Modules) == 0 {
		f["modules"] = "Enable at least one module."
	}
	seen := map[string]bool{}
	for _, m := range c.Modules {
		if !known[m] {
			f["modules"] = fmt.Sprintf("Unknown module %q.", m)
		}
		if seen[m] {
			f["modules"] = "Each module can only be enabled once."
		}
		seen[m] = true
	}
	if !hexColorRe.MatchString(c.AccentColor) {
		f["accentColor"] = "Pick a colour."
	}
	seenUT := map[string]bool{}
	for _, ut := range c.UserTypes {
		switch {
		case !optionKeyRe.MatchString(ut.Key):
			f["userTypes"] = fmt.Sprintf("User type key %q must be lower-case letters, digits or underscores.", ut.Key)
		case strings.TrimSpace(ut.Label) == "":
			f["userTypes"] = "Every user type needs a label."
		case seenUT[ut.Key]:
			f["userTypes"] = fmt.Sprintf("User type key %q is used twice.", ut.Key)
		case len(ut.AllowedRoles) == 0:
			f["userTypes"] = fmt.Sprintf("User type %q needs at least one allowed role.", ut.Label)
		}
		seenUT[ut.Key] = true
		for _, r := range ut.AllowedRoles {
			if systemRoleLabels[r] == "" {
				f["userTypes"] = fmt.Sprintf("Unknown role %q.", r)
			}
		}
	}
	for _, r := range c.Roles {
		if strings.TrimSpace(r.Label) == "" || len(r.Label) > 40 {
			f["roles"] = "Role labels must be 1–40 characters."
		}
	}
	if len(c.LeadStatuses) < 2 {
		f["leadStatuses"] = "Define at least two lead statuses."
	}
	seenLS := map[string]bool{}
	for _, s := range c.LeadStatuses {
		if !optionKeyRe.MatchString(s.Value) || strings.TrimSpace(s.Label) == "" || seenLS[s.Value] {
			f["leadStatuses"] = "Each lead status needs a unique lower-case key and a label."
		}
		seenLS[s.Value] = true
	}
	if seen["opportunities"] && len(c.PipelineStages) < 2 {
		f["pipelineStages"] = "Opportunities need at least two pipeline stages."
	}
	seenST := map[string]bool{}
	for _, s := range c.PipelineStages {
		if !optionKeyRe.MatchString(s.Key) || strings.TrimSpace(s.Label) == "" || seenST[s.Key] {
			f["pipelineStages"] = "Each stage needs a unique lower-case key and a label."
		}
		if s.Probability < 0 || s.Probability > 100 {
			f["pipelineStages"] = "Stage probability must be between 0 and 100."
		}
		seenST[s.Key] = true
	}
	if c.Conversion.CreateOpportunity && !seen["opportunities"] {
		f["pipelineStages"] = "Turn on the Opportunities module to create opportunities on conversion."
	}
	if (c.Conversion.CreateContact || c.Conversion.RequireQualified) && !seen["leads"] {
		f["modules"] = "Lead conversion needs the Leads module."
	}
	return f
}

func decodeConfig(raw []byte) ProductConfig {
	var c ProductConfig
	_ = json.Unmarshal(raw, &c)
	c.normalize()
	return c
}

// ---- DTOs ----

type ProductSummary struct {
	ID                    uuid.UUID `json:"id"`
	Key                   string    `json:"key"`
	Name                  string    `json:"name"`
	Description           string    `json:"description,omitempty"`
	Icon                  string    `json:"icon,omitempty"`
	Status                string    `json:"status"`
	CurrentVersion        *int      `json:"currentVersion,omitempty"`
	Workspaces            int       `json:"workspaces"`
	HasUnpublishedChanges bool      `json:"hasUnpublishedChanges"`
	CreatedAt             time.Time `json:"createdAt"`
	UpdatedAt             time.Time `json:"updatedAt"`
}

type ProductVersion struct {
	Version     int       `json:"version"`
	PublishedAt time.Time `json:"publishedAt"`
	PublishedBy string    `json:"publishedBy,omitempty"`
	Workspaces  int       `json:"workspaces"`
}

type AssignedWorkspace struct {
	ID               uuid.UUID `json:"id"`
	Code             string    `json:"code"`
	Name             string    `json:"name"`
	Status           string    `json:"status"`
	ConfigVersion    int       `json:"configVersion"`
	AssignmentStatus string    `json:"assignmentStatus"`
}

type ProductDetail struct {
	ProductSummary
	DraftConfig        ProductConfig       `json:"draftConfig"`
	PublishedConfig    *ProductConfig      `json:"publishedConfig,omitempty"`
	Versions           []ProductVersion    `json:"versions"`
	AssignedWorkspaces []AssignedWorkspace `json:"assignedWorkspaces"`
	ModuleCatalog      []ModuleInfo        `json:"moduleCatalog"`
}

const productSummarySelect = `
	SELECT p.id, p.key, p.name, COALESCE(p.description, ''), COALESCE(p.icon, ''), p.status, p.current_version,
	       p.created_at, p.updated_at,
	       (SELECT count(*) FROM crm.workspace_products wp JOIN crm.workspaces w ON w.id = wp.workspace_id
	         WHERE wp.product_id = p.id AND NOT w.is_platform),
	       (p.current_version IS NOT NULL AND p.draft_config IS DISTINCT FROM
	         (SELECT v.config FROM crm.product_versions v WHERE v.product_id = p.id AND v.version = p.current_version))
	FROM crm.products p`

func scanProductSummary(row pgx.Row) (ProductSummary, error) {
	var p ProductSummary
	err := row.Scan(&p.ID, &p.Key, &p.Name, &p.Description, &p.Icon, &p.Status, &p.CurrentVersion,
		&p.CreatedAt, &p.UpdatedAt, &p.Workspaces, &p.HasUnpublishedChanges)
	return p, err
}

func (h *Handler) listProducts(ctx context.Context, q, status string) ([]ProductSummary, error) {
	rows, err := h.store.Pool.Query(ctx, productSummarySelect+`
		WHERE ($1 = '' OR p.name ILIKE $1 OR p.key ILIKE $1 OR p.description ILIKE $1)
		  AND ($2 = '' OR p.status = $2)
		ORDER BY (p.status = 'archived'), p.updated_at DESC`, likePattern(q), status)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ProductSummary{}
	for rows.Next() {
		p, err := scanProductSummary(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (h *Handler) getProduct(ctx context.Context, id uuid.UUID) (*ProductDetail, error) {
	sum, err := scanProductSummary(h.store.Pool.QueryRow(ctx, productSummarySelect+` WHERE p.id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, shared.NotFound("product_not_found")
	}
	if err != nil {
		return nil, err
	}
	d := &ProductDetail{ProductSummary: sum, Versions: []ProductVersion{}, AssignedWorkspaces: []AssignedWorkspace{}, ModuleCatalog: AllModules()}

	var draft, published []byte
	if err := h.store.Pool.QueryRow(ctx, `
		SELECT p.draft_config, v.config FROM crm.products p
		LEFT JOIN crm.product_versions v ON v.product_id = p.id AND v.version = p.current_version
		WHERE p.id = $1`, id).Scan(&draft, &published); err != nil {
		return nil, err
	}
	d.DraftConfig = decodeConfig(draft)
	if published != nil {
		pc := decodeConfig(published)
		d.PublishedConfig = &pc
	}

	rows, err := h.store.Pool.Query(ctx, `
		SELECT v.version, v.published_at, COALESCE(i.display_name, ''),
		       (SELECT count(*) FROM crm.workspace_products wp JOIN crm.workspaces w ON w.id = wp.workspace_id
		         WHERE wp.product_id = v.product_id AND wp.config_version = v.version AND NOT w.is_platform)
		FROM crm.product_versions v LEFT JOIN crm.identities i ON i.id = v.published_by
		WHERE v.product_id = $1 ORDER BY v.version DESC`, id)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var v ProductVersion
		if err := rows.Scan(&v.Version, &v.PublishedAt, &v.PublishedBy, &v.Workspaces); err != nil {
			rows.Close()
			return nil, err
		}
		d.Versions = append(d.Versions, v)
	}
	rows.Close()

	rows, err = h.store.Pool.Query(ctx, `
		SELECT w.id, w.code, w.name, w.status, wp.config_version, wp.status
		FROM crm.workspace_products wp JOIN crm.workspaces w ON w.id = wp.workspace_id
		WHERE wp.product_id = $1 AND NOT w.is_platform ORDER BY w.name`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var a AssignedWorkspace
		if err := rows.Scan(&a.ID, &a.Code, &a.Name, &a.Status, &a.ConfigVersion, &a.AssignmentStatus); err != nil {
			return nil, err
		}
		d.AssignedWorkspaces = append(d.AssignedWorkspaces, a)
	}
	return d, rows.Err()
}

// ---- Handlers ----

func (h *Handler) handleListProducts(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	if status != "" && status != "draft" && status != "active" && status != "archived" {
		status = ""
	}
	list, err := h.listProducts(r.Context(), r.URL.Query().Get("q"), status)
	writeResult(w, r, http.StatusOK, map[string]any{"data": list, "total": len(list)}, err)
}

func (h *Handler) handleGetProduct(w http.ResponseWriter, r *http.Request) {
	id, err := idParam(r, "id", "product_not_found")
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	d, err := h.getProduct(r.Context(), id)
	writeResult(w, r, http.StatusOK, d, err)
}

type productCreateInput struct {
	Name        string `json:"name"`
	Key         string `json:"key"`
	Description string `json:"description"`
	Icon        string `json:"icon"`
}

func validateProductBasics(name, description, icon string, fields map[string]string) {
	if n := strings.TrimSpace(name); n == "" {
		fields["name"] = "Enter a product name."
	} else if len(n) > 80 {
		fields["name"] = "Use at most 80 characters."
	}
	if len(description) > 1000 {
		fields["description"] = "Use at most 1000 characters."
	}
	if len(icon) > 40 {
		fields["icon"] = "Pick an icon from the list."
	}
}

func (h *Handler) handleCreateProduct(w http.ResponseWriter, r *http.Request) {
	var in productCreateInput
	if err := shared.DecodeJSON(w, r, &in); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	in.Key = strings.ToLower(strings.TrimSpace(in.Key))
	fields := map[string]string{}
	validateProductBasics(in.Name, in.Description, in.Icon, fields)
	if !productKeyRe.MatchString(in.Key) {
		fields["key"] = "3–41 characters: start with a letter, then lower-case letters, digits or underscores."
	}
	if len(fields) > 0 {
		shared.WriteError(w, r, shared.Validation(fields))
		return
	}
	icon := strings.TrimSpace(in.Icon)
	if icon == "" {
		icon = "boxes"
	}
	cfg, _ := json.Marshal(DefaultProductConfig())
	var id uuid.UUID
	err := h.store.WithTx(r.Context(), func(tx pgx.Tx) error {
		if err := tx.QueryRow(r.Context(), `
			INSERT INTO crm.products (key, name, description, icon, status, draft_config, created_by)
			VALUES ($1, $2, NULLIF($3, ''), $4, 'draft', $5, $6) RETURNING id`,
			in.Key, strings.TrimSpace(in.Name), strings.TrimSpace(in.Description), icon, cfg, actorID(r)).Scan(&id); err != nil {
			return err
		}
		return shared.WriteAudit(r.Context(), tx, auditEvent(r, "product.created", "product", &id, nil, nil,
			map[string]any{"key": in.Key, "name": in.Name}))
	})
	if isUniqueViolation(err, "") {
		shared.WriteError(w, r, shared.Validation(map[string]string{"key": "Another product already uses this key."}))
		return
	}
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	d, err := h.getProduct(r.Context(), id)
	writeResult(w, r, http.StatusCreated, d, err)
}

type productUpdateInput struct {
	Name        *string        `json:"name"`
	Description *string        `json:"description"`
	Icon        *string        `json:"icon"`
	DraftConfig *ProductConfig `json:"draftConfig"`
}

func (h *Handler) handleUpdateProduct(w http.ResponseWriter, r *http.Request) {
	id, err := idParam(r, "id", "product_not_found")
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	var in productUpdateInput
	if err := shared.DecodeJSON(w, r, &in); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	in.Name, in.Description, in.Icon = trimPtr(in.Name), trimPtr(in.Description), trimPtr(in.Icon)

	err = h.store.WithTx(r.Context(), func(tx pgx.Tx) error {
		var name, description, icon, status string
		var draft []byte
		err := tx.QueryRow(r.Context(), `
			SELECT name, COALESCE(description, ''), COALESCE(icon, ''), status, draft_config
			FROM crm.products WHERE id = $1 FOR UPDATE`, id).Scan(&name, &description, &icon, &status, &draft)
		if errors.Is(err, pgx.ErrNoRows) {
			return shared.NotFound("product_not_found")
		}
		if err != nil {
			return err
		}
		if status == "archived" {
			return shared.NewError(http.StatusConflict, "product_archived", "Restore this product before editing it.")
		}
		if in.Name != nil {
			name = *in.Name
		}
		if in.Description != nil {
			description = *in.Description
		}
		if in.Icon != nil {
			icon = *in.Icon
		}
		fields := map[string]string{}
		validateProductBasics(name, description, icon, fields)
		if len(fields) > 0 {
			return shared.Validation(fields)
		}
		if in.DraftConfig != nil {
			in.DraftConfig.normalize()
			if len(in.DraftConfig.UserTypes) > 50 || len(in.DraftConfig.LeadStatuses) > 30 || len(in.DraftConfig.PipelineStages) > 30 {
				return shared.Validation(map[string]string{"draftConfig": "Too many entries."})
			}
			if draft, err = json.Marshal(in.DraftConfig); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(r.Context(), `
			UPDATE crm.products SET name = $2, description = NULLIF($3, ''), icon = NULLIF($4, ''), draft_config = $5, updated_at = now()
			WHERE id = $1`, id, name, description, icon, draft); err != nil {
			return err
		}
		return shared.WriteAudit(r.Context(), tx, auditEvent(r, "product.draft_saved", "product", &id, nil, nil,
			map[string]any{"name": name, "configChanged": in.DraftConfig != nil}))
	})
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	d, err := h.getProduct(r.Context(), id)
	writeResult(w, r, http.StatusOK, d, err)
}

func (h *Handler) handlePublishProduct(w http.ResponseWriter, r *http.Request) {
	id, err := idParam(r, "id", "product_not_found")
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	// By default a new version reaches every workspace on this product at once (D-45);
	// {"upgradeWorkspaces": false} keeps them on their current version.
	var opts struct {
		UpgradeWorkspaces *bool `json:"upgradeWorkspaces"`
	}
	if r.ContentLength != 0 {
		_ = json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&opts)
	}
	upgrade := opts.UpgradeWorkspaces == nil || *opts.UpgradeWorkspaces
	err = h.store.WithTx(r.Context(), func(tx pgx.Tx) error {
		var name, status string
		var current *int
		var draft []byte
		err := tx.QueryRow(r.Context(), `SELECT name, status, current_version, draft_config FROM crm.products WHERE id = $1 FOR UPDATE`, id).
			Scan(&name, &status, &current, &draft)
		if errors.Is(err, pgx.ErrNoRows) {
			return shared.NotFound("product_not_found")
		}
		if err != nil {
			return err
		}
		if status == "archived" {
			return shared.NewError(http.StatusConflict, "product_archived", "Restore this product before publishing it.")
		}
		cfg := decodeConfig(draft)
		fields := cfg.Validate()
		if strings.TrimSpace(name) == "" {
			fields["name"] = "Enter a product name."
		}
		if len(fields) > 0 {
			e := shared.Validation(fields)
			e.Message = "Fix these before publishing."
			return e
		}
		normalized, _ := json.Marshal(cfg)
		if current != nil {
			var same bool
			if err := tx.QueryRow(r.Context(), `SELECT config = $3::jsonb FROM crm.product_versions WHERE product_id = $1 AND version = $2`,
				id, *current, normalized).Scan(&same); err != nil {
				return err
			}
			if same && status == "active" {
				return shared.NewError(http.StatusConflict, "nothing_to_publish", "There are no changes since the last published version.")
			}
		}
		next := 1
		if current != nil {
			next = *current + 1
		}
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO crm.product_versions (product_id, version, config, published_by) VALUES ($1, $2, $3, $4)`,
			id, next, normalized, actorID(r)); err != nil {
			return err
		}
		if _, err := tx.Exec(r.Context(), `
			UPDATE crm.products SET status = 'active', current_version = $2, draft_config = $3, updated_at = now() WHERE id = $1`,
			id, next, normalized); err != nil {
			return err
		}
		upgraded := int64(0)
		if upgrade {
			tag, err := tx.Exec(r.Context(), `UPDATE crm.workspace_products SET config_version = $2 WHERE product_id = $1 AND config_version < $2`, id, next)
			if err != nil {
				return err
			}
			upgraded = tag.RowsAffected()
			// Access is recomputed from the new modules on the next request; bump sessions so clients refresh.
			if _, err := tx.Exec(r.Context(), `
				UPDATE crm.memberships SET auth_version = auth_version + 1
				WHERE workspace_id IN (SELECT workspace_id FROM crm.workspace_products WHERE product_id = $1)`, id); err != nil {
				return err
			}
		}
		return shared.WriteAudit(r.Context(), tx, auditEvent(r, "product.published", "product", &id, nil, nil, map[string]any{"version": next, "workspacesUpgraded": upgraded}))
	})
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	d, err := h.getProduct(r.Context(), id)
	writeResult(w, r, http.StatusOK, d, err)
}

func (h *Handler) setProductStatus(w http.ResponseWriter, r *http.Request, archive bool) {
	id, err := idParam(r, "id", "product_not_found")
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	err = h.store.WithTx(r.Context(), func(tx pgx.Tx) error {
		var status string
		var current *int
		err := tx.QueryRow(r.Context(), `SELECT status, current_version FROM crm.products WHERE id = $1 FOR UPDATE`, id).Scan(&status, &current)
		if errors.Is(err, pgx.ErrNoRows) {
			return shared.NotFound("product_not_found")
		}
		if err != nil {
			return err
		}
		next := "archived"
		action := "product.archived"
		if !archive {
			if status != "archived" {
				return nil
			}
			next, action = "draft", "product.restored"
			if current != nil {
				next = "active"
			}
		} else if status == "archived" {
			return nil
		}
		if _, err := tx.Exec(r.Context(), `UPDATE crm.products SET status = $2, updated_at = now() WHERE id = $1`, id, next); err != nil {
			return err
		}
		return shared.WriteAudit(r.Context(), tx, auditEvent(r, action, "product", &id, nil,
			map[string]any{"status": status}, map[string]any{"status": next}))
	})
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	d, err := h.getProduct(r.Context(), id)
	writeResult(w, r, http.StatusOK, d, err)
}

func (h *Handler) handleArchiveProduct(w http.ResponseWriter, r *http.Request) {
	h.setProductStatus(w, r, true)
}
func (h *Handler) handleRestoreProduct(w http.ResponseWriter, r *http.Request) {
	h.setProductStatus(w, r, false)
}

// WorkspaceSetup is the setup that applies to a workspace: its active products' published
// configs combined (a switch is on when any product turns it on; lists are merged). The
// owner's Platform CRM has no products and allows everything.
func WorkspaceSetup(ctx context.Context, q interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, wsID uuid.UUID) (ProductConfig, error) {
	return workspaceSetup(ctx, q, wsID, true)
}

func workspaceSetup(ctx context.Context, q interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, wsID uuid.UUID, own bool) (ProductConfig, error) {
	var out ProductConfig
	var isPlatform bool
	if err := q.QueryRow(ctx, `SELECT is_platform FROM crm.workspaces WHERE id = $1`, wsID).Scan(&isPlatform); err != nil {
		return out, err
	}
	if isPlatform {
		out = DefaultProductConfig()
		out.LoginMethods.Password, out.LoginMethods.OTP = true, true
		out.Integrations.APIAccess, out.Integrations.Webhooks = true, true
		return out, applyStageSettings(ctx, q, wsID, &out, own)
	}
	rows, err := q.Query(ctx, `
		SELECT v.config FROM crm.workspace_products wp
		JOIN crm.products p ON p.id = wp.product_id AND p.status <> 'archived'
		JOIN crm.product_versions v ON v.product_id = wp.product_id AND v.version = wp.config_version
		WHERE wp.workspace_id = $1 AND wp.status = 'active' ORDER BY p.name`, wsID)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	first := true
	seenMod := map[string]bool{}
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return out, err
		}
		c := decodeConfig(raw)
		if first {
			out = c
			for _, m := range c.Modules {
				seenMod[m] = true
			}
			first = false
			continue
		}
		for _, m := range c.Modules {
			if !seenMod[m] {
				seenMod[m] = true
				out.Modules = append(out.Modules, m)
			}
		}
		out.Conversion.CreateContact = out.Conversion.CreateContact || c.Conversion.CreateContact
		out.Conversion.CreateOpportunity = out.Conversion.CreateOpportunity || c.Conversion.CreateOpportunity
		out.Conversion.RequireQualified = out.Conversion.RequireQualified || c.Conversion.RequireQualified
		out.LoginMethods.Password = out.LoginMethods.Password || c.LoginMethods.Password
		out.LoginMethods.OTP = out.LoginMethods.OTP || c.LoginMethods.OTP
		out.LoginMethods.Phone = out.LoginMethods.Phone || c.LoginMethods.Phone
		out.LoginMethods.Google = out.LoginMethods.Google || c.LoginMethods.Google
		out.LoginMethods.LinkedIn = out.LoginMethods.LinkedIn || c.LoginMethods.LinkedIn
		out.LoginMethods.Microsoft = out.LoginMethods.Microsoft || c.LoginMethods.Microsoft
		out.LoginMethods.SSO = out.LoginMethods.SSO || c.LoginMethods.SSO
		out.SelfRegistration = out.SelfRegistration || c.SelfRegistration
		out.Integrations.APIAccess = out.Integrations.APIAccess || c.Integrations.APIAccess
		out.Integrations.Webhooks = out.Integrations.Webhooks || c.Integrations.Webhooks
	}
	if first {
		// No active product: standard setup (password sign-in, nothing else).
		out = DefaultProductConfig()
	}
	if err := rows.Err(); err != nil {
		return out, err
	}
	rows.Close()
	return out, applyStageSettings(ctx, q, wsID, &out, own)
}

// WorkspaceSetupWithoutStages is the setup the products give, before the business's own
// statuses and stages are put over it (what "go back to the standard stages" returns to).
func WorkspaceSetupWithoutStages(ctx context.Context, q interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, wsID uuid.UUID) (ProductConfig, error) {
	return workspaceSetup(ctx, q, wsID, false)
}

// StageSettings are a business's own lead statuses and deal stages (D-182).
type StageSettings struct {
	LeadStatuses   []Option `json:"leadStatuses,omitempty"`
	PipelineStages []Stage  `json:"pipelineStages,omitempty"`
}

// applyStageSettings puts the business's own statuses and stages over the product's.
func applyStageSettings(ctx context.Context, q interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}, wsID uuid.UUID, out *ProductConfig, own bool) error {
	if !own {
		return nil
	}
	var raw []byte
	if err := q.QueryRow(ctx, `SELECT COALESCE(stage_settings, '{}'::jsonb) FROM crm.workspaces WHERE id = $1`, wsID).Scan(&raw); err != nil {
		return err
	}
	var st StageSettings
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil // unreadable settings: the product's own lists apply
	}
	if len(st.LeadStatuses) >= 2 {
		out.LeadStatuses = st.LeadStatuses
	}
	if len(st.PipelineStages) >= 2 {
		out.PipelineStages = st.PipelineStages
	}
	return nil
}
