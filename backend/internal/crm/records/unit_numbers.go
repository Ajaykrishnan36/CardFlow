package records

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"cardflow-backend/internal/crm/shared"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Numbers asked when a sale is billed (D-205).
//
// A vehicle dealer's invoice for a vehicle can't leave draft without each vehicle's chassis
// and engine number and the date its RC is expected; a mobile shop's invoice for a phone
// can't without both IMEI numbers. The server refuses the step with code
// "unit_numbers_needed" and the list of what to ask; the app shows one popup, and sends
// the answers back with the same request in the X-Unit-Numbers header, so every way an
// invoice is billed — the status changed by hand, or made when a payment clears the quote
// (D-170) — asks the same thing.
//
// Billing then makes the customer's vehicle or phone (an asset) with those numbers. For a
// vehicle it also opens the registration with the expected RC date and gives the person
// who billed a task due that day. Until the registration number is in, the vehicle shows
// "RC pending" — on the asset, on both home screens — and entering the number on the
// asset or the registration closes it.

const unitNumbersHeader = "X-Unit-Numbers"

type unitNumbersKey struct{}

// withUnitNumbers keeps the popup's answers for the save rules of this request.
func withUnitNumbers(r *http.Request) context.Context {
	v := r.Header.Get(unitNumbersHeader)
	if v == "" {
		return r.Context()
	}
	return context.WithValue(r.Context(), unitNumbersKey{}, v)
}

// unitAsk is one unit (one vehicle or one phone) the popup asks numbers for.
type unitAsk struct {
	Key     string            `json:"key"`
	Kind    string            `json:"kind"` // vehicle | phone
	ItemID  string            `json:"itemId"`
	Item    string            `json:"item"`
	Prefill map[string]string `json:"prefill,omitempty"`
}

type unitAnswer struct {
	Key     string `json:"key"`
	Chassis string `json:"chassis"`
	Engine  string `json:"engine"`
	RCDue   string `json:"rcDueDate"`
	IMEI1   string `json:"imei1"`
	IMEI2   string `json:"imei2"`
}

// numbersTrade: "vehicle" for a vehicle dealer, "phone" for a mobile shop, else "".
func (h *Handler) numbersTrade(ctx context.Context, q querier, ws uuid.UUID) string {
	var industry, kind string
	_ = q.QueryRow(ctx, `SELECT lower(COALESCE(profile->>'industry', '')), lower(COALESCE(profile->>'businessType', '')) FROM crm.workspaces WHERE id = $1`, ws).Scan(&industry, &kind)
	switch {
	case industry == "automotive":
		return "vehicle"
	case strings.Contains(kind, "mobile"):
		return "phone"
	}
	return ""
}

var (
	phoneNameRE  = regexp.MustCompile(`(?i)\b(iphone|galaxy|redmi|realme|oneplus|vivo|oppo|pixel|nokia|moto|motorola|poco|iqoo|infinix|tecno|lava|nothing phone|smartphone|mobile phone|feature phone)\b`)
	accessoryRE  = regexp.MustCompile(`(?i)\b(case|cover|glass|guard|charger|cable|adapter|earphones?|buds|headphones?|holder|stand|power ?bank|helmet|gloves|seat|saree|rain|lock|mat|service|repair|replacement|battery|spare)\b`)
	vehicleCatRE = regexp.MustCompile(`(?i)\b(vehicle|bike|motorcycle|scooter|car|ev|two.?wheeler|four.?wheeler)s?\b`)
	chassisRE    = regexp.MustCompile(`^[A-Z0-9]{6,20}$`)
	imeiRE       = regexp.MustCompile(`^[0-9]{15}$`)
)

// unitKind says whether an item is sold as a vehicle or a phone. The item's own setting
// ("Numbers asked at billing") decides; an item without it is judged by what it looks like:
// a dealer's model has a service plan, a phone has a phone's name and isn't an accessory.
func (h *Handler) unitKind(ctx context.Context, q querier, ws uuid.UUID, itemID string) string {
	if _, err := uuid.Parse(itemID); err != nil {
		return ""
	}
	var name string
	var raw []byte
	if err := q.QueryRow(ctx, `SELECT COALESCE(name, ''), custom FROM crm.object_records WHERE id = $1 AND workspace_id = $2 AND object_key = 'catalog_items'`, itemID, ws).Scan(&name, &raw); err != nil {
		return ""
	}
	var v map[string]any
	_ = json.Unmarshal(raw, &v)
	str := func(k string) string { s, _ := v[k].(string); return s }
	switch str("serialKind") {
	case "vehicle", "phone":
		return str("serialKind")
	case "none":
		return ""
	}
	if str("itemType") == "service" || accessoryRE.MatchString(name) {
		return ""
	}
	for _, k := range []string{"firstServiceKm", "serviceIntervalKm", "serviceIntervalDays", "freeServices"} {
		if !isEmpty(v[k]) {
			return "vehicle"
		}
	}
	if vehicleCatRE.MatchString(str("category")) {
		return "vehicle"
	}
	if phoneNameRE.MatchString(name) || phoneNameRE.MatchString(str("category")) {
		return "phone"
	}
	return ""
}

