// Package transfer moves a whole CRM database (schemas crm and public) from one server to
// another through the app itself (D-200): a local tool exports a sealed bundle, and a
// one-time endpoint on the target replaces all of its data with it in one transaction.
//
// The endpoint exists only while CRM_TRANSFER_TOKEN is set on the target. A bundle is only
// accepted when it was sealed with the target's own encryption key, so both the token and
// the key are needed. Remove the variable once the move is done.
package transfer

import (
	"bytes"
	"compress/gzip"
	"encoding/gob"
	"fmt"
	"io"
	"time"

	"cardflow-backend/internal/crm/shared"
)

const bundleVersion = 1

// Bundle is a database's data.
type Bundle struct {
	Version    int
	CreatedAt  time.Time
	Source     string
	Migrations []int
	Tables     []Table
	Fixups     []Fixup
	Sequences  []Sequence
}

// Table: one table's rows in COPY text format, loaded in bundle order.
type Table struct {
	Schema, Name string
	Columns      []string
	Rows         int64
	Data         []byte
}

// Fixup: a foreign key column that closes a loop between tables (a business pointing at a
// lead that points back at the business). It is loaded empty and filled in at the end.
type Fixup struct {
	Schema, Table, Column, Type string
	IDs, Values                 []string
}

type Sequence struct {
	Schema, Name string
	Value        int64
	Called       bool
}

func (t Table) Qualified() string { return fmt.Sprintf("%q.%q", t.Schema, t.Name) }

// Seal: gob, gzip, then encrypted with the target's key.
func Seal(key []byte, b *Bundle) ([]byte, error) {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	if err := gob.NewEncoder(zw).Encode(b); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return shared.Encrypt(key, buf.Bytes())
}

// Open reverses Seal; it fails unless the bundle was sealed with key.
func Open(key, sealed []byte) (*Bundle, error) {
	raw, err := shared.Decrypt(key, sealed)
	if err != nil {
		return nil, fmt.Errorf("bundle was not sealed with this server's key")
	}
	zr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	var b Bundle
	if err := gob.NewDecoder(io.LimitReader(zr, 2<<30)).Decode(&b); err != nil {
		return nil, err
	}
	if b.Version != bundleVersion {
		return nil, fmt.Errorf("bundle version %d, expected %d", b.Version, bundleVersion)
	}
	return &b, nil
}
