package transfer

import (
	"bytes"
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Skipped tables are exported empty: sign-ins, one-time codes and the event queue (which
// would replay every past change — and its emails and WhatsApp messages — on the target).
var Skipped = map[string]bool{
	"crm.sessions": true, "crm.otp_challenges": true, "crm.idempotency_keys": true, "crm.password_resets": true,
	"crm.outbox_events": true, "crm.webhook_deliveries": true,
}

// Excluded tables are not part of the move at all: each server keeps its own record of
// which schema changes it has applied.
var Excluded = map[string]bool{"crm.schema_migrations": true}

type fk struct {
	src, dst string
	cols     []string
	nullable bool
}

// Export reads every table of schemas crm and public into a bundle, in an order that
// satisfies foreign keys.
func Export(ctx context.Context, conn *pgx.Conn, source string) (*Bundle, error) {
	tx, err := conn.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	b := &Bundle{Version: bundleVersion, CreatedAt: time.Now().UTC(), Source: source}
	rows, err := tx.Query(ctx, `SELECT version FROM crm.schema_migrations ORDER BY version`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var v int
		if err := rows.Scan(&v); err != nil {
			rows.Close()
			return nil, err
		}
		b.Migrations = append(b.Migrations, v)
	}
	rows.Close()

	tables, err := listTables(ctx, tx)
	if err != nil {
		return nil, err
	}
	edges, err := listFKs(ctx, tx)
	if err != nil {
		return nil, err
	}
	hasID, err := idTables(ctx, tx)
	if err != nil {
		return nil, err
	}
	order, broken, err := loadOrder(tables, edges, hasID)
	if err != nil {
		return nil, err
	}
	deferred := map[string]map[string]bool{} // table → columns loaded empty
	for _, e := range broken {
		if deferred[e.src] == nil {
			deferred[e.src] = map[string]bool{}
		}
		for _, c := range e.cols {
			deferred[e.src][c] = true
		}
	}

	for _, qn := range order {
		schema, name, _ := strings.Cut(qn, ".")
		cols, types, err := columns(ctx, tx, schema, name)
		if err != nil {
			return nil, err
		}
		t := Table{Schema: schema, Name: name, Columns: cols}
		if !Skipped[qn] {
			sel := make([]string, len(cols))
			for i, c := range cols {
				if deferred[qn][c] {
					sel[i] = fmt.Sprintf("NULL::%s", types[i])
				} else {
					sel[i] = pgx.Identifier{c}.Sanitize()
				}
			}
			var buf bytes.Buffer
			tag, err := tx.Conn().PgConn().CopyTo(ctx, &buf, fmt.Sprintf("COPY (SELECT %s FROM %s) TO STDOUT", strings.Join(sel, ", "), t.Qualified()))
			if err != nil {
				return nil, fmt.Errorf("%s: %w", qn, err)
			}
			t.Rows, t.Data = tag.RowsAffected(), buf.Bytes()
			for i, c := range cols {
				if !deferred[qn][c] {
					continue
				}
				f := Fixup{Schema: schema, Table: name, Column: c, Type: types[i]}
				r, err := tx.Query(ctx, fmt.Sprintf(`SELECT id::text, %s::text FROM %s WHERE %s IS NOT NULL`, pgx.Identifier{c}.Sanitize(), t.Qualified(), pgx.Identifier{c}.Sanitize()))
				if err != nil {
					return nil, fmt.Errorf("%s.%s (a table in a foreign-key loop needs an id column): %w", qn, c, err)
				}
				for r.Next() {
					var id, v string
					if err := r.Scan(&id, &v); err != nil {
						r.Close()
						return nil, err
					}
					f.IDs, f.Values = append(f.IDs, id), append(f.Values, v)
				}
				r.Close()
				b.Fixups = append(b.Fixups, f)
			}
		}
		b.Tables = append(b.Tables, t)
	}

	srows, err := tx.Query(ctx, `SELECT schemaname, sequencename, COALESCE(last_value, 0), last_value IS NOT NULL FROM pg_sequences WHERE schemaname IN ('crm', 'public')`)
	if err != nil {
		return nil, err
	}
	for srows.Next() {
		var s Sequence
		if err := srows.Scan(&s.Schema, &s.Name, &s.Value, &s.Called); err != nil {
			srows.Close()
			return nil, err
		}
		b.Sequences = append(b.Sequences, s)
	}
	srows.Close()
	return b, nil
}

func listTables(ctx context.Context, tx pgx.Tx) ([]string, error) {
	rows, err := tx.Query(ctx, `SELECT schemaname || '.' || tablename FROM pg_tables t WHERE schemaname IN ('crm', 'public') AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = format('%I.%I', t.schemaname, t.tablename)::regclass AND d.deptype = 'e') ORDER BY 1`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, err
		}
		if !Excluded[t] {
			out = append(out, t)
		}
	}
	return out, rows.Err()
}

func listFKs(ctx context.Context, tx pgx.Tx) ([]fk, error) {
	rows, err := tx.Query(ctx, `
		SELECT sn.nspname || '.' || s.relname, dn.nspname || '.' || d.relname,
		       array_agg(a.attname::text ORDER BY a.attnum), bool_and(NOT a.attnotnull)
		FROM pg_constraint c
		JOIN pg_class s ON s.oid = c.conrelid JOIN pg_namespace sn ON sn.oid = s.relnamespace
		JOIN pg_class d ON d.oid = c.confrelid JOIN pg_namespace dn ON dn.oid = d.relnamespace
		JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
		WHERE c.contype = 'f' AND sn.nspname IN ('crm', 'public') AND c.conrelid <> c.confrelid
		GROUP BY c.oid, 1, 2`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []fk
	for rows.Next() {
		var e fk
		if err := rows.Scan(&e.src, &e.dst, &e.cols, &e.nullable); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// loadOrder: referenced tables first. A loop is broken at a nullable foreign key, whose
// values are filled in after every table is loaded.
func loadOrder(tables []string, edges []fk, hasID map[string]bool) (order []string, broken []fk, err error) {
	in := map[string]bool{}
	for _, t := range tables {
		in[t] = true
	}
	active := []fk{}
	for _, e := range edges {
		if in[e.src] && in[e.dst] {
			active = append(active, e)
		}
	}
	done := map[string]bool{}
	for len(done) < len(tables) {
		ready := []string{}
		for _, t := range tables {
			if done[t] {
				continue
			}
			ok := true
			for _, e := range active {
				if e.src == t && !done[e.dst] {
					ok = false
					break
				}
			}
			if ok {
				ready = append(ready, t)
			}
		}
		if len(ready) == 0 {
			// A loop: find one among the tables left and drop a nullable link on it whose
			// table has an id column (to fill it in afterwards).
			cycle := findCycle(tables, done, active)
			idx := -1
			for _, i := range cycle {
				if active[i].nullable && hasID[active[i].src] {
					idx = i
					break
				}
			}
			if idx < 0 {
				return nil, nil, fmt.Errorf("foreign keys form a loop with no nullable column")
			}
			broken = append(broken, active[idx])
			active = append(active[:idx], active[idx+1:]...)
			continue
		}
		sort.Strings(ready)
		for _, t := range ready {
			done[t] = true
			order = append(order, t)
		}
	}
	return order, broken, nil
}

func columns(ctx context.Context, tx pgx.Tx, schema, name string) (cols, types []string, err error) {
	rows, err := tx.Query(ctx, `
		SELECT a.attname, format_type(a.atttypid, a.atttypmod) FROM pg_attribute a
		JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
		ORDER BY a.attnum`, schema, name)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var c, t string
		if err := rows.Scan(&c, &t); err != nil {
			return nil, nil, err
		}
		cols, types = append(cols, c), append(types, t)
	}
	return cols, types, rows.Err()
}

// findCycle returns the indexes (into active) of the links of one loop among the tables not
// yet loaded.
func findCycle(tables []string, done map[string]bool, active []fk) []int {
	state := map[string]int{} // 0 new, 1 on the path, 2 finished
	var path []int
	var found []int
	var visit func(t string) bool
	visit = func(t string) bool {
		state[t] = 1
		for i, e := range active {
			if e.src != t || done[e.dst] {
				continue
			}
			path = append(path, i)
			if state[e.dst] == 1 {
				for j := len(path) - 1; j >= 0; j-- {
					found = append(found, path[j])
					if active[path[j]].src == e.dst {
						break
					}
				}
				return true
			}
			if state[e.dst] == 0 && visit(e.dst) {
				return true
			}
			path = path[:len(path)-1]
		}
		state[t] = 2
		return false
	}
	for _, t := range tables {
		if !done[t] && state[t] == 0 && visit(t) {
			return found
		}
	}
	return nil
}

func idTables(ctx context.Context, tx pgx.Tx) (map[string]bool, error) {
	rows, err := tx.Query(ctx, `SELECT table_schema || '.' || table_name FROM information_schema.columns WHERE table_schema IN ('crm', 'public') AND column_name = 'id'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, err
		}
		out[t] = true
	}
	return out, rows.Err()
}
