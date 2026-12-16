package records

import (
	"cardflow-backend/internal/crm/shared"
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// afterSave runs inside the transaction of every record change, after the record, its
// timeline entry, audit event and outbox event are written. It keeps data that is derived
// from records in step with them (D-113, D-115): an invoice's paid amount from its
// payments, a case's SLA clocks from its status. Changes it makes itself come back here
// with a system actor and are not processed again.
//
// op: create | update | delete | restore. before is nil on create.
func (h *Handler) afterSave(ctx context.Context, tx pgx.Tx, ws uuid.UUID, spec *objectSpec, a actorInfo, op string, before, after *Row) (*Row, error) {
	if op == "delete" {
		if err := h.legalDeleteGate(ctx, tx, ws, spec.Key, before); err != nil {
			return nil, err
		}
		if err := h.furnitureDeleteGate(ctx, tx, ws, spec.Key, before); err != nil {
			return nil, err
		}
	}
	// The currency step's own write comes back here: nothing more to do for it.
	if a.Source == sourceCurrency {
		return after, nil
	}
	// Currency, rate and the amount in the base currency (D-118), before anything reads them.
	after, err := h.currencySaved(ctx, tx, ws, spec, op, before, after)
	if err != nil {
		return nil, err
	}
	// A checklist set up for the stage this record is entering must be done first (D-152).
	// Work the CRM does on its own (an import of an existing book, a workflow) isn't held back.
	if (op == "create" || op == "update") && a.Kind != "system" {
		if err := h.checklistGate(ctx, tx, ws, spec, op, before, after); err != nil {
			return nil, err
		}
	}
	if (spec.Key == "sales_orders" || spec.Key == "invoices") && (op == "create" || op == "update") && a.Kind != "system" {
		if err := h.creditCheck(ctx, tx, ws, spec, op, before, after); err != nil {
			return nil, err
		}
	}
	// A new quote or contract starts with the products of what it was made from (D-154).
	if op == "create" && a.Source != sourcePricing && (spec.Key == "quotes" || spec.Key == "contracts") {
		if after, err = h.inheritLines(ctx, tx, ws, spec, after); err != nil {
			return nil, err
		}
	}
	if spec.Key == "catalog_items" {
		if after, err = h.furnitureSaved(ctx, tx, ws, a, op, before, after); err != nil {
			return nil, err
		}
	}
	if spec.Key == "product_categories" {
		return h.categorySaved(ctx, tx, ws, a, op, before, after)
	}
	if spec.Key == "leads" || spec.Key == "opportunities" || spec.Key == "quotes" || spec.Key == "accounts" {
		if after, err = h.legalCoreSaved(ctx, tx, ws, spec, a, op, before, after); err != nil {
			return nil, err
		}
	}
	// An insurance agent's quote shows the commission on it (catalogue J6).
	if spec.Key == "quotes" && op != "delete" && a.Source != sourceInsurance && h.insuranceTrade(ctx, tx, ws) {
		if after, err = h.quoteCommission(ctx, tx, ws, after); err != nil {
			return nil, err
		}
	}
	switch spec.Key {
	case "care_schedules", "due_items", "call_logs":
		if op == "delete" || !standardObject(spec.Key) {
			return after, nil
		}
		return h.careSaved(ctx, tx, ws, spec, a, op, before, after)
	case "stock_lots", "stock_moves", "item_reservations", "memberships", "checklist_templates", "checklist_items", "doc_revisions",
		"instalments", "payout_entries", "business_branches":
		if op == "delete" || !standardObject(spec.Key) {
			return after, nil
		}
		return h.opsSaved(ctx, tx, ws, spec, a, op, before, after)
	case "assets":
		// The RC number entered on the vehicle closes its RC follow-up (D-205).
		return h.assetRCSaved(ctx, tx, ws, a, op, before, after)
	case "accounts":
		return after, h.noLoop(ctx, tx, ws, op, after, "accounts", "parent_account_id", "parentAccountId", "An account can't be placed under itself or under one of its own child accounts.")
	case "contacts":
		return after, h.noLoop(ctx, tx, ws, op, after, "contacts", "reports_to_id", "reportsToId", "A contact can't report to themselves or to someone who reports to them.")
	case "payments":
		if a.Source == sourcePayments {
			return after, nil
		}
		return h.paymentSaved(ctx, tx, ws, a, op, before, after)
	case "invoices":
		// Billing a vehicle or a phone asks for its numbers first (D-205).
		if a.Source != sourcePayments && op != "delete" {
			if after, err = h.invoiceNumbersGate(ctx, tx, ws, a, op, before, after); err != nil {
				return nil, err
			}
		}
		if a.Source == sourcePayments {
			return after, nil
		}
		if op == "update" && before.text("status") == "draft" && after.text("status") != "draft" && after.text("finalizedAt") == "" {
			// Finalized: from here its lines and prices stay as they are (D-120).
			if after, err = h.updateValues(ctx, tx, ws, spec, after.uuid(), systemActor(sourcePayments), map[string]any{"finalizedAt": time.Now().UTC().Format(time.RFC3339)}, nil, nil); err != nil {
				return nil, err
			}
		}
		// The total may have changed: the balance follows.
		return h.invoiceSaved(ctx, tx, ws, op, after)
	case "cases":
		if a.Source == sourceSLA {
			return after, nil
		}
		// A case handed to someone else stays visible to whoever had it and whoever logged it.
		if op == "update" && before.id("ownerId") != after.id("ownerId") {
			for _, who := range []uuid.UUID{before.id("ownerId"), before.id("createdBy")} {
				if who == uuid.Nil || who == after.id("ownerId") {
					continue
				}
				if _, err := tx.Exec(ctx, `INSERT INTO crm.record_team_members (workspace_id, object_key, record_id, identity_id, team_role, access_level, created_by)
					VALUES ($1, 'cases', $2, $3, 'Raised or handled it before', 'read', $4) ON CONFLICT DO NOTHING`, ws, after.uuid(), who, a.ID); err != nil {
					return nil, err
				}
			}
		}
		if after, err = h.caseSaved(ctx, tx, ws, a, op, before, after); err != nil {
			return nil, err
		}
		return h.caseEntitlement(ctx, tx, ws, a, op, before, after)
	case "refunds":
		if a.Source == sourceFinance {
			return after, nil
		}
		return h.refundSaved(ctx, tx, ws, a, op, before, after)
	case "credit_notes", "debit_notes", "adjustments":
		if a.Source == sourceFinance {
			return after, nil
		}
		return h.financeDocSaved(ctx, tx, ws, spec, a, op, before, after)
	case "line_items":
		if a.Source == sourcePricing {
			return after, nil
		}
		return after, h.lineItemSaved(ctx, tx, ws, op, before, after)
	case "quotes":
		// An accepted quote is what the customer agreed to pay: the deal's amount follows it.
		if op == "update" && after.text("status") == "accepted" && before.text("status") != "accepted" {
			if opp := after.id("opportunityId"); opp != uuid.Nil && after.Values["total"] != nil && specFor("opportunities") != nil {
				if _, err := h.updateValues(ctx, tx, ws, specFor("opportunities"), opp, systemActor(sourceSales), map[string]any{"amount": after.Values["total"]}, nil, nil); err != nil {
					return nil, err
				}
				// …and so do its items: the deal shows what was agreed, not the first draft.
				if _, err := tx.Exec(ctx, `DELETE FROM crm.object_records WHERE workspace_id = $1 AND object_key = 'line_items' AND custom->>'opportunityId' = $2
					AND COALESCE(custom->>'quoteId', '') = '' AND COALESCE(custom->>'orderId', '') = '' AND COALESCE(custom->>'invoiceId', '') = ''`, ws, opp.String()); err != nil {
					return nil, err
				}
				if err := h.copyLines(ctx, tx, ws, "quoteId", after.ID, "opportunityId", opp.String()); err != nil {
					return nil, err
				}
			}
		}
		if a.Source == sourcePricing || a.Source == sourceApproval {
			return after, nil
		}
		return after, h.quoteSaved(before, after)
	case "opportunities":
		if a.Source == sourceTerritory || a.Source == sourceSales {
			return after, nil
		}
		if after, err = h.opportunityClosed(ctx, tx, ws, op, before, after); err != nil {
			return nil, err
		}
		return h.opportunityTerritory(ctx, tx, ws, op, before, after)
	case "territories":
		if op == "delete" {
			return after, nil
		}
		return after, h.territorySaved(ctx, tx, ws, after)
	case "appointments":
		if a.Source == sourceScheduling {
			return after, nil
		}
		return h.appointmentSaved(ctx, tx, ws, a, op, before, after)
	case "work_orders":
		if a.Source == sourceScheduling {
			return after, nil
		}
		if after, err = h.workOrderSaved(ctx, tx, ws, a, op, before, after); err != nil {
			return nil, err
		}
		if op == "delete" {
			return after, nil
		}
		return after, h.workOrderService(ctx, tx, ws, op, before, after)
	case "price_books":
		if op == "delete" || !standardObject(spec.Key) {
			return after, nil
		}
		return after, h.priceBookSaved(ctx, tx, ws, after)
	case "consents":
		if op == "delete" || !standardObject(spec.Key) {
			return after, nil
		}
		return h.consentSaved(ctx, tx, ws, a, op, before, after)
	case "commission_rules", "insurance_claims", "salon_products", "product_usage", "makeup_kits", "kit_bookings", "client_packages",
		"property_units", "property_bookings", "property_visits", "privacy_requests", "insurance_policies", "premium_dues", "commissions",
		"vehicle_stock", "vehicle_bookings", "test_rides", "vehicle_registrations", "service_dues", "odometer_readings",
		"vehicle_exchanges", "finance_applications", "stock_transfers", "legal_matters", "court_hearings",
		"policy_years", "fact_finds", "premium_rates", "premium_calcs", "statement_lines", "commission_invoices", "sales_plans", "agent_licences",
		"consent_requests", "book_batches", "book_rows",
		"case_intakes", "service_scopes", "service_requirements", "courts", "advocate_profiles", "conflict_checks", "accident_details", "property_details", "family_details", "criminal_details", "contract_details", "case_parties", "client_requirements", "legal_documents", "advocate_assignments", "legal_deadlines", "legal_notices", "case_updates", "payment_milestones", "legal_invoices", "legal_payments", "case_expenses", "ethical_walls", "deadline_templates", "data_breaches", "time_entries", "legal_requests":
		// A business that made its own object under one of these names before the pack
		// existed keeps it as it is: the pack's rules are for the built-in object only.
		if !standardObject(spec.Key) || op == "delete" {
			return after, nil
		}
		out, err := h.packRouter(ctx, tx, ws, spec, a, op, before, after)
		if err == nil && spec.Key == "vehicle_stock" && out != nil {
			// Whoever changed it (a person or a booking), the common stock follows (D-178).
			err = h.vehicleStockSaved(ctx, tx, ws, op, before, out)
		}
		return out, err
	}
	return after, nil
}

// packRouter sends a save of a pack record to its pack's rules.
func (h *Handler) packRouter(ctx context.Context, tx pgx.Tx, ws uuid.UUID, spec *objectSpec, a actorInfo, op string, before, after *Row) (*Row, error) {
	switch spec.Key {
	case "commission_rules", "insurance_claims", "salon_products", "product_usage", "makeup_kits", "kit_bookings", "client_packages",
		"property_units", "property_bookings", "property_visits", "privacy_requests":
		if op == "delete" {
			return after, nil
		}
		out, err := h.packSaved(ctx, tx, ws, spec, a, op, before, after)
		if err == nil && spec.Key == "insurance_claims" && a.Source != sourceInsurance {
			out, err = h.claimClock(ctx, tx, ws, op, before, out)
		}
		return out, err
	case "insurance_policies", "premium_dues", "commissions":
		if op == "delete" {
			return after, nil
		}
		return h.insuranceSaved(ctx, tx, ws, spec, a, op, before, after)
	case "policy_years", "fact_finds", "premium_rates", "premium_calcs", "statement_lines", "commission_invoices", "sales_plans", "agent_licences",
		"consent_requests", "book_batches", "book_rows":
		if op == "delete" {
			return after, nil
		}
		return h.insuranceMoreSaved(ctx, tx, ws, spec, a, op, before, after)
	case "vehicle_stock", "vehicle_bookings", "test_rides", "vehicle_registrations", "service_dues", "odometer_readings",
		"vehicle_exchanges", "finance_applications", "stock_transfers":
		if op == "delete" {
			return after, nil
		}
		return h.dealerSaved(ctx, tx, ws, spec, a, op, before, after)
	case "legal_matters", "court_hearings":
		if op == "delete" {
			return after, nil
		}
		return h.legalSaved(ctx, tx, ws, spec, a, op, before, after)
	case "case_intakes", "service_scopes", "service_requirements", "courts", "advocate_profiles", "conflict_checks", "accident_details", "property_details", "family_details", "criminal_details", "contract_details", "case_parties", "client_requirements", "legal_documents", "advocate_assignments", "legal_deadlines", "legal_notices", "case_updates", "payment_milestones", "legal_invoices", "legal_payments", "case_expenses", "ethical_walls", "deadline_templates", "data_breaches", "time_entries", "legal_requests":
		if op == "delete" {
			return after, nil
		}
		return h.legalMoreSaved(ctx, tx, ws, spec, a, op, before, after)
	}
	return after, nil
}

const sourceSales = "sales"

// noLoop refuses a parent that is the record itself or already somewhere below it.
func (h *Handler) noLoop(ctx context.Context, tx pgx.Tx, ws uuid.UUID, op string, after *Row, table, column, field, message string) error {
	if op != "create" && op != "update" {
		return nil
	}
	parent := after.id(field)
	if parent == uuid.Nil {
		return nil
	}
	var loops bool
	err := tx.QueryRow(ctx, `
		WITH RECURSIVE up AS (
		  SELECT id, `+column+` AS parent, 1 AS depth FROM crm.`+table+` WHERE id = $2 AND workspace_id = $1
		  UNION ALL
		  SELECT t.id, t.`+column+`, up.depth + 1 FROM crm.`+table+` t JOIN up ON t.id = up.parent
		  WHERE t.workspace_id = $1 AND up.depth < 50)
		SELECT EXISTS (SELECT 1 FROM up WHERE id = $3)`, ws, parent, after.uuid()).Scan(&loops)
	if err != nil {
		return err
	}
	if loops {
		return shared.Validation(map[string]string{field: message})
	}
	return nil
}

// opportunityClosed runs when a deal becomes won or lost. A close date still in the future
// moves to today, so the deal counts in the period it was really closed in (a past date,
// as on imported history, is kept). A won deal also turns a prospect account into an
// active customer.
func (h *Handler) opportunityClosed(ctx context.Context, tx pgx.Tx, ws uuid.UUID, op string, before, after *Row) (*Row, error) {
	if op != "create" && op != "update" {
		return after, nil
	}
	closed := func(r *Row) bool {
		return r != nil && (r.text("status") == "closed_won" || r.text("status") == "closed_lost")
	}
	if !closed(after) || closed(before) {
		return after, nil
	}
	today := time.Now().In(istLocation).Format("2006-01-02")
	var err error
	if cd := after.text("closeDate"); len(cd) >= 10 && cd[:10] > today {
		if after, err = h.updateValues(ctx, tx, ws, specFor("opportunities"), after.uuid(), systemActor(sourceSales), map[string]any{"closeDate": today}, nil, nil); err != nil {
			return nil, err
		}
	}
	if acc := after.id("accountId"); after.text("status") == "closed_won" && acc != uuid.Nil {
		if _, err := tx.Exec(ctx, `
			UPDATE crm.accounts SET lifecycle = 'active', type = CASE WHEN COALESCE(type, '') IN ('', 'prospect') THEN 'customer' ELSE type END, updated_at = now()
			WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL AND COALESCE(lifecycle, '') IN ('', 'prospect')`, acc, ws); err != nil {
			return nil, err
		}
	}
	return after, nil
}

// text reads a field of a record as text ("" when empty).
func (r *Row) text(key string) string {
	if r == nil {
		return ""
	}
	s, _ := r.Values[key].(string)
	return s
}

// id reads a lookup field of a record as an id (uuid.Nil when empty).
func (r *Row) id(key string) uuid.UUID {
	id, err := uuid.Parse(r.text(key))
	if err != nil {
		return uuid.Nil
	}
	return id
}

func (r *Row) uuid() uuid.UUID {
	id, _ := uuid.Parse(r.ID)
	return id
}

// flag reads a boolean field.
func (r *Row) flag(key string) bool {
	if r == nil {
		return false
	}
	b, _ := r.Values[key].(bool)
	return b
}
