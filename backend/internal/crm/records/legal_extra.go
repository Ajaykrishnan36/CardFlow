package records

import (
	"context"
	"fmt"
	"html"
	"net/http"
	"strings"
	"time"

	"cardflow-backend/internal/crm/shared"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// D-188: the rest of the legal blueprint — client confidentiality, the workload board,
// escalation of overdue work, the vakalatnama warning, messages in Tamil, the DPDP breach log
// and notice before erasure.

// restrictLookup hides Restricted clients from a picker unless the viewer owns them or is on
// their team.
func restrictLookup(spec *objectSpec, sql string, viewer uuid.UUID) string {
	acc := "t.custom"
	if spec.Key == "contacts" {
		acc = "(SELECT a.custom FROM crm.accounts a WHERE a.id = t.account_id)"
	}
	v := "ARRAY['" + viewer.String() + "']::uuid[]"
	cond := "(COALESCE(" + acc + "->>'confidentiality', '') <> 'restricted' OR t.owner_id = ANY(" + v + ") OR " + teamMemberSQL(spec, v) + ")"
	return strings.Replace(sql, "WHERE t.workspace_id = $2 AND", "WHERE t.workspace_id = $2 AND "+cond+" AND", 1)
}

// ---- workload board ----

type workloadRow struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	OpenMatters int    `json:"openMatters"`
	Hearings7   int    `json:"hearings7"`
	NotUpdated  int    `json:"notUpdated"`
	Deadlines7  int    `json:"deadlines7"`
	Overdue     int    `json:"overdue"`
}

// GET /legal/workload — open matters, hearings and deadlines per advocate for the next 7 days.
// The main advocate sees everyone; a senior sees themselves and their team.
func (h *Handler) handleLegalWorkload(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	if specFor("legal_matters") == nil || !sc.Can("legal_matters", "read") {
		shared.WriteError(w, r, errForbidden)
		return
	}
	ctx := r.Context()
	var people []uuid.UUID
	if !sc.Owner && !canEditBusiness(sc) {
		people = append([]uuid.UUID{actor(r)}, sc.Below...)
	}
	today := time.Now().In(ist).Format("2006-01-02")
	week := time.Now().In(ist).AddDate(0, 0, 7).Format("2006-01-02")
	rows, err := h.store.Pool.Query(ctx, `
		WITH adv AS (
		  SELECT DISTINCT (custom->>'advocateId')::uuid AS id FROM crm.object_records
		   WHERE workspace_id = $1 AND object_key = 'advocate_assignments' AND deleted_at IS NULL AND status = 'active'
		  UNION SELECT m.identity_id FROM crm.memberships m WHERE m.workspace_id = $1 AND m.status = 'active')
		SELECT a.id::text, COALESCE(i.display_name, ''),
		  (SELECT count(DISTINCT x.custom->>'matterId') FROM crm.object_records x JOIN crm.object_records mm ON mm.id::text = x.custom->>'matterId'
		    WHERE x.workspace_id = $1 AND x.object_key = 'advocate_assignments' AND x.deleted_at IS NULL AND x.status = 'active' AND x.custom->>'advocateId' = a.id::text AND COALESCE(mm.status, '') <> 'closed'),
		  (SELECT count(*) FROM crm.object_records hh WHERE hh.workspace_id = $1 AND hh.object_key = 'court_hearings' AND hh.deleted_at IS NULL AND hh.status = 'scheduled'
		    AND hh.custom->>'assignedAdvocateId' = a.id::text AND left(hh.custom->>'hearingAt', 10) BETWEEN $2 AND $3),
		  (SELECT count(*) FROM crm.object_records hh WHERE hh.workspace_id = $1 AND hh.object_key = 'court_hearings' AND hh.deleted_at IS NULL AND hh.status = 'scheduled'
		    AND hh.custom->>'assignedAdvocateId' = a.id::text AND NULLIF(hh.custom->>'hearingAt', '')::timestamptz < now()),
		  (SELECT count(*) FROM crm.object_records d JOIN crm.object_records mm ON mm.id::text = d.custom->>'matterId'
		    WHERE d.workspace_id = $1 AND d.object_key = 'legal_deadlines' AND d.deleted_at IS NULL AND d.status = 'open' AND mm.custom->>'primaryAdvocateId' = a.id::text
		    AND left(d.custom->>'dueDate', 10) BETWEEN $2 AND $3),
		  (SELECT count(*) FROM crm.object_records tk WHERE tk.workspace_id = $1 AND tk.object_key = 'tasks' AND tk.deleted_at IS NULL AND tk.owner_id = a.id
		    AND COALESCE(tk.status, '') NOT IN ('completed', 'cancelled') AND left(COALESCE(tk.custom->>'dueDate', ''), 10) BETWEEN '0001-01-01' AND $4)
		FROM adv a JOIN crm.identities i ON i.id = a.id
		WHERE ($5::uuid[] IS NULL OR a.id = ANY($5))
		ORDER BY 3 DESC, 4 DESC, 2`, sc.WS, today, week, time.Now().In(ist).AddDate(0, 0, -1).Format("2006-01-02"), people)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	defer rows.Close()
	out := []workloadRow{}
	for rows.Next() {
		var x workloadRow
		if err := rows.Scan(&x.ID, &x.Name, &x.OpenMatters, &x.Hearings7, &x.NotUpdated, &x.Deadlines7, &x.Overdue); err != nil {
			shared.WriteError(w, r, err)
			return
		}
		out = append(out, x)
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{"rows": out})
}

