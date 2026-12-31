// Package crm is Cogniz CRM, a modular monolith living alongside CardFlow in the same
// binary. Everything it owns sits under /api/crm/v1 and the Postgres schema "crm";
// see docs/DECISIONS.md for how and why it differs from the PRD's greenfield layout.
package crm

import (
	"cardflow-backend/internal/crm/billing"
	"cardflow-backend/internal/crm/transfer"
	"context"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"cardflow-backend/internal/crm/connectors/cardflow"
	"cardflow-backend/internal/crm/identity"
	"cardflow-backend/internal/crm/mail"
	"cardflow-backend/internal/crm/platform"
	"cardflow-backend/internal/crm/records"
	"cardflow-backend/internal/crm/seed"
	"cardflow-backend/internal/crm/shared"
	"cardflow-backend/internal/crm/sms"
	"cardflow-backend/internal/crm/store"
	"cardflow-backend/internal/crm/whatsapp"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Module struct {
	cfg            shared.Config
	disabledReason string
	identity       *identity.Service
	platform       *platform.Handler
	records        *records.Handler
	billing        *billing.Service
	cardflow       *cardflow.Connector
	store          *store.Store
	profile        *appProfile
}

// startupTimeout bounds each start-up step. It is generous because a local run uses the
// live database (D-159): from here every statement is a round trip to another continent.
const startupTimeout = 5 * time.Minute

// New prepares the CRM: config, migrations, safety checks and seed. It never returns
// an error that could stop CardFlow — on any problem it returns a module that answers
// 503 crm_disabled and logs why (DECISIONS D-06).
func New(ctx context.Context, pool *pgxpool.Pool, cardflowEnv string) *Module {
	cfg, problems := shared.LoadConfig(cardflowEnv)
	m := &Module{cfg: cfg}

	if pool == nil {
		return m.disable("PostgreSQL is not connected")
	}
	if len(problems) > 0 {
		return m.disable(strings.Join(problems, "; "))
	}

	st := store.New(pool)
	migrateCtx, cancel := context.WithTimeout(ctx, startupTimeout)
	defer cancel()
	if err := st.Migrate(migrateCtx); err != nil {
		return m.disable("migrations failed: " + err.Error())
	}
	if err := seed.CheckProductionSafety(migrateCtx, st, cfg); err != nil {
		return m.disable("production safety check failed: " + err.Error())
	}
	if err := seed.Run(migrateCtx, st, cfg); err != nil {
		return m.disable("seed failed: " + err.Error())
	}

	mailer := mail.New(cfg)
	slog.Info("CRM email", "mode", mailer.Mode(), "from", mailer.From())
	if mailer.Mode() == "smtp" {
		go func() {
			if err := mail.CheckSMTP(cfg); err != nil {
				slog.Error("CRM email: can't reach the SMTP server, so emails won't arrive. Render's free plan blocks SMTP ports; set CRM_BREVO_API_KEY to send over HTTPS instead",
					"host", cfg.SMTPHost, "port", cfg.SMTPPort, "error", err)
			}
		}()
	}
	m.identity = identity.NewService(st, cfg, mailer)
	// Phone sign-in (D-93): the SMS provider comes from the environment; without one, codes
	// can't be sent and sign-in by phone says so instead of pretending.
	// "Production" here is the app's own ENV setting: a server that says ENV=development and
	// DEV_MOCK_SMS=true has asked for on-screen codes explicitly.
	smsSender := sms.New(sms.LoadConfig(cfg.AppName, strings.EqualFold(cardflowEnv, "production")))
	m.identity.SetSMS(smsSender)
	switch smsSender.Mode() {
	case "none":
		slog.Warn("CRM sign-in by phone is off: no SMS provider is configured (set SMS_PROVIDER and its keys)")
	case "preview":
		slog.Warn("CRM sign-in codes are shown on screen instead of being sent by SMS (preview mode). Configure an SMS provider before real use")
	default:
		slog.Info("CRM sign-in codes are sent by SMS", "provider", smsSender.Mode())
	}
	m.store = st
	m.profile = newAppProfile(context.Background(), st)
	m.identity.SetAppProfile(m.profile)
	go backfillAppIdentities(context.Background(), st)
	m.platform = platform.NewHandler(st, cfg, mailer, m.identity)
	// Business URLs and approvals also go by SMS and WhatsApp where a provider is set (D-161).
	wa := whatsapp.New(whatsapp.LoadConfig())
	m.platform.SetMessaging(smsSender, wa)
	if !wa.Ready() {
		slog.Info("CRM WhatsApp notices are off: set WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_TEMPLATE")
	}
	m.records = records.NewHandler(st, cfg, m.platform, recordMailer{mailer})
	// Ad leads the webhook missed are picked up every few minutes (D-212).
	m.records.StartMetaLeads()
	// Members are paid for with Razorpay (D-164).
	m.billing = billing.New(st.Pool, billing.LoadConfig())
	m.records.SetBilling(m.billing)
	m.platform.SetBilling(m.billing)
	// The bell hears about members, first sign-ins and payments too (D-169).
	m.billing.OnPaid(m.records.NotifyPaid)
	m.platform.OnMemberAdded(m.records.NotifyMemberAdded)
	m.identity.OnFirstSignIn(m.records.NotifyFirstSignIn)
	if !m.billing.Config().Ready() {
		slog.Info("CRM billing is off: set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to charge members")
	}
	identity.SetAPIKeyResolver(m.records.ResolveAPIKey)
	records.SetAllowedMethodsHook(identity.AllowedMethods)
	identity.SetMethodPolicy(func(ctx context.Context, code string) ([]string, error) {
		var wsID uuid.UUID
		if err := st.Pool.QueryRow(ctx, `SELECT id FROM crm.workspaces WHERE code = $1`, code).Scan(&wsID); err != nil {
			return nil, nil // unknown product: the sign-in itself fails later
		}
		setup, err := platform.WorkspaceSetup(ctx, st.Pool, wsID)
		if err != nil {
			return nil, err
		}
		lm := setup.LoginMethods
		out := []string{}
		for _, m := range []struct {
			on  bool
			key string
		}{{lm.Password, "password"}, {lm.OTP, "otp"}, {lm.Phone, "phone"}, {lm.Google, "google"}, {lm.Microsoft, "microsoft"}, {lm.LinkedIn, "linkedin"}, {lm.SSO, "sso"}} {
			if m.on {
				out = append(out, m.key)
			}
		}
		return out, nil
	})
	identity.SetSignupPolicy(func(ctx context.Context, code string) (identity.SignupTarget, error) {
		var t identity.SignupTarget
		if err := st.Pool.QueryRow(ctx, `SELECT id, name FROM crm.workspaces WHERE code = $1 AND status = 'active' AND NOT is_platform`, code).
			Scan(&t.WorkspaceID, &t.Name); err != nil {
			return t, nil // unknown product: not open for sign-up
		}
		setup, err := platform.WorkspaceSetup(ctx, st.Pool, t.WorkspaceID)
		if err != nil {
			return t, err
		}
		t.Allowed = setup.SelfRegistration
		return t, nil
	})
	identity.SetInvitePolicy(func(ctx context.Context, token string) (identity.SignupTarget, error) {
		t := identity.SignupTarget{Invite: true}
		var status string
		err := st.Pool.QueryRow(ctx, `SELECT w.id, w.name, w.code, l.domains, l.role_key, l.status FROM crm.invite_links l
			JOIN crm.workspaces w ON w.id = l.workspace_id WHERE l.token_hash = $1 AND w.status = 'active' AND NOT w.is_platform`, shared.HashToken(token)).
			Scan(&t.WorkspaceID, &t.Name, &t.Code, &t.Domains, &t.RoleKey, &status)
		if err != nil {
			return t, nil // unknown link: not allowed
		}
		t.Allowed = status == "active" && len(t.Domains) > 0 && t.RoleKey != "SUPER_ADMIN"
		return t, nil
	})
	// Self-serve (D-94): the standard setup every customer business runs on, and the
	// owner's switch for whether people may create a business.
	if _, err := platform.EnsureStandardSetup(context.Background(), st.Pool); err != nil {
		return m.disable("standard CRM setup failed: " + err.Error())
	}
	identity.SetSelfServePolicy(func(ctx context.Context) bool { return platform.SelfServe(ctx, st.Pool).Enabled })
	// Standard and custom objects (D-45): seed, create their views, load the catalog.
	objCtx, cancelObj := context.WithTimeout(context.Background(), startupTimeout)
	err := m.records.LoadObjects(objCtx)
	cancelObj()
	if err != nil {
		return m.disable("objects failed to load: " + err.Error())
	}
	// Roles form a hierarchy; move what roles used to grant into permission sets (D-48, once).
	roleCtx, cancelRoles := context.WithTimeout(context.Background(), startupTimeout)
	err = platform.MigrateRoles(roleCtx, st.Pool)
	cancelRoles()
	if err != nil {
		return m.disable("role hierarchy migration failed: " + err.Error())
	}
	firmCtx, cancelFirm := context.WithTimeout(context.Background(), startupTimeout)
	if err := platform.MigrateLegalFirms(firmCtx, st.Pool); err != nil {
		slog.Warn("crm: law firms not given their roles", "error", err)
	}
	cancelFirm()
	// Every business its own generated address (D-158), its six digits keyed with the server's
	// secret (D-165); a problem here never stops the CRM.
	platform.SetCodeKey(m.cfg.EncryptionKey)
	addrCtx, cancelAddr := context.WithTimeout(context.Background(), startupTimeout)
	if err := platform.MigrateApplicationLeads(addrCtx, st.Pool); err != nil {
		slog.Warn("crm: sign-up leads not given the lead form's keys", "error", err)
	}
	if err := platform.MigrateBusinessAddresses(addrCtx, st.Pool); err != nil {
		slog.Error("giving businesses their own addresses failed", "err", err)
	}
	cancelAddr()
	// Connected app: Business Card Snap (CardFlow) users, sign-ins and support tickets (D-36).
	// The owner's one-time clean-up of test businesses (D-129) comes first: it also retires the connector.
	cleanCtx, cancelClean := context.WithTimeout(context.Background(), startupTimeout)
	m.RetireTestWorkspaces(cleanCtx)
	cancelClean()
	if m.connectorEnabled(context.Background()) {
		m.cardflow = cardflow.New(st, cfg, m.platform)
		m.records.Extend(m.cardflow.Extension())
		m.cardflow.Start(context.Background())
	}
	// Events, webhooks, workflows, campaigns and mailbox sync (D-55): sleeps until there's work.
	m.records.StartWorker(context.Background())
	// Time-based checks (D-115, D-116): SLA clocks, contracts running out, invoices past due.
	if os.Getenv("CRM_SWEEPS") != "off" {
		m.records.StartSweeps(context.Background())
	}
	// Invoices marked paid before payments existed get a payment record (once).
	go m.records.BackfillOpeningPayments(context.Background())
	go m.records.BackfillRefunds(context.Background())
	go m.records.BackfillTerritories(context.Background())
	go m.records.BackfillFiles(context.Background())
	slog.Info("CRM module ready", "env", cfg.AppEnv, "base_url", cfg.BaseURL)
	return m
}

// Identity is the unified identity service, or nil while the CRM is disabled.
// Sweep runs one pass of the time-based checks now (tests, and an operator who doesn't want to wait).
func (m *Module) Sweep(ctx context.Context) {
	if m.records != nil {
		m.records.Sweep(ctx)
	}
}

// Billing is the per-member charging (D-164); nil while the module is off.
func (m *Module) Billing() *billing.Service {
	if m == nil || m.disabledReason != "" {
		return nil
	}
	return m.billing
}

// SetFileStore sends CRM file bytes to a bucket (encrypted) instead of the database (D-188).
func (m *Module) SetFileStore(fs records.FileStore) {
	if m.records != nil {
		m.records.SetFileStore(fs)
	}
}

func (m *Module) Identity() *identity.Service {
	if m == nil || m.disabledReason != "" {
		return nil
	}
	return m.identity
}

func (m *Module) disable(reason string) *Module {
	m.disabledReason = reason
	slog.Error("CRM module disabled — CardFlow keeps running", "reason", reason, "env", m.cfg.AppEnv)
	return m
}

// Mount registers every CRM API route under /api/crm/v1.
func (m *Module) Mount(r chi.Router) {
	r.Route("/api/crm/v1", func(r chi.Router) {
		r.Use(securityHeaders)
		if m.disabledReason != "" {
			r.HandleFunc("/*", func(w http.ResponseWriter, req *http.Request) {
				shared.WriteError(w, req, shared.ServiceUnavailable("crm_disabled", "The CRM is temporarily unavailable."))
			})
			return
		}
		r.Use(m.identity.CSRF)
		r.Use(m.identity.LoadSession)

		r.Get("/healthz", func(w http.ResponseWriter, _ *http.Request) {
			shared.WriteJSON(w, http.StatusOK, map[string]string{"status": "ok", "app": m.cfg.AppName})
		})
		m.identity.Routes(r)
		m.platform.Routes(r)
		m.platform.SelfServeRoutes(r)
		m.billing.PublicRoutes(r)
		r.Group(func(r chi.Router) {
			r.Use(identity.RequireOwner)
			m.billing.OwnerRoutes(r)
			m.records.OwnerRoutes(r)
		})
		m.records.Routes(r)
		m.records.PublicRoutes(r)
		if m.store != nil {
			// One-time database move (D-200): only while CRM_TRANSFER_TOKEN is set.
			(&transfer.Importer{Pool: m.store.Pool, Key: m.cfg.EncryptionKey, OwnerEmail: m.cfg.OwnerEmail, AfterApply: func() {
				slog.Warn("crm transfer: restarting so the new data is loaded fresh")
				os.Exit(0)
			}}).Routes(r)
		}
		m.platform.PublicTenantRoutes(r)
		m.platform.RegisterRoutes(r)
		r.Get("/oauth/{provider}/callback", m.oauthCallback)
		r.Get("/oauth/providers", m.oauthProviders)
		m.samlRoutes(r)
		if m.cardflow != nil {
			r.Group(func(r chi.Router) {
				r.Use(identity.RequireOwner)
				m.cardflow.OwnerRoutes(r)
			})
		}

		r.NotFound(func(w http.ResponseWriter, req *http.Request) {
			shared.WriteError(w, req, shared.NotFound("route_not_found"))
		})
	})
}

// recordMailer lets the record engine send its own HTML emails.
type recordMailer struct{ m mail.Mailer }

func (r recordMailer) SendHTML(ctx context.Context, to, subject, html, text string, o records.MailOptions) error {
	return r.m.Send(ctx, mail.Message{To: to, Subject: subject, HTML: html, Text: text, FromName: o.FromName, ReplyTo: o.ReplyTo, Headers: o.Headers})
}
func (r recordMailer) From() string { return r.m.From() }

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		next.ServeHTTP(w, r)
	})
}

// BackfillFiles brings files saved before live links up to date (D-199); it also runs at start.
func (m *Module) BackfillFiles(ctx context.Context) {
	if m.records != nil {
		m.records.BackfillFiles(ctx)
	}
}
