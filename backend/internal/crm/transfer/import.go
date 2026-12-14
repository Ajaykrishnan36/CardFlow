package transfer

import (
	"bytes"
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"cardflow-backend/internal/crm/shared"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Importer serves POST /platform/transfer/import (D-200).
type Importer struct {
	Pool       *pgxpool.Pool
	Key        []byte
	OwnerEmail string
	// AfterApply runs once the new data is committed (the server restarts so every cache
	// and start-up job sees it).
	AfterApply func()
}

func token() string { return strings.TrimSpace(os.Getenv("CRM_TRANSFER_TOKEN")) }

// until: CRM_TRANSFER_UNTIL (a date, at most 3 days ahead) switches the endpoint on until
// then; it switches itself off afterwards.
func until() (time.Time, bool) {
	d, err := time.Parse("2006-01-02", strings.TrimSpace(os.Getenv("CRM_TRANSFER_UNTIL")))
	if err != nil {
		return time.Time{}, false
	}
	now := time.Now()
	return d, d.After(now) && d.Before(now.Add(72*time.Hour))
}

func enabled() bool {
	_, ok := until()
	return ok || len(token()) >= 32
}

// Routes adds the endpoint only while CRM_TRANSFER_UNTIL (a near date) or CRM_TRANSFER_TOKEN
// (32+ characters) is set. Either way a bundle must be sealed with this server's own key.
func (im *Importer) Routes(r chi.Router) {
	if !enabled() {
		return
	}
	slog.Warn("crm transfer: the one-time import endpoint is ON — remove CRM_TRANSFER_UNTIL / CRM_TRANSFER_TOKEN when the move is done")
	r.Post("/platform/transfer/import", im.handle)
}

// Summary describes a database (counts that matter to a person checking a move).
type Summary struct {
	Businesses   []string       `json:"businesses"`
	People       int64          `json:"people"`
	Files        int64          `json:"files"`
	PaidOrders   int64          `json:"paidOrders"`
	LastActivity *time.Time     `json:"lastActivity,omitempty"`
	Migration    int            `json:"migration"`
	Rows         map[string]int `json:"rows,omitempty"`
}

func summarize(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}) (Summary, error) {
	var s Summary
	var list string
	err := q.QueryRow(ctx, `SELECT COALESCE((SELECT string_agg(code || ' ' || name, '|' ORDER BY created_at) FROM crm.workspaces), ''),
		(SELECT count(*) FROM crm.identities), (SELECT count(*) FROM crm.files WHERE deleted_at IS NULL),
		(SELECT count(*) FROM crm.billing_orders WHERE status = 'paid'), (SELECT max(created_at) FROM crm.audit_events),
		COALESCE((SELECT max(version) FROM crm.schema_migrations), 0)`).Scan(&list, &s.People, &s.Files, &s.PaidOrders, &s.LastActivity, &s.Migration)
	if list != "" {
		s.Businesses = strings.Split(list, "|")
	}
	return s, err
}

func (im *Importer) handle(w http.ResponseWriter, r *http.Request) {
	if !enabled() {
		http.NotFound(w, r)
		return
	}
	if want := token(); len(want) >= 32 && subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Transfer-Token")), []byte(want)) != 1 {
		http.NotFound(w, r)
		return
	}
	sealed, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 400<<20))
	if err != nil {
		shared.WriteError(w, r, shared.BadRequest("Couldn't read the bundle."))
		return
	}
	b, err := Open(im.Key, sealed)
	if err != nil {
		shared.WriteError(w, r, shared.BadRequest(err.Error()))
		return
	}
	ctx := r.Context()
	before, err := summarize(ctx, im.Pool)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	problems, err := im.check(ctx, b)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	incoming := map[string]int{}
	for _, t := range b.Tables {
		incoming[t.Schema+"."+t.Name] = int(t.Rows)
	}
	out := map[string]any{"live": before, "bundle": map[string]any{"source": b.Source, "createdAt": b.CreatedAt, "tables": len(b.Tables), "migration": last(b.Migrations), "rows": incoming}, "problems": problems}
	if r.URL.Query().Get("mode") != "apply" {
		shared.WriteJSON(w, http.StatusOK, out)
		return
	}
	if len(problems) > 0 {
		shared.WriteJSON(w, http.StatusConflict, out)
		return
	}
	start := time.Now()
	dropped, err := im.apply(ctx, b)
	if err != nil {
		slog.Error("crm transfer: import failed — nothing was changed", "error", err)
		msg := err.Error()
		var pe *pgconn.PgError
		if errors.As(err, &pe) && (pe.Detail != "" || pe.Hint != "") {
			msg += " — " + pe.Detail + " " + pe.Hint
		}
		shared.WriteError(w, r, shared.BadRequest("Import failed, nothing was changed: "+msg))
		return
	}
	after, _ := summarize(ctx, im.Pool)
	slog.Warn("crm transfer: all data replaced from bundle", "source", b.Source, "seconds", time.Since(start).Seconds(), "businesses", len(after.Businesses))
	out["after"] = after
	out["columnsLeftOut"] = dropped
	out["seconds"] = time.Since(start).Seconds()
	shared.WriteJSON(w, http.StatusOK, out)
	if im.AfterApply != nil {
		go func() { time.Sleep(3 * time.Second); im.AfterApply() }()
	}
}