// ---- escalation: advocate, then their senior, then the main advocate ----

// seniorsOf: the members in the role directly above this person's role.
func (h *Handler) seniorsOf(ctx context.Context, ws, who uuid.UUID) []uuid.UUID {
	rows, err := h.store.Pool.Query(ctx, `SELECT DISTINCT m2.identity_id FROM crm.memberships m
		JOIN crm.role_assignments ra ON ra.membership_id = m.id JOIN crm.roles r ON r.id = ra.role_id
		JOIN crm.role_assignments ra2 ON ra2.role_id = r.parent_role_id JOIN crm.memberships m2 ON m2.id = ra2.membership_id
		WHERE m.workspace_id = $1 AND m.identity_id = $2 AND m2.status = 'active' AND m2.identity_id <> $2 LIMIT 5`, ws, who)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := []uuid.UUID{}
	for rows.Next() {
		var id uuid.UUID
		if rows.Scan(&id) == nil {
			out = append(out, id)
		}
	}
	return out
}

// sweepEscalations: an overdue deadline or matter task goes to the primary advocate on day 1,
// their senior on day 2 and the matter's owner (the main advocate) on day 3, once each.
func (h *Handler) sweepEscalations(ctx context.Context) {
	if specFor("legal_deadlines") == nil {
		return
	}
	today := time.Now().In(ist).Format("2006-01-02")
	rows, err := h.store.Pool.Query(ctx, `
		SELECT x.id, x.workspace_id, x.object_key, x.name, left(x.custom->>'dueDate', 10), m.name, NULLIF(m.custom->>'primaryAdvocateId', '')::uuid, m.owner_id, COALESCE(x.owner_id, x.created_by)
		FROM crm.object_records x JOIN crm.object_records m ON m.id::text = x.custom->>'matterId' AND m.workspace_id = x.workspace_id
		WHERE x.deleted_at IS NULL AND COALESCE(x.custom->>'dueDate', '') <> '' AND left(x.custom->>'dueDate', 10) < $1
		  AND ((x.object_key = 'legal_deadlines' AND x.status = 'open') OR (x.object_key = 'tasks' AND COALESCE(x.status, '') NOT IN ('completed', 'cancelled')))
		  AND left(x.custom->>'dueDate', 10) > to_char(now() - interval '60 days', 'YYYY-MM-DD') LIMIT 2000`, today)
	if err != nil {
		return
	}
	type item struct {
		id, ws                   uuid.UUID
		object, name, due, mname string
		primary, owner, doer     *uuid.UUID
	}
	var list []item
	for rows.Next() {
		var i item
		if rows.Scan(&i.id, &i.ws, &i.object, &i.name, &i.due, &i.mname, &i.primary, &i.owner, &i.doer) == nil {
			list = append(list, i)
		}
	}
	rows.Close()
	for _, i := range list {
		d, err := time.ParseInLocation("2006-01-02", i.due, ist)
		if err != nil {
			continue
		}
		late := int(time.Now().In(ist).Sub(d).Hours() / 24)
		b, ok := businessOf(ctx, h.store.Pool, i.ws)
		if !ok {
			continue
		}
		send := func(level int, to []uuid.UUID, title string) {
			if late < level || !h.alertOnce(ctx, i.id, fmt.Sprintf("esc%d:%s", level, i.due)) {
				return
			}
			seen := map[uuid.UUID]bool{}
			for _, p := range to {
				if p != uuid.Nil && !seen[p] {
					seen[p] = true
					h.notify(ctx, h.store.Pool, i.ws, p, "legal.escalation", title, i.name+" — "+i.mname+" (due "+i.due+")", b.link(i.object+"/"+i.id.String()), nil)
				}
			}
		}
		first := i.primary
		if first == nil {
			first = i.doer
		}
		if first != nil {
			send(1, []uuid.UUID{*first}, "Overdue")
			send(2, h.seniorsOf(ctx, i.ws, *first), "Overdue in your team")
		}
		if i.owner != nil {
			send(3, []uuid.UUID{*i.owner}, "Still overdue after 3 days")
		}
	}
}