// invoiceUnits lists the units on an invoice that need numbers, one per piece sold.
func (h *Handler) invoiceUnits(ctx context.Context, tx pgx.Tx, ws uuid.UUID, inv *Row, trade string) ([]unitAsk, error) {
	lines, err := h.storedLines(ctx, tx, ws, "invoices", inv.uuid())
	if err != nil {
		return nil, err
	}
	asks := []unitAsk{}
	kinds := map[string]string{}
	for _, l := range lines.Lines {
		if l.ItemID == "" || l.BundleOf != nil {
			continue
		}
		kind, ok := kinds[l.ItemID]
		if !ok {
			kind = h.unitKind(ctx, tx, ws, l.ItemID)
			kinds[l.ItemID] = kind
		}
		if kind != trade {
			continue
		}
		n := int(math.Round(l.Quantity))
		if n < 1 {
			n = 1
		}
		for i := 0; i < n && len(asks) < 20; i++ {
			asks = append(asks, unitAsk{Key: fmt.Sprintf("u%d", len(asks)+1), Kind: kind, ItemID: l.ItemID, Item: l.Name})
		}
	}
	return asks, nil
}

// bookingFor is the dealer's booking behind this invoice, if there is one.
func (h *Handler) bookingFor(ctx context.Context, q querier, ws uuid.UUID, inv *Row) *Row {
	if specFor("vehicle_bookings") == nil {
		return nil
	}
	var id string
	_ = q.QueryRow(ctx, `SELECT id::text FROM crm.object_records WHERE workspace_id = $1 AND object_key = 'vehicle_bookings' AND deleted_at IS NULL
		AND status <> 'cancelled' AND (custom->>'invoiceId' = $2 OR ($3 <> '' AND custom->>'quoteId' = $3) OR ($4 <> '' AND custom->>'orderId' = $4))
		ORDER BY created_at LIMIT 1`, ws, inv.ID, inv.text("quoteId"), inv.text("orderId")).Scan(&id)
	if id == "" {
		return nil
	}
	b, _, err := h.getRow(ctx, q, ws, specFor("vehicle_bookings"), uuid.MustParse(id), nil)
	if err != nil {
		return nil
	}
	return b
}

func normChassis(s string) string {
	return strings.ToUpper(strings.Join(strings.Fields(strings.ReplaceAll(s, "-", "")), ""))
}

func normIMEI(s string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(s, "-", "")), "")
}

