package records

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"cardflow-backend/internal/crm/shared"

	"github.com/google/uuid"
)

// Phone layout v2 (D-193): the data behind the role Homes, in one call.
//
//	GET /w/{code}/mobile/home?range=today|month|last_month|year
//	PUT /w/{code}/mobile/targets   {memberId, month: "2026-12", units, amount}
//	GET /w/{code}/mobile/covers?object=catalog_items&ids=a,b   first photo of each record
//
// Every block is there only when the person may read its lists, and counts only the rows
// they may see. "mine" is always the viewer's own work. The business-wide blocks (money,
// funnel, team, stock, service, unassigned leads) are for those who manage the business;
// staff get their own numbers and, of the team, only a count of deals won — never money.

type homePeriod struct {
	Key       string `json:"key"`
	Label     string `json:"label"`
	VsLabel   string `json:"vsLabel"`
	From      string `json:"from"`
	To        string `json:"to"`
	from, to  time.Time
	pFrom     time.Time
	pTo       time.Time
	trendFrom time.Time
	monthly   bool
}

// homeBounds: the period [from, to) and the one it is compared with, in the business's zone.
func homeBounds(key string, loc *time.Location, now time.Time) homePeriod {
	now = now.In(loc)
	day0 := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	m0 := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, loc)
	p := homePeriod{Key: key}
	switch key {
	case "today":
		p.from, p.to = day0, day0.AddDate(0, 0, 1)
		p.pFrom, p.pTo = day0.AddDate(0, 0, -1), day0
		p.Label, p.VsLabel = "Today", "yesterday"
		p.trendFrom = day0.AddDate(0, 0, -6)
	case "last_month":
		p.from, p.to = m0.AddDate(0, -1, 0), m0
		p.pFrom, p.pTo = m0.AddDate(0, -2, 0), m0.AddDate(0, -1, 0)
		p.Label, p.VsLabel = p.from.Format("January"), p.pFrom.Format("Jan")
		p.trendFrom = p.from
	case "year":
		y0 := time.Date(now.Year(), 1, 1, 0, 0, 0, 0, loc)
		p.from, p.to = y0, day0.AddDate(0, 0, 1)
		p.pFrom, p.pTo = y0.AddDate(-1, 0, 0), p.to.AddDate(-1, 0, 0)
		p.Label, p.VsLabel = "This year", p.pFrom.Format("2006")
		p.trendFrom, p.monthly = y0, true
	default:
		p.Key = "month"
		p.from, p.to = m0, day0.AddDate(0, 0, 1)
		p.pFrom = m0.AddDate(0, -1, 0)
		p.pTo = p.pFrom.AddDate(0, 0, int(p.to.Sub(p.from).Hours()/24+0.5))
		if p.pTo.After(m0) {
			p.pTo = m0
		}
		p.Label, p.VsLabel = "This month", p.pFrom.Format("Jan")
		p.trendFrom = m0
	}
	p.From, p.To = p.from.Format("2006-01-02"), p.to.Format("2006-01-02")
	return p
}

// sqlArgs collects query arguments and hands back their $n.
type sqlArgs struct{ list []any }

func (a *sqlArgs) add(v any) string {
	a.list = append(a.list, v)
	return "$" + strconv.Itoa(len(a.list))
}

type homeJob struct {
	ID       string `json:"id"`
	Code     string `json:"code"`
	Title    string `json:"title"`
	Status   string `json:"status"`
	When     string `json:"when,omitempty"`
	Vehicle  string `json:"vehicle,omitempty"`
	Model    string `json:"model,omitempty"`
	Customer string `json:"customer,omitempty"`
	Phone    string `json:"phone,omitempty"`
	Bucket   string `json:"bucket"` // now | waiting | done | tomorrow
}

type homeItem struct {
	Object   string `json:"object"`
	ID       string `json:"id"`
	Title    string `json:"title"`
	Subtitle string `json:"subtitle,omitempty"`
	When     string `json:"when,omitempty"`
	Status   string `json:"status,omitempty"`
}

type homeMember struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Role      string  `json:"role"`
	RoleKey   string  `json:"roleKey"`
	Leads     int     `json:"leads"`
	Quotes    int     `json:"quotes"`
	Rides     int     `json:"testRides"`
	Won       int     `json:"won"`
	WonValue  float64 `json:"wonValue"`
	TasksDue  int     `json:"tasksDue"`
	TasksDone int     `json:"tasksDone"`
	JobsDue   int     `json:"jobsDue"`
	JobsDone  int     `json:"jobsDone"`
	Approvals int     `json:"approvals"`
	Target    int     `json:"target,omitempty"`
}