func last(v []int) int {
	if len(v) == 0 {
		return 0
	}
	return v[len(v)-1]
}

// check lists reasons the bundle can't replace this database.
func (im *Importer) check(ctx context.Context, b *Bundle) ([]string, error) {
	var problems []string
	var live []int
	rows, err := im.Pool.Query(ctx, `SELECT version FROM crm.schema_migrations ORDER BY version`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var v int
		_ = rows.Scan(&v)
		live = append(live, v)
	}
	rows.Close()
	if fmt.Sprint(live) != fmt.Sprint(b.Migrations) {
		problems = append(problems, fmt.Sprintf("schema versions differ: here up to %d (%d applied), bundle up to %d (%d applied)", last(live), len(live), last(b.Migrations), len(b.Migrations)))
	}
	inBundle := map[string]bool{}
	for _, t := range b.Tables {
		inBundle[t.Schema+"."+t.Name] = true
	}
	trows, err := im.Pool.Query(ctx, `SELECT schemaname || '.' || tablename FROM pg_tables t WHERE schemaname IN ('crm', 'public') AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = format('%I.%I', t.schemaname, t.tablename)::regclass AND d.deptype = 'e')`)
	if err != nil {
		return nil, err
	}
	var extra []string
	for trows.Next() {
		var t string
		_ = trows.Scan(&t)
		if !inBundle[t] && !Excluded[t] {
			extra = append(extra, t)
		}
		delete(inBundle, t)
	}
	trows.Close()
	for t := range inBundle {
		problems = append(problems, "table missing here: "+t)
	}
	// Tables in other schemas that point at tables in the move would stop the wipe. (Extra
	// tables in crm/public are emptied with the rest; check refuses them unless empty.)
	frows, err := im.Pool.Query(ctx, `SELECT c.conrelid::regclass::text, c.confrelid::regclass::text, c.conname FROM pg_constraint c
		JOIN pg_class s ON s.oid = c.conrelid JOIN pg_namespace sn ON sn.oid = s.relnamespace
		JOIN pg_class d ON d.oid = c.confrelid JOIN pg_namespace dn ON dn.oid = d.relnamespace
		WHERE c.contype = 'f' AND dn.nspname IN ('crm', 'public') AND sn.nspname NOT IN ('crm', 'public')`)
	if err != nil {
		return nil, err
	}
	for frows.Next() {
		var src, dst, name string
		_ = frows.Scan(&src, &dst, &name)
		problems = append(problems, fmt.Sprintf("%s (outside the move) points at %s through %s", src, dst, name))
	}
	frows.Close()
	for _, t := range extra {
		var n int64
		if err := im.Pool.QueryRow(ctx, `SELECT count(*) FROM `+pgx.Identifier(strings.SplitN(t, ".", 2)).Sanitize()).Scan(&n); err == nil && n > 0 {
			problems = append(problems, fmt.Sprintf("table %s has %d rows here but isn't in the bundle", t, n))
		}
	}
	return problems, nil
}

