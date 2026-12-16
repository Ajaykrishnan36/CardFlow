package identity

import (
	"context"
	"errors"
	"net/http"
	"time"

	"cardflow-backend/internal/crm/shared"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	SessionCookie = "crm_sid"
	CSRFCookie    = "crm_csrf"
	CSRFHeader    = "X-CSRF-Token"

	// The owner console still ends after 30 minutes unused (PRD AUTH-03). Everyone else on a
	// browser stays signed in for a month (D-208, Ajay's call 2026-12-16).
	idlePrivileged   = 30 * time.Minute
	idleStandard     = 30 * 24 * time.Hour
	absoluteLifetime = 30 * 24 * time.Hour
	// The phone app stays signed in until the person signs out (D-208): its session slides
	// with every use and only ends when the app isn't opened for 6 months.
	idleBearer     = 180 * 24 * time.Hour
	absoluteBearer = 5 * 365 * 24 * time.Hour
	// BearerPrefix marks a session token sent as "Authorization: Bearer crms_…".
	BearerPrefix = "crms_"
	// TransportHeader asks sign-in to return a bearer session instead of setting a cookie.
	TransportHeader = "X-Session-Transport"
	// TokenHeader carries a new or rotated bearer token back to a native app.
	TokenHeader    = "X-Session-Token"
	touchInterval  = time.Minute
	maxMFAAttempts = 5
)

// Session is a validated, unexpired, unrevoked session joined with its identity.
type Session struct {
	ID                 uuid.UUID
	IdentityID         uuid.UUID
	Audience           string
	MFARequired        bool
	MFAPassed          bool
	MFAAttempts        int
	RecentAuthAt       *time.Time
	Privileged         bool
	LastSeenAt         time.Time
	IdleExpiresAt      time.Time
	AbsoluteExpiresAt  time.Time
	DisplayName        string
	IsPlatformOwner    bool
	MustChangePassword bool
	// AuthMethod is how the session signed in: password | otp | phone | google | microsoft | linkedin | sso.
	AuthMethod string
	// Transport is how the token travels: cookie (web) or bearer (native app).
	Transport string
	// DeviceHold: another device of the same kind is signed in; this one waits for the
	// person to choose (D-208).
	DeviceHold bool
}

// MFAComplete reports whether the second factor (if any) has been satisfied (D-13).
func (s *Session) MFAComplete() bool { return !s.MFARequired || s.MFAPassed }

// Cleared reports whether the session may see the person's data: second factor done and
// not waiting on the one-device-per-kind choice (D-208).
func (s *Session) Cleared() bool { return s.MFAComplete() && !s.DeviceHold }

// Ready reports whether the session may use the application beyond auth screens.
func (s *Session) Ready() bool { return s.Cleared() && !s.MustChangePassword }

func idleFor(privileged bool) time.Duration {
	if privileged {
		return idlePrivileged
	}
	return idleStandard
}

// idleWindow is how long a session may sit unused, by how it is carried.
func idleWindow(privileged bool, transport string) time.Duration {
	if transport == "bearer" {
		return idleBearer
	}
	return idleFor(privileged)
}

type newSession struct {
	identityID  uuid.UUID
	audience    string
	privileged  bool
	mfaRequired bool
	ip          string
	userAgent   string
	method      string
	transport   string // "" or "cookie" | "bearer"
	deviceID    string // the app's own id for this device (X-Device-Id), if it sent one
	deviceHint  string // the app's own idea of the device: tablet | phone (X-Device-Kind)
}