// ---- vakalatnama ----

// vakalatnamaCheck: appearing in a matter without a filed vakalatnama needs a written reason.
// It is a warning the advocate can override, not a block.
func vakalatnamaCheck(m, before, after *Row) error {
	st := after.text("status")
	if st == before.text("status") || st != "attended" {
		return nil
	}
	v := m.text("vakalatnamaStatus")
	if v == "filed" || v == "not_needed" || m.has("vakalatnamaFiledOn") || m.text("role") == "advisory" {
		return nil
	}
	if !after.has("vakalatnamaOverride") {
		return refuse("vakalatnamaOverride", "The vakalatnama for this matter isn't marked as filed. File it, or write why the advocate appeared anyway.")
	}
	return nil
}

// ---- Tamil ----

// clientLang: "ta" when the client (record, its contact or account) prefers Tamil.
func (h *Handler) clientLang(ctx context.Context, ws uuid.UUID, row *Row) string {
	is := func(v string) bool {
		v = strings.ToLower(strings.TrimSpace(v))
		return v == "tamil" || v == "ta" || strings.Contains(v, "தமிழ்") || strings.HasPrefix(v, "tamil")
	}
	if row == nil {
		return "en"
	}
	if is(row.text("preferredLanguage")) {
		return "ta"
	}
	for _, l := range []struct{ field, table string }{{"contactId", "contacts"}, {"accountId", "accounts"}} {
		if row.has(l.field) {
			var v string
			_ = h.store.Pool.QueryRow(ctx, `SELECT COALESCE(custom->>'preferredLanguage', '') FROM crm.`+l.table+` WHERE id::text = $1 AND workspace_id = $2`, row.text(l.field), ws).Scan(&v)
			if is(v) {
				return "ta"
			}
		}
	}
	return "en"
}

var tamil = map[string]string{
	"docs":        "உங்கள் வழக்கு \"%s\" தொடர்பாக, கீழ்க்கண்ட ஆவணங்களைப் பகிரவும்:\n- ",
	"quote":       "%s வழங்கும் மதிப்பீடு %s — மொத்தம் %s",
	"replyPDF":    ". PDF பெற இந்தச் செய்திக்குப் பதிலளிக்கவும்.",
	"replyPhotos": "படங்களைப் பெற இந்தச் செய்திக்குப் பதிலளிக்கவும்.",
	"price":       "விலை",
	"code":        "குறியீடு",
}

// ---- DPDP: breach log and notice before erasure ----

const breachReportHours = 72 // DPDP Rules 2025, rule 7: detailed report to the Board; confirm with your lawyer

func (h *Handler) breachSaved(ctx context.Context, tx pgx.Tx, ws uuid.UUID, a actorInfo, op string, before, r *Row) (*Row, error) {
	if sc := scopeFrom(ctx); a.Kind != "system" && sc != nil && !canEditBusiness(sc) {
		return nil, refuse("status", "Only the main advocate or admin keeps the breach log.")
	}
	set := map[string]any{}
	if !r.has("status") {
		set["status"] = "open"
	}
	if t, ok := parseWhen(r.text("discoveredAt")); ok && r.text("discoveredAt") != before.text("discoveredAt") {
		set["reportDueAt"] = t.Add(breachReportHours * time.Hour).Format(time.RFC3339)
	}
	if r.text("status") == "closed" && before.text("status") != "closed" {
		for _, k := range []struct{ key, msg string }{{"boardInformedAt", "Record when the Data Protection Board was informed."}, {"peopleInformedAt", "Record when the affected people were informed."},
			{"reportSentAt", "Record when the detailed report was sent."}} {
			if !r.has(k.key) {
				return nil, refuse(k.key, k.msg)
			}
		}
	}
	return h.legalSet(ctx, tx, ws, "data_breaches", r, set)
}

