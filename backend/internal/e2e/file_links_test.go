package e2e

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strings"
	"testing"
)

// Live file links (D-197): every upload gets signed Preview / Download / thumbnail links that
// open without signing in; replace and delete erase the original so old links stop working;
// a category, one cover photo per record, and customer share links.
func TestFileLiveLinks(t *testing.T) {
	boss := signIn(t, freshPhone(), "Link Owner")
	made := call(t, "POST", crmAPI+"/businesses", boss, map[string]any{"name": "Link Motors", "industry": "Automotive", "businessType": "Bike"})
	want(t, made, 201, "create the business")
	ws := made.str("business", "code")
	base := crmAPI + "/w/" + ws

	bike := create(t, boss, ws, "catalog_items", map[string]any{"name": "Glamour 125", "unitPrice": 89000})
	front := uploadFile(t, boss, base+"/crm/catalog_items/"+bike+"/files", "front.png", "image/png", testPNG(900, 600, color.RGBA{200, 30, 30, 255}), map[string]string{"field": "photos"})
	side := uploadFile(t, boss, base+"/crm/catalog_items/"+bike+"/files", "side.png", "image/png", testPNG(40, 40, color.RGBA{30, 30, 200, 255}), map[string]string{"field": "photos", "cover": "true"})
	if front["category"] != "product" || front["kind"] != "image" {
		t.Fatalf("a product photo is filed as product/image: %v", front)
	}
	for _, k := range []string{"previewUrl", "downloadUrl", "thumbUrl"} {
		if s, _ := front[k].(string); !strings.Contains(s, "/api/crm/v1/public/files/") || !strings.Contains(s, "sig=") {
			t.Fatalf("upload answer has a live %s: %v", k, front[k])
		}
	}

	// The links open with no sign-in: preview inline, download as an attachment, a small thumb.
	prev := fetchLink(t, front["previewUrl"].(string))
	if prev.status != 200 || prev.ctype != "image/png" || !strings.HasPrefix(prev.disposition, "inline") {
		t.Fatalf("preview: %d %s %s", prev.status, prev.ctype, prev.disposition)
	}
	dl := fetchLink(t, front["downloadUrl"].(string))
	if dl.status != 200 || !strings.HasPrefix(dl.disposition, "attachment") || !strings.Contains(dl.disposition, "front.png") || len(dl.body) != len(prev.body) {
		t.Fatalf("download: %d %s (%d bytes)", dl.status, dl.disposition, len(dl.body))
	}
	th := fetchLink(t, front["thumbUrl"].(string))
	if th.status != 200 || th.ctype != "image/jpeg" {
		t.Fatalf("thumb: %d %s", th.status, th.ctype)
	}
	if img, _, err := image.DecodeConfig(bytes.NewReader(th.body)); err != nil || img.Width > 480 {
		t.Fatalf("thumb is a small JPEG: %v %v", img, err)
	}
	// Video seeking and resumed downloads ask for byte ranges.
	if r := fetchLinkRange(t, front["downloadUrl"].(string), "bytes=0-9"); r.status != 206 || len(r.body) != 10 {
		t.Fatalf("range request: %d (%d bytes)", r.status, len(r.body))
	}

	// A changed signature, mode or expiry is refused.
	bad := strings.Replace(front["previewUrl"].(string), "/preview?", "/download?", 1)
	if r := fetchLink(t, bad); r.status != 403 {
		t.Fatalf("a preview signature can't download: %d", r.status)
	}
	if r := fetchLink(t, strings.Replace(front["previewUrl"].(string), "exp=", "exp=9", 1)); r.status != 403 {
		t.Fatalf("a longer expiry is refused: %d", r.status)
	}

	// Listing: the cover first; filters by kind and category; record values carry links too.
	list := call(t, "GET", base+"/crm/catalog_items/"+bike+"/files", boss, nil)
	want(t, list, 200, "list files")
	files := list.list("data")
	if len(files) != 2 || files[0].(map[string]any)["id"] != side["id"] || files[0].(map[string]any)["isCover"] != true {
		t.Fatalf("the cover is listed first: %s", truncate(list.Raw, 400))
	}
	if n := len(call(t, "GET", base+"/crm/catalog_items/"+bike+"/files?kind=pdf", boss, nil).list("data")); n != 0 {
		t.Fatalf("no PDFs on this product: %d", n)
	}
	rec := call(t, "GET", base+"/crm/catalog_items/"+bike, boss, nil)
	if !strings.Contains(rec.Raw, `"previewUrl"`) || !strings.Contains(rec.Raw, `"thumbUrl"`) {
		t.Fatalf("the record's photos field carries live links: %s", truncate(rec.Raw, 600))
	}
	covers := call(t, "GET", base+"/mobile/covers?object=catalog_items&ids="+bike, boss, nil)
	if covers.str("data", bike) != side["id"] || !strings.Contains(covers.str("thumbs", bike), "/thumb?") {
		t.Fatalf("the chosen cover is the list picture: %s", covers.Raw)
	}

	// Make the other photo the cover.
	want(t, call(t, "PATCH", base+"/files/"+front["id"].(string), boss, map[string]any{"cover": true, "category": "gallery"}), 204, "set cover")
	covers = call(t, "GET", base+"/mobile/covers?object=catalog_items&ids="+bike, boss, nil)
	if covers.str("data", bike) != front["id"] {
		t.Fatalf("the new cover: %s", covers.Raw)
	}
	if n := len(call(t, "GET", base+"/crm/catalog_items/"+bike+"/files?category=gallery", boss, nil).list("data")); n != 1 {
		t.Fatalf("one file in the gallery category: %d", n)
	}
	want(t, call(t, "PATCH", base+"/files/"+front["id"].(string), boss, map[string]any{"category": "Not OK!"}), 422, "a bad category")

	// Replace: same place in the field, cover kept; the old links stop working at once.
	oldPreview := front["previewUrl"].(string)
	repl := uploadFileMethod(t, "PUT", boss, base+"/files/"+front["id"].(string), "front-v2.png", "image/png", testPNG(300, 200, color.RGBA{10, 160, 10, 255}), nil)
	if repl["id"] == front["id"] || repl["isCover"] != true || repl["category"] != "gallery" || repl["field"] != "photos" {
		t.Fatalf("replaced file keeps its place: %v", repl)
	}
	if r := fetchLink(t, oldPreview); r.status != 404 {
		t.Fatalf("the replaced file's link is dead: %d", r.status)
	}
	if r := fetchLink(t, repl["previewUrl"].(string)); r.status != 200 {
		t.Fatalf("the new file opens: %d", r.status)
	}
	rec = call(t, "GET", base+"/crm/catalog_items/"+bike, boss, nil)
	photos, _ := rec.at("record", "values", "photos").([]any)
	if len(photos) != 2 || photos[0].(map[string]any)["id"] != repl["id"] {
		t.Fatalf("the new photo takes the old one's place: %s", truncate(rec.Raw, 500))
	}

	// A customer document on a lead, and a 7-day share link for it.
	lead := create(t, boss, ws, "leads", map[string]any{"lastName": "Arun P", "mobile": freshPhone()})
	pdf := []byte("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF")
	doc := uploadFile(t, boss, base+"/crm/leads/"+lead+"/files", "aadhaar.pdf", "application/pdf", pdf, map[string]string{"docType": "aadhaar"})
	if doc["category"] != "document" || doc["kind"] != "pdf" || doc["thumbUrl"] != nil {
		t.Fatalf("a PDF is a document with no thumbnail: %v", doc)
	}
	if r := fetchLink(t, doc["previewUrl"].(string)); r.status != 200 || r.ctype != "application/pdf" || !strings.HasPrefix(r.disposition, "inline") {
		t.Fatalf("a PDF previews in the browser: %d %s %s", r.status, r.ctype, r.disposition)
	}
	share := call(t, "POST", base+"/files/"+doc["id"].(string)+"/share", boss, map[string]any{"days": 7, "mode": "download"})
	want(t, share, 201, "share link")
	if r := fetchLink(t, share.str("url")); r.status != 200 || !strings.HasPrefix(r.disposition, "attachment") {
		t.Fatalf("the share link downloads: %d %s", r.status, r.disposition)
	}
	want(t, call(t, "POST", base+"/files/"+doc["id"].(string)+"/share", boss, map[string]any{"days": 90}), 422, "at most 30 days")

	// Someone from another business can't manage the file, and HTML is never served as a page.
	other := signIn(t, freshPhone(), "Outsider")
	want(t, call(t, "DELETE", base+"/files/"+doc["id"].(string), other, nil), 403, "outsider can't delete")
	html := uploadFile(t, boss, base+"/crm/leads/"+lead+"/files", "note.html", "text/html", []byte("<script>alert(1)</script>"), nil)
	if r := fetchLink(t, html["previewUrl"].(string)); strings.Contains(r.ctype, "html") || !strings.Contains(r.csp, "sandbox") {
		t.Fatalf("HTML is served as text in a sandbox: %s / %s", r.ctype, r.csp)
	}

	// A tiny PNG that claims to be 50000×50000 pixels is kept, but never decoded for a thumbnail.
	bomb := testPNG(1, 1, color.RGBA{0, 0, 0, 255})
	bomb[16], bomb[17], bomb[18], bomb[19] = 0, 0, 0xc3, 0x50 // width 50000
	bomb[20], bomb[21], bomb[22], bomb[23] = 0, 0, 0xc3, 0x50 // height 50000
	big := uploadFile(t, boss, base+"/crm/leads/"+lead+"/files", "huge.png", "image/png", bomb, nil)
	if r := fetchLink(t, big["thumbUrl"].(string)); r.status != 200 || len(r.body) != len(bomb) {
		t.Fatalf("a huge picture is served as it is, not shrunk: %d (%d bytes)", r.status, len(r.body))
	}

	// A record in the recycle bin takes its files' links with it; restoring brings them back.
	leadRec := call(t, "GET", base+"/crm/leads/"+lead, boss, nil)
	want(t, call(t, "DELETE", base+"/crm/leads/"+lead, boss, nil), 204, "bin the lead")
	if r := fetchLink(t, share.str("url")); r.status != 404 {
		t.Fatalf("a binned record's file link is dead: %d", r.status)
	}
	_ = leadRec
	want(t, call(t, "POST", base+"/crm/leads/"+lead+"/restore", boss, nil), 200, "restore the lead")
	if r := fetchLink(t, share.str("url")); r.status != 200 {
		t.Fatalf("a restored record's file link works again: %d", r.status)
	}

	// Delete: the original is erased and every link to it stops working.
	want(t, call(t, "DELETE", base+"/files/"+doc["id"].(string), boss, nil), 204, "delete the document")
	if r := fetchLink(t, share.str("url")); r.status != 404 {
		t.Fatalf("a deleted file's share link is dead: %d", r.status)
	}
	if n := len(call(t, "GET", base+"/crm/leads/"+lead+"/files", boss, nil).list("data")); n != 2 {
		t.Fatalf("two files left on the lead: %d", n)
	}
}