func (h *Handler) handleMobileHome(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	ctx := r.Context()
	me := actor(r)
	env := h.envFor(ctx, sc.WS, me)
	loc, err := time.LoadLocation(env.TZ)
	if err != nil {
		loc = ist
	}
	p := homeBounds(strings.ToLower(r.URL.Query().Get("range")), loc, time.Now())
	now := time.Now().In(loc)
	today := now.Format("2006-01-02")
	tomorrow := now.AddDate(0, 0, 1).Format("2006-01-02")
	tz := loc.String()
	manager := sc.Owner || canEditBusiness(sc)
	canSeeTeam := manager || len(sc.Below) > 0
	can := func(key string) bool { return specFor(key) != nil && sc.Enabled(key) && sc.Can(key, "read") }

	out := map[string]any{"period": p, "currency": "INR", "manager": manager, "canSeeTeam": canSeeTeam, "today": today}
	var currency string
	if h.store.Pool.QueryRow(ctx, `SELECT currency FROM crm.workspaces WHERE id = $1`, sc.WS).Scan(&currency) == nil && strings.TrimSpace(currency) != "" {
		out["currency"] = strings.TrimSpace(currency)
	}
	fail := false
	one := func(sql string, args []any, dst ...any) {
		if fail {
			return
		}
		if err := h.store.Pool.QueryRow(ctx, sql, args...).Scan(dst...); err != nil {
			fail = true
			shared.WriteError(w, r, err)
		}
	}
	// scope: the business filter and, for "own records", the owner filter (as the dashboard).
	scope := func(key, alias string, a *sqlArgs) string {
		s := alias + ".workspace_id = " + a.add(sc.WS) + " AND " + alias + ".deleted_at IS NULL"
		if sc.OwnOnly(key) {
			s += " AND " + alias + ".owner_id = ANY(" + a.add(sc.OwnersFor(key, me)) + "::uuid[])"
		}
		return s
	}
	mineOnly := func(alias string, a *sqlArgs) string {
		return alias + ".workspace_id = " + a.add(sc.WS) + " AND " + alias + ".deleted_at IS NULL AND " + alias + ".owner_id = " + a.add(me)
	}
	dates := func(a *sqlArgs) (f, t, pf, pt string) {
		return a.add(p.from.Format("2006-01-02")), a.add(p.to.Format("2006-01-02")), a.add(p.pFrom.Format("2006-01-02")), a.add(p.pTo.Format("2006-01-02"))
	}
	stamps := func(a *sqlArgs) (f, t, pf, pt string) {
		return a.add(p.from), a.add(p.to), a.add(p.pFrom), a.add(p.pTo)
	}
	amount := numeric(`COALESCE(NULLIF(t.custom->>'baseAmount', ''), t.custom->>'amount')`)
	closeDay := `COALESCE(NULLIF(left(t.custom->>'closeDate', 10), ''), to_char(t.updated_at AT TIME ZONE '` + tz + `', 'YYYY-MM-DD'))`
	in := func(expr, f, t string) string { return "(" + expr + " >= " + f + " AND " + expr + " < " + t + ")" }

	// ---- the viewer's own numbers (every persona) ----
	mine := map[string]any{}
	if can("leads") {
		a := &sqlArgs{}
		f, t, pf, pt := stamps(a)
		by := "(t.created_by = " + a.add(me) + " OR (t.created_by IS NULL AND t.owner_id = $" + strconv.Itoa(len(a.list)) + "))"
		var now, before, converted, conv0 float64
		one(`SELECT count(*) FILTER (WHERE `+in("t.created_at", f, t)+`), count(*) FILTER (WHERE `+in("t.created_at", pf, pt)+`),
			count(*) FILTER (WHERE `+in("t.created_at", f, t)+` AND t.status = 'converted'), count(*) FILTER (WHERE `+in("t.created_at", pf, pt)+` AND t.status = 'converted')
			FROM crm.leads t WHERE t.workspace_id = `+a.add(sc.WS)+` AND t.deleted_at IS NULL AND `+by, a.list, &now, &before, &converted, &conv0)
		mine["leads"] = [2]float64{now, before}
		mine["converted"] = [2]float64{converted, conv0}
		mine["leadTrend"] = h.homeTrend(ctx, p, tz, `SELECT {bucket}, count(*)::float8 FROM crm.leads t WHERE t.workspace_id = $1 AND t.deleted_at IS NULL
			AND (t.created_by = $3 OR (t.created_by IS NULL AND t.owner_id = $3)) AND t.created_at >= $2 GROUP BY 1`, "t.created_at", sc.WS, me)
	}
	if can("quotes") {
		a := &sqlArgs{}
		f, t, pf, pt := stamps(a)
		var now, before float64
		one(`SELECT count(*) FILTER (WHERE `+in("t.created_at", f, t)+`), count(*) FILTER (WHERE `+in("t.created_at", pf, pt)+`)
			FROM crm.object_records t WHERE t.object_key = 'quotes' AND COALESCE(t.status, '') <> 'draft' AND `+mineOnly("t", a), a.list, &now, &before)
		mine["quotes"] = [2]float64{now, before}
	}
	if can("test_rides") {
		a := &sqlArgs{}
		f, t, pf, pt := dates(a)
		meArg := a.add(me.String())
		day := `left(COALESCE(t.custom->>'scheduledAt', ''), 10)`
		var now, before, todayN float64
		one(`SELECT count(*) FILTER (WHERE `+in(day, f, t)+`), count(*) FILTER (WHERE `+in(day, pf, pt)+`), count(*) FILTER (WHERE `+day+` = `+a.add(today)+`)
			FROM crm.object_records t WHERE t.object_key = 'test_rides' AND COALESCE(t.status, '') <> 'cancelled' AND t.workspace_id = `+a.add(sc.WS)+`
			AND t.deleted_at IS NULL AND (t.owner_id::text = `+meArg+` OR t.custom->>'assignedTo' = `+meArg+`)`, a.list, &now, &before, &todayN)
		mine["testRides"] = [2]float64{now, before}
		mine["testRidesToday"] = todayN
	}
	if can("opportunities") {
		a := &sqlArgs{}
		f, t, pf, pt := dates(a)
		var won, won0, val, val0, team float64
		one(`SELECT count(*) FILTER (WHERE t.owner_id = `+a.add(me)+` AND `+in(closeDay, f, t)+`), count(*) FILTER (WHERE t.owner_id = $5 AND `+in(closeDay, pf, pt)+`),
			COALESCE(sum(`+amount+`) FILTER (WHERE t.owner_id = $5 AND `+in(closeDay, f, t)+`), 0), COALESCE(sum(`+amount+`) FILTER (WHERE t.owner_id = $5 AND `+in(closeDay, pf, pt)+`), 0),
			count(*) FILTER (WHERE `+in(closeDay, f, t)+`)
			FROM crm.object_records t WHERE t.object_key = 'opportunities' AND t.status = 'closed_won' AND t.workspace_id = `+a.add(sc.WS)+` AND t.deleted_at IS NULL`,
			a.list, &won, &won0, &val, &val0, &team)
		mine["won"] = [2]float64{won, won0}
		mine["wonValue"] = [2]float64{val, val0}
		// The team's total is a count only: staff never see the business's money here.
		mine["teamWon"] = team
	}
	var units, amt float64
	if h.store.Pool.QueryRow(ctx, `SELECT units, amount::float8 FROM crm.member_targets WHERE workspace_id = $1 AND identity_id = $2 AND month = $3`,
		sc.WS, me, time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)).Scan(&units, &amt) == nil && (units > 0 || amt > 0) {
		mine["target"] = map[string]float64{"units": units, "amount": amt}
	}
	out["mine"] = mine

	// ---- business-wide numbers, for those who manage the business ----
	if manager {
		metrics := map[string][2]float64{}
		if can("leads") {
			a := &sqlArgs{}
			f, t, pf, pt := stamps(a)
			where := scope("leads", "t", a)
			var n, n0, c, c0, unassigned float64
			one(`SELECT count(*) FILTER (WHERE `+in("t.created_at", f, t)+`), count(*) FILTER (WHERE `+in("t.created_at", pf, pt)+`),
				count(*) FILTER (WHERE `+in("t.converted_at", f, t)+`), count(*) FILTER (WHERE `+in("t.converted_at", pf, pt)+`),
				count(*) FILTER (WHERE t.owner_id IS NULL AND COALESCE(t.status, '') NOT IN ('converted', 'lost'))
				FROM crm.leads t WHERE `+where, a.list, &n, &n0, &c, &c0, &unassigned)
			metrics["newLeads"], metrics["convertedLeads"] = [2]float64{n, n0}, [2]float64{c, c0}
			out["unassignedLeads"] = unassigned
			out["leadTrend"] = h.homeTrend(ctx, p, tz, `SELECT {bucket}, count(*)::float8 FROM crm.leads t WHERE t.workspace_id = $1 AND t.deleted_at IS NULL AND t.created_at >= $2 GROUP BY 1`,
				"t.created_at", sc.WS)
		}
		if can("opportunities") {
			a := &sqlArgs{}
			f, t, pf, pt := dates(a)
			where := scope("opportunities", "t", a)
			var won, won0, val, val0, open, pipe float64
			one(`SELECT count(*) FILTER (WHERE t.status = 'closed_won' AND `+in(closeDay, f, t)+`), count(*) FILTER (WHERE t.status = 'closed_won' AND `+in(closeDay, pf, pt)+`),
				COALESCE(sum(`+amount+`) FILTER (WHERE t.status = 'closed_won' AND `+in(closeDay, f, t)+`), 0),
				COALESCE(sum(`+amount+`) FILTER (WHERE t.status = 'closed_won' AND `+in(closeDay, pf, pt)+`), 0),
				count(*) FILTER (WHERE COALESCE(t.status, '') NOT IN ('closed_won', 'closed_lost')),
				COALESCE(sum(`+amount+`) FILTER (WHERE COALESCE(t.status, '') NOT IN ('closed_won', 'closed_lost')), 0)
				FROM crm.object_records t WHERE t.object_key = 'opportunities' AND `+where, a.list, &won, &won0, &val, &val0, &open, &pipe)
			metrics["wonDeals"], metrics["wonValue"] = [2]float64{won, won0}, [2]float64{val, val0}
			metrics["openDeals"], metrics["pipelineValue"] = [2]float64{open, open}, [2]float64{pipe, pipe}
			out["wonTrend"] = h.homeTrend(ctx, p, tz, `SELECT {bucket}, COALESCE(sum(`+amount+`), 0)::float8 FROM crm.object_records t WHERE t.workspace_id = $1 AND t.deleted_at IS NULL
				AND t.object_key = 'opportunities' AND t.status = 'closed_won' AND t.updated_at >= $2 GROUP BY 1`, "t.updated_at", sc.WS)
		}
		countIn := func(key, metric, day, extra string) {
			if !can(key) || fail {
				return
			}
			a := &sqlArgs{}
			f, t, pf, pt := dates(a)
			where := scope(key, "t", a)
			var n, n0 float64
			one(`SELECT count(*) FILTER (WHERE `+in(day, f, t)+`), count(*) FILTER (WHERE `+in(day, pf, pt)+`)
				FROM crm.object_records t WHERE t.object_key = '`+key+`' AND `+extra+where, a.list, &n, &n0)
			metrics[metric] = [2]float64{n, n0}
		}
		localDay := `to_char(t.created_at AT TIME ZONE '` + tz + `', 'YYYY-MM-DD')`
		countIn("quotes", "quotesSent", localDay, `COALESCE(t.status, '') <> 'draft' AND `)
		countIn("test_rides", "testRides", `left(COALESCE(t.custom->>'scheduledAt', ''), 10)`, `COALESCE(t.status, '') <> 'cancelled' AND `)
		countIn("vehicle_bookings", "bookings", `COALESCE(NULLIF(left(t.custom->>'bookingDate', 10), ''), `+localDay+`)`, `COALESCE(t.status, '') <> 'cancelled' AND `)
		countIn("sales_orders", "orders", localDay, `COALESCE(t.status, '') <> 'cancelled' AND `)
		countIn("cases", "newCases", localDay, ``)
		if can("cases") {
			a := &sqlArgs{}
			where := scope("cases", "t", a)
			var open, late float64
			one(`SELECT count(*) FILTER (WHERE COALESCE(t.status, '') NOT IN ('resolved', 'closed')),
				count(*) FILTER (WHERE COALESCE(t.status, '') NOT IN ('resolved', 'closed') AND NULLIF(left(t.custom->>'dueAt', 10), '') < `+a.add(today)+`)
				FROM crm.object_records t WHERE t.object_key = 'cases' AND `+where, a.list, &open, &late)
			metrics["openCases"] = [2]float64{open, open}
			out["overdueCases"] = late
		}
		// Money in the period: income (with payments received) and expenses.
		if can("income") || can("expenses") {
			sum := func(key, dateExpr, status string) [2]float64 {
				if !can(key) || fail {
					return [2]float64{}
				}
				a := &sqlArgs{}
				f, t, pf, pt := dates(a)
				where := scope(key, "t", a)
				var v, v0 float64
				one(`SELECT COALESCE(sum(`+amount+`) FILTER (WHERE `+in(dateExpr, f, t)+`), 0), COALESCE(sum(`+amount+`) FILTER (WHERE `+in(dateExpr, pf, pt)+`), 0)
					FROM crm.object_records t WHERE t.object_key = '`+key+`' AND `+status+where, a.list, &v, &v0)
				return [2]float64{v, v0}
			}
			inc := sum("income", `COALESCE(NULLIF(t.custom->>'date', ''), `+localDay+`)`, `COALESCE(t.status, '') <> 'cancelled' AND `)
			pay := sum("payments", `COALESCE(NULLIF(left(t.custom->>'paymentDate', 10), ''), `+localDay+`)`, `COALESCE(t.status, '') IN ('paid', 'partially_refunded') AND `)
			metrics["income"] = [2]float64{inc[0] + pay[0], inc[1] + pay[1]}
			metrics["expenses"] = sum("expenses", `COALESCE(NULLIF(t.custom->>'date', ''), `+localDay+`)`, `COALESCE(t.status, '') <> 'cancelled' AND `)
		}
		out["metrics"] = metrics
		// The sales funnel of the period: each stage the business has.
		funnel := []map[string]any{}
		stage := func(key, label, object string) {
			if v, ok := metrics[key]; ok {
				funnel = append(funnel, map[string]any{"key": key, "label": label, "object": object, "count": v[0]})
			}
		}
		stage("newLeads", "Leads", "leads")
		stage("testRides", "Test rides", "test_rides")
		stage("quotesSent", "Quotes", "quotes")
		if _, ok := metrics["bookings"]; ok {
			stage("bookings", "Booked", "vehicle_bookings")
		} else {
			stage("orders", "Orders", "sales_orders")
		}
		stage("wonDeals", "Sold", "opportunities")
		out["funnel"] = funnel
		if !fail {
			out["stock"] = h.homeStock(ctx, sc, can)
			out["service"] = h.homeService(ctx, sc, can, today, tz)
		}
	}
	if fail {
		return
	}

	// ---- the team: each person's work in the period (managers, and leads of a team) ----
	if canSeeTeam {
		team, err := h.homeTeam(ctx, sc, me, manager, p, today, tz, can)
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		out["team"] = team
	}

	// ---- what needs the viewer: approvals they may decide, overdue follow-ups ----
	if approvals, count, err := h.homeApprovals(ctx, sc, me); err == nil {
		out["approvals"] = map[string]any{"count": count, "items": approvals}
	}
	out["overdue"] = h.homeOverdue(ctx, sc, me, canSeeTeam, today, tz, can)

	// ---- the viewer's jobs (service), and today's appointments / hearings ----
	if can("work_orders") {
		jobs, err := h.homeJobs(ctx, sc, me, today, tomorrow)
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		if can("service_dues") {
			var due float64
			_ = h.store.Pool.QueryRow(ctx, `SELECT count(*) FROM crm.object_records t WHERE t.workspace_id = $1 AND t.object_key = 'service_dues' AND t.deleted_at IS NULL
				AND COALESCE(t.status, '') IN ('planned', 'due', 'booked') AND left(COALESCE(t.custom->>'dueDate', ''), 10) = $2`, sc.WS, tomorrow).Scan(&due)
			jobs["duesTomorrow"] = due
		}
		out["jobs"] = jobs
	}
	out["agenda"] = h.homeAgenda(ctx, sc, me, manager, today, tz, can)
	shared.WriteJSON(w, http.StatusOK, out)
}

