package transfer

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// A full move between two real databases: TRANSFER_TEST_SOURCE is copied over
// TRANSFER_TEST_TARGET (which is wiped). Skipped unless both are set.
func TestMoveDatabase(t *testing.T) {
	src, dst := os.Getenv("TRANSFER_TEST_SOURCE"), os.Getenv("TRANSFER_TEST_TARGET")
	if src == "" || dst == "" {
		t.Skip("set TRANSFER_TEST_SOURCE and TRANSFER_TEST_TARGET")
	}
	ctx := context.Background()
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	conn, err := pgx.Connect(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Export(ctx, conn, "test")
	conn.Close(ctx)
	if err != nil {
		t.Fatal(err)
	}
	sealed, err := Seal(key, b)
	if err != nil {
		t.Fatal(err)
	}
	pool, err := pgxpool.New(ctx, dst)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	restarted := make(chan bool, 1)
	im := &Importer{Pool: pool, Key: key, OwnerEmail: os.Getenv("TRANSFER_TEST_OWNER"), AfterApply: func() { restarted <- true }}
	os.Setenv("CRM_TRANSFER_TOKEN", "test-token-0123456789-0123456789-abc")
	r := chi.NewRouter()
	im.Routes(r)
	// Switched on by date alone: no token needed, but still only this key's bundles.
	os.Unsetenv("CRM_TRANSFER_TOKEN")
	os.Setenv("CRM_TRANSFER_UNTIL", time.Now().Add(48*time.Hour).Format("2006-01-02"))
	if !enabled() {
		t.Fatal("a date two days ahead switches the endpoint on")
	}
	os.Setenv("CRM_TRANSFER_UNTIL", time.Now().Add(10*24*time.Hour).Format("2006-01-02"))
	if enabled() {
		t.Fatal("a date more than 3 days ahead is refused")
	}
	os.Setenv("CRM_TRANSFER_UNTIL", time.Now().Add(-24*time.Hour).Format("2006-01-02"))
	if enabled() {
		t.Fatal("a past date is off")
	}
	os.Unsetenv("CRM_TRANSFER_UNTIL")
	os.Setenv("CRM_TRANSFER_TOKEN", "test-token-0123456789-0123456789-abc")
	post := func(mode, tok string, body []byte) (int, map[string]any) {
		req := httptest.NewRequest("POST", "/platform/transfer/import?mode="+mode, bytes.NewReader(body))
		req.Header.Set("X-Transfer-Token", tok)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	if code, _ := post("inspect", "wrong", sealed); code != http.StatusNotFound {
		t.Fatalf("a wrong token: %d", code)
	}
	other := make([]byte, 32)
	_, _ = rand.Read(other)
	bad, _ := Seal(other, b)
	if code, _ := post("inspect", "test-token-0123456789-0123456789-abc", bad); code != http.StatusBadRequest {
		t.Fatalf("a bundle sealed with another key: %d", code)
	}
	code, out := post("inspect", "test-token-0123456789-0123456789-abc", sealed)
	t.Logf("inspect %d: live=%v problems=%v", code, out["live"], out["problems"])
	if code != 200 {
		t.Fatalf("inspect: %d %v", code, out)
	}
	code, out = post("apply", "test-token-0123456789-0123456789-abc", sealed)
	if code != 200 {
		t.Fatalf("apply: %d %v", code, out)
	}
	t.Logf("after: %v (%.1fs)", out["after"], out["seconds"])
	<-restarted
	// Every table has exactly the source's rows.
	for _, tb := range b.Tables {
		var n int64
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM "+tb.Qualified()).Scan(&n); err != nil || n != tb.Rows {
			t.Fatalf("%s.%s: %d rows, want %d (%v)", tb.Schema, tb.Name, n, tb.Rows, err)
		}
	}
	for _, f := range b.Fixups {
		var n int
		_ = pool.QueryRow(ctx, "SELECT count(*) FROM "+pgx.Identifier{f.Schema, f.Table}.Sanitize()+" WHERE "+pgx.Identifier{f.Column}.Sanitize()+" IS NOT NULL").Scan(&n)
		if n != len(f.IDs) {
			t.Fatalf("loop link %s.%s: %d, want %d", f.Table, f.Column, n, len(f.IDs))
		}
	}
}
