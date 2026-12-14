package billing

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"cardflow-backend/internal/crm/access"
	"cardflow-backend/internal/crm/identity"
	"cardflow-backend/internal/crm/shared"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// File storage per business (D-198). Every business has free space (FreeStorageMB, 100 MB to
// start). More space is a yearly plan — 500 MB, 1 GB or 10 GB — whose price the owner sets.
// While a plan is active it is the business's total space (never less than the free space).
// Buying a plan starts it now, unless an active plan at least as big is already running: then
// the new year starts when that one ends (a renewal never loses days). When a plan ends, the
// files stay; only new uploads are refused until the business renews or deletes files.
// Uploads that would go past the limit are refused with 507 storage_full.
// The platform's own workspaces have no limit.

const (
	defaultFreeStorageMB = 100
	storageMonths        = 12
	mb                   = int64(1) << 20
	gb                   = int64(1) << 30
)

// StoragePlan is one of the yearly plans a business can buy.
type StoragePlan struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	MB    int    `json:"mb"`
	Price int    `json:"price"` // rupees a year
	// Available: the plan is bigger than the free space (so worth buying).
	Available bool `json:"available"`
}

var storagePlans = []StoragePlan{
	{Key: "500mb", Label: "500 MB", MB: 500, Price: 199},
	{Key: "1gb", Label: "1 GB", MB: 1024, Price: 349},
	{Key: "10gb", Label: "10 GB", MB: 10240, Price: 1999},
}

func defaultStoragePrices() map[string]int {
	out := map[string]int{}
	for _, p := range storagePlans {
		out[p.Key] = p.Price
	}
	return out
}

func storagePlanOf(key string) (StoragePlan, bool) {
	for _, p := range storagePlans {
		if p.Key == key {
			return p, true
		}
	}
	return StoragePlan{}, false
}

// Plans: the plans with the owner's prices.
func (s *Service) Plans(ctx context.Context) []StoragePlan {
	st := s.Settings(ctx)
	out := make([]StoragePlan, 0, len(storagePlans))
	for _, p := range storagePlans {
		if v := st.StoragePrices[p.Key]; v > 0 {
			p.Price = v
		}
		p.Available = p.MB > st.FreeStorageMB
		out = append(out, p)
	}
	return out
}

func (s *Service) plan(ctx context.Context, key string) (StoragePlan, bool) {
	for _, p := range s.Plans(ctx) {
		if p.Key == key {
			return p, true
		}
	}
	return StoragePlan{}, false
}

// StorageUse is a business's space: what it may keep and what it keeps now.
type StorageUse struct {
	Unlimited  bool          `json:"unlimited"`
	UsedBytes  int64         `json:"usedBytes"`
	FreeBytes  int64         `json:"freeBytes"`
	LimitBytes int64         `json:"limitBytes"`
	Files      int           `json:"files"`
	ByKind     []StorageKind `json:"byKind"`
	// Current: the active plan giving the space now (nil: the free space).
	Current *StoragePack  `json:"current,omitempty"`
	Packs   []StoragePack `json:"packs"`
}

type StorageKind struct {
	Kind  string `json:"kind"`
	Bytes int64  `json:"bytes"`
	Files int    `json:"files"`
}

type StoragePack struct {
	ID       uuid.UUID `json:"id"`
	Plan     string    `json:"plan"`
	Label    string    `json:"label"`
	MB       int       `json:"mb"`
	StartsAt time.Time `json:"startsAt"`
	EndsAt   time.Time `json:"endsAt"`
	// State: active, upcoming (a renewal waiting its turn) or ended.
	State  string `json:"state"`
	Method string `json:"method"`
}

func (s *Service) freeMB(ctx context.Context) int {
	if s == nil {
		return defaultFreeStorageMB
	}
	return s.Settings(ctx).FreeStorageMB
}

// StorageLimit: how many bytes the business may keep — the free space, or its biggest active
// plan. unlimited for the platform's own workspaces.
func (s *Service) StorageLimit(ctx context.Context, ws uuid.UUID, isPlatform bool, code string) (limit int64, unlimited bool) {
	if Exempt(isPlatform, code) {
		return 0, true
	}
	free := s.freeMB(ctx)
	var planMB int
	if s != nil {
		_ = s.pool.QueryRow(ctx, `SELECT COALESCE(max(mb), 0) FROM crm.storage_packs WHERE workspace_id = $1 AND starts_at <= now() AND ends_at > now()`, ws).Scan(&planMB)
	}
	return int64(max(free, planMB)) * mb, false
}

// StorageFull is the answer to an upload that doesn't fit.
func StorageFull(limit int64) error {
	return shared.NewError(http.StatusInsufficientStorage, "storage_full",
		fmt.Sprintf("This business has used all of its %s of file storage. Buy more storage in Settings → Storage, or delete old files.", HumanBytes(limit)))
}