// homeTrend fills a series over the period: one point a day (a month for "year"). The query
// uses {bucket} for the bucket expression, $1 = business, $2 = the start, and may add more args.
func (h *Handler) homeTrend(ctx context.Context, p homePeriod, tz, query, col string, args ...any) []float64 {
	format := "YYYY-MM-DD"
	if p.monthly {
		format = "YYYY-MM"
	}
	bucket := "to_char(" + col + " AT TIME ZONE '" + tz + "', '" + format + "')"
	rows, err := h.store.Pool.Query(ctx, strings.Replace(query, "{bucket}", bucket, 1), append([]any{args[0], p.trendFrom}, args[1:]...)...)
	if err != nil {
		return []float64{}
	}
	defer rows.Close()
	got := map[string]float64{}
	for rows.Next() {
		var k string
		var v float64
		if rows.Scan(&k, &v) == nil {
			got[k] = v
		}
	}
	out := []float64{}
	end := p.to
	if p.Key == "today" {
		end = p.to
	}
	for d := p.trendFrom; d.Before(end) && len(out) < 40; {
		if p.monthly {
			out = append(out, got[d.Format("2006-01")])
			d = d.AddDate(0, 1, 0)
		} else {
			out = append(out, got[d.Format("2006-01-02")])
			d = d.AddDate(0, 0, 1)
		}
	}
	return out
}