// invoiceNumbersGate runs when an invoice leaves draft (it is billed).
func (h *Handler) invoiceNumbersGate(ctx context.Context, tx pgx.Tx, ws uuid.UUID, a actorInfo, op string, before, after *Row) (*Row, error) {
	if a.Kind == "system" || specFor("assets") == nil || after == nil {
		return after, nil
	}
	st := after.text("status")
	billed := st != "" && st != "draft" && st != "void" && (op == "create" || (op == "update" && (before.text("status") == "" || before.text("status") == "draft")))
	if !billed || after.has("unitNumbers") {
		return after, nil
	}
	trade := h.numbersTrade(ctx, tx, ws)
	if trade == "" {
		return after, nil
	}
	asks, err := h.invoiceUnits(ctx, tx, ws, after, trade)
	if err != nil || len(asks) == 0 {
		return after, err
	}
	booking := h.bookingFor(ctx, tx, ws, after)
	if booking != nil && trade == "vehicle" {
		if vid := booking.id("vehicleId"); vid != uuid.Nil && specFor("vehicle_stock") != nil {
			if v, _, err := h.getRow(ctx, tx, ws, specFor("vehicle_stock"), vid, nil); err == nil {
				for i := range asks {
					if asks[i].ItemID == v.text("itemId") || len(asks) == 1 {
						asks[i].Prefill = map[string]string{"chassis": v.text("vin"), "engine": v.text("engineNumber")}
						break
					}
				}
			}
		}
	}

	answers := map[string]unitAnswer{}
	if raw, _ := ctx.Value(unitNumbersKey{}).(string); raw != "" {
		if dec, err := url.QueryUnescape(raw); err == nil {
			raw = dec
		}
		var list []unitAnswer
		if json.Unmarshal([]byte(raw), &list) == nil {
			for _, x := range list {
				answers[x.Key] = x
			}
		}
	}
	errs := map[string]string{}
	seen := map[string]string{}
	day := today()
	for i, u := range asks {
		ans := answers[u.Key]
		label := fmt.Sprintf("%s (%d)", u.Item, i+1)
		if len(asks) == 1 {
			label = u.Item
		}
		check := func(field, value string, re *regexp.Regexp, bad string) string {
			if value == "" {
				errs[u.Key+"."+field] = "Required."
				return ""
			}
			if !re.MatchString(value) {
				errs[u.Key+"."+field] = bad
				return ""
			}
			if other, dup := seen[value]; dup {
				errs[u.Key+"."+field] = "Same as " + other + "."
				return ""
			}
			seen[value] = label
			return value
		}
		if u.Kind == "vehicle" {
			ch := check("chassis", normChassis(ans.Chassis), chassisRE, "Letters and numbers only, 6 to 20 of them.")
			en := check("engine", normChassis(ans.Engine), chassisRE, "Letters and numbers only, 6 to 20 of them.")
			if ans.RCDue == "" {
				errs[u.Key+".rcDueDate"] = "Required."
			} else if t, err := time.Parse("2006-01-02", ans.RCDue); err != nil {
				errs[u.Key+".rcDueDate"] = "Pick a date."
			} else if t.Format("2006-01-02") < day {
				errs[u.Key+".rcDueDate"] = "Pick today or a later date."
			}
			if ch != "" && h.numberTaken(ctx, tx, ws, "vin", ch, booking) {
				errs[u.Key+".chassis"] = "A vehicle with this chassis number is already sold."
			}
			_ = en
		} else {
			i1 := check("imei1", normIMEI(ans.IMEI1), imeiRE, "An IMEI is 15 digits.")
			i2 := check("imei2", normIMEI(ans.IMEI2), imeiRE, "An IMEI is 15 digits.")
			for f, v := range map[string]string{"imei1": i1, "imei2": i2} {
				if v != "" && (h.numberTaken(ctx, tx, ws, "imei1", v, nil) || h.numberTaken(ctx, tx, ws, "imei2", v, nil)) {
					errs[u.Key+"."+f] = "A phone with this IMEI is already sold."
				}
			}
		}
	}
	if len(answers) == 0 || len(errs) > 0 {
		title := "Vehicle details for this invoice"
		msg := "Enter the chassis and engine number of each vehicle, and when its RC is expected, to bill this invoice."
		if trade == "phone" {
			title, msg = "Phone details for this invoice", "Enter both IMEI numbers of each phone to bill this invoice."
		}
		e := shared.NewError(http.StatusUnprocessableEntity, "unit_numbers_needed", msg)
		if len(answers) > 0 {
			e.FieldErrors = errs
		}
		e.Details = map[string]any{"title": title, "kind": trade, "invoice": after.Code, "units": asks, "today": day}
		return nil, e
	}
	return h.applyUnitNumbers(ctx, tx, ws, a, after, trade, asks, answers, booking)
}

// numberTaken: another live asset already has this number in that field.
func (h *Handler) numberTaken(ctx context.Context, q querier, ws uuid.UUID, field, value string, booking *Row) bool {
	var id string
	_ = q.QueryRow(ctx, `SELECT id::text FROM crm.object_records WHERE workspace_id = $1 AND object_key = 'assets' AND deleted_at IS NULL
		AND upper(replace(COALESCE(custom->>'`+field+`', ''), ' ', '')) = $2 LIMIT 1`, ws, value).Scan(&id)
	if id == "" {
		return false
	}
	// The booking's own vehicle (made at delivery) is the same vehicle, not another sale.
	return booking == nil || booking.text("assetId") != id
}