// HumanBytes: 100 MB, 1.5 GB.
func HumanBytes(n int64) string {
	switch {
	case n >= gb:
		v := float64(n) / float64(gb)
		if v == float64(int64(v)) {
			return fmt.Sprintf("%d GB", int64(v))
		}
		return fmt.Sprintf("%.1f GB", v)
	case n >= mb:
		return fmt.Sprintf("%d MB", (n+mb/2)/mb)
	}
	return fmt.Sprintf("%d KB", (n+1023)/1024)
}

// Use: the business's space, what fills it, and its plans.
func (s *Service) Use(ctx context.Context, ws uuid.UUID, isPlatform bool, code string) (StorageUse, error) {
	limit, unlimited := s.StorageLimit(ctx, ws, isPlatform, code)
	u := StorageUse{Unlimited: unlimited, LimitBytes: limit, FreeBytes: int64(s.freeMB(ctx)) * mb, ByKind: []StorageKind{}, Packs: []StoragePack{}}
	rows, err := s.pool.Query(ctx, `
		SELECT CASE WHEN content_type LIKE 'image/%' THEN 'photos'
		            WHEN content_type = 'application/pdf' THEN 'pdfs'
		            WHEN content_type LIKE 'video/%' OR content_type LIKE 'audio/%' THEN 'videos'
		            ELSE 'documents' END AS kind, COALESCE(sum(size_bytes), 0), count(*)
		FROM crm.files WHERE workspace_id = $1 AND deleted_at IS NULL GROUP BY 1 ORDER BY 2 DESC`, ws)
	if err != nil {
		return u, err
	}
	for rows.Next() {
		var k StorageKind
		if err := rows.Scan(&k.Kind, &k.Bytes, &k.Files); err != nil {
			rows.Close()
			return u, err
		}
		u.UsedBytes += k.Bytes
		u.Files += k.Files
		u.ByKind = append(u.ByKind, k)
	}
	rows.Close()
	prow, err := s.pool.Query(ctx, `SELECT id, plan, mb, starts_at, ends_at, method FROM crm.storage_packs WHERE workspace_id = $1 ORDER BY ends_at DESC LIMIT 50`, ws)
	if err != nil {
		return u, err
	}
	defer prow.Close()
	now := time.Now()
	for prow.Next() {
		var p StoragePack
		if err := prow.Scan(&p.ID, &p.Plan, &p.MB, &p.StartsAt, &p.EndsAt, &p.Method); err != nil {
			return u, err
		}
		p.Label = HumanBytes(int64(p.MB) * mb)
		if pl, ok := storagePlanOf(p.Plan); ok {
			p.Label = pl.Label
		}
		switch {
		case p.StartsAt.After(now):
			p.State = "upcoming"
		case p.EndsAt.After(now):
			p.State = "active"
			if (u.Current == nil || p.MB > u.Current.MB) && int64(p.MB)*mb >= u.FreeBytes {
				c := p
				u.Current = &c
			}
		default:
			p.State = "ended"
		}
		u.Packs = append(u.Packs, p)
	}
	return u, prow.Err()
}

// UsedBytes: what the business keeps now.
func (s *Service) UsedBytes(ctx context.Context, ws uuid.UUID) int64 {
	var used int64
	_ = s.pool.QueryRow(ctx, `SELECT COALESCE(sum(size_bytes), 0) FROM crm.files WHERE workspace_id = $1 AND deleted_at IS NULL`, ws).Scan(&used)
	return used
}

// CheckRoom refuses an upload of `adding` bytes (net of `freeing`) that doesn't fit.
func (s *Service) CheckRoom(ctx context.Context, ws uuid.UUID, isPlatform bool, code string, adding, freeing int64) error {
	if s == nil {
		return nil
	}
	limit, unlimited := s.StorageLimit(ctx, ws, isPlatform, code)
	if unlimited {
		return nil
	}
	if s.UsedBytes(ctx, ws)-freeing+adding > limit {
		return StorageFull(limit)
	}
	return nil
}

// canBuyStorage: the business's Super Admins and Admins (and the platform owner).
func (s *Service) canBuyStorage(ctx context.Context, sc Scope) bool {
	if sc.Owner || sc.MembershipID == uuid.Nil {
		return true
	}
	var rank int
	_ = s.pool.QueryRow(ctx, `SELECT `+rankOf("$1"), sc.MembershipID).Scan(&rank)
	return rank >= access.RankAdmin
}

// ---- /w/{code}/billing/storage ----

func (s *Service) storageRoutes(r chi.Router, scopeFn func(*http.Request) Scope) {
	r.Get("/billing/storage", func(w http.ResponseWriter, r *http.Request) { s.handleStorage(w, r, scopeFn(r)) })
	r.Post("/billing/storage/orders", func(w http.ResponseWriter, r *http.Request) { s.handleStorageOrder(w, r, scopeFn(r)) })
}