func (h *Handler) homeStock(ctx context.Context, sc *Scope, can func(string) bool) map[string]any {
	if !can("vehicle_stock") && !can("stock_lots") {
		return nil
	}
	out := map[string]any{"object": "stock_lots"}
	if can("vehicle_stock") {
		var inStock, booked, models float64
		_ = h.store.Pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE t.status = 'in_stock'), count(*) FILTER (WHERE t.status = 'allocated'),
			count(DISTINCT t.custom->>'itemId') FILTER (WHERE t.status = 'in_stock')
			FROM crm.object_records t WHERE t.workspace_id = $1 AND t.object_key = 'vehicle_stock' AND t.deleted_at IS NULL`, sc.WS).Scan(&inStock, &booked, &models)
		out["inStock"], out["booked"], out["models"], out["object"], out["unit"] = inStock, booked, models, "vehicle_stock", "vehicles"
	}
	if can("stock_lots") {
		var onHand, reserved, low float64
		_ = h.store.Pool.QueryRow(ctx, `SELECT COALESCE(sum(`+numeric(`t.custom->>'quantity'`)+`), 0)::float8, COALESCE(sum(`+numeric(`t.custom->>'reserved'`)+`), 0)::float8,
			count(DISTINCT COALESCE(t.custom->>'itemId', t.id::text)) FILTER (WHERE t.status IN ('low', 'out'))
			FROM crm.object_records t WHERE t.workspace_id = $1 AND t.object_key = 'stock_lots' AND t.deleted_at IS NULL`, sc.WS).Scan(&onHand, &reserved, &low)
		out["low"] = low
		if _, ok := out["inStock"]; !ok {
			out["inStock"], out["booked"], out["unit"] = onHand, reserved, "units"
		}
	}
	return out
}

// workMine: a work order is the viewer's when they own it or are its assigned resource.
const workMine = `(t.owner_id = $2 OR t.custom->>'resourceId' IN (SELECT r.id::text FROM crm.object_records r WHERE r.workspace_id = $1
	AND r.object_key = 'service_resources' AND r.deleted_at IS NULL AND r.custom->>'userId' = $2::text))`

const workDay = `COALESCE(NULLIF(left(t.custom->>'scheduledStart', 10), ''), to_char(t.created_at, 'YYYY-MM-DD'))`

func (h *Handler) homeService(ctx context.Context, sc *Scope, can func(string) bool, today, tz string) map[string]any {
	if !can("work_orders") {
		return nil
	}
	done := `t.status = 'completed' AND COALESCE(NULLIF(left(t.custom->>'actualEnd', 10), ''), to_char(t.updated_at AT TIME ZONE '` + tz + `', 'YYYY-MM-DD')) = $2`
	var doneN, inBay, waiting float64
	_ = h.store.Pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE `+done+`), count(*) FILTER (WHERE t.status = 'in_progress'),
		count(*) FILTER (WHERE t.status IN ('new', 'planned', 'scheduled', 'on_hold') AND `+workDay+` <= $2)
		FROM crm.object_records t WHERE t.workspace_id = $1 AND t.object_key = 'work_orders' AND t.deleted_at IS NULL`, sc.WS, today).Scan(&doneN, &inBay, &waiting)
	out := map[string]any{"done": doneN, "inProgress": inBay, "waiting": waiting, "jobs": doneN + inBay + waiting, "onLeave": []string{}}
	if can("resource_absences") {
		rows, err := h.store.Pool.Query(ctx, `SELECT DISTINCT COALESCE(r.name, '') FROM crm.object_records t JOIN crm.object_records r ON r.id::text = t.custom->>'resourceId'
			WHERE t.workspace_id = $1 AND t.object_key = 'resource_absences' AND t.deleted_at IS NULL
			AND left(COALESCE(t.custom->>'startsAt', ''), 10) <= $2 AND left(COALESCE(t.custom->>'endsAt', ''), 10) >= $2`, sc.WS, today)
		if err == nil {
			names := []string{}
			for rows.Next() {
				var n string
				if rows.Scan(&n) == nil && n != "" {
					names = append(names, n)
				}
			}
			rows.Close()
			out["onLeave"] = names
		}
	}
	return out
}