type linkResp struct {
	status                  int
	ctype, disposition, csp string
	body                    []byte
}

func fetchLink(t *testing.T, link string) linkResp { return fetchLinkRange(t, link, "") }

// fetchLinkRange opens a live link with no session (the link's host is the web origin; the
// test server stands in for it).
func fetchLinkRange(t *testing.T, link, rng string) linkResp {
	t.Helper()
	i := strings.Index(link, crmAPI+"/public/files/")
	if i < 0 {
		t.Fatalf("not a live file link: %s", link)
	}
	req, _ := http.NewRequest("GET", baseURL+link[i:], nil)
	if rng != "" {
		req.Header.Set("Range", rng)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	return linkResp{res.StatusCode, res.Header.Get("Content-Type"), res.Header.Get("Content-Disposition"), res.Header.Get("Content-Security-Policy"), body}
}

func testPNG(w, h int, c color.RGBA) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, c)
		}
	}
	var b bytes.Buffer
	_ = png.Encode(&b, img)
	return b.Bytes()
}

func uploadFile(t *testing.T, token, path, name, ctype string, data []byte, fields map[string]string) map[string]any {
	return uploadFileMethod(t, "POST", token, path, name, ctype, data, fields)
}

func uploadFileMethod(t *testing.T, method, token, path, name, ctype string, data []byte, fields map[string]string) map[string]any {
	t.Helper()
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	hdr := textproto.MIMEHeader{}
	hdr.Set("Content-Disposition", `form-data; name="file"; filename="`+name+`"`)
	hdr.Set("Content-Type", ctype)
	part, _ := w.CreatePart(hdr)
	_, _ = part.Write(data)
	for k, v := range fields {
		_ = w.WriteField(k, v)
	}
	_ = w.Close()
	req, _ := http.NewRequest(method, baseURL+path, &body)
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.Header.Set("X-Session-Transport", "bearer")
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	if res.StatusCode >= 300 {
		t.Fatalf("%s %s: %d %s", method, path, res.StatusCode, truncate(string(raw), 300))
	}
	out := map[string]any{}
	_ = json.Unmarshal(raw, &out)
	return out
}