func (s *Service) handleStorage(w http.ResponseWriter, r *http.Request, sc Scope) {
	ctx := r.Context()
	u, err := s.Use(ctx, sc.WS, sc.IsPlatform, sc.Code)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{
		"storage":       u,
		"freeMB":        s.freeMB(ctx),
		"plans":         s.Plans(ctx),
		"months":        storageMonths,
		"currency":      "INR",
		"canBuy":        s.canBuyStorage(ctx, sc) && !u.Unlimited,
		"paymentsReady": s.cfg.Ready(),
		"keyId":         s.cfg.KeyID,
	})
}

// checkPlan refuses a plan that can't be bought: unknown, no bigger than the free space, or
// smaller than what the business already keeps.
func (s *Service) checkPlan(ctx context.Context, ws uuid.UUID, key string) (StoragePlan, error) {
	p, ok := s.plan(ctx, key)
	if !ok {
		return p, shared.Validation(map[string]string{"plan": "Choose a storage plan: 500 MB, 1 GB or 10 GB."})
	}
	if !p.Available {
		return p, shared.Validation(map[string]string{"plan": "The free space is already this big — choose a bigger plan."})
	}
	if used := s.UsedBytes(ctx, ws); used > int64(p.MB)*mb {
		return p, shared.Validation(map[string]string{"plan": fmt.Sprintf("This business already keeps %s of files — choose a bigger plan.", HumanBytes(used))})
	}
	return p, nil
}

// addPack starts a plan for months: now, or — when an active plan at least as big is already
// running — the moment the last such plan ends (a renewal).
func addPack(ctx context.Context, tx pgx.Tx, ws uuid.UUID, plan string, planMB, months int, order *uuid.UUID, method, note string, by *uuid.UUID) error {
	_, err := tx.Exec(ctx, `
		WITH start AS (
		  SELECT GREATEST(now(), COALESCE((SELECT max(ends_at) FROM crm.storage_packs
		                                   WHERE workspace_id = $1 AND ends_at > now() AND mb >= $3), now())) AS at)
		INSERT INTO crm.storage_packs (workspace_id, plan, mb, starts_at, ends_at, order_id, method, note, created_by)
		SELECT $1, $2, $3, start.at, start.at + make_interval(months => $4), $5, $6, NULLIF($7, ''), $8 FROM start`,
		ws, plan, planMB, months, order, method, strings.TrimSpace(note), by)
	return err
}

func (s *Service) handleStorageOrder(w http.ResponseWriter, r *http.Request, sc Scope) {
	ctx := r.Context()
	var in struct {
		Plan string `json:"plan"`
	}
	if err := shared.DecodeJSON(w, r, &in); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	if Exempt(sc.IsPlatform, sc.Code) {
		shared.WriteError(w, r, shared.BadRequest("This business has no storage limit."))
		return
	}
	if !s.canBuyStorage(ctx, sc) {
		shared.WriteError(w, r, shared.Forbidden("cannot_buy_storage", "Only the business's Super Admin or an Admin can buy storage."))
		return
	}
	p, err := s.checkPlan(ctx, sc.WS, in.Plan)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	if !s.cfg.Ready() {
		shared.WriteError(w, r, shared.ServiceUnavailable("payments_not_set_up", "Payments aren't set up on this server yet."))
		return
	}
	amount := int64(p.Price) * 100
	receipt := "s" + strings.ReplaceAll(uuid.NewString(), "-", "")[:20]
	order, err := s.cfg.createOrder(ctx, amount, receipt, map[string]string{"business": sc.Code, "storagePlan": p.Key, "period": "12m"})
	if err != nil {
		slog.Warn("crm billing: storage order not created", "error", err)
		shared.WriteError(w, r, shared.ServiceUnavailable("payment_unavailable", "Couldn't start the payment with Razorpay. Please try again."))
		return
	}
	sess := identity.SessionFrom(ctx)
	if _, err := s.pool.Exec(ctx, `
		INSERT INTO crm.billing_orders (workspace_id, razorpay_order_id, period, months, unit_price, amount_paise, membership_ids, paid_by, kind, storage_plan, storage_mb)
		VALUES ($1, $2, '12m', $3, $4, $5, '{}', $6, 'storage', $7, $8)`, sc.WS, order.ID, storageMonths, p.Price, amount, sess.IdentityID, p.Key, p.MB); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	var name, email, phone string
	_ = s.pool.QueryRow(ctx, `
		SELECT i.display_name,
		       COALESCE((SELECT value_normalized FROM crm.verified_identifiers WHERE identity_id = i.id AND kind = 'email' LIMIT 1), ''),
		       COALESCE((SELECT value_normalized FROM crm.verified_identifiers WHERE identity_id = i.id AND kind = 'phone' LIMIT 1), '')
		FROM crm.identities i WHERE i.id = $1`, sess.IdentityID).Scan(&name, &email, &phone)
	shared.WriteJSON(w, http.StatusCreated, map[string]any{
		"orderId":     order.ID,
		"amount":      amount,
		"currency":    "INR",
		"keyId":       s.cfg.KeyID,
		"business":    sc.Name,
		"description": fmt.Sprintf("%s storage plan × 1 year", p.Label),
		"members":     []string{},
		"prefill":     map[string]string{"name": name, "email": email, "contact": phone},
	})
}