// homeJobs: the viewer's job cards — in the bay now, waiting, done today and booked tomorrow.
func (h *Handler) homeJobs(ctx context.Context, sc *Scope, me uuid.UUID, today, tomorrow string) (map[string]any, error) {
	rows, err := h.store.Pool.Query(ctx, `SELECT t.id::text, COALESCE(t.code, ''), COALESCE(t.name, ''), COALESCE(t.status, ''), COALESCE(t.custom->>'scheduledStart', ''),
			COALESCE(a.custom->>'registrationNumber', ''), COALESCE(a.name, ''), trim(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')),
			COALESCE(NULLIF(c.mobile, ''), c.phone, ''), `+workDay+`,
			COALESCE(NULLIF(left(t.custom->>'actualEnd', 10), ''), to_char(t.updated_at, 'YYYY-MM-DD'))
		FROM crm.object_records t
		LEFT JOIN crm.object_records a ON a.id::text = t.custom->>'assetId' AND a.deleted_at IS NULL
		LEFT JOIN crm.contacts c ON c.id::text = t.custom->>'contactId' AND c.deleted_at IS NULL
		WHERE t.workspace_id = $1 AND t.object_key = 'work_orders' AND t.deleted_at IS NULL AND `+workMine+`
		AND (t.status = 'in_progress' OR (t.status IN ('new', 'planned', 'scheduled', 'on_hold') AND `+workDay+` <= $4)
		  OR (t.status = 'completed' AND COALESCE(NULLIF(left(t.custom->>'actualEnd', 10), ''), to_char(t.updated_at, 'YYYY-MM-DD')) = $3))
		ORDER BY (t.status = 'in_progress') DESC, `+workDay+`, t.created_at LIMIT 60`, sc.WS, me, today, tomorrow)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []homeJob{}
	counts := map[string]int{}
	for rows.Next() {
		var j homeJob
		var day, ended string
		if err := rows.Scan(&j.ID, &j.Code, &j.Title, &j.Status, &j.When, &j.Vehicle, &j.Model, &j.Customer, &j.Phone, &day, &ended); err != nil {
			return nil, err
		}
		switch {
		case j.Status == "completed":
			j.Bucket = "done"
		case j.Status == "in_progress":
			j.Bucket = "now"
		case day > today:
			j.Bucket = "tomorrow"
		default:
			j.Bucket = "waiting"
		}
		counts[j.Bucket]++
		items = append(items, j)
	}
	assigned := counts["now"] + counts["waiting"] + counts["done"]
	return map[string]any{"items": items, "assigned": assigned, "pending": counts["now"] + counts["waiting"], "now": counts["now"],
		"waiting": counts["waiting"], "done": counts["done"], "tomorrow": counts["tomorrow"]}, nil
}

