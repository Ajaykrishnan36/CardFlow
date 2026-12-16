package identity

import (
	"context"
	"net/http"
	"regexp"
	"strings"
	"time"

	"cardflow-backend/internal/crm/shared"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// One sign-in per kind of device (D-208). A person may be signed in on one computer
// browser, one phone browser, one phone app and one tablet at the same time. Signing in on
// a second device of a kind they already use puts the new sign-in on hold: it can do
// nothing until the person chooses "Sign out there and continue here" (the other device is
// signed out) or cancels. Signing in again on the same device (same device id) simply
// replaces its old sign-in. The owner console isn't limited.

const (
	DeviceComputer  = "computer"
	DevicePhoneWeb  = "phone_browser"
	DevicePhoneApp  = "phone_app"
	DeviceTablet    = "tablet"
	DeviceIDHeader  = "X-Device-Id"
	DeviceKindHint  = "X-Device-Kind"
	revokedReplaced = "replaced" // signed out because the person signed in on another device
)

var deviceIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

// deviceKindOf decides the kind of device from how the session travels, the browser's
// user agent and the app's own hint ("tablet" from a big screen, "computer" for an iPad
// that says it is a Mac is corrected by the hint too).
func deviceKindOf(transport, userAgent, hint string) string {
	ua := strings.ToLower(userAgent)
	hint = strings.ToLower(strings.TrimSpace(hint))
	tablet := hint == DeviceTablet || strings.Contains(ua, "ipad") || strings.Contains(ua, "tablet") ||
		(strings.Contains(ua, "android") && !strings.Contains(ua, "mobile"))
	phone := hint == "phone" || strings.Contains(ua, "iphone") || strings.Contains(ua, "ipod") ||
		(strings.Contains(ua, "android") && strings.Contains(ua, "mobile")) || strings.Contains(ua, "mobi")
	switch {
	case tablet && hint != "phone":
		return DeviceTablet
	case transport == "bearer":
		return DevicePhoneApp
	case phone:
		return DevicePhoneWeb
	default:
		return DeviceComputer
	}
}

// deviceLabel names a device the way a person recognises it: "Chrome on Windows".
func deviceLabel(kind, userAgent string) string {
	ua := strings.ToLower(userAgent)
	if kind == DevicePhoneApp {
		if strings.Contains(ua, "iphone") || strings.Contains(ua, "ios") {
			return "Cogniz CRM app on an iPhone"
		}
		return "Cogniz CRM app on an Android phone"
	}
	browser := "A browser"
	switch {
	case strings.Contains(ua, "edg/"):
		browser = "Edge"
	case strings.Contains(ua, "opr/") || strings.Contains(ua, "opera"):
		browser = "Opera"
	case strings.Contains(ua, "samsungbrowser"):
		browser = "Samsung Internet"
	case strings.Contains(ua, "firefox") || strings.Contains(ua, "fxios"):
		browser = "Firefox"
	case strings.Contains(ua, "chrome") || strings.Contains(ua, "crios"):
		browser = "Chrome"
	case strings.Contains(ua, "safari"):
		browser = "Safari"
	}
	system := ""
	switch {
	case strings.Contains(ua, "ipad"):
		system = "an iPad"
	case strings.Contains(ua, "iphone"):
		system = "an iPhone"
	case strings.Contains(ua, "android"):
		if kind == DeviceTablet {
			system = "an Android tablet"
		} else {
			system = "an Android phone"
		}
	case strings.Contains(ua, "windows"):
		system = "Windows"
	case strings.Contains(ua, "mac os") || strings.Contains(ua, "macintosh"):
		system = "a Mac"
	case strings.Contains(ua, "cros"):
		system = "a Chromebook"
	case strings.Contains(ua, "linux"):
		system = "Linux"
	}
	if system == "" {
		return browser
	}
	return browser + " on " + system
}

func deviceKindName(kind string) string {
	switch kind {
	case DevicePhoneApp:
		return "the phone app"
	case DevicePhoneWeb:
		return "a phone browser"
	case DeviceTablet:
		return "a tablet"
	default:
		return "a computer browser"
	}
}

type deviceCtxKey struct{}

type deviceInfo struct{ id, hint string }

// withDevice keeps the device id and kind hint the app sends, for a sign-in to read.
func withDevice(r *http.Request) *http.Request {
	id := strings.TrimSpace(r.Header.Get(DeviceIDHeader))
	if !deviceIDPattern.MatchString(id) {
		id = ""
	}
	hint := strings.TrimSpace(r.Header.Get(DeviceKindHint))
	if len(hint) > 20 {
		hint = ""
	}
	return r.WithContext(context.WithValue(r.Context(), deviceCtxKey{}, deviceInfo{id: id, hint: hint}))
}

func deviceFrom(ctx context.Context) deviceInfo {
	d, _ := ctx.Value(deviceCtxKey{}).(deviceInfo)
	return d
}

// applyDeviceLimit runs right after a new session is stored: an older sign-in on this same
// device is ended, and another device of the same kind puts the new one on hold.
func applyDeviceLimit(ctx context.Context, tx pgx.Tx, sessionID, identityID uuid.UUID, audience, kind, deviceID string) error {
	if _, err := tx.Exec(ctx, `UPDATE crm.sessions SET device_kind = $2, device_id = NULLIF($3, '') WHERE id = $1`, sessionID, kind, deviceID); err != nil {
		return err
	}
	if audience == "owner" {
		return nil
	}
	others, err := liveDevices(ctx, tx, identityID, sessionID, kind)
	if err != nil {
		return err
	}
	hold := false
	for _, o := range others {
		if deviceID != "" && o.deviceID == deviceID {
			if _, err := tx.Exec(ctx, `UPDATE crm.sessions SET revoked_at = now(), revoked_reason = 'same_device' WHERE id = $1 AND revoked_at IS NULL`, o.id); err != nil {
				return err
			}
			continue
		}
		hold = true
	}
	if hold {
		_, err = tx.Exec(ctx, `UPDATE crm.sessions SET device_hold = true WHERE id = $1`, sessionID)
	}
	return err
}

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

type liveDevice struct {
	id         uuid.UUID
	deviceID   string
	kind       string
	userAgent  string
	createdAt  time.Time
	lastSeenAt time.Time
}

// liveDevices lists the person's other signed-in workspace sessions of one kind (sessions
// from before D-208 have no kind stored; it is worked out from their browser).
func liveDevices(ctx context.Context, q querier, identityID, except uuid.UUID, kind string) ([]liveDevice, error) {
	rows, err := q.Query(ctx, `
		SELECT id, COALESCE(device_id, ''), COALESCE(device_kind, ''), COALESCE(user_agent, ''), transport, created_at, last_seen_at
		FROM crm.sessions
		WHERE identity_id = $1 AND id <> $2 AND audience <> 'owner' AND revoked_at IS NULL AND NOT device_hold
		  AND idle_expires_at > now() AND absolute_expires_at > now()`, identityID, except)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []liveDevice{}
	for rows.Next() {
		var d liveDevice
		var transport string
		if err := rows.Scan(&d.id, &d.deviceID, &d.kind, &d.userAgent, &transport, &d.createdAt, &d.lastSeenAt); err != nil {
			return nil, err
		}
		if d.kind == "" {
			d.kind = deviceKindOf(transport, d.userAgent, "")
		}
		if d.kind == kind {
			out = append(out, d)
		}
	}
	return out, rows.Err()
}

// DeviceCheck is what the "already signed in" screen shows.
type DeviceCheck struct {
	Kind     string            `json:"kind"`
	KindName string            `json:"kindName"`
	Here     string            `json:"here"`
	Others   []DeviceCheckItem `json:"others"`
}

type DeviceCheckItem struct {
	Label      string    `json:"label"`
	SignedInAt time.Time `json:"signedInAt"`
	LastSeenAt time.Time `json:"lastSeenAt"`
}

func (s *Service) sessionDevice(ctx context.Context, sess *Session) (kind, ua string, err error) {
	var transport string
	err = s.store.Pool.QueryRow(ctx, `SELECT COALESCE(device_kind, ''), COALESCE(user_agent, ''), transport FROM crm.sessions WHERE id = $1`, sess.ID).Scan(&kind, &ua, &transport)
	if kind == "" {
		kind = deviceKindOf(transport, ua, "")
	}
	return kind, ua, err
}

func (s *Service) handleDeviceCheck(w http.ResponseWriter, r *http.Request) {
	sess := SessionFrom(r.Context())
	kind, ua, err := s.sessionDevice(r.Context(), sess)
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	out := DeviceCheck{Kind: kind, KindName: deviceKindName(kind), Here: deviceLabel(kind, ua), Others: []DeviceCheckItem{}}
	if sess.DeviceHold {
		others, err := liveDevices(r.Context(), s.store.Pool, sess.IdentityID, sess.ID, kind)
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		for _, o := range others {
			out.Others = append(out.Others, DeviceCheckItem{Label: deviceLabel(kind, o.userAgent), SignedInAt: o.createdAt, LastSeenAt: o.lastSeenAt})
		}
	}
	shared.WriteJSON(w, http.StatusOK, out)
}

// handleDeviceChoice: {"action":"replace"} signs the other device of this kind out and lets
// this one in; {"action":"cancel"} ends this sign-in instead.
func (s *Service) handleDeviceChoice(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Action string `json:"action"`
	}
	if err := shared.DecodeJSON(w, r, &in); err != nil {
		shared.WriteError(w, r, err)
		return
	}
	sess := SessionFrom(r.Context())
	ctx := r.Context()
	switch in.Action {
	case "cancel":
		if err := s.Logout(ctx, sess, false, Meta(r)); err != nil {
			shared.WriteError(w, r, err)
			return
		}
		if sess.Transport != "bearer" {
			s.clearSessionCookie(w)
		}
		w.WriteHeader(http.StatusNoContent)
	case "replace":
		kind, _, err := s.sessionDevice(ctx, sess)
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		err = s.store.WithTx(ctx, func(tx pgx.Tx) error {
			others, err := liveDevices(ctx, tx, sess.IdentityID, sess.ID, kind)
			if err != nil {
				return err
			}
			for _, o := range others {
				if _, err := tx.Exec(ctx, `UPDATE crm.sessions SET revoked_at = now(), revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL`, o.id, revokedReplaced); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE crm.sessions SET device_hold = false WHERE id = $1`, sess.ID); err != nil {
				return err
			}
			return shared.WriteAudit(ctx, tx, shared.AuditEvent{
				ActorID: &sess.IdentityID, Action: "auth.device.replaced", EntityType: "identity", EntityID: &sess.IdentityID,
				After: map[string]any{"kind": kind, "signedOut": len(others)}, IP: shared.ClientIP(r), RequestID: Meta(r).RequestID,
			})
		})
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		sess.DeviceHold = false
		me, err := s.Me(ctx, sess)
		if err != nil {
			shared.WriteError(w, r, err)
			return
		}
		shared.WriteJSON(w, http.StatusOK, me)
	default:
		shared.WriteError(w, r, shared.Validation(map[string]string{"action": "Choose replace or cancel."}))
	}
}

// endedReason tells a device why its sign-in stopped working, when it was replaced.
func (s *Service) endedReason(ctx context.Context, token string) string {
	if token == "" || len(token) > 128 {
		return ""
	}
	var reason string
	_ = s.store.Pool.QueryRow(ctx, `SELECT COALESCE(revoked_reason, '') FROM crm.sessions WHERE token_hash = $1`, shared.HashToken(token)).Scan(&reason)
	return reason
}

// afterDeviceCheck puts the "already signed in elsewhere" screen after any two-step
// verification still to do.
func afterDeviceCheck(next string, hold bool) string {
	if hold && next != "/crm/mfa/setup" && next != "/crm/mfa/verify" {
		return "/crm/device-check"
	}
	return next
}

func sessionOnHold(ctx context.Context, q pgx.Tx, token string) bool {
	var hold bool
	_ = q.QueryRow(ctx, `SELECT device_hold FROM crm.sessions WHERE token_hash = $1`, shared.HashToken(token)).Scan(&hold)
	return hold
}

func signedInElsewhere() error {
	return shared.NewError(http.StatusUnauthorized, "signed_in_elsewhere", "You were signed out here because you signed in on another device.")
}