// sweepBreaches: the report deadline, 12 hours before and when it passes, to whoever logged it.
func (h *Handler) sweepBreaches(ctx context.Context) {
	if specFor("data_breaches") == nil {
		return
	}
	rows, err := h.store.Pool.Query(ctx, `SELECT id, workspace_id, name, custom->>'reportDueAt', COALESCE(owner_id, created_by) FROM crm.object_records
		WHERE object_key = 'data_breaches' AND deleted_at IS NULL AND COALESCE(status, '') <> 'closed' AND COALESCE(custom->>'reportSentAt', '') = ''
		  AND NULLIF(custom->>'reportDueAt', '')::timestamptz < now() + interval '12 hours' LIMIT 200`)
	if err != nil {
		return
	}
	type item struct {
		id, ws   uuid.UUID
		name, at string
		to       *uuid.UUID
	}
	var list []item
	for rows.Next() {
		var i item
		if rows.Scan(&i.id, &i.ws, &i.name, &i.at, &i.to) == nil {
			list = append(list, i)
		}
	}
	rows.Close()
	for _, i := range list {
		t, ok := parseWhen(i.at)
		if !ok || i.to == nil {
			continue
		}
		key, title := "breach12:"+i.at, "Breach report due "+t.In(ist).Format("2 Jan, 3:04 PM")
		if t.Before(time.Now()) {
			key, title = "breachLate:"+i.at, "Breach report is overdue"
		}
		if b, ok := businessOf(ctx, h.store.Pool, i.ws); ok && h.alertOnce(ctx, i.id, key) {
			h.notify(ctx, h.store.Pool, i.ws, *i.to, "legal.breach", title, i.name, b.link("data_breaches/"+i.id.String()), nil)
		}
	}
}

const erasureNoticeHours = 48 // DPDP Rules 2025, rule 8: notice before erasure; confirm with your lawyer

// erasureNotice: once a law firm verifies an erasure request, the person is told and the data
// can be erased only after the notice period.
func (h *Handler) erasureNotice(ctx context.Context, tx pgx.Tx, ws uuid.UUID, before, after *Row) (map[string]any, error) {
	if after.text("kind") != "erasure" || !h.legalTrade(ctx, tx, ws) {
		return nil, nil
	}
	set := map[string]any{}
	if after.text("status") == "verified" && before.text("status") != "verified" && !after.has("erasureNoticeAt") {
		now := time.Now()
		set["erasureNoticeAt"] = now.Format(time.RFC3339)
		set["eraseAfter"] = now.Add(erasureNoticeHours * time.Hour).Format(time.RFC3339)
		if h.mailer != nil && after.has("contactId") {
			var email, name string
			_ = tx.QueryRow(ctx, `SELECT COALESCE(email, ''), trim(COALESCE(first_name, '') || ' ' || last_name) FROM crm.contacts WHERE id::text = $1 AND workspace_id = $2`, after.text("contactId"), ws).Scan(&email, &name)
			b, _ := businessOf(ctx, tx, ws)
			if email != "" {
				when := now.Add(erasureNoticeHours * time.Hour).In(ist).Format("2 Jan 2006, 3:04 PM")
				text := fmt.Sprintf("Dear %s,\n\nAs you asked, %s will erase your personal data after %s. If you did not ask for this, or want to keep it, reply before then.", firstNonEmpty(name, "Sir/Madam"), b.name, when)
				_ = h.mailer.SendHTML(ctx, email, "Your data will be erased after "+when, "<p>"+strings.ReplaceAll(html.EscapeString(text), "\n", "<br>")+"</p>", text, MailOptions{FromName: b.name})
				set["noticeSentTo"] = email
			}
		}
	}
	if after.text("status") == "completed" && before.text("status") != "completed" {
		if after.has("contactId") {
			var live int
			_ = tx.QueryRow(ctx, `SELECT count(*) FROM crm.object_records WHERE workspace_id = $1 AND object_key = 'legal_matters' AND deleted_at IS NULL
				AND custom->>'contactId' = $2 AND (COALESCE(status, '') <> 'closed' OR custom->>'legalHold' = 'true' OR COALESCE(custom->>'retentionUntil', '') >= $3)`,
				ws, after.text("contactId"), today()).Scan(&live)
			if live > 0 {
				return nil, refuse("legalHold", "This client has a live matter, a legal hold or a file still inside its retention period. It can't be erased now; reject the request with the reason.")
			}
		}
		t, ok := parseWhen(firstNonEmpty(asString(set["eraseAfter"]), after.text("eraseAfter")))
		if !ok || time.Now().Before(t) {
			when := "48 hours after the notice"
			if ok {
				when = t.In(ist).Format("2 Jan, 3:04 PM")
			}
			return nil, refuse("status", "The person must be told 48 hours before erasure. You can erase after "+when+".")
		}
	}
	return set, nil
}