// ---- the owner ----

// StorageGrant is a plan the owner records after being paid outside Razorpay (or gives).
type StorageGrant struct {
	Workspace   uuid.UUID
	Plan        string
	Months      int
	AmountPaise int64 // 0: the plan's price
	Method      string
	Reference   string
	By          uuid.UUID
}

// GrantStorage adds a plan paid in hand (cash, UPI, bank, cheque) or given free ("free").
func (s *Service) GrantStorage(ctx context.Context, g StorageGrant) error {
	p, err := s.checkPlan(ctx, g.Workspace, g.Plan)
	if err != nil {
		return err
	}
	if g.Months == 0 {
		g.Months = storageMonths
	}
	if g.Months < 1 || g.Months > 60 {
		return shared.Validation(map[string]string{"months": "Choose 1 to 60 months."})
	}
	switch g.Method {
	case "cash", "upi", "bank", "cheque", "free":
	default:
		return shared.Validation(map[string]string{"method": "Say how they paid: cash, UPI, bank transfer, cheque — or free."})
	}
	by := g.By
	if g.Method == "free" {
		return s.inTx(ctx, func(tx pgx.Tx) error {
			if err := addPack(ctx, tx, g.Workspace, p.Key, p.MB, g.Months, nil, "free", g.Reference, &by); err != nil {
				return err
			}
			return shared.WriteAudit(ctx, tx, shared.AuditEvent{WorkspaceID: &g.Workspace, ActorID: &by, Action: "billing.storage_granted", EntityType: "workspace", EntityID: &g.Workspace,
				After: map[string]any{"plan": p.Key, "months": g.Months, "method": "free"}})
		})
	}
	amount := g.AmountPaise
	if amount <= 0 {
		amount = int64(p.Price) * 100 * int64(g.Months) / storageMonths
	}
	if amount <= 0 {
		return shared.Validation(map[string]string{"amount": "Enter the amount received."})
	}
	order := "offline_" + uuid.NewString()
	if _, err := s.pool.Exec(ctx, `INSERT INTO crm.billing_orders (workspace_id, razorpay_order_id, period, months, unit_price, amount_paise, membership_ids, paid_by, method, reference, kind, storage_plan, storage_mb)
		VALUES ($1, $2, $3, $4, $5, $6, '{}', $7, $8, NULLIF($9, ''), 'storage', $10, $11)`,
		g.Workspace, order, fmt.Sprintf("%dm", g.Months), g.Months, max(p.Price, 1), amount, g.By, g.Method, strings.TrimSpace(g.Reference), p.Key, p.MB); err != nil {
		return err
	}
	_, err = s.markPaid(ctx, order, firstNonEmpty(strings.TrimSpace(g.Reference), g.Method), &g.Workspace, &by)
	return err
}

func (s *Service) inTx(ctx context.Context, fn func(pgx.Tx) error) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Service) handleOwnerGrantStorage(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code      string `json:"code"`
		Plan      string `json:"plan"`
		Months    int    `json:"months"`
		Amount    int64  `json:"amount"` // rupees
		Method    string `json:"method"`
		Reference string `json:"reference"`
	}
	if err := shared.DecodeJSON(w, r, &in); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	var ws uuid.UUID
	var platform bool
	var code string
	if err := s.pool.QueryRow(r.Context(), `SELECT id, is_platform, code FROM crm.workspaces WHERE code = $1 OR id::text = $1`, strings.TrimSpace(in.Code)).Scan(&ws, &platform, &code); err != nil {
		shared.WriteError(w, r, shared.Validation(map[string]string{"code": "No business with that code."}))
		return
	}
	if Exempt(platform, code) {
		shared.WriteError(w, r, shared.Validation(map[string]string{"code": "This business has no storage limit."}))
		return
	}
	sess := identity.SessionFrom(r.Context())
	if err := s.GrantStorage(r.Context(), StorageGrant{Workspace: ws, Plan: in.Plan, Months: in.Months, AmountPaise: in.Amount * 100, Method: in.Method, Reference: in.Reference, By: sess.IdentityID}); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	u, err := s.Use(r.Context(), ws, platform, code)
	respond(w, r, u, err)
}

func respond(w http.ResponseWriter, r *http.Request, v any, err error) {
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusOK, v)
}