func (h *Handler) homeTeam(ctx context.Context, sc *Scope, me uuid.UUID, all bool, p homePeriod, today, tz string, can func(string) bool) ([]homeMember, error) {
	var visible []uuid.UUID
	if !all {
		visible = append([]uuid.UUID{me}, sc.Below...)
	}
	rows, err := h.store.Pool.Query(ctx, `SELECT m.identity_id::text, COALESCE(i.display_name, ''), COALESCE(r.name, ''), COALESCE(r.key, '')
		FROM crm.memberships m JOIN crm.identities i ON i.id = m.identity_id
		LEFT JOIN LATERAL (SELECT ro.name, ro.key FROM crm.role_assignments ra JOIN crm.roles ro ON ro.id = ra.role_id WHERE ra.membership_id = m.id LIMIT 1) r ON true
		WHERE m.workspace_id = $1 AND m.status = 'active' AND ($2::uuid[] IS NULL OR m.identity_id = ANY($2))
		ORDER BY 2`, sc.WS, visible)
	if err != nil {
		return nil, err
	}
	members := []homeMember{}
	idx := map[string]int{}
	for rows.Next() {
		var x homeMember
		if err := rows.Scan(&x.ID, &x.Name, &x.Role, &x.RoleKey); err != nil {
			rows.Close()
			return nil, err
		}
		idx[x.ID] = len(members)
		members = append(members, x)
	}
	rows.Close()
	add := func(sql string, set func(m *homeMember, v float64, v2 float64), args ...any) {
		rs, err := h.store.Pool.Query(ctx, sql, append([]any{sc.WS}, args...)...)
		if err != nil {
			return
		}
		defer rs.Close()
		for rs.Next() {
			var id string
			var v, v2 float64
			if rs.Scan(&id, &v, &v2) == nil {
				if i, ok := idx[id]; ok {
					set(&members[i], v, v2)
				}
			}
		}
	}
	from, to := p.from, p.to
	fromDay, toDay := p.from.Format("2006-01-02"), p.to.Format("2006-01-02")
	if can("leads") {
		add(`SELECT COALESCE(created_by, owner_id)::text, count(*), 0 FROM crm.leads WHERE workspace_id = $1 AND deleted_at IS NULL AND created_at >= $2 AND created_at < $3 GROUP BY 1`,
			func(m *homeMember, v, _ float64) { m.Leads = int(v) }, from, to)
	}
	obj := func(key, extra string, set func(m *homeMember, v, v2 float64), args ...any) {
		if can(key) {
			add(`SELECT t.owner_id::text, count(*), 0 FROM crm.object_records t WHERE t.workspace_id = $1 AND t.object_key = '`+key+`' AND t.deleted_at IS NULL AND `+extra+` GROUP BY 1`, set, args...)
		}
	}
	obj("quotes", `COALESCE(t.status, '') <> 'draft' AND t.created_at >= $2 AND t.created_at < $3`, func(m *homeMember, v, _ float64) { m.Quotes = int(v) }, from, to)
	obj("test_rides", `COALESCE(t.status, '') <> 'cancelled' AND left(COALESCE(t.custom->>'scheduledAt', ''), 10) >= $2 AND left(COALESCE(t.custom->>'scheduledAt', ''), 10) < $3`,
		func(m *homeMember, v, _ float64) { m.Rides = int(v) }, fromDay, toDay)
	if can("opportunities") {
		day := `COALESCE(NULLIF(left(t.custom->>'closeDate', 10), ''), to_char(t.updated_at, 'YYYY-MM-DD'))`
		add(`SELECT t.owner_id::text, count(*), COALESCE(sum(`+numeric(`COALESCE(NULLIF(t.custom->>'baseAmount', ''), t.custom->>'amount')`)+`), 0)::float8
			FROM crm.object_records t WHERE t.workspace_id = $1 AND t.object_key = 'opportunities' AND t.deleted_at IS NULL AND t.status = 'closed_won'
			AND `+day+` >= $2 AND `+day+` < $3 GROUP BY 1`, func(m *homeMember, v, v2 float64) { m.Won, m.WonValue = int(v), v2 }, fromDay, toDay)
	}
	if can("tasks") {
		add(`SELECT t.owner_id::text, count(*), count(*) FILTER (WHERE t.status = 'completed') FROM crm.object_records t WHERE t.workspace_id = $1 AND t.object_key = 'tasks'
			AND t.deleted_at IS NULL AND left(COALESCE(t.custom->>'dueDate', ''), 10) = $2 GROUP BY 1`, func(m *homeMember, v, v2 float64) { m.TasksDue, m.TasksDone = int(v), int(v2) }, today)
	}
	if can("work_orders") {
		add(`SELECT COALESCE(u.uid, t.owner_id::text), count(*), count(*) FILTER (WHERE t.status = 'completed')
			FROM crm.object_records t LEFT JOIN LATERAL (SELECT r.custom->>'userId' AS uid FROM crm.object_records r WHERE r.id::text = t.custom->>'resourceId' AND r.deleted_at IS NULL) u ON true
			WHERE t.workspace_id = $1 AND t.object_key = 'work_orders' AND t.deleted_at IS NULL AND COALESCE(t.status, '') <> 'cancelled'
			AND (`+workDay+` = $2 OR t.status = 'in_progress' OR (t.status = 'completed' AND to_char(t.updated_at AT TIME ZONE '`+tz+`', 'YYYY-MM-DD') = $2)) GROUP BY 1`,
			func(m *homeMember, v, v2 float64) { m.JobsDue, m.JobsDone = int(v), int(v2) }, today)
	}
	// Approvals waiting on each role.
	waiting := map[string]int{}
	if rs, err := h.store.Pool.Query(ctx, `SELECT approver_role, count(*) FROM crm.approval_requests WHERE workspace_id = $1 AND status = 'pending' GROUP BY 1`, sc.WS); err == nil {
		for rs.Next() {
			var role string
			var n int
			if rs.Scan(&role, &n) == nil {
				waiting[strings.ToUpper(role)] = n
			}
		}
		rs.Close()
	}
	month := time.Date(p.from.Year(), p.from.Month(), 1, 0, 0, 0, 0, time.UTC)
	if rs, err := h.store.Pool.Query(ctx, `SELECT identity_id::text, units FROM crm.member_targets WHERE workspace_id = $1 AND month = $2`, sc.WS, month); err == nil {
		for rs.Next() {
			var id string
			var n int
			if rs.Scan(&id, &n) == nil {
				if i, ok := idx[id]; ok {
					members[i].Target = n
				}
			}
		}
		rs.Close()
	}
	for i := range members {
		members[i].Approvals = waiting[strings.ToUpper(members[i].RoleKey)]
	}
	// Busiest first: who sold most, then who has most to do.
	sort.SliceStable(members, func(a, b int) bool {
		x, y := members[a], members[b]
		if x.WonValue != y.WonValue {
			return x.WonValue > y.WonValue
		}
		return x.Leads+x.Quotes+x.JobsDue+x.TasksDue > y.Leads+y.Quotes+y.JobsDue+y.TasksDue
	})
	return members, nil
}

// homeApprovals: pending requests the viewer may decide (the newest five), and how many.
func (h *Handler) homeApprovals(ctx context.Context, sc *Scope, me uuid.UUID) ([]ApprovalRow, int, error) {
	rows, err := h.store.Pool.Query(ctx, approvalSelect+` WHERE a.workspace_id = $1 AND a.status = 'pending' ORDER BY a.created_at DESC LIMIT 100`, sc.WS)
	if err != nil {
		return nil, 0, err
	}
	var all []ApprovalRow
	for rows.Next() {
		x, err := scanApproval(rows)
		if err != nil {
			rows.Close()
			return nil, 0, err
		}
		all = append(all, x)
	}
	rows.Close()
	list := []ApprovalRow{}
	decide := map[string]bool{}
	for _, x := range all {
		ok, known := decide[x.ApproverRole]
		if !known {
			ok = h.mayDecide(ctx, h.store.Pool, sc, x.ApproverRole)
			decide[x.ApproverRole] = ok
		}
		mine := x.requestedID != nil && *x.requestedID == me
		if !ok || (mine && !canManageApprovals(sc)) {
			continue
		}
		x.CanDecide = true
		list = append(list, x)
	}
	n := len(list)
	if len(list) > 5 {
		list = list[:5]
	}
	return list, n, nil
}