// ---- in-house legal requests ----

// requestSaved: a colleague raises a request; the head of legal accepts it, which opens an
// internal matter for the chosen counsel (no quote, no fee).
func (h *Handler) requestSaved(ctx context.Context, tx pgx.Tx, ws uuid.UUID, a actorInfo, op string, before, r *Row) (*Row, error) {
	set := map[string]any{}
	if op == "create" && !r.has("status") {
		set["status"] = "new"
	}
	st := r.text("status")
	if st != before.text("status") && st != "new" && op == "update" {
		if sc := scopeFrom(ctx); a.Kind != "system" && sc != nil && !canEditBusiness(sc) && !(st == "in_progress" || st == "done") {
			return nil, refuse("status", "Only the head of legal accepts or declines a request.")
		}
	}
	if st == "declined" && !r.has("outcome") {
		return nil, refuse("outcome", "Say why the request is declined.")
	}
	if st == "done" && !r.has("outcome") {
		return nil, refuse("outcome", "Write what was done.")
	}
	if st == "triaged" && before.text("status") != "triaged" && !r.has("matterId") {
		if !r.has("counselId") {
			return nil, refuse("counselId", "Pick the counsel who will handle it.")
		}
		b, _ := businessOf(ctx, tx, ws)
		// The organisation itself is the client of an internal matter.
		var contact string
		_ = tx.QueryRow(ctx, `SELECT id::text FROM crm.contacts WHERE workspace_id = $1 AND deleted_at IS NULL AND custom->>'inHouse' = 'true' LIMIT 1`, ws).Scan(&contact)
		if contact == "" {
			c, err := h.createRecord(ctx, tx, ws, &contactSpec, lsys(), map[string]any{"lastName": "In-house — " + firstNonEmpty(b.name, "our organisation"), "description": "Client of internal legal matters."})
			if err != nil {
				return nil, err
			}
			contact = c.ID
			if _, err := tx.Exec(ctx, `UPDATE crm.contacts SET custom = COALESCE(custom, '{}'::jsonb) || '{"inHouse":"true"}' WHERE id::text = $1`, contact); err != nil {
				return nil, err
			}
		}
		owner := r.text("ownerId")
		if a.ID != nil {
			owner = a.ID.String()
		}
		m, err := h.legalMake(ctx, tx, ws, "legal_matters", map[string]any{"name": r.Title, "contactId": contact, "matterType": "internal", "caseKind": "other", "status": "new",
			"requestId": r.ID, "description": r.text("details"), "ownerId": owner, "limitationDate": r.text("neededBy")})
		if err != nil {
			return nil, err
		}
		if _, err := h.legalMake(ctx, tx, ws, "advocate_assignments", map[string]any{"name": "Counsel — " + r.Title, "matterId": m.ID, "advocateId": r.text("counselId"), "assignmentRole": "primary",
			"status": "active", "startDate": today(), "ownerId": owner}); err != nil {
			return nil, err
		}
		if err := h.syncMatterTeam(ctx, tx, ws, m.ID); err != nil {
			return nil, err
		}
		set["matterId"] = m.ID
		if cid, err := uuid.Parse(r.text("counselId")); err == nil && b.code != "" {
			h.notify(ctx, tx, ws, cid, "legal.request", "New legal request for you", r.Title, b.link("legal_matters/"+m.ID), a.ID)
		}
	}
	return h.legalSet(ctx, tx, ws, "legal_requests", r, set)
}