// apply replaces every row in one transaction: if anything fails, nothing changes. The
// platform owner keeps this server's password.
func (im *Importer) apply(ctx context.Context, b *Bundle) (dropped []string, err error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Minute)
	defer cancel()
	tx, err := im.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	var ownerHash string
	var haveOwner bool
	if im.OwnerEmail != "" {
		err := tx.QueryRow(ctx, `SELECT pc.hash FROM crm.password_credentials pc JOIN crm.verified_identifiers vi ON vi.identity_id = pc.identity_id
			WHERE vi.kind = 'email' AND vi.value_normalized = lower($1) LIMIT 1`, im.OwnerEmail).Scan(&ownerHash)
		haveOwner = err == nil
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}

	names := make([]string, len(b.Tables))
	for i, t := range b.Tables {
		names[i] = t.Qualified()
	}
	// Tables here that the source doesn't have (older, empty ones — check made sure) are
	// emptied too, since some point at tables in the move.
	xrows, err := tx.Query(ctx, `SELECT format('%I.%I', schemaname, tablename) FROM pg_tables t WHERE schemaname IN ('crm', 'public')
		AND (schemaname || '.' || tablename) <> ALL($1) AND NOT (schemaname || '.' || tablename) = ANY($2)
		AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = format('%I.%I', t.schemaname, t.tablename)::regclass AND d.deptype = 'e')`, bundleNames(b), excludedNames())
	if err != nil {
		return nil, err
	}
	for xrows.Next() {
		var n string
		if err := xrows.Scan(&n); err != nil {
			xrows.Close()
			return nil, err
		}
		names = append(names, n)
	}
	xrows.Close()
	if _, err := tx.Exec(ctx, "TRUNCATE "+strings.Join(names, ", ")); err != nil {
		return nil, fmt.Errorf("truncate: %w", err)
	}
	// The CRM's own rule triggers (links between records, stamps) would judge rows before
	// the rows they point at are loaded; the data was valid where it came from. They are
	// off only inside this transaction and back on before it commits.
	for _, n := range names {
		if _, err := tx.Exec(ctx, "ALTER TABLE "+n+" DISABLE TRIGGER USER"); err != nil {
			return nil, fmt.Errorf("pause rules on %s: %w", n, err)
		}
	}
	for _, t := range b.Tables {
		if t.Rows == 0 {
			continue
		}
		have, err := targetColumns(ctx, tx, t.Schema, t.Name)
		if err != nil {
			return nil, err
		}
		cols := make([]string, len(t.Columns))
		var common, casts []string
		for i, c := range t.Columns {
			cols[i] = pgx.Identifier{c}.Sanitize()
			if typ, ok := have[c]; ok {
				common = append(common, cols[i])
				casts = append(casts, cols[i]+"::"+typ)
			} else {
				dropped = append(dropped, t.Schema+"."+t.Name+"."+c)
			}
		}
		// The app keeps a business's position either as latitude/longitude or (with PostGIS)
		// as one geography "location" column; build it when only this side has it.
		if typ, ok := have["location"]; ok && strings.HasPrefix(typ, "geography") && !slices.Contains(t.Columns, "location") &&
			slices.Contains(t.Columns, "latitude") && slices.Contains(t.Columns, "longitude") {
			common = append(common, "location")
			casts = append(casts, "ST_SetSRID(ST_MakePoint(COALESCE(longitude::float8, 76.9558), COALESCE(latitude::float8, 11.0168)), 4326)::geography")
		}
		if len(common) == len(cols) {
			tag, err := tx.Conn().PgConn().CopyFrom(ctx, bytes.NewReader(t.Data), fmt.Sprintf("COPY %s (%s) FROM STDIN", t.Qualified(), strings.Join(cols, ", ")))
			if err != nil {
				return nil, fmt.Errorf("%s.%s: %w", t.Schema, t.Name, err)
			}
			if tag.RowsAffected() != t.Rows {
				return nil, fmt.Errorf("%s.%s: loaded %d of %d rows", t.Schema, t.Name, tag.RowsAffected(), t.Rows)
			}
			continue
		}
		// This server's table lacks some of the source's columns (an older layout of the
		// app's own tables): load the rows as text, then keep the columns both have.
		textCols := make([]string, len(cols))
		for i, c := range cols {
			textCols[i] = c + " text"
		}
		if _, err := tx.Exec(ctx, "CREATE TEMP TABLE _transfer_rows ("+strings.Join(textCols, ", ")+") ON COMMIT DROP"); err != nil {
			return nil, fmt.Errorf("%s.%s staging: %w", t.Schema, t.Name, err)
		}
		if _, err := tx.Conn().PgConn().CopyFrom(ctx, bytes.NewReader(t.Data), "COPY _transfer_rows FROM STDIN"); err != nil {
			return nil, fmt.Errorf("%s.%s staging: %w", t.Schema, t.Name, err)
		}
		tag, err := tx.Exec(ctx, fmt.Sprintf("INSERT INTO %s (%s) SELECT %s FROM _transfer_rows", t.Qualified(), strings.Join(common, ", "), strings.Join(casts, ", ")))
		if err != nil {
			return nil, fmt.Errorf("%s.%s: %w", t.Schema, t.Name, err)
		}
		if tag.RowsAffected() != t.Rows {
			return nil, fmt.Errorf("%s.%s: loaded %d of %d rows", t.Schema, t.Name, tag.RowsAffected(), t.Rows)
		}
		if _, err := tx.Exec(ctx, "DROP TABLE _transfer_rows"); err != nil {
			return nil, err
		}
	}
	for _, f := range b.Fixups {
		if len(f.IDs) == 0 {
			continue
		}
		q := fmt.Sprintf(`UPDATE %s t SET %s = v.val::%s FROM unnest($1::text[], $2::text[]) AS v(id, val) WHERE t.id::text = v.id`,
			pgx.Identifier{f.Schema, f.Table}.Sanitize(), pgx.Identifier{f.Column}.Sanitize(), f.Type)
		tag, err := tx.Exec(ctx, q, f.IDs, f.Values)
		if err != nil {
			return nil, fmt.Errorf("%s.%s.%s: %w", f.Schema, f.Table, f.Column, err)
		}
		if int(tag.RowsAffected()) != len(f.IDs) {
			return nil, fmt.Errorf("%s.%s.%s: filled %d of %d", f.Schema, f.Table, f.Column, tag.RowsAffected(), len(f.IDs))
		}
	}
	for _, s := range b.Sequences {
		if _, err := tx.Exec(ctx, `SELECT setval($1::regclass, $2, $3)`, pgx.Identifier{s.Schema, s.Name}.Sanitize(), max(s.Value, 1), s.Called); err != nil {
			return nil, fmt.Errorf("sequence %s.%s: %w", s.Schema, s.Name, err)
		}
	}
	for _, n := range names {
		if _, err := tx.Exec(ctx, "ALTER TABLE "+n+" ENABLE TRIGGER USER"); err != nil {
			return nil, fmt.Errorf("resume rules on %s: %w", n, err)
		}
	}
	if haveOwner {
		tag, err := tx.Exec(ctx, `
			INSERT INTO crm.password_credentials (identity_id, hash, must_change, failed_attempts, updated_at)
			SELECT vi.identity_id, $2, false, 0, now() FROM crm.verified_identifiers vi JOIN crm.identities i ON i.id = vi.identity_id
			WHERE vi.kind = 'email' AND vi.value_normalized = lower($1) AND i.is_platform_owner LIMIT 1
			ON CONFLICT (identity_id) DO UPDATE SET hash = EXCLUDED.hash, must_change = false, failed_attempts = 0, locked_until = NULL, updated_at = now()`,
			im.OwnerEmail, ownerHash)
		if err != nil {
			return nil, fmt.Errorf("owner password: %w", err)
		}
		if tag.RowsAffected() != 1 {
			return nil, fmt.Errorf("the bundle has no platform owner with %s, so the owner couldn't keep this server's password", im.OwnerEmail)
		}
	}
	return dropped, tx.Commit(ctx)
}

func bundleNames(b *Bundle) []string {
	out := make([]string, len(b.Tables))
	for i, t := range b.Tables {
		out[i] = t.Schema + "." + t.Name
	}
	return out
}

func excludedNames() []string {
	out := []string{}
	for t := range Excluded {
		out = append(out, t)
	}
	return out
}

// targetColumns maps this server's columns of a table to their types.
func targetColumns(ctx context.Context, tx pgx.Tx, schema, table string) (map[string]string, error) {
	rows, err := tx.Query(ctx, `SELECT a.attname, format_type(a.atttypid, a.atttypmod) FROM pg_attribute a
		WHERE a.attrelid = format('%I.%I', $1::text, $2::text)::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''`, schema, table)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var n, t string
		if err := rows.Scan(&n, &t); err != nil {
			return nil, err
		}
		out[n] = t
	}
	return out, rows.Err()
}