// homeOverdue: work past its date — the same items as Team work (tasks, lead follow-ups,
// service due, job cards, appointments) — for the viewer or the people they can see, with
// how many people and how old the oldest is.
func (h *Handler) homeOverdue(ctx context.Context, sc *Scope, me uuid.UUID, team bool, today, tz string, can func(string) bool) map[string]any {
	var owners []uuid.UUID
	if !(sc.Owner || canEditBusiness(sc)) {
		owners = []uuid.UUID{me}
		if team {
			owners = append(owners, sc.Below...)
		}
	}
	from := time.Now().In(ist).AddDate(0, 0, -60).Format("2006-01-02")
	parts := []string{}
	for _, k := range workKinds {
		if !can(k.key) {
			continue
		}
		src, filter := "crm.object_records t", "t.object_key = '"+k.key+"' AND "
		if k.table == "leads" {
			src, filter = "crm.leads t", ""
		}
		parts = append(parts, `SELECT t.owner_id AS owner, `+k.due+` AS due FROM `+src+` WHERE `+filter+`t.workspace_id = $1 AND t.deleted_at IS NULL
			AND t.owner_id IS NOT NULL AND COALESCE(t.status, '') NOT IN `+k.done+` AND `+k.due+` >= $4 AND `+k.due+` < $2`)
	}
	out := map[string]any{"count": 0, "people": 0, "oldestDays": 0}
	if len(parts) == 0 {
		return out
	}
	var n, people, oldest float64
	err := h.store.Pool.QueryRow(ctx, `WITH o AS (`+strings.Join(parts, " UNION ALL ")+`)
		SELECT count(*), count(DISTINCT owner), COALESCE(max($2::date - due::date), 0) FROM o WHERE ($3::uuid[] IS NULL OR owner = ANY($3))`,
		sc.WS, today, owners, from).Scan(&n, &people, &oldest)
	if err == nil {
		out["count"], out["people"], out["oldestDays"] = n, people, oldest
	}
	return out
}

// homeAgenda: today's appointments and court hearings (the viewer's own, or all for managers).
func (h *Handler) homeAgenda(ctx context.Context, sc *Scope, me uuid.UUID, all bool, today, tz string, can func(string) bool) []homeItem {
	out := []homeItem{}
	pick := func(key, at, sub, status string) {
		if !can(key) {
			return
		}
		mine := ` AND (t.owner_id = $3 OR t.custom->>'assignedTo' = $3::text)`
		if all {
			mine = ` AND $3::uuid IS NOT NULL`
		}
		rows, err := h.store.Pool.Query(ctx, `SELECT t.id::text, COALESCE(t.name, ''), `+sub+`, COALESCE(t.custom->>'`+at+`', ''), COALESCE(t.status, '')
			FROM crm.object_records t WHERE t.workspace_id = $1 AND t.object_key = '`+key+`' AND t.deleted_at IS NULL AND `+status+`
			AND t.custom->>'`+at+`' ~ '^\d{4}-' AND (NULLIF(t.custom->>'`+at+`', '')::timestamptz AT TIME ZONE '`+tz+`')::date = $2::date`+mine+`
			ORDER BY t.custom->>'`+at+`' LIMIT 12`, sc.WS, today, me)
		if err != nil {
			return
		}
		defer rows.Close()
		for rows.Next() {
			var x homeItem
			if rows.Scan(&x.ID, &x.Title, &x.Subtitle, &x.When, &x.Status) == nil {
				x.Object = key
				out = append(out, x)
			}
		}
	}
	pick("court_hearings", "hearingAt", `concat_ws(' · ', NULLIF(t.custom->>'courtName', ''), NULLIF(t.custom->>'courtRoom', ''))`, `COALESCE(t.status, '') IN ('scheduled', '')`)
	pick("appointments", "startsAt", `COALESCE(t.custom->>'location', '')`, `COALESCE(t.status, '') NOT IN ('cancelled', 'no_show', 'rescheduled')`)
	pick("events", "startsAt", `COALESCE(t.custom->>'location', '')`, `COALESCE(t.status, '') <> 'cancelled'`)
	sort.SliceStable(out, func(i, j int) bool { return out[i].When < out[j].When })
	return out
}

var monthRe = regexp.MustCompile(`^\d{4}-(0[1-9]|1[0-2])$`)

// handleSetTarget: an owner or admin (or the person's manager) sets a monthly target.
func (h *Handler) handleSetTarget(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	var body struct {
		MemberID string  `json:"memberId"`
		Month    string  `json:"month"`
		Units    int     `json:"units"`
		Amount   float64 `json:"amount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		shared.WriteError(w, r, shared.Validation(map[string]string{"memberId": "Send the person and the target."}))
		return
	}
	fe := map[string]string{}
	member, err := uuid.Parse(body.MemberID)
	if err != nil {
		fe["memberId"] = "Choose a person."
	}
	if !monthRe.MatchString(body.Month) {
		fe["month"] = "Use a month like 2026-12."
	}
	if body.Units < 0 || body.Units > 100000 {
		fe["units"] = "Enter a number from 0."
	}
	if body.Amount < 0 {
		fe["amount"] = "Enter an amount from 0."
	}
	if len(fe) > 0 {
		shared.WriteError(w, r, shared.Validation(fe))
		return
	}
	if !(sc.Owner || canEditBusiness(sc) || contains(uuidStrings(sc.Below), member.String())) {
		shared.WriteError(w, r, errForbidden)
		return
	}
	var ok bool
	_ = h.store.Pool.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM crm.memberships WHERE workspace_id = $1 AND identity_id = $2 AND status = 'active')`, sc.WS, member).Scan(&ok)
	if !ok {
		shared.WriteError(w, r, shared.NotFound("member_not_found"))
		return
	}
	month, _ := time.Parse("2006-01", body.Month)
	if _, err := h.store.Pool.Exec(r.Context(), `INSERT INTO crm.member_targets (workspace_id, identity_id, month, units, amount, set_by, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, now())
		ON CONFLICT (workspace_id, identity_id, month) DO UPDATE SET units = EXCLUDED.units, amount = EXCLUDED.amount, set_by = EXCLUDED.set_by, updated_at = now()`,
		sc.WS, member, month, body.Units, body.Amount, actor(r)); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{"memberId": member.String(), "month": body.Month, "units": body.Units, "amount": body.Amount})
}