func (h *Handler) applyUnitNumbers(ctx context.Context, tx pgx.Tx, ws uuid.UUID, a actorInfo, inv *Row, trade string, asks []unitAsk, answers map[string]unitAnswer, booking *Row) (*Row, error) {
	sys := systemActor(sourceDealer)
	owner := ""
	if a.ID != nil {
		owner = a.ID.String()
	}
	bought := inv.text("invoiceDate")
	if len(bought) > 10 {
		bought = bought[:10]
	}
	if bought == "" {
		bought = today()
	}
	customer := h.labelOf(ctx, tx, ws, "contacts", inv.text("contactId"))
	if customer == "" {
		customer = h.labelOf(ctx, tx, ws, "accounts", inv.text("accountId"))
	}
	summary := []string{}
	reuse := ""
	if booking != nil {
		reuse = booking.text("assetId")
	}
	for _, u := range asks {
		ans := answers[u.Key]
		values := map[string]any{"status": "active", "ownerId": owner, "accountId": inv.text("accountId"), "contactId": inv.text("contactId"),
			"itemId": u.ItemID, "purchaseDate": bought, "invoiceId": inv.ID}
		if trade == "vehicle" {
			ch, en := normChassis(ans.Chassis), normChassis(ans.Engine)
			summary = append(summary, fmt.Sprintf("%s — Chassis %s · Engine %s", u.Item, ch, en))
			values["name"] = joinNonEmpty(" · ", u.Item, "…"+lastN(ch, 6))
			values["serialNumber"], values["vin"], values["engineNumber"], values["rcDueDate"] = ch, ch, en, ans.RCDue
		} else {
			i1, i2 := normIMEI(ans.IMEI1), normIMEI(ans.IMEI2)
			summary = append(summary, fmt.Sprintf("%s — IMEI 1 %s · IMEI 2 %s", u.Item, i1, i2))
			values["name"] = joinNonEmpty(" · ", u.Item, customer)
			values["serialNumber"], values["imei1"], values["imei2"] = i1, i1, i2
			if t, err := time.Parse("2006-01-02", bought); err == nil {
				values["warrantyStart"], values["warrantyEnd"] = bought, t.AddDate(1, 0, -1).Format("2006-01-02")
			}
		}
		clean(values)
		var asset *Row
		var err error
		if reuse != "" {
			// The booking already made this vehicle at delivery: it gets the numbers.
			delete(values, "name")
			asset, err = h.updateValues(ctx, tx, ws, specFor("assets"), uuid.MustParse(reuse), sys, values, nil, nil)
			reuse = ""
		} else {
			asset, err = h.createRecord(ctx, tx, ws, specFor("assets"), sys, values)
		}
		if err != nil {
			return nil, err
		}
		if trade == "vehicle" && booking != nil && booking.text("assetId") == "" {
			// The booking knows its vehicle from now on; delivery reuses it.
			if _, err := h.updateValues(ctx, tx, ws, specFor("vehicle_bookings"), booking.uuid(), sys, map[string]any{"assetId": asset.ID}, nil, nil); err != nil {
				return nil, err
			}
			booking.Values["assetId"] = asset.ID
		}
		if trade == "vehicle" {
			if err := h.openRC(ctx, tx, ws, owner, inv, asset, booking, ans.RCDue, u.Item, customer); err != nil {
				return nil, err
			}
		}
	}
	return h.updateValues(ctx, tx, ws, specFor("invoices"), inv.uuid(), systemActor(sourcePayments), map[string]any{"unitNumbers": strings.Join(summary, "\n")}, nil, nil)
}

func lastN(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[len(s)-n:]
}