// createSession stores a fresh session and returns its raw token (only the hash is kept).
func createSession(ctx context.Context, tx pgx.Tx, n newSession) (string, time.Time, error) {
	token, err := shared.RandomToken(32)
	if err != nil {
		return "", time.Time{}, err
	}
	now := time.Now()
	transport := "cookie"
	absolute := now.Add(absoluteLifetime)
	if n.transport == "bearer" {
		transport = "bearer"
		absolute = now.Add(absoluteBearer)
	}
	var id uuid.UUID
	err = tx.QueryRow(ctx, `
		INSERT INTO crm.sessions
			(identity_id, token_hash, audience, privileged, mfa_required, mfa_passed, recent_auth_at,
			 ip, user_agent, idle_expires_at, absolute_expires_at, auth_method, transport)
		VALUES ($1, $2, $3, $4, $5, false, $6, NULLIF($7, '')::inet, NULLIF($8, ''), $9, $10, COALESCE(NULLIF($11, ''), 'password'), $12)
		RETURNING id`,
		n.identityID, shared.HashToken(token), n.audience, n.privileged, n.mfaRequired, now,
		n.ip, truncate(n.userAgent, 400), now.Add(idleWindow(n.privileged && n.audience == "owner", transport)), absolute, n.method, transport).Scan(&id)
	if err != nil {
		return "", time.Time{}, err
	}
	kind := deviceKindOf(transport, n.userAgent, n.deviceHint)
	if err := applyDeviceLimit(ctx, tx, id, n.identityID, n.audience, kind, n.deviceID); err != nil {
		return "", time.Time{}, err
	}
	return token, absolute, nil
}

func (s *Service) lookupSession(ctx context.Context, token string) (*Session, error) {
	if token == "" || len(token) > 128 {
		return nil, nil
	}
	var sess Session
	err := s.store.Pool.QueryRow(ctx, `
		SELECT s.id, s.identity_id, s.audience, s.mfa_required, s.mfa_passed, s.mfa_attempts, s.recent_auth_at,
		       s.privileged, s.last_seen_at, s.idle_expires_at, s.absolute_expires_at,
		       i.display_name, i.is_platform_owner, COALESCE(pc.must_change, false), s.auth_method, s.transport, s.device_hold
		FROM crm.sessions s
		JOIN crm.identities i ON i.id = s.identity_id
		LEFT JOIN crm.password_credentials pc ON pc.identity_id = i.id
		WHERE s.token_hash = $1
		  AND s.revoked_at IS NULL
		  AND s.idle_expires_at > now()
		  AND s.absolute_expires_at > now()
		  AND i.status = 'active'`, shared.HashToken(token)).Scan(
		&sess.ID, &sess.IdentityID, &sess.Audience, &sess.MFARequired, &sess.MFAPassed, &sess.MFAAttempts,
		&sess.RecentAuthAt, &sess.Privileged, &sess.LastSeenAt, &sess.IdleExpiresAt, &sess.AbsoluteExpiresAt,
		&sess.DisplayName, &sess.IsPlatformOwner, &sess.MustChangePassword, &sess.AuthMethod, &sess.Transport, &sess.DeviceHold)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &sess, nil
}

// touchSession slides the idle window, at most once a minute per session.
func (s *Service) touchSession(ctx context.Context, sess *Session) {
	if time.Since(sess.LastSeenAt) < touchInterval {
		return
	}
	idle := time.Now().Add(idleWindow(sess.Privileged && sess.Audience == "owner", sess.Transport))
	if idle.After(sess.AbsoluteExpiresAt) {
		idle = sess.AbsoluteExpiresAt
	}
	_, _ = s.store.Pool.Exec(ctx, `UPDATE crm.sessions SET last_seen_at = now(), idle_expires_at = $2 WHERE id = $1`, sess.ID, idle)
	sess.IdleExpiresAt = idle
}

// rotateToken issues a new token for an existing session (login, privilege change,
// MFA completion — PRD AUTH-03) so a token seen before the change is useless after it.
func rotateToken(ctx context.Context, q shared.Execer, sessionID uuid.UUID) (string, error) {
	token, err := shared.RandomToken(32)
	if err != nil {
		return "", err
	}
	if _, err := q.Exec(ctx, `UPDATE crm.sessions SET token_hash = $2 WHERE id = $1`, sessionID, shared.HashToken(token)); err != nil {
		return "", err
	}
	return token, nil
}

func (s *Service) setSessionCookie(w http.ResponseWriter, token string, expires time.Time) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookie,
		Value:    token,
		Path:     "/",
		Expires:  expires,
		MaxAge:   int(time.Until(expires).Seconds()),
		HttpOnly: true,
		Secure:   s.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Service) clearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookie,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   s.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}
