package e2e

import (
	"context"
	"image/color"
	"testing"
)

// Files saved before live links (D-199): the start-up catch-up gives them a category, a
// thumbnail and a product cover; their links open with no sign-in; the owner's check counts
// what is left.
func TestOlderFilesCatchUp(t *testing.T) {
	ctx := context.Background()
	owner := ownerSignIn(t)
	boss := signIn(t, freshPhone(), "Old Files Boss")
	ws := newBusiness(t, boss, "Old Files Motors")
	base := crmAPI + "/w/" + ws

	bike := create(t, boss, ws, "catalog_items", map[string]any{"name": "Old Splendor", "unitPrice": 70000})
	p1 := uploadFile(t, boss, base+"/crm/catalog_items/"+bike+"/files", "old-front.png", "image/png", testPNG(800, 500, color.RGBA{10, 120, 10, 255}), map[string]string{"field": "photos"})
	p2 := uploadFile(t, boss, base+"/crm/catalog_items/"+bike+"/files", "old-side.png", "image/png", testPNG(300, 300, color.RGBA{10, 10, 120, 255}), map[string]string{"field": "photos"})
	lead := create(t, boss, ws, "leads", map[string]any{"lastName": "Old Doc", "mobile": freshPhone()})
	doc := uploadFile(t, boss, base+"/crm/leads/"+lead+"/files", "old-quote.pdf", "application/pdf", []byte("%PDF-1.4 an old quotation"), nil)
	ids := []string{p1["id"].(string), p2["id"].(string), doc["id"].(string)}

	// Make them look like files saved before D-197: no category, no thumbnail, no cover.
	if _, err := testDB.Pool.Exec(ctx, `UPDATE crm.files SET category = NULL, thumb = NULL, is_cover = false WHERE id = ANY($1::uuid[])`, ids); err != nil {
		t.Fatal(err)
	}
	h := call(t, "GET", crmAPI+"/platform/files/health", owner, nil)
	want(t, h, 200, "owner file check")
	if num2(h.at("withoutCategory")) < 3 || num2(h.at("photosWithoutThumb")) < 2 || num2(h.at("productsWithoutCover")) < 1 {
		t.Fatalf("the check sees the older files: %s", truncate(h.Raw, 500))
	}
	want(t, call(t, "GET", crmAPI+"/platform/files/health", boss, nil), 403, "only the owner")

	crmMod.BackfillFiles(ctx)
	crmMod.BackfillFiles(ctx) // a second run changes nothing

	type state struct {
		cat   string
		thumb bool
		cover bool
	}
	got := map[string]state{}
	rows, err := testDB.Pool.Query(ctx, `SELECT id::text, COALESCE(category, ''), thumb IS NOT NULL, is_cover FROM crm.files WHERE id = ANY($1::uuid[])`, ids)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id string
		var s state
		_ = rows.Scan(&id, &s.cat, &s.thumb, &s.cover)
		got[id] = s
	}
	rows.Close()
	if s := got[ids[0]]; s.cat != "product" || !s.thumb || !s.cover {
		t.Fatalf("the first product photo: %+v", s)
	}
	if s := got[ids[1]]; s.cat != "product" || !s.thumb || s.cover {
		t.Fatalf("the second product photo: %+v", s)
	}
	if s := got[ids[2]]; s.cat != "document" || s.thumb || s.cover {
		t.Fatalf("the PDF: %+v", s)
	}

	// Their links open with no sign-in.
	files := call(t, "GET", base+"/crm/leads/"+lead+"/files", boss, nil)
	pdf := files.list("data")[0].(map[string]any)
	if r := fetchLink(t, pdf["previewUrl"].(string)); r.status != 200 || r.ctype != "application/pdf" {
		t.Fatalf("an older PDF's preview link: %d %s", r.status, r.ctype)
	}
	if r := fetchLink(t, pdf["downloadUrl"].(string)); r.status != 200 || string(r.body) != "%PDF-1.4 an old quotation" {
		t.Fatalf("an older PDF's download link: %d", r.status)
	}
	photos := call(t, "GET", base+"/crm/catalog_items/"+bike+"/files", boss, nil)
	first := photos.list("data")[0].(map[string]any)
	if first["id"] != ids[0] || first["isCover"] != true {
		t.Fatalf("the cover comes first: %v", first)
	}
	if r := fetchLink(t, first["thumbUrl"].(string)); r.status != 200 || r.ctype != "image/jpeg" {
		t.Fatalf("an older photo's thumbnail: %d %s", r.status, r.ctype)
	}

	h = call(t, "GET", crmAPI+"/platform/files/health?verify=1", owner, nil)
	if num2(h.at("missingBytes")) != 0 || len(h.list("sample")) == 0 || num2(h.at("verified")) < 3 || len(h.list("unreadable")) != 0 {
		t.Fatalf("after the catch-up: %s", truncate(h.Raw, 600))
	}
	for _, x := range h.list("sample") {
		if r := fetchLink(t, x.(map[string]any)["previewUrl"].(string)); r.status != 200 {
			t.Fatalf("a sample link opens: %d", r.status)
		}
	}
}
