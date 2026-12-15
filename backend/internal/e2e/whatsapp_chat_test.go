package e2e

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image/color"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeMeta stands in for Meta's Graph API: two numbers, each with its own token.
type fakeMeta struct {
	mu      sync.Mutex
	created bool
	sent    []map[string]any
	media   [][]byte
	n       int
}

func (f *fakeMeta) handler(t *testing.T) http.Handler {
	tokens := map[string]string{"111000111": "token-for-business-a-0001", "222000222": "token-for-business-b-0002"}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/v23.0/")
		auth := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		fail := func(code int, msg string) {
			w.WriteHeader(400)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": code, "message": msg}})
		}
		ok := func(v any) { _ = json.NewEncoder(w).Encode(v) }
		parts := strings.Split(path, "/")
		switch {
		case strings.HasPrefix(path, "dl/"):
			_, _ = w.Write([]byte("JPEGDATA"))
		case len(parts) == 1 && parts[0] == "mediaIn1":
			ok(map[string]any{"url": "http://" + r.Host + "/v23.0/dl/mediaIn1", "mime_type": "image/jpeg"})
		case len(parts) == 1:
			if tokens[parts[0]] != auth {
				fail(190, "Invalid OAuth access token")
				return
			}
			ok(map[string]any{"display_phone_number": "+1 555 0100", "verified_name": "Test Number " + parts[0][:1]})
		case len(parts) == 2 && parts[1] == "subscribed_apps":
			ok(map[string]any{"success": true})
		case len(parts) == 2 && parts[1] == "message_templates" && r.Method == "POST":
			f.mu.Lock()
			f.created = true
			f.mu.Unlock()
			ok(map[string]any{"id": "tpl1", "status": "PENDING"})
		case len(parts) == 2 && parts[1] == "message_templates":
			f.mu.Lock()
			created := f.created
			f.mu.Unlock()
			if created {
				ok(map[string]any{"data": []any{
					map[string]any{"name": "hello_world", "language": "en_US", "category": "UTILITY", "status": "APPROVED", "components": []any{map[string]any{"type": "BODY", "text": "Hello World"}}},
					map[string]any{"name": "cogniz_message", "language": "en", "category": "UTILITY", "status": "APPROVED", "components": []any{map[string]any{"type": "BODY", "text": "Hello {{1}}, from {{2}}: {{3}}"}}}}})
				return
			}
			ok(map[string]any{"data": []any{
				map[string]any{"name": "hello_world", "language": "en_US", "category": "UTILITY", "status": "APPROVED", "components": []any{map[string]any{"type": "BODY", "text": "Hello World"}}},
				map[string]any{"name": "draft_one", "language": "en", "category": "MARKETING", "status": "PENDING"}}})
		case len(parts) == 2 && parts[1] == "media":
			if tokens[parts[0]] != auth {
				fail(190, "Invalid OAuth access token")
				return
			}
			_ = r.ParseMultipartForm(8 << 20)
			file, _, err := r.FormFile("file")
			if err != nil {
				fail(100, "no file")
				return
			}
			data, _ := io.ReadAll(file)
			f.mu.Lock()
			f.media = append(f.media, data)
			f.mu.Unlock()
			ok(map[string]any{"id": "mediaOut1"})
		case len(parts) == 2 && parts[1] == "messages":
			if tokens[parts[0]] != auth {
				fail(190, "Invalid OAuth access token")
				return
			}
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			f.mu.Lock()
			f.n++
			id := fmt.Sprintf("wamid.out%d", f.n)
			body["_phone"] = parts[0]
			f.sent = append(f.sent, body)
			f.mu.Unlock()
			ok(map[string]any{"messages": []any{map[string]any{"id": id}}})
		default:
			t.Logf("fake meta: unexpected %s %s", r.Method, r.URL.Path)
			fail(100, "unknown path")
		}
	})
}

func (f *fakeMeta) last() map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.sent) == 0 {
		return nil
	}
	return f.sent[len(f.sent)-1]
}

