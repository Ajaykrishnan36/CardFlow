// Command crmexport writes a sealed bundle of a local CRM database for the one-time import
// endpoint on another server (D-200). The bundle is sealed with the TARGET server's
// encryption key, read from TRANSFER_KEY_BASE64 (never from a file in the repo).
//
//	TRANSFER_KEY_BASE64=... go run ./cmd/crmexport -db postgres://localhost/crm_export -out bundle.bin
package main

import (
	"context"
	"encoding/base64"
	"flag"
	"fmt"
	"os"
	"strings"

	"cardflow-backend/internal/crm/transfer"
	"github.com/jackc/pgx/v5"
)

func main() {
	db := flag.String("db", "", "source database URL")
	out := flag.String("out", "bundle.bin", "bundle file to write")
	source := flag.String("source", "local", "a label for where the data came from")
	flag.Parse()
	key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(os.Getenv("TRANSFER_KEY_BASE64")))
	if err != nil || len(key) != 32 {
		fail("TRANSFER_KEY_BASE64 must be the target's 32-byte encryption key in base64")
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, *db)
	if err != nil {
		fail(err.Error())
	}
	defer conn.Close(ctx)
	b, err := transfer.Export(ctx, conn, *source)
	if err != nil {
		fail(err.Error())
	}
	sealed, err := transfer.Seal(key, b)
	if err != nil {
		fail(err.Error())
	}
	if err := os.WriteFile(*out, sealed, 0o600); err != nil {
		fail(err.Error())
	}
	var rows int64
	for _, t := range b.Tables {
		rows += t.Rows
	}
	fmt.Printf("%d tables, %d rows, %d loop links, %d sequences, schema %d → %s (%d KB)\n", len(b.Tables), rows, len(b.Fixups), len(b.Sequences), b.Migrations[len(b.Migrations)-1], *out, len(sealed)/1024)
}

func fail(msg string) {
	fmt.Fprintln(os.Stderr, "crmexport:", msg)
	os.Exit(1)
}