// openRC opens (or updates) the vehicle's registration with the date its RC is expected,
// and gives the person who billed a task due that day.
func (h *Handler) openRC(ctx context.Context, tx pgx.Tx, ws uuid.UUID, owner string, inv, asset, booking *Row, due, model, customer string) error {
	regSpec := specFor("vehicle_registrations")
	if regSpec == nil {
		return nil
	}
	sys := systemActor(sourceDealer)
	var regID string
	_ = tx.QueryRow(ctx, `SELECT id::text FROM crm.object_records WHERE workspace_id = $1 AND object_key = 'vehicle_registrations' AND deleted_at IS NULL
		AND custom->>'assetId' = $2 ORDER BY created_at DESC LIMIT 1`, ws, asset.ID).Scan(&regID)
	var reg *Row
	var err error
	if regID != "" {
		reg, err = h.updateValues(ctx, tx, ws, regSpec, uuid.MustParse(regID), sys, map[string]any{"rcDueDate": due}, nil, nil)
	} else {
		values := map[string]any{"status": "temporary", "ownerId": owner, "assetId": asset.ID, "accountId": inv.text("accountId"),
			"contactId": inv.text("contactId"), "rcDueDate": due}
		if booking != nil {
			values["bookingId"], values["hypothecation"] = booking.ID, booking.text("financier")
		}
		clean(values)
		h.autoName(ctx, tx, ws, regSpec, values)
		reg, err = h.createRecord(ctx, tx, ws, regSpec, sys, values)
	}
	if err != nil || specFor("tasks") == nil || reg.text("registrationNumber") != "" {
		return err
	}
	task := map[string]any{"name": "Get the RC — " + joinNonEmpty(" · ", model, customer), "status": "not_started", "priority": "high", "ownerId": owner,
		"dueDate": due, "accountId": inv.text("accountId"), "contactId": inv.text("contactId"), "assetId": asset.ID,
		"description": "Chassis " + asset.text("vin") + ", engine " + asset.text("engineNumber") + ". When the RC comes, open the vehicle and enter its registration number."}
	clean(task)
	t, err := h.createRecord(ctx, tx, ws, specFor("tasks"), sys, task)
	if err != nil {
		return err
	}
	_, err = h.updateValues(ctx, tx, ws, regSpec, reg.uuid(), sys, map[string]any{"followUpTaskId": t.ID}, nil, nil)
	return err
}

// assetRCSaved: the registration number entered on the vehicle itself closes its RC
// follow-up — the registration moves to "RC issued" and the task is done.
func (h *Handler) assetRCSaved(ctx context.Context, tx pgx.Tx, ws uuid.UUID, a actorInfo, op string, before, after *Row) (*Row, error) {
	if a.Source == sourceDealer || op != "update" || specFor("vehicle_registrations") == nil {
		return after, nil
	}
	reg := strings.ToUpper(strings.TrimSpace(after.text("registrationNumber")))
	if reg == "" || reg == strings.ToUpper(strings.TrimSpace(before.text("registrationNumber"))) {
		return after, nil
	}
	sys := systemActor(sourceDealer)
	if reg != after.text("registrationNumber") {
		var err error
		if after, err = h.updateValues(ctx, tx, ws, specFor("assets"), after.uuid(), sys, map[string]any{"registrationNumber": reg}, nil, nil); err != nil {
			return nil, err
		}
	}
	rows, err := tx.Query(ctx, `SELECT id::text, COALESCE(status, '') FROM crm.object_records WHERE workspace_id = $1 AND object_key = 'vehicle_registrations'
		AND deleted_at IS NULL AND custom->>'assetId' = $2`, ws, after.ID)
	if err != nil {
		return nil, err
	}
	type regRow struct{ id, status string }
	var regs []regRow
	for rows.Next() {
		var x regRow
		if rows.Scan(&x.id, &x.status) == nil {
			regs = append(regs, x)
		}
	}
	rows.Close()
	for _, x := range regs {
		set := map[string]any{"registrationNumber": reg}
		if x.status != "rc_issued" && x.status != "rc_handed_over" {
			set["status"], set["rcIssuedOn"] = "rc_issued", today()
		}
		r, err := h.updateValues(ctx, tx, ws, specFor("vehicle_registrations"), uuid.MustParse(x.id), sys, set, nil, nil)
		if err != nil {
			return nil, err
		}
		if err := h.closeRCTask(ctx, tx, ws, r); err != nil {
			return nil, err
		}
	}
	return after, nil
}

// closeRCTask marks a registration's RC follow-up task done once the number is in.
func (h *Handler) closeRCTask(ctx context.Context, tx pgx.Tx, ws uuid.UUID, reg *Row) error {
	tid := reg.id("followUpTaskId")
	if tid == uuid.Nil || specFor("tasks") == nil || reg.text("registrationNumber") == "" {
		return nil
	}
	t, _, err := h.getRow(ctx, tx, ws, specFor("tasks"), tid, nil)
	if err != nil || t.text("status") == "completed" {
		return nil // the task was removed or is already done
	}
	_, err = h.updateValues(ctx, tx, ws, specFor("tasks"), tid, systemActor(sourceDealer), map[string]any{"status": "completed"}, nil, nil)
	return err
}

// rcPendingItem is one vehicle still waiting for its RC.
type rcPendingItem struct {
	RegistrationID string `json:"registrationId"`
	RegistrationNo string `json:"registration"`
	AssetID        string `json:"assetId"`
	Vehicle        string `json:"vehicle"`
	Chassis        string `json:"chassis,omitempty"`
	Customer       string `json:"customer,omitempty"`
	DueDate        string `json:"dueDate,omitempty"`
	Owner          string `json:"owner,omitempty"`
	Overdue        bool   `json:"overdue"`
}