func waHook(t *testing.T, secret string, body map[string]any, sign bool) int {
	t.Helper()
	raw, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", baseURL+crmAPI+"/public/whatsapp/webhook", bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	if sign {
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write(raw)
		req.Header.Set("X-Hub-Signature-256", "sha256="+hex.EncodeToString(mac.Sum(nil)))
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res.StatusCode
}

func waValue(phoneID string, messages, statuses []any) map[string]any {
	v := map[string]any{"messaging_product": "whatsapp", "metadata": map[string]any{"phone_number_id": phoneID, "display_phone_number": "15550100"}}
	if messages != nil {
		v["messages"] = messages
		v["contacts"] = []any{map[string]any{"wa_id": "917094310122", "profile": map[string]any{"name": "Rajalakshmi"}}}
	}
	if statuses != nil {
		v["statuses"] = statuses
	}
	return map[string]any{"object": "whatsapp_business_account", "entry": []any{map[string]any{"id": "waba", "changes": []any{map[string]any{"field": "messages", "value": v}}}}}
}

// WhatsApp chat (D-186): connect, start with a template, receive replies, send text and a quote
// PDF, ticks, unknown numbers, media, "not on WhatsApp", and two businesses kept apart.
func TestWhatsAppChat(t *testing.T) {
	fake := &fakeMeta{}
	srv := httptest.NewServer(fake.handler(t))
	defer srv.Close()
	const secret = "test-app-secret-123"
	for k, v := range map[string]string{"WHATSAPP_GRAPH_URL": srv.URL, "WHATSAPP_GRAPH_VERSION": "v23.0", "META_APP_SECRET": secret, "WHATSAPP_VERIFY_TOKEN": "verify-me-123"} {
		old, had := os.LookupEnv(k)
		_ = os.Setenv(k, v)
		defer func(k, old string, had bool) {
			if had {
				_ = os.Setenv(k, old)
			} else {
				_ = os.Unsetenv(k)
			}
		}(k, old, had)
	}
	bossA := signIn(t, freshPhone(), "Owner A")
	wsA := newBusiness(t, bossA, "WA Motors A")
	bossB := signIn(t, freshPhone(), "Owner B")
	wsB := newBusiness(t, bossB, "WA Motors B")
	a, b := crmAPI+"/w/"+wsA, crmAPI+"/w/"+wsB

	// Meta checks the webhook with the verify token.
	res, err := http.Get(baseURL + crmAPI + "/public/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-me-123&hub.challenge=42")
	if err != nil {
		t.Fatal(err)
	}
	ch, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || string(ch) != "42" {
		t.Fatalf("webhook verification: %d %s", res.StatusCode, ch)
	}
	if res, _ := http.Get(baseURL + crmAPI + "/public/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42"); res.StatusCode != 403 {
		t.Fatalf("a wrong verify token is refused: %d", res.StatusCode)
	}

	// Connect: a wrong token is refused; each business its own number; a number can't be shared.
	if s := call(t, "GET", a+"/whatsapp", bossA, nil); s.at("connected") != false || s.at("canManage") != true {
		t.Fatalf("not connected yet: %s", s.Raw)
	}
	mustRefuse(t, "bad token", call(t, "POST", a+"/whatsapp/connect", bossA, map[string]any{"phoneNumberId": "111000111", "wabaId": "900000001", "token": "wrong-token-xxxxxxxxxxxxxxxx"}), "token")
	con := call(t, "POST", a+"/whatsapp/connect", bossA, map[string]any{"phoneNumberId": "111000111", "wabaId": "900000001", "token": "token-for-business-a-0001"})
	want(t, con, 200, "connect A")
	if con.at("webhookSubscribed") != true || len(con.list("templates")) != 2 || con.str("messageTemplate") != "APPROVED" || strings.Contains(con.Raw, "token-for") {
		t.Fatalf("connected, subscribed, only approved templates, no token shown: %s", con.Raw)
	}
	mustRefuse(t, "number already used", call(t, "POST", b+"/whatsapp/connect", bossB, map[string]any{"phoneNumberId": "111000111", "token": "token-for-business-a-0001"}), "phoneNumberId")
	want(t, call(t, "POST", b+"/whatsapp/connect", bossB, map[string]any{"phoneNumberId": "222000222", "wabaId": "900000002", "token": "token-for-business-b-0002"}), 200, "connect B")

	lead := create(t, bossA, wsA, "leads", map[string]any{"firstName": "Raja", "lastName": "Lakshmi", "mobile": "7094310122"})
	leadB := create(t, bossB, wsB, "leads", map[string]any{"lastName": "Same Number At B", "mobile": "+91 70943 10122"})
	chat := func(tok, base, obj, id string) resp {
		r := call(t, "GET", base+"/crm/"+obj+"/"+id+"/whatsapp", tok, nil)
		want(t, r, 200, "open chat")
		return r
	}
	c := chat(bossA, a, "leads", lead)
	if c.str("phone") != "+917094310122" || c.at("windowOpen") != false {
		t.Fatalf("the lead's number in WhatsApp form, window closed: %s", c.Raw)
	}
	// Text before the customer writes goes through the CRM's approved message template.
	want(t, call(t, "POST", a+"/crm/leads/"+lead+"/whatsapp", bossA, map[string]any{"text": "Your service is due"}), 201, "text before the customer writes")
	if m := fake.last(); m["type"] != "template" || !strings.Contains(fmt.Sprint(m["template"]), "cogniz_message") || !strings.Contains(fmt.Sprint(m["template"]), "Your service is due") {
		t.Fatalf("sent as the message template with the text: %v", m)
	}
	want(t, call(t, "POST", a+"/crm/leads/"+lead+"/whatsapp", bossA, map[string]any{"template": "hello_world", "language": "en_US"}), 201, "start with a template")
	if m := fake.last(); m["to"] != "917094310122" || m["type"] != "template" || m["_phone"] != "111000111" {
		t.Fatalf("template went from A's number to the lead: %v", m)
	}
	mustRefuse(t, "unapproved template", call(t, "POST", a+"/crm/leads/"+lead+"/whatsapp", bossA, map[string]any{"template": "draft_one"}), "template")

	// Several products before the customer writes (D-202): the list goes through the template now,
	// and the photos wait for the reply.
	glamour := create(t, bossA, wsA, "catalog_items", map[string]any{"name": "Glamour 125", "unitPrice": 86500})
	uploadFile(t, bossA, a+"/crm/catalog_items/"+glamour+"/files", "glamour.png", "image/png", testPNG(60, 40, color.RGBA{220, 180, 20, 255}), map[string]string{"field": "photos"})
	helmet := create(t, bossA, wsA, "catalog_items", map[string]any{"name": "ISI Helmet", "unitPrice": 1200})
	want(t, call(t, "POST", a+"/crm/leads/"+lead+"/whatsapp", bossA, map[string]any{"productIds": []string{glamour, helmet}}), 201, "send two products before the customer writes")
	if m := fmt.Sprint(fake.last()["template"]); !strings.Contains(m, "1. Glamour 125 - Rs. 86,500.00") || !strings.Contains(m, "2. ISI Helmet") || !strings.Contains(m, "send you the photos") {
		t.Fatalf("the product list through the template, photos promised: %v", m)
	}
	fake.mu.Lock()
	sentBefore := len(fake.sent)
	fake.mu.Unlock()

	// The reply: unsigned is refused; signed lands on A's lead only, once.
	in := waValue("111000111", []any{map[string]any{"from": "917094310122", "id": "wamid.in1", "timestamp": nowTS(), "type": "text", "text": map[string]any{"body": "Yes, send the quote"}}}, nil)
	if s := waHook(t, secret, in, false); s != 401 {
		t.Fatalf("unsigned webhook refused: %d", s)
	}
	if s := waHook(t, "wrong-secret", in, true); s != 401 {
		t.Fatalf("wrongly signed webhook refused: %d", s)
	}
	for i := 0; i < 2; i++ {
		if s := waHook(t, secret, in, true); s != 200 {
			t.Fatalf("signed webhook: %d", s)
		}
	}
	// The reply opens the chat: the waiting photo goes by itself, once (the helmet has no photo).
	var photos []map[string]any
	for i := 0; i < 50; i++ {
		fake.mu.Lock()
		photos = photos[:0]
		for _, m := range fake.sent[sentBefore:] {
			photos = append(photos, m)
		}
		fake.mu.Unlock()
		if len(photos) >= 1 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond)
	fake.mu.Lock()
	after := append([]map[string]any(nil), fake.sent[sentBefore:]...)
	fake.mu.Unlock()
	if len(after) != 1 || after[0]["type"] != "image" || !strings.Contains(fmt.Sprint(after[0]["image"]), "Glamour 125") {
		t.Fatalf("one photo with its caption after the reply: %v", after)
	}
	c = chat(bossA, a, "leads", lead)
	msgs := c.list("messages")
	if len(msgs) != 5 || msgs[3].(map[string]any)["body"] != "Yes, send the quote" || msgs[3].(map[string]any)["direction"] != "in" || msgs[4].(map[string]any)["kind"] != "image" {
		t.Fatalf("templates, one reply (no duplicate), then the photo: %s", c.Raw)
	}
	if len(chat(bossB, b, "leads", leadB).list("messages")) != 0 {
		t.Fatal("business B never sees A's chat with the same number")
	}

	// Inside the 24 hours: free text, then the quote as a PDF.
	want(t, call(t, "POST", a+"/crm/leads/"+lead+"/whatsapp", bossA, map[string]any{"text": "Sure, sending now"}), 201, "free text in the window")
	fake.mu.Lock()
	sureID := fmt.Sprintf("wamid.out%d", fake.n)
	fake.mu.Unlock()
	acc := create(t, bossA, wsA, "accounts", map[string]any{"name": "Rajalakshmi"})
	bike := create(t, bossA, wsA, "catalog_items", map[string]any{"name": "Splendor Plus", "unitPrice": 75000})
	q := create(t, bossA, wsA, "quotes", map[string]any{"name": "Splendor quote", "accountId": acc, "status": "draft"})
	want(t, call(t, "PUT", a+"/quotes/"+q+"/lines", bossA, map[string]any{"lines": []any{map[string]any{"itemId": bike, "quantity": 1}}}), 200, "quote line")
	want(t, call(t, "POST", a+"/crm/leads/"+lead+"/whatsapp", bossA, map[string]any{"quoteId": q}), 201, "send the quote")
	if m := fake.last(); m["type"] != "document" {
		t.Fatalf("the quote goes as a document: %v", m)
	}
	want(t, call(t, "POST", a+"/crm/leads/"+lead+"/whatsapp", bossA, map[string]any{"productId": bike}), 201, "send product details")
	if m := fake.last(); m["type"] != "text" || !strings.Contains(fmt.Sprint(m["text"]), "Splendor Plus") || !strings.Contains(fmt.Sprint(m["text"]), "Rs. 75,000.00") {
		t.Fatalf("product name and price: %v", m)
	}
	fake.mu.Lock()
	pdf := fake.media[len(fake.media)-1]
	fake.mu.Unlock()
	if !bytes.HasPrefix(pdf, []byte("%PDF-1.4")) || !bytes.Contains(pdf, []byte("Splendor Plus")) || !bytes.Contains(pdf, []byte("Rs. 75,000")) {
		t.Fatalf("a real PDF with the line and total: %q", pdf[bytes.Index(pdf, []byte("stream")):])
	}

	// Ticks move forward; a later "delivered" never undoes "read".
	waHook(t, secret, waValue("111000111", nil, []any{map[string]any{"id": sureID, "status": "read", "recipient_id": "917094310122"}}), true)
	waHook(t, secret, waValue("111000111", nil, []any{map[string]any{"id": sureID, "status": "delivered", "recipient_id": "917094310122"}}), true)
	for _, m := range chat(bossA, a, "leads", lead).list("messages") {
		if x := m.(map[string]any); x["body"] == "Sure, sending now" && x["status"] != "read" {
			t.Fatalf("read stays read: %v", x)
		}
	}

	// A picture from the customer is kept and can be opened.
	waHook(t, secret, waValue("111000111", []any{map[string]any{"from": "917094310122", "id": "wamid.in2", "timestamp": nowTS(), "type": "image", "image": map[string]any{"id": "mediaIn1", "caption": "my licence"}}}, nil), true)
	var mediaID string
	for _, m := range chat(bossA, a, "leads", lead).list("messages") {
		if x := m.(map[string]any); x["body"] == "my licence" && x["hasMedia"] == true {
			mediaID = x["id"].(string)
		}
	}
	if mediaID == "" {
		t.Fatal("the customer's picture is stored")
	}
	if r := call(t, "GET", a+"/whatsapp/media/"+mediaID, bossA, nil); r.Status != 200 || r.Raw != "JPEGDATA" {
		t.Fatalf("open the picture: %d %s", r.Status, truncate(r.Raw, 50))
	}
	if r := call(t, "GET", b+"/whatsapp/media/"+mediaID, bossB, nil); r.Status != 404 {
		t.Fatalf("B can't open A's file: %d", r.Status)
	}

	// An unknown number becomes a new lead with the chat on it.
	stranger := waValue("111000111", []any{map[string]any{"from": "919800011122", "id": "wamid.in3", "timestamp": nowTS(), "type": "text", "text": map[string]any{"body": "Price of Glamour?"}}}, nil)
	stranger["entry"].([]any)[0].(map[string]any)["changes"].([]any)[0].(map[string]any)["value"].(map[string]any)["contacts"] = []any{map[string]any{"wa_id": "919800011122", "profile": map[string]any{"name": "Kavin"}}}
	waHook(t, secret, stranger, true)
	leads := call(t, "GET", a+"/crm/leads?q=Kavin", bossA, nil).list("data")
	if len(leads) != 1 {
		t.Fatalf("a new lead for the unknown number: %d", len(leads))
	}
	if m := chat(bossA, a, "leads", leads[0].(map[string]any)["id"].(string)).list("messages"); len(m) != 1 {
		t.Fatalf("the new lead shows its message: %v", m)
	}

	// Not on WhatsApp: a failed delivery with 131026 says so.
	l2 := create(t, bossA, wsA, "leads", map[string]any{"lastName": "No WhatsApp", "mobile": "9000000009"})
	want(t, call(t, "POST", a+"/crm/leads/"+l2+"/whatsapp", bossA, map[string]any{"template": "hello_world"}), 201, "template to a number without WhatsApp")
	last := fake.last()
	fake.mu.Lock()
	wamid := fmt.Sprintf("wamid.out%d", fake.n)
	fake.mu.Unlock()
	_ = last
	waHook(t, secret, waValue("111000111", nil, []any{map[string]any{"id": wamid, "status": "failed", "recipient_id": "919000000009", "errors": []any{map[string]any{"code": 131026, "title": "Message undeliverable"}}}}), true)
	if c := chat(bossA, a, "leads", l2); c.at("notOnWhatsApp") != true {
		t.Fatalf("shows Not on WhatsApp: %s", c.Raw)
	}

	// Staff can't connect or disconnect; disconnecting stops the chat.
	want(t, call(t, "POST", a+"/whatsapp/disconnect", bossA, nil), 200, "disconnect")
	if c := chat(bossA, a, "leads", lead); c.at("connected") != false || len(c.list("messages")) == 0 {
		t.Fatalf("disconnected, history kept: %s", truncate(c.Raw, 200))
	}
	mustRefuse(t, "send after disconnect", call(t, "POST", a+"/crm/leads/"+lead+"/whatsapp", bossA, map[string]any{"text": "hello"}), "message")
	if s := waHook(t, secret, waValue("111000111", []any{map[string]any{"from": "917094310122", "id": "wamid.in9", "type": "text", "text": map[string]any{"body": "late"}}}, nil), true); s != 200 {
		t.Fatalf("messages for a disconnected number are acknowledged and dropped: %d", s)
	}
}

func nowTS() string { return fmt.Sprint(time.Now().Unix()) }
