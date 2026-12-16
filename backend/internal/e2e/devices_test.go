package e2e

import (
	"fmt"
	"testing"
)

// keepThisDevice answers "already signed in elsewhere" with "sign out there and continue
// here", when the sign-in is waiting on it (D-208).
func keepThisDevice(t *testing.T, token string) {
	t.Helper()
	me := call(t, "GET", crmAPI+"/me", token, nil)
	want(t, me, 200, "me")
	if me.str("next") != "/crm/device-check" {
		return
	}
	want(t, call(t, "POST", crmAPI+"/auth/device-check", token, map[string]any{"action": "replace"}), 200, "keep this device")
}

// signInOn signs a phone in from one device (its user agent and its own id) and returns
// the app's token.
func signInOn(t *testing.T, phone, ua, id string) string {
	t.Helper()
	crmMod.Identity().ForgetCodeLimits("+91" + phone)
	phoneSeq++
	clientIP = fmt.Sprintf("10.8.%d.%d", phoneSeq/250, phoneSeq%250+1)
	defer func() { clientIP = "" }()
	h := map[string]string{"User-Agent": ua, "X-Device-Id": id}
	r := callH(t, "POST", crmAPI+"/auth/phone/request", "", map[string]any{"phone": phone}, h)
	want(t, r, 200, "request code")
	v := callH(t, "POST", crmAPI+"/auth/phone/verify", "", map[string]any{"phone": phone, "code": r.str("devCode"), "name": "Device Tester"}, h)
	want(t, v, 200, "verify code")
	return v.str("token")
}

const (
	uaWindows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
	uaApp     = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36"
	uaTablet  = "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)

// One sign-in per kind of device (D-208): a second phone app waits for the person's choice;
// the same device signing in again just replaces its old sign-in; a tablet is its own kind;
// "cancel" ends the new sign-in and leaves the old one alone.
func TestOneSignInPerKindOfDevice(t *testing.T) {
	phone := freshPhone()
	first := signInOn(t, phone, uaApp, "phone-one-0001")
	want(t, call(t, "GET", crmAPI+"/businesses", first, nil), 200, "first phone works")

	// The same phone signing in again: no question, the old sign-in ends quietly.
	again := signInOn(t, phone, uaApp, "phone-one-0001")
	if me := call(t, "GET", crmAPI+"/me", again, nil); me.str("next") == "/crm/device-check" {
		t.Fatalf("the same device must not be asked: %s", truncate(me.Raw, 200))
	}
	if r := call(t, "GET", crmAPI+"/me", first, nil); r.Status != 401 {
		t.Fatalf("the same device's old sign-in should end: %d", r.Status)
	}

	// A tablet is another kind: both stay signed in.
	tablet := signInOn(t, phone, uaTablet, "tablet-0001")
	if me := call(t, "GET", crmAPI+"/me", tablet, nil); me.str("next") == "/crm/device-check" {
		t.Fatalf("a tablet has its own place: %s", truncate(me.Raw, 200))
	}

	// A second phone: it waits, sees which phone is signed in, and can't reach any data.
	second := signInOn(t, phone, uaApp, "phone-two-0002")
	me := call(t, "GET", crmAPI+"/me", second, nil)
	want(t, me, 200, "me on hold")
	if me.str("next") != "/crm/device-check" || len(me.list("memberships")) != 0 {
		t.Fatalf("the second phone should be asked first and see nothing: %s", truncate(me.Raw, 300))
	}
	want(t, call(t, "GET", crmAPI+"/businesses", second, nil), 403, "data while on hold")
	if check := call(t, "GET", crmAPI+"/me", second, nil); check.str("next") != "/crm/device-check" {
		t.Fatalf("next step should be the device check")
	}
	check := call(t, "GET", crmAPI+"/auth/device-check", second, nil)
	want(t, check, 200, "device check")
	if check.str("kind") != "phone_app" || len(check.list("others")) != 1 {
		t.Fatalf("device check should list the other phone: %s", truncate(check.Raw, 300))
	}

	// Cancel: the new sign-in ends, the first phone keeps working.
	want(t, call(t, "POST", crmAPI+"/auth/device-check", second, map[string]any{"action": "cancel"}), 204, "cancel")
	want(t, call(t, "GET", crmAPI+"/businesses", again, nil), 200, "first phone after cancel")

	// Try again and choose this phone: the first one is told it was signed in elsewhere.
	third := signInOn(t, phone, uaApp, "phone-two-0002")
	want(t, call(t, "POST", crmAPI+"/auth/device-check", third, map[string]any{"action": "replace"}), 200, "replace")
	want(t, call(t, "GET", crmAPI+"/businesses", third, nil), 200, "new phone works")
	r := call(t, "GET", crmAPI+"/businesses", again, nil)
	if r.Status != 401 || r.str("code") != "signed_in_elsewhere" {
		t.Fatalf("the old phone should hear it was signed in elsewhere: %d %s", r.Status, truncate(r.Raw, 200))
	}
	want(t, call(t, "GET", crmAPI+"/businesses", tablet, nil), 200, "the tablet is untouched")
}