// GET /rc-pending — vehicles sold whose RC number isn't in yet, the earliest due first.
// A member who sees only their own registrations sees only theirs (and their team's).
func (h *Handler) handleRCPending(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	out := struct {
		Count   int             `json:"count"`
		Overdue int             `json:"overdue"`
		Items   []rcPendingItem `json:"items"`
	}{Items: []rcPendingItem{}}
	if specFor("vehicle_registrations") == nil || !sc.Enabled("vehicle_registrations") || !sc.Can("vehicle_registrations", "read") {
		shared.WriteJSON(w, http.StatusOK, out)
		return
	}
	day := time.Now().In(ist).Format("2006-01-02")
	args := []any{sc.WS, day}
	own := ""
	if owners := sc.OwnersFor("vehicle_registrations", actor(r)); owners != nil {
		ids := make([]string, len(owners))
		for i, o := range owners {
			ids[i] = o.String()
		}
		args = append(args, ids)
		own = ` AND g.owner_id::text = ANY($3)`
	}
	rows, err := h.store.Pool.Query(r.Context(), `
		SELECT g.id::text, COALESCE(g.code, ''), COALESCE(a.id::text, ''), COALESCE(a.name, g.name, ''), COALESCE(a.custom->>'vin', ''),
		       COALESCE(c.name, acc.name, ''), COALESCE(g.custom->>'rcDueDate', a.custom->>'rcDueDate', ''), COALESCE(i.display_name, ''),
		       COALESCE(g.custom->>'rcDueDate', a.custom->>'rcDueDate', '9999') < $2
		FROM crm.object_records g
		LEFT JOIN crm.object_records a ON a.id::text = g.custom->>'assetId' AND a.workspace_id = g.workspace_id AND a.deleted_at IS NULL
		LEFT JOIN crm.object_records c ON c.id::text = g.custom->>'contactId' AND c.workspace_id = g.workspace_id
		LEFT JOIN crm.object_records acc ON acc.id::text = g.custom->>'accountId' AND acc.workspace_id = g.workspace_id
		LEFT JOIN crm.identities i ON i.id = g.owner_id
		WHERE g.workspace_id = $1 AND g.object_key = 'vehicle_registrations' AND g.deleted_at IS NULL
		  AND COALESCE(g.custom->>'registrationNumber', '') = '' AND COALESCE(g.status, '') NOT IN ('rc_issued', 'rc_handed_over')`+own+`
		ORDER BY COALESCE(g.custom->>'rcDueDate', a.custom->>'rcDueDate', '9999'), g.created_at
		LIMIT 200`, args...)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var x rcPendingItem
		if err := rows.Scan(&x.RegistrationID, &x.RegistrationNo, &x.AssetID, &x.Vehicle, &x.Chassis, &x.Customer, &x.DueDate, &x.Owner, &x.Overdue); err != nil {
			shared.WriteError(w, r, err)
			return
		}
		out.Count++
		if x.Overdue {
			out.Overdue++
		}
		if len(out.Items) < 50 {
			out.Items = append(out.Items, x)
		}
	}
	shared.WriteJSON(w, http.StatusOK, out)
}

// serialUpgrades: the fields the numbers live in (marker objects:serials-v1).
func serialUpgrades() map[string]objectUpgrade {
	return map[string]objectUpgrade{
		"catalog_items": {fields: []ObjectField{ofSelect("serialKind", "Numbers asked at billing", opts(
			"vehicle", "Vehicle — chassis & engine number, RC date", "phone", "Mobile phone — IMEI 1 & IMEI 2", "none", "None"))}},
		"assets": {fields: []ObjectField{of("imei1", "IMEI 1", "text"), of("imei2", "IMEI 2", "text"), of("rcDueDate", "RC expected by", "date"),
			ofLookup("invoiceId", "Invoice", "invoices")}},
		"vehicle_registrations": {fields: []ObjectField{of("rcDueDate", "RC expected by", "date"), ofLookup("followUpTaskId", "RC follow-up task", "tasks")}},
		"invoices":              {fields: []ObjectField{of("unitNumbers", "Vehicle / IMEI numbers", "textarea")}},
		"tasks":                 {fields: []ObjectField{ofLookup("assetId", "Vehicle / asset", "assets")}},
	}
}
