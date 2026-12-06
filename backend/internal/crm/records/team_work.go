package records

import (
	"net/http"
	"strings"
	"time"

	"cardflow-backend/internal/crm/shared"
	"github.com/google/uuid"
)

// Team work (D-189): each person's pending work in one list — tasks, lead follow-ups, service
// due, job cards and appointments — overdue, today and the next days. Admins see everyone and
// can open any member's list; a manager sees their team; everyone else sees their own.

type workKind struct {
	key, label, table, due, done string
}

var workKinds = []workKind{
	{"tasks", "Task", "object_records", "left(t.custom->>'dueDate', 10)", "('completed', 'cancelled', 'deferred')"},
	{"leads", "Lead follow-up", "leads", "to_char(t.next_follow_up_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')", "('converted', 'lost', 'not_interested', 'unqualified')"},
	{"service_dues", "Service due", "object_records", "left(t.custom->>'dueDate', 10)", "('done', 'completed', 'cancelled', 'closed', 'skipped')"},
	{"work_orders", "Job card", "object_records", "left(t.custom->>'scheduledStart', 10)", "('completed', 'closed', 'cancelled')"},
	{"appointments", "Appointment", "object_records", "to_char(NULLIF(t.custom->>'startsAt', '')::timestamptz AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')", "('completed', 'cancelled', 'no_show')"},
}

type workItem struct {
	Kind    string `json:"kind"`
	Label   string `json:"label"`
	ID      string `json:"id"`
	Title   string `json:"title"`
	Due     string `json:"due"`
	Status  string `json:"status"`
	Overdue bool   `json:"overdue"`
	// The number to call (the lead's, or the linked contact's), for one-tap Call (D-193).
	Phone string `json:"phone,omitempty"`
}

type workMember struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Role    string `json:"role"`
	Overdue int    `json:"overdue"`
	Today   int    `json:"today"`
	Week    int    `json:"week"`
}

// GET /work?member=<identity>&days=7
func (h *Handler) handleTeamWork(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	ctx := r.Context()
	me := actor(r)
	all := sc.Owner || canEditBusiness(sc)
	// Whose work this person may see.
	var visible []uuid.UUID
	if !all {
		visible = append([]uuid.UUID{me}, sc.Below...)
	}
	member := me
	if s := r.URL.Query().Get("member"); s != "" {
		id, err := uuid.Parse(s)
		if err != nil {
			shared.WriteError(w, r, shared.NotFound("member_not_found"))
			return
		}
		member = id
	}
	if !all && !contains(uuidStrings(visible), member.String()) {
		shared.WriteError(w, r, errForbidden)
		return
	}
	days := queryInt(r, "days", 7, 1, 31)
	today := time.Now().In(ist).Format("2006-01-02")
	until := time.Now().In(ist).AddDate(0, 0, days).Format("2006-01-02")
	from := time.Now().In(ist).AddDate(0, 0, -60).Format("2006-01-02")
	kinds := []workKind{}
	for _, k := range workKinds {
		if specFor(k.key) != nil && sc.Enabled(k.key) && sc.Can(k.key, "read") {
			kinds = append(kinds, k)
		}
	}
	union := func(cols string) string {
		parts := []string{}
		for _, k := range kinds {
			src := "crm.object_records t"
			filter := "t.object_key = '" + k.key + "' AND "
			title := "t.name"
			phone := "COALESCE(NULLIF(t.custom->>'phone', ''), (SELECT COALESCE(NULLIF(c.mobile, ''), c.phone) FROM crm.contacts c WHERE c.id::text = t.custom->>'contactId'), '')"
			if k.table == "leads" {
				src, filter, title = "crm.leads t", "", "trim(COALESCE(t.first_name, '') || ' ' || t.last_name)"
				phone = "COALESCE(NULLIF(t.mobile, ''), t.phone, '')"
			}
			c := strings.NewReplacer("{kind}", "'"+k.key+"'", "{label}", "'"+k.label+"'", "{title}", title, "{due}", k.due, "{phone}", phone).Replace(cols)
			parts = append(parts, `SELECT `+c+` FROM `+src+` WHERE `+filter+`t.workspace_id = $1 AND t.deleted_at IS NULL AND t.owner_id IS NOT NULL
				AND COALESCE(t.status, '') NOT IN `+k.done+` AND `+k.due+` BETWEEN $2 AND $3`)
		}
		return strings.Join(parts, " UNION ALL ")
	}
	out := map[string]any{"canSeeTeam": all || len(sc.Below) > 0, "member": member.String(), "today": today}
	members := []workMember{}
	if len(kinds) > 0 {
		rows, err := h.store.Pool.Query(ctx, `WITH work AS (`+union(`t.owner_id AS owner, {due} AS due`)+`)
			SELECT m.identity_id::text, COALESCE(i.display_name, ''), COALESCE((SELECT r.name FROM crm.role_assignments ra JOIN crm.roles r ON r.id = ra.role_id WHERE ra.membership_id = m.id LIMIT 1), ''),
			  count(w.due) FILTER (WHERE w.due < $4), count(w.due) FILTER (WHERE w.due = $4), count(w.due) FILTER (WHERE w.due > $4)
			FROM crm.memberships m JOIN crm.identities i ON i.id = m.identity_id LEFT JOIN work w ON w.owner = m.identity_id
			WHERE m.workspace_id = $1 AND m.status = 'active' AND ($5::uuid[] IS NULL OR m.identity_id = ANY($5))
			GROUP BY 1, 2, 3 ORDER BY 4 DESC, 5 DESC, 2`, sc.WS, from, until, today, visible)
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		for rows.Next() {
			var m workMember
			if rows.Scan(&m.ID, &m.Name, &m.Role, &m.Overdue, &m.Today, &m.Week) == nil {
				members = append(members, m)
			}
		}
		rows.Close()
	}
	items := []workItem{}
	if len(kinds) > 0 {
		rows, err := h.store.Pool.Query(ctx, `SELECT * FROM (`+union(`{kind} AS kind, {label} AS label, t.id::text AS id, {title} AS title, {due} AS due, COALESCE(t.status, '') AS status, t.owner_id AS owner, {phone} AS phone`)+`) x
			WHERE x.owner = $4 ORDER BY x.due, x.label LIMIT 500`, sc.WS, from, until, member)
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		for rows.Next() {
			var it workItem
			var owner uuid.UUID
			if rows.Scan(&it.Kind, &it.Label, &it.ID, &it.Title, &it.Due, &it.Status, &owner, &it.Phone) == nil {
				it.Overdue = it.Due < today
				items = append(items, it)
			}
		}
		rows.Close()
	}
	out["members"] = members
	out["items"] = items
	shared.WriteJSON(w, http.StatusOK, out)
}