// Lists whose records are shown with photos: the first image of each is its cover.
var coverObjects = map[string]bool{"catalog_items": true, "catalog_entries": true, "vehicle_stock": true, "salon_products": true, "property_units": true, "assets": true}

func (h *Handler) handleCovers(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	object := r.URL.Query().Get("object")
	if !coverObjects[object] || !sc.Enabled(object) || !sc.Can(object, "read") {
		shared.WriteError(w, r, errForbidden)
		return
	}
	ids := []uuid.UUID{}
	for _, s := range strings.Split(r.URL.Query().Get("ids"), ",") {
		if id, err := uuid.Parse(strings.TrimSpace(s)); err == nil && len(ids) < 100 {
			ids = append(ids, id)
		}
	}
	// One bike, one picture (D-205): the product's photos are the master. A catalog entry or a
	// stock vehicle shows its product's photo, and its own only when the product has none; a
	// product without photos borrows its catalog entry's; a customer's vehicle shows its own
	// photo, else the product's.
	out, err := h.coverFiles(r.Context(), sc.WS, object, ids)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	items := map[uuid.UUID]uuid.UUID{}
	switch object {
	case "catalog_entries", "vehicle_stock", "assets":
		rows, err := h.store.Pool.Query(r.Context(), `SELECT id, custom->>'itemId' FROM crm.object_records
			WHERE workspace_id = $1 AND object_key = $2 AND id = ANY($3) AND custom->>'itemId' IS NOT NULL`, sc.WS, object, ids)
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		itemIDs := []uuid.UUID{}
		for rows.Next() {
			var rec uuid.UUID
			var item string
			if rows.Scan(&rec, &item) == nil {
				if iid, err := uuid.Parse(item); err == nil {
					items[rec] = iid
					itemIDs = append(itemIDs, iid)
				}
			}
		}
		rows.Close()
		fromItem, err := h.coverFiles(r.Context(), sc.WS, "catalog_items", itemIDs)
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		fromEntry, _ := h.entryCovers(r.Context(), sc.WS, itemIDs)
		for rec, iid := range items {
			pick := fromItem[iid.String()]
			if pick == "" && object != "catalog_entries" {
				pick = fromEntry[iid.String()]
			}
			if pick != "" && (object != "assets" || out[rec.String()] == "") {
				out[rec.String()] = pick
			}
		}
	case "catalog_items":
		fromEntry, err := h.entryCovers(r.Context(), sc.WS, ids)
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		for _, id := range ids {
			if out[id.String()] == "" && fromEntry[id.String()] != "" {
				out[id.String()] = fromEntry[id.String()]
			}
		}
	}
	// thumbs/previews: the cover's live links (D-197), so a list can show it without signing in.
	thumbs, previews := map[string]string{}, map[string]string{}
	exp := linkExpiry(time.Now())
	for rec, file := range out {
		thumbs[rec] = h.fileURL(file, linkModeThumb, exp)
		previews[rec] = h.fileURL(file, linkModePreview, exp)
	}
	shared.WriteJSON(w, http.StatusOK, map[string]any{"data": out, "thumbs": thumbs, "previews": previews})
}

// coverFiles: each record's own cover photo — its chosen cover, else the first of its photo
// field, else its first image.
func (h *Handler) coverFiles(ctx context.Context, ws uuid.UUID, object string, ids []uuid.UUID) (map[string]string, error) {
	out := map[string]string{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := h.store.Pool.Query(ctx, `SELECT DISTINCT ON (f.record_id) f.record_id::text, f.id::text FROM crm.files f
		WHERE f.workspace_id = $1 AND f.object_key = $2 AND f.record_id = ANY($3) AND f.deleted_at IS NULL AND f.content_type LIKE 'image/%'
		ORDER BY f.record_id, f.is_cover DESC, (COALESCE(f.field_key, '') = 'photos') DESC, f.created_at`, ws, object, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var rec, file string
		if rows.Scan(&rec, &file) == nil {
			out[rec] = file
		}
	}
	return out, rows.Err()
}

// entryCovers: for each product, the cover photo of its catalog entry (the newest entry with one).
func (h *Handler) entryCovers(ctx context.Context, ws uuid.UUID, itemIDs []uuid.UUID) (map[string]string, error) {
	out := map[string]string{}
	if len(itemIDs) == 0 {
		return out, nil
	}
	keys := make([]string, len(itemIDs))
	for i, id := range itemIDs {
		keys[i] = id.String()
	}
	rows, err := h.store.Pool.Query(ctx, `SELECT DISTINCT ON (e.custom->>'itemId') e.custom->>'itemId', f.id::text
		FROM crm.object_records e JOIN crm.files f ON f.record_id = e.id AND f.workspace_id = e.workspace_id AND f.object_key = 'catalog_entries'
		WHERE e.workspace_id = $1 AND e.object_key = 'catalog_entries' AND e.deleted_at IS NULL AND e.custom->>'itemId' = ANY($2)
		  AND f.deleted_at IS NULL AND f.content_type LIKE 'image/%'
		ORDER BY e.custom->>'itemId', e.updated_at DESC, f.is_cover DESC, (COALESCE(f.field_key, '') = 'photos') DESC, f.created_at`, ws, keys)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item, file string
		if rows.Scan(&item, &file) == nil {
			out[item] = file
		}
	}
	return out, rows.Err()
}

// coverImage: a record's cover photo — the first image of its photo field, else its first
// image — as JPEG or PNG bytes for a WhatsApp share or a PDF (D-193).
func (h *Handler) coverImage(ctx context.Context, ws uuid.UUID, object string, record uuid.UUID) ([]byte, string, string, bool) {
	var data []byte
	var key, mime, name string
	err := h.store.Pool.QueryRow(ctx, `SELECT COALESCE(data, ''::bytea), COALESCE(storage_key, ''), content_type, name FROM crm.files
		WHERE workspace_id = $1 AND object_key = $2 AND record_id = $3 AND deleted_at IS NULL AND content_type IN ('image/jpeg', 'image/png')
		ORDER BY is_cover DESC, (COALESCE(field_key, '') = 'photos') DESC, created_at LIMIT 1`, ws, object, record).Scan(&data, &key, &mime, &name)
	if err != nil {
		return nil, "", "", false
	}
	b, err := h.getBlob(ctx, data, key)
	if err != nil || len(b) == 0 || len(b) > 5*1024*1024 {
		return nil, "", "", false
	}
	return b, mime, name, true
}
