package platform

import (
	"context"
	"encoding/json"

	"cardflow-backend/internal/crm/access"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// furnitureShopRoles gives a new furniture shop the team from its brief (D-190): the owner is
// the Admin; Sales executives work their own leads, quotes and orders; the Service executive
// works service; the Delivery person sees what they deliver; the Accountant reads the money.
// Cost price, floor price and margin are hidden from everyone but the owner and the accountant.
func furnitureShopRoles(ctx context.Context, tx pgx.Tx, ws uuid.UUID) error {
	var raw []byte
	if err := tx.QueryRow(ctx, `SELECT rules FROM crm.permission_sets WHERE workspace_id = $1 AND system_key = 'STAFF'`, ws).Scan(&raw); err != nil {
		return err
	}
	read := []string{"read"}
	work := []string{"read", "create", "update"}
	hideCost := map[string]string{"cost": "hidden", "floorPrice": "hidden", "margin": "hidden", "marginPct": "hidden"}
	staff := func() access.Rules {
		var r access.Rules
		_ = json.Unmarshal(raw, &r)
		if r.Objects == nil {
			r.Objects = map[string][]string{}
		}
		if r.Rows == nil {
			r.Rows = map[string]map[string]string{}
		}
		if r.Fields == nil {
			r.Fields = map[string]map[string]string{}
		}
		r.Fields["catalog_items"] = hideCost
		for _, k := range []string{"catalog_items", "product_categories", "price_books", "stock_lots"} {
			if _, ok := r.Objects[k]; ok || k == "product_categories" {
				r.Objects[k], r.Rows[k] = read, map[string]string{"scope": "workspace"}
			}
		}
		return r
	}
	sales := staff()
	for _, k := range []string{"lead", "contact", "account", "opportunities", "quotes", "sales_orders", "tasks", "notes", "events", "appointments"} {
		if _, ok := sales.Objects[k]; ok {
			sales.Objects[k], sales.Rows[k] = work, map[string]string{"scope": "own"}
		}
	}
	for _, k := range []string{"invoices", "payments"} {
		sales.Objects[k], sales.Rows[k] = []string{"read", "create"}, map[string]string{"scope": "own"}
	}
	service := staff()
	delete(service.Objects, "quotes")
	delete(service.Objects, "opportunities")
	for _, k := range []string{"cases", "work_orders", "assets", "appointments", "tasks", "notes"} {
		service.Objects[k], service.Rows[k] = work, map[string]string{"scope": "workspace"}
	}
	for _, k := range []string{"contact", "account"} {
		service.Objects[k], service.Rows[k] = []string{"read", "update"}, map[string]string{"scope": "workspace"}
	}
	for _, k := range []string{"lead", "sales_orders", "invoices"} {
		service.Objects[k], service.Rows[k] = read, map[string]string{"scope": "workspace"}
	}
	delivery := access.Rules{Objects: map[string][]string{"contact": read, "account": read, "sales_orders": read, "catalog_items": read, "payments": {"read", "create"},
		"cases": {"read", "create"}, "tasks": work, "notes": work},
		Rows: map[string]map[string]string{"contact": {"scope": "workspace"}, "account": {"scope": "workspace"}, "sales_orders": {"scope": "workspace"}, "catalog_items": {"scope": "workspace"},
			"payments": {"scope": "own"}, "cases": {"scope": "own"}, "tasks": {"scope": "own"}, "notes": {"scope": "own"}},
		Capabilities: []string{access.CapDashboard},
		Fields: map[string]map[string]string{"catalog_items": hideCost, "contact": {"email": "hidden", "birthdate": "hidden"},
			"sales_orders": {"discountPercent": "hidden"}}}
	accountant := access.Rules{Objects: map[string][]string{"invoices": read, "payments": read, "credit_notes": read, "expenses": read, "income": read, "sales_orders": read,
		"quotes": read, "catalog_items": read, "contact": read, "account": read, "purchase_orders": read},
		Rows: map[string]map[string]string{}, Capabilities: []string{access.CapDashboard}}
	for k := range accountant.Objects {
		accountant.Rows[k] = map[string]string{"scope": "workspace"}
	}
	for _, x := range []struct {
		key, name, desc string
		rules           access.Rules
	}{
		{"SALES_EXEC", "Sales executive", "Their own leads, customers, quotes and orders; products without cost or margin.", sales},
		{"SERVICE_EXEC", "Service executive", "Service tickets, job cards and customer assets; reads customers and orders.", service},
		{"DELIVERY", "Delivery person", "Orders to deliver, customer address and phone, cash collected at delivery.", delivery},
		{"ACCOUNTANT", "Accountant", "Reads invoices, payments, expenses and exports; changes nothing.", accountant},
	} {
		base, _ := json.Marshal(x.rules)
		if _, err := tx.Exec(ctx, `INSERT INTO crm.roles (workspace_id, key, name, is_system, rank, base_rules, parent_role_id)
			SELECT $1, $2, $3, false, $4, $5, (SELECT id FROM crm.roles WHERE workspace_id = $1 AND key = 'ADMIN')
			WHERE NOT EXISTS (SELECT 1 FROM crm.roles WHERE workspace_id = $1 AND key = $2)`, ws, x.key, x.name, access.RankStaff, base); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO crm.permission_sets (workspace_id, name, description, rules, system_key)
			SELECT $1, $2, $3, $4, $5 WHERE NOT EXISTS (SELECT 1 FROM crm.permission_sets WHERE workspace_id = $1 AND (system_key = $5 OR lower(name) = lower($2)))`,
			ws, x.name+" access", x.desc, base, x.key); err != nil {
			return err
		}
	}
	return nil
}
