# Cogniz CRM — Decisions & Status

Source of truth: "Cogniz CRM Core (formerly Ajay's CRM) — End-to-End PRD (React + Go + PostgreSQL)" (58 pages, 25 Sep 2026).
This file records every place the implementation deviates from, or fills a gap in, the PRD
(PRD §0: "choose the simplest secure option … write it down in docs/DECISIONS.md, and continue").

## Milestone status

| Milestone | Status | Notes |
|-----------|--------|-------|
| M0 Foundation | done (adapted) | Module + schema + migrations + router mount; React shell, design system, router, API client, i18n. Not done: docker-compose/Makefile/CI/OpenAPI codegen (see D-03/D-04 — this repo's existing tooling is used instead) |
| M1 Identity | done | Password login (owner + workspace audience), sessions (idle/absolute, rotation), CSRF, lockout, TOTP MFA + recovery codes (replay-protected), forgot/reset/change password, new-device email, /me, /me/sessions, /capabilities, seed, production guard. Verified in browser + curl + Go unit tests |
| M2 Platform | done (except /select-workspace) | Products (list, 6-step wizard with draft save per step, versions, publish/archive/restore, impact note), customer workspaces (provision wizard, idempotent — OWN-02; suspend; product assignment + version upgrade; invite/resend/revoke), owner dashboard with 6 clickable KPIs, Users & Access (list, detail, edit, reset link, sign-out-all, MFA reset, membership role/status), audit log |
| M3 CRM (platform slice) | started | Platform CRM for the owner: leads, accounts, contacts on a metadata-driven record engine (list/detail/inline edit/optimistic concurrency), Salesforce-style default layouts, page layout editor (hide/show, sections, highlights, drag & drop), custom fields, lead → account + contact conversion with optional workspace + Super Admin invitation, /accept-invite. Not yet: CRM modules inside customer workspaces, policy engine, RLS, opportunities |
| M3 Access | started | Editable + custom roles, delegated admin within own access (PERM-03), permission sets, effective access with sources, product gating, member workspace app at /crm/w/:ws with enforcement, give-login (invite or temporary password). Not yet: field-level security, deny rules, RLS, workspace Super Admins managing their own users |
| M4–M10 | not started | |

### Verified on 2026-09-25
- Desktop (1440×900), tablet (768), mobile (375), light + dark, owner console.
- Deep link → login → MFA → back to the deep link; wrong password; empty-field validation;
  lockout at 5; forgot → console email → reset → login banner; Super Admin gets 403 on owner API
  and "no access" in the UI; unbuilt nav items show a "coming soon" page.
- CardFlow at `/` unaffected: no CRM CSS/root/viewport change; CRM initial JS ≈ 193 KB gzip.

## Hosting constraints (why this differs from the PRD's greenfield monorepo)

The CRM is built **inside the existing CardFlow repository**, which is live (Vercel web, Render Go API,
Neon Postgres, Capacitor iOS/Android). Hard rule from the owner: do not touch CardFlow code.

- **D-01 Folder layout.** Frontend: `frontend/src/crm/**`. Backend: `backend/internal/crm/**`.
  Shared files are only touched additively: `frontend/webpack.config.js`, `frontend/babel.config.js`,
  `frontend/package.json`, `frontend/vercel.json`, `backend/cmd/api/main.go` (one `Mount` call),
  `backend/go.mod`. No CardFlow component, screen, handler or table is modified.
- **D-02 Routes.** SPA routes live under `/crm/*` (entry: `/crm/login`). API lives under
  `/api/crm/v1/*` instead of the PRD's `/api/v1/*`, because CardFlow already owns `/api/v1`.
- **D-03 Frontend stack.** CardFlow is React Native Web + webpack (JS). The CRM keeps the same
  webpack build but adds TypeScript (babel `preset-typescript`, `tsc --noEmit` for types), Tailwind 3
  (postcss-loader, config scoped to `src/crm`), React Router 6, TanStack Query 5. A tiny new entry
  (`src/entry.js`) lazy-loads either the untouched CardFlow `src/index.js` or the CRM, so neither
  app downloads the other's code. PRD asks for Vite + pnpm workspaces; switching CardFlow's build
  tool would violate D-01, so webpack stays.
- **D-04 Database.** Same Postgres database as CardFlow, but every CRM object lives in schema `crm`
  so no CardFlow table can collide or be touched. Migrations are embedded SQL files run in order at
  API start-up and tracked in `crm.schema_migrations` (goose-compatible numbering, no new CLI tool on
  Render's free tier).
- **D-05 Same-origin cookies.** Session and CSRF cookies are named `crm_sid` / `crm_csrf` (PRD:
  `sid` / `csrf`) to avoid clashing with anything else on the shared origin. Web on Vercel reaches
  the API through a Vercel rewrite of `/api/crm/*` to Render, so cookies stay first-party.
  Local dev: webpack-dev-server proxies `/api/crm` to `:8080`.
- **D-06 Failure isolation.** If CRM configuration is unsafe in production (demo seed enabled,
  demo credential present, or no encryption key), the CRM module does **not** crash the process
  (that would take CardFlow down); it mounts a stub that answers every `/api/crm/*` call with
  `503 crm_disabled` and logs the reason. PRD says "refuses to start" — scoped to the CRM module.

## Security / identity

- **D-10 Environment.** `CRM_APP_ENV` (local|dev|staging|production). Default: `production` when
  CardFlow's `ENV=production`, otherwise `local`.
- **D-11 MFA enforcement.** Required for privileged identities (platform owner, Super Admin, Admin)
  in dev/staging/production; optional in `local` (PRD §13.5: "MFA optional only in local").
  Anyone who has enrolled MFA is always challenged.
- **D-12 Unified login.** `/crm/login` accepts both workspace members and the platform owner (the
  server resolves the role; no role selector). `/crm/owner/login` is the dedicated owner console
  (audience=owner rejects non-owners with the same generic error).
- **D-13 Two-step session.** Password success creates a session with `mfa_required=true,
  mfa_passed=false`; it can only call `/me`, MFA endpoints and logout until MFA passes, then the
  token rotates. Column `sessions.mfa_required` is an addition to PRD §13.2.
- **D-14 Enumeration-safe lockout.** 5 failures lock for 15 min per identity (DB) *and* per
  normalised identifier string (memory), so unknown and known identifiers behave identically.
  Locked / rate-limited responses are `429 too_many_attempts` for both.
- **D-15 CSRF on login too.** Every non-GET under `/api/crm/v1` needs `X-CSRF-Token` equal to the
  `crm_csrf` cookie; the cookie is issued on any response that lacks it (client calls
  `GET /auth/csrf` first).
- **D-16 Mail.** `console` mailer (logs the full message, including reset links) unless
  `CRM_SMTP_HOST` is set. PRD uses Mailpit locally; not installed here.
- **D-17 Production owner bootstrap.** Render free tier has no shell, so `cmd/seed --owner` is
  replaced by env: `CRM_OWNER_EMAIL` + `CRM_OWNER_BOOTSTRAP_PASSWORD` create the owner once with
  `must_change=true`; the password must be changed and MFA enrolled at first login.
- **D-18 Encryption key.** `CRM_ENCRYPTION_KEY_BASE64` (32 bytes, AES-256-GCM) encrypts TOTP
  secrets. Local falls back to a fixed, documented dev key; production without it → D-06.
- **D-19 RLS timing.** Identity/platform tables are global (PRD). Row-level security arrives in M3
  together with the tenant tables and the tenant transaction helper. Note: locally the app connects
  as a Postgres superuser, which bypasses RLS — M3 must add a non-superuser test role for the
  isolation suite. Neon cannot grant `BYPASSRLS`, so owner operations will use a transaction-local
  `app.owner_ops` flag checked by the policies instead of a separate DB role.
- **D-20 Async work.** No River worker yet (nothing needs it in M0–M2); `outbox_events` exists and
  is written in the same transaction as audits from M3 on.

## Platform CRM (M2/M3 slice, 25 Sep 2026)

- **D-21 Platform CRM first.** The owner asked for Salesforce-like leads → convert → account → login before
  the M3 policy engine exists. Records live in the *platform workspace* and are owner-only
  (`/api/crm/v1/platform/crm/*`). The engine (`internal/crm/records`) is written against a workspace id, so
  customer workspaces reuse it once M3 adds the policy engine, RLS and workspace-scoped routes.
- **D-22 Lead product.** PRD `leads.product_id` references `workspace_products`; platform leads are about a
  global product the prospect is interested in, so `product_id` references `products` and is nullable.
- **D-23 Contact → account.** `contacts.account_id` holds the primary account instead of the PRD's
  `account_contacts` join table (added when multi-account contacts are needed).
- **D-24 Standard vs custom fields.** Standard fields are typed columns declared once in `records/spec.go`
  (key, column, type, options); custom fields are rows in `crm.field_definitions` with values in the record's
  `custom` jsonb. Archiving a custom field keeps its values, so reviving the key restores them. Instead of the
  PRD's `object_definitions` table, objects are keyed by `object_key` until custom objects arrive (M5).
- **D-25 Layouts.** One published layout per object (`crm.layouts`), `{highlights (≤6), sections[{id,title,
  columns,fields}]}`. A field not placed in a section is hidden. Defaults place the maximum set of standard
  fields (Salesforce "Lead/Account/Contact information, Address, Description, System" sections); "Reset to
  default" deletes the row. Role-specific layouts come with the policy engine.
- **D-26 Conversion + access.** Convert creates the account (`A-000001`), optional contact (`C-000001`), marks
  the lead converted (kept, read-only status) and writes `lead_conversions` — in one transaction, idempotent
  via `Idempotency-Key`. "Give a login" additionally provisions a customer workspace and invites the lead as
  its Super Admin; access only starts when the invitation is accepted (PRD CRM-01/02). Custom values carry
  over when the target object has a custom field with the same key.
- **D-27 Local invitation/reset links.** Like CardFlow's on-screen OTP in development, `devAcceptUrl` /
  `devResetUrl` are returned only when `CRM_APP_ENV` is local/dev; production only emails them.
- **D-28 Accept-invite errors.** A wrong existing password on `/invitations/accept` is `422 fieldErrors.password`
  (not 401), so the SPA doesn't treat an anonymous form error as an expired session.

## Access control (M3 slice, 25 Sep 2026)

- **D-29 Permission sets per workspace.** `crm.permission_sets` (+ description, timestamps) belong to one
  workspace; the owner manages them for every workspace, including their own platform team. Rules shape:
  `{objects: {lead|account|contact: [read,create,update,delete,convert,export]}, rows: {obj: {scope: own|workspace}},
  capabilities: [dashboard.view, metadata.manage]}`. Any action implies read; unknown keys are dropped (`access.Normalize`).
- **D-30 Effective access = role ∪ permission sets, gated by products.** System-role rules live in code
  (`access.SystemRoles`), not in `roles.base_rules`, so fixes reach existing workspaces. END_USER grants nothing,
  so "End user + permission sets" gives exactly the chosen access. Broadest row scope wins. An object is usable
  only if one of the member's products (pinned product version → `modules`) enables it; the platform workspace
  has no products and all CRM modules. No deny rules yet.
- **D-31 Enforcement.** The same record engine is mounted at `/platform/…` (owner, everything) and `/w/{code}/…`
  (members). Every request recomputes access from the DB (no caching), checks the action, and applies own-scope
  filters to lists, details, updates, deletes, related lists, dashboard and lookups. Members can't give logins or
  provision workspaces. `/capabilities` and `/w/{code}/context` build the sidebar from the same result.
- **D-32 Giving a login.** From a lead/account/contact, the Users page, or the convert dialog: pick workspace
  (platform team / existing / new), role, products, permission sets, and either an invitation (72 h) or a
  temporary password (`must_change=true`, active immediately). Existing passwords are never overwritten;
  permission sets on an invitation are applied when it is accepted.
- **D-33 No secrets in custom fields.** Custom fields whose label/key looks like a password/PIN/OTP/secret are
  rejected; values would be readable by anyone who can open the record.

- **D-34 Editable and custom roles.** Roles are per workspace. Built-in roles keep following the code defaults
  until edited (`roles.customized`), then use their stored rules; "Reset to default" clears that. Built-in roles
  can't be renamed or deleted. Custom roles get an upper-snake key from their name and rank 60 (80 — privileged,
  MFA outside local — when they carry an admin capability). Deleting a role in use → 409 `role_in_use`.
- **D-35 Delegated administration (PERM-03).** Capabilities `access.manage` (roles & permission sets) and
  `members.manage` (users) let a member administer their own workspace at `/w/{code}/admin/*`. Every grant —
  role rules, permission sets, row scope, capabilities, products — must be within the caller's own effective access
  (`access.Exceeds`), else 403 `exceeds_your_access` naming each offending grant. They can't edit themselves, the
  platform owner, anyone whose access exceeds theirs, or a role/set that already exceeds theirs. Built-in roles don't
  include these capabilities by default; the owner grants them (owner's instruction, 28 Sep 2026).

## Connected app: Business Card Snap / CardFlow (28 Sep 2026)

- **D-36 Connector, not code hooks.** `internal/crm/connectors/cardflow` reads the app's tables every 5 s
  (`public.users`, `public.support_tickets`) with a watermark in `crm.connector_state`. On first start it creates the
  product `business_card_snap` (v1), the customer workspace `business-card-snap`, app custom fields (accounts:
  plan, subscribed, last app sign-in, saved cards…) and an "App profile" layout section. Each app user becomes a lead
  (source `app_signup`) converted at once into an individual account + contact, linked in `crm.external_links`; the
  app is the source of truth for the synced profile fields. Sign-ins (`users.last_login_at` moving) and tickets become
  `crm.activities` (deduplicated). App admins (`role = admin`, with an email) get a Super Admin invitation; that
  workspace's Super Admin role includes all capabilities ("give all access"). Disable with `CRM_CARDFLOW_SYNC=false`.
- **D-37 Support tickets persisted in the app.** They were in-memory in `internal/support` (lost on restart). The one
  change to CardFlow code: migration `012_support_tickets.sql` + the handler now reads/writes that table (same API and
  JSON; in-memory fallback only without a database; the two hard-coded sample tickets are no longer shown). The CRM
  answers tickets by writing `admin_reply`/`status` back, so the app user sees the reply immediately. New catalog object
  `ticket` (read, update = reply); the Support nav item appears only in workspaces with a connected source.
- **D-38 Owner enters workspaces.** The platform owner can open any `/w/{code}` with full access; each context load is
  audited (`workspace.entered`), and the UI shows an owner banner.
- **D-39 Owner lists span workspaces.** `/platform/crm/{object}` defaults to every workspace (`?workspace=all|platform|<code>`),
  returns per-workspace counts, and tags each row with its workspace; customer-workspace rows open in `/crm/w/{code}` with that
  workspace's layout and fields. Dashboard lead/account totals count all workspaces. The owner's "Support" opens the connected
  app's tickets.
- **D-40 Email.** SMTP via `CRM_SMTP_*` (Gmail app password works; spaces are stripped). Emails are multipart text + HTML
  from one table-based, inline-styled template; animation and dark mode are progressive enhancements (Apple Mail/iOS play
  them; Gmail/Outlook show the static version). Links always use `CRM_BASE_URL` (live default
  `https://card-flow-kappa.vercel.app`). Owner can check the setup at `GET /platform/email` and `POST /platform/email/test`.
- **D-41 Email sign-in codes + magic link (AUTH-02).** `POST /auth/otp/request` emails a 6-digit code (10 min, 5 attempts,
  single use, stored hashed in `crm.otp_challenges`) with a one-click link to `/crm/login?method=code&email=…&code=…`;
  `POST /auth/otp/verify` then runs the same post-first-factor checks as a password sign-in (`finishSignIn`: status,
  workspace access, MFA, device alert, audit). The dev code is returned only in local/dev when email goes to the log.
- **D-42 Explicit "no account found" (owner decision).** Code requests and password resets now say plainly when no active
  account uses the address (422 `account_not_found` on `identifier`; 403 `account_suspended`), replacing the generic
  "if an account exists" reply. This trades account-enumeration resistance for clarity; the per-IP and per-address rate
  limits stay. The UI shows the error under the field with a shake and a toast, a success toast naming the address, a
  10-minute expiry countdown and a 2-minute resend timer.
- **D-43 Email over HTTPS (Brevo).** Render's free plan blocks outbound SMTP (25/465/587), so Gmail SMTP times out
  there. `CRM_BREVO_API_KEY` switches the mailer to Brevo's HTTPS API (sender = `CRM_SMTP_FROM`, verified in Brevo);
  otherwise SMTP, otherwise the console. Startup logs an error when the SMTP server can't be reached, and
  `GET /platform/email` reports `reachable`. Sign-in codes and password resets are sent before responding, so a
  failed send returns 502 `email_failed` instead of a false "sent".
- **D-44 The connected app's data, edited in place.** Business Card Snap users, business listings and saved cards are
  read from and written to the app's own tables (no copy): `/w/{code}/app/users|businesses|categories`. Catalog objects
  `app_user` (read, update = edit profile / grant or revoke premium / app role / status, delete) and `app_business`
  (read, update = listing, badge, visibility, delete), in modules `subscriptions` and `directory`, shown only in the
  connected workspace. Grant access writes the same columns as the app's billing (`is_subscribed`,
  `subscription_plan_id`, `subscription_expires_at`; plans 3m/6m/12m/lifetime), so the app unlocks premium at once.
  Deletes are soft, like the app's admin console (admins can't be deleted). Account and contact pages list the person's
  app profile, businesses and saved cards. The app's own admin "Listings Management" is sample data held in memory —
  the CRM shows the real listings. Startup adds the modules to the product and the objects to the workspace's
  customized Super Admin role once (`cardflow:app-objects-v1`); Staff get read only.
- **D-45 Objects as data; the workspace owner has everything.** Beyond leads/accounts/contacts, every object is a
  definition in `crm.object_definitions` (standard ones seeded behind modules: opportunities, tasks, calendar events,
  notes, communications, subscriptions, catalog, support cases; plus the owner's custom objects). Records live in
  `crm.object_records`; each object gets a view `crm.obj_<key>`, so the record engine (list/detail/create/edit, page
  layouts, workspace custom fields, lookups, related lists, REST API `/w/{code}/crm/{key}`) serves them unchanged.
  Definition fields are stored in `custom` jsonb; lookups create related lists on the target record. Owner API:
  `/platform/objects` (create, edit fields/statuses/labels/icon, archive, restore); custom objects are modules of
  their own in Setup → Modules & data. Modules without objects yet (files, forms, submissions, workflows, reports) are
  shown as planned. Super Admin always has every object and capability (users, roles, customize) — its permissions
  can't be edited, and it covers every product of the workspace, including later ones. The owner inside a workspace
  sees that workspace's modules. Publishing a product version upgrades every workspace on it (opt out with
  `upgradeWorkspaces: false`). A product can be created from a workspace and is assigned to it on first publish.
- **D-46 Field access; product API view; owner console stays generic.** Roles and permission sets carry
  `fields: {object: {field: "read"|"hidden"}}`; grants add up, so a field is restricted only when every grant of the
  object restricts it (most open wins). Enforced in the record engine for pages and the REST API alike: hidden fields
  are left out of meta, lists, records, lookups and search; read-only ones reject writes. Required fields and the record
  ID can't be restricted. Delegated admins can't open a field beyond their own access (Exceeds). Owner and Super Admin
  are never restricted; the page-layout editor always sees every field (`?purpose=layout`). Editors load the fields
  from `/platform/workspaces/{id}/fields` and `/w/{code}/access/fields`. Each product has an API tab listing the
  endpoints and fields of every object its modules switch on. Connected-app pages (app users, businesses, support)
  are no longer in the owner sidebar; they live in that app's workspace, with tiles on its dashboard.
- **D-48 Roles are a hierarchy; permission sets grant.** Salesforce model: roles have a parent
  (`roles.parent_role_id`) and only widen record sharing — an "own records" scope covers the member and everyone in
  roles below theirs (`access.IdentitiesBelow`, applied to lists, records, lookups, related lists, dashboards,
  updates, deletes and lead conversion). Roles grant no permissions, except Super Admin (top of the tree, always
  full). Every workspace gets default permission sets "Admin access" and "Staff access" (`system_key`); inviting an
  Admin/Staff without sets gives them the default one. Start-up migration (once, `roles-to-permission-sets-v1`)
  moved each role's former permissions into a permission set assigned to the same members and pending invitations,
  and placed roles in the tree (Super Admin → Admin → Staff → End user; custom roles under Super Admin or Admin).
  Roles can't loop; deleting one moves its children up.
- **D-49 Each app is a project.** "Customer workspaces" are presented as Projects; the owner sidebar drops Products
  and Plans & Billing. A project created without picking a setup gets its own (a product used only by it, published
  v1 with the standard modules); its Setup tab opens that configuration (breadcrumbs lead back to the project).
  Products still exist underneath, so a setup can be shared by several projects. Team and customer logins stay.
- **D-50 Reports & dashboards.** Per project: `crm.reports` (object, filters, group-by with date buckets, measure
  count/sum/avg/min/max, chart bar/line/donut/number/table) and `crm.dashboards` (widgets = report + chart + size).
  A report always runs as the viewer — object permission, field access (D-46) and the role hierarchy (D-48) decide
  what it counts; a report or dashboard can be changed by its creator, the owner or anyone with access.manage.
  Charts are drawn in SVG (no chart library in the shared app bundle).
- **D-51 One business per GSTIN; card businesses are leads.** The first scan (or manual entry) of a card whose
  GSTIN isn't on the app creates an unclaimed business (`businesses.owner_user_id` NULL, `source = 'card'`, draft +
  unlisted, never in search). Later saves link to it: they only fill empty fields and missing card images; name,
  contact phone and GSTIN never change. Each saver keeps their own vault row (`saved_cards.linked_business_id`).
  The connector turns each card business into a Lead (`source card_scan`). When the person whose phone is on the
  card verifies it by OTP, the app assigns them the business (My Business, name pre-filled at onboarding) and the
  connector converts the lead into their account + contact (`lead_conversions.trigger = 'app_claim'`). An owner
  registering the same GSTIN also claims it. The Businesses page shows lead status, saved-by (with who) and card images.
- **D-52 Contact first; accounts are businesses (Salesforce model).** An app sign-up is a lead converted into a
  **contact only** (app profile fields live on the contact). An **account** (kind business) is created when that person
  has a business — registered in the app or claimed from a scanned card — and their contact is linked to it (first
  business = the contact's account). A card lead converts into that business account + the owner's contact. Records
  from before D-52 are kept: personal ("individual") accounts stay, contacts move to their business account.
  Provisioning step 2 is "Product setup": create a new product (opens its 6-step setup right after), use an existing
  one, or skip (standard setup). (Superseded by D-53.)
- **D-53 Products and setups.** In the UI a project (workspace) is now a **Product** — each app you run (e.g.
  Business Card Snap) — and what was called a product is its **Setup** (modules, roles, pipeline, login; shown under
  "Product setup"). "Add new product" is Details → Super Admin → Review and creates the product with no setup
  (`withoutSetup`); the setup is created from its Product setup tab ("New setup" / "Add existing setup") and linked when
  published. Code and API names (workspaces, products) are unchanged.
- **D-54 Filters and saved views.** One filter engine (`records/filter.go`) compiles AND/OR trees (depth ≤ 5, ≤ 50
  conditions) into SQL with bind parameters only; operators depend on the field type (text, number, date with
  relative ranges in the product's time zone, pick-lists "is / is not / is any of", "is me / my team"). Lists, boards,
  calendars, exports, bulk actions, reports, workflows and campaigns all use it. Saved views (table / board /
  calendar, personal or shared) remember filters, sorts, columns and layout; standard shared views are seeded once
  per product and object (e.g. Accounts "Business accounts" / "Personal accounts (older)", nothing deleted).
- **D-55 One write path and an event outbox.** Every record change goes through the service (validation, unique
  checks, history, audit) and writes an event to `crm.outbox_events` in the same transaction. An in-process worker is
  kicked on each change and otherwise sleeps until the next due item — it never polls, so the free Neon database can
  sleep. Events feed live pages (SSE), webhooks, workflows and notifications.
- **D-56 Bulk actions, recycle bin, merge.** Bulk update / delete / restore / permanent delete (≤ 10,000, one
  savepoint per record). Deleting moves records to the recycle bin (who and when); permanent delete clears
  references. Merge keeps one record, re-points links, then moves the duplicates to the recycle bin.
- **D-57 Richer field types.** Rating, address, full name, emails, phones, links, JSON, lookup (one record),
  relations (many records) and files, plus "unique values only" for text, email, phone, URL and number fields.
- **D-58 CSV import and export.** Import maps columns, checks the file first (dry run), then creates, upserts or
  updates, reading labels as people type them. Export writes what the list shows, with readable values.
- **D-59 Timeline and files.** A record's Activity tab merges field history, notes (with @mentions), tasks, events,
  emails and files. Files: 10 MB each, 250 MB per product, served with a sandboxing CSP.
- **D-60 Live updates and notifications.** One SSE stream per page refreshes what changed; mentions, assignments
  and workflow messages become notifications (bell). Favorites pin records and views in the sidebar.
- **D-61 API keys and the public API.** Keys (`crm_<prefix>_<secret>`, stored hashed) belong to one product and act
  with full access or one permission set, 100 requests a minute, only while the product setup has API access on.
  REST is the same API the web app uses; GraphQL and an OpenAPI file are generated from the product's objects.
- **D-62 Webhooks.** Signed (`X-CRM-Signature: sha256=` HMAC of `timestamp.body`), retried for 24 hours, only while
  the product setup has webhooks on; outbound calls refuse private addresses outside local development.
- **D-63 Workflows.** Trigger (record created / changed / deleted, run by hand, schedule, incoming webhook) and
  steps (create / update / upsert / delete / find records, assign by round robin / fewest records / random, email,
  notification, HTTP call, 1-second JavaScript sandbox, wait, if / otherwise, for each, stop). Drafts are published as
  versions; every run keeps a step log. A workflow never triggers itself and chains stop at depth 5. On Render's free
  plan the server sleeps when idle, so a schedule that falls due then runs as soon as it wakes.
- **D-64 Sign-in methods per product.** The product setup lists allowed methods: password, email code, Google,
  Microsoft, LinkedIn, SAML single sign-on. They are enforced at sign-in and when a session opens a product.
  Setups saved before enforcement are read as "password + email code" (the `enforced` marker), and sessions created
  before the method was recorded stay valid — nobody live is locked out. OAuth credentials come from
  `CRM_GOOGLE_*`, `CRM_MICROSOFT_*`, `CRM_LINKEDIN_*` (redirect `<CRM_BASE_URL>/api/crm/v1/oauth/<provider>/callback`).
- **D-65 Email & calendar.** People connect Gmail / Outlook (OAuth) or IMAP. Hourly or on-demand sync stores only
  emails with people already in the CRM (optionally creating contacts), with per-mailbox visibility and a
  blocklist; meetings become Events and events created here go to the calendar.
- **D-66 Email campaigns.** One email to a filtered group of contacts, leads or accounts, merge fields, test send,
  send now or later, unsubscribe link and header, at most 1,000 emails a day per product.
- **D-67 Teams.** Groups of members used by "is me or my team" filters and by workflow assignment.
- **D-68 Sales process drives the pick-lists.** The setup's lead statuses and opportunity stages (with win
  probability) are the Status / Stage options in the product; lead conversion follows the setup (contact only or with
  an account, optional opportunity, "only qualified leads").
- **D-69 Self sign-up.** When the setup allows it, `/crm/signup?product=<code>` creates an account after an email
  code and adds the person as an End user. Otherwise joining is by invitation only.
- **D-70 User types.** Inviting someone can name a user type from the setup; it limits the roles they can get and
  is stored on the membership (`memberships.user_type`).
- **D-71 Names (Salesforce style).** Owner console: *Products* (one per customer), each with a *Product setup*
  whose steps are Details & branding → Objects → Roles & user types → Sales process → Sign-in & integrations →
  Review & publish. The owner sidebar groups Products, Objects and Users & access under *Administration*; the
  dashboard's Products card counts the same rows as the Products page, and the Products list shows each product's
  setup by name and version (no separate setup count). Each product's accent colour is applied inside its workspace. Not built on purpose: extra UI
  languages / right-to-left, AI chat, AI agents, MCP server.
- **D-72 App tickets are Cases.** A connected app's support tickets (Business Card Snap) are mirrored into the
  standard Cases object (custom fields *App ticket ID*, *App category*, *Reply in app*; origin "App"), so every
  product uses the same Cases list, board, record page, reports and workflows. Changing a case's status or its
  "Reply in app" updates the ticket, so the person sees it in the app. The old Support page links now open the case.
  Business Card Snap also gets the standard objects once (opportunities, tasks, calendar, notes, communications,
  catalog, files); the owner can switch any off. The sidebar orders objects the same way in every product.
- **D-73 Apps inside a product (Salesforce App Launcher).** A product can have several apps (setups). The sidebar
  has an app switcher, "All apps" by default (the whole menu); picking one app narrows the menu, the dashboard cards and the accent colour, and the records
  are shared across the product's apps (nothing is split or moved). The choice is kept per product in the browser;
  the server falls back to the first app. Members see only the apps they are given. Owner console: *Administration →
  Apps* lists every app installed in every product, the dashboard's Apps card counts them, and the product page's
  tab is "Apps" (New app / Add existing app / Edit app setup).
- **D-74 Owner console filter.** The owner sidebar has two filters: Product (default "All products"), then App
  (default "All apps", listing only the selected product's apps). The Overview cards, Products, Apps and the
  Leads / Accounts / Contacts lists follow it; the setup checklist always covers the whole platform. Kept in the browser.
- **D-75 Rich text.** A `richtext` field type (TipTap editor: headings, bold/italic/strike, lists, checklists, quotes,
  code, links, images, @mentions). Notes, task comments and the descriptions of opportunities, events and cases use
  it (stored definitions are upgraded from long text on start; old plain values still show as they were). HTML is
  sanitized on the server (bluemonday, safe tags only) and again in the browser (DOMPurify). Images in notes are
  uploaded to the record's Files. Mentions notify the person with a plain-text preview.
- **D-76 Currency per amount; phone country codes.** A currency field keeps its number (so totals, filters and
  reports still work) and stores the amount's currency next to it (`<key>__currency` in the record, returned in
  `values`). The API also accepts `{"amount": 1200, "currency": "USD"}`. No code = the product's currency
  (workspaces.currency, INR by default); list totals and board sums use the product's currency. Phone fields get a
  country calling-code picker and are stored as "+91 98765 43210".
- **D-77 Grouped tables.** A table view can group rows by a pick-list, yes/no, lookup or rating field ("Group rows"),
  saved with the view like other settings. Each group shows its count and up to 50 rows, can be collapsed, and
  "Show all" narrows the list to that value.
- **D-78 Run workflow on a record.** Record pages have a "Run workflow" menu with the active manual workflows for that
  object (only those "everyone can run" for people who don't manage workflows). A workflow with a form asks for its
  answers first; the list's bulk run uses the same flow.
- **D-79 A product's own objects.** People with "Customize page layouts & fields" create objects in their product
  (Settings → Objects & fields), with the same builder the owner uses. Such an object belongs to that product
  (`object_definitions.workspace_id`): only that product's menu, permissions editor and API see it, it's on in every
  one of its apps, and it isn't offered as a module for other setups. Platform-wide objects stay the owner's. The
  owner console lists every object, marking the ones that belong to a product.
- **D-80 Email conversations with Reply.** A record's Emails tab groups its linked emails into conversations: messages
  join when they share a provider thread, when one answers another (In-Reply-To ↔ Message-ID), or when their subjects
  match once "Re:"/"Fwd:" are stripped. Reply (and Reply all) answers the latest incoming message: the email keeps the
  thread, gets "Re: subject", carries In-Reply-To/References, goes into the same Gmail thread or uses Outlook's reply
  when sent from the mailbox that received it. Mailbox sharing rules still apply (subject-only / metadata-only).
  Compose and reply use the rich-text editor; the HTML is sanitized on the server. Additive migration 0013.
- **D-81 Keyboard shortcuts.** "g" then a letter goes to a page (d Dashboard, l Leads, a Accounts, c Contacts,
  o Opportunities, t Tasks, e Calendar, n Notes, s Cases, r Reports, b Dashboards, w Workflows, m Campaigns, p Profile)
  when that page is in the person's menu; "/" opens search, "?" lists the shortcuts. On a record page j / k step to the
  next / previous record of the list the person came from (the list remembers its visible rows for the browser tab),
  with "3 of 25" and arrows beside the breadcrumbs; e starts editing. Shortcuts never fire while typing or in a dialog.
- **D-82 OpenID Connect single sign-on.** A product's SSO is SAML 2.0 or OpenID Connect (one provider per product).
  For OIDC the admin enters the issuer URL, client ID and secret (secret encrypted, never shown again); the CRM reads
  the issuer's discovery document, signs people in with the authorization-code flow plus PKCE, state and nonce (kept in
  a 10-minute encrypted cookie) and checks the ID token's signature against the provider's keys, issuer, audience,
  expiry and nonce; an unverified email is refused. Matching, just-in-time accounts and the role for new people work
  as for SAML. /auth/sso/<code>/start picks the protocol (the old SAML start link keeps working). Sessions now record
  the real sign-in method (it was always stored as "password", so SSO-only products would have refused them).
  Additive migration 0014.
- **D-83 Invite link for company domains.** In Users & access, people who manage access create one shareable link per
  product: the company email domains that may use it (personal services like gmail.com are refused) and the role
  joiners get (never Super admin). Opening /crm/join/<token> asks for a name and work email; an address off those
  domains is refused, and the email is proved with a one-time code before anything is created. A new person gets an
  account; someone who already has an account joins the product without their password changing; a removed or
  suspended membership isn't brought back. The link can be switched off or replaced (the old one stops at once), and
  counts its uses. The token is stored hashed for look-up and encrypted to show it again. Additive migration 0015.
- **D-84 Recycle bin retention (opt-in).** By default deleted records stay in the recycle bin until someone restores
  or deletes them, as before. People who manage access can choose, from the bin, to delete bin items for good 30, 60,
  90, 180 or 365 days after they were deleted (with a warning that it can't be undone). The worker checks at most
  hourly, removes up to 500 records a run through the same path as "Delete permanently" (links cleared, audit entry by
  the system), and skips records still in use. Nothing changes for products that don't opt in. Additive migration 0016.
- **D-85 Setup wizard: statuses/stages out, lead conversion into Objects.** The product setup wizard drops the
  separate "Sales process" step (now five steps: Details & branding → Objects → Roles & user types → Sign-in &
  integrations → Review & publish). Lead statuses and opportunity stages are no longer edited there; every product
  keeps the standard defaults (backend normalize() fills leadStatuses and pipelineStages whenever a config leaves them
  empty, so publish never blocks), and they are edited per object afterwards under Objects → Leads/Opportunities →
  Statuses, the way Twenty edits the Stage field's options. The "Lead conversion" toggles (create contact / create
  opportunity / only qualified) moved onto the Objects step, shown only when the Leads module is on, and appear under
  Objects in the review summary. Old `?step=pipeline` links fall back to the first step. Frontend only, plus the
  normalize() default-fill; no migration.
- **D-86 Owner filter moves from the sidebar into the page.** The owner console's Product and App dropdowns left the
  sidebar (it showed them alongside the Leads page's own product dropdown, which confused people). They now sit in the
  page header: Overview, Products and Apps show Product then App; the App dropdown stays disabled on "All products" and
  lists only the chosen product's apps. Leads, Accounts and Contacts show Product only (records belong to a product,
  not an app) and keep their "Platform CRM" option and per-product counts. The choice is shared: picking a product on
  one page carries to the others. The workspace app (Super Admin, Admin, Staff) is unchanged.
- **D-87 Overview cards open the same filtered list.** Every Overview card now opens a page that shows exactly the
  rows it counted, for the chosen product and app. The Users page follows the Product filter (people with a membership
  in the chosen products) and gains an "Invited" tab (people with a pending, unexpired invitation); the Invitations
  card opens that tab. The Users card counts everyone the Users page lists, the owner included. Checked for all seven
  cards with no filter, one product, a product plus app, and three different products.
- **D-88 One way back to all products.** On Leads, Accounts and Contacts the owner's Product picker moves out of the
  table toolbar to sit above the list, the same place and size as on Overview, Products and Apps. Whenever a product
  (or Platform CRM) is chosen, a "Show all products" button sits next to the picker on every owner page, so a filter
  carried over from another page can be cleared in one click.
- **D-89 App picker on the record lists too.** Leads, Accounts and Contacts now show Product then App, like Overview,
  Products and Apps (this revises D-86's "Product only"). The App list opens once a product is chosen and lists its
  apps. Records belong to the product, not the app, so an app narrows the list the way the Overview counts it: the
  product's records while that app is active in it, none otherwise (`?app=` on the owner list, export and bulk).
- **D-90 Businesses show on the account, not the contact.** A Business Card Snap person's contact shows their app
  profile and saved cards only. Each business they register or claim is its own business account (D-52), and that
  account shows its business listing and the owner's app profile; when the owner's contact sits under another of their
  businesses (a contact keeps one primary account), the account also shows a "Business owner" link to that contact.
  An older personal ("individual") account stands for the person: it shows all their businesses, saved cards and a
  "Contact" link. Its link row moved to the business account when D-52 ran, so the panels find the person through the
  account's stored App user ID (`custom.app_user_id`); contacts use the same fallback.
- **D-91 Support tickets are conversations.** App migration 015 adds `public.support_ticket_messages` (sender user or
  support, author name and role, body, time); the ticket's own message stays the first message, and a reply given
  before this becomes the first support message. In the app the ticket screen is a chat: the person's messages on the
  right as "You", support replies on the left with the replier's name and role, times and avatars, and a box to write
  again (a resolved ticket reopens). The case page shows the same conversation above the details, refreshed every 15
  seconds, with a reply box for anyone who may edit the case; each reply records the sender's name and their role in the
  product (Super Admin, Admin…, or Platform owner). The old "Reply in app" field still works and joins the conversation
  the same way. Opening the conversation asks the connector to sync, so the case follows new app messages.
- **D-92 The app has no admin console.** The in-app admin flow is removed from CardFlow (owner's instruction, 1 Oct
  2026): the seven admin screens, the admin top bar and tabs, the app's admin API calls, the server's `/api/v1/admin/*`
  routes, the `internal/admin` package and the admin-only middleware. The CRM is where the app is managed (app users,
  premium access, businesses, tickets as Cases). An account whose app role is still "admin" simply gets the normal
  user flow. No table or data is dropped; `users.role` keeps its values.
- **Known gap:** the app doesn't record logouts (logout is client-side only), so only sign-ins are logged.

## Unified CRM platform (from 5 Oct 2026)

The app and the CRM become one product: the CRM is the core, business-card scanning is a feature of it
(`CRM_TRANSFORMATION_PLAN.md`). Open decisions in that plan were settled with its recommendations; each is recorded here.

- **D-93 One identity; phone sign-in; sessions for the native app.** `crm.identities` is the only login record.
  Customers sign in with a mobile number and a 6-digit SMS code (`POST /auth/phone/request`, `/auth/phone/verify`):
  hashed in `crm.otp_challenges` (channel `sms`), 10 minutes, 5 attempts, single use; 3 requests per number per 10
  minutes, 10 per day, 20 per IP per hour. The first correct code for a number creates the identity, so sign-up and
  sign-in are one flow. The code is never logged and never returned, except by the *preview* sender, which exists only
  when asked for explicitly: `SMS_PROVIDER=preview` or `DEV_MOCK_SMS=true` outside production, or
  `OTP_PREVIEW_INSECURE=true` anywhere. Providers sit behind `crm/sms.Sender` (MSG91 and Twilio built in); with none
  configured, phone sign-in answers 503 `sms_unavailable` instead of pretending.
  A native app asks for a bearer session (`X-Session-Transport: bearer`): the same `crm.sessions` row as a cookie
  session, sent as `Authorization: Bearer crms_…`, revocable, 30 days idle / 90 days absolute, renewable
  (`POST /auth/session/renew` rotates the token). Bearer requests skip the CSRF check (no cookie is involved).
  A phone session isn't forced into authenticator-app MFA or the 30-minute privileged idle limit (the code proves
  possession); anyone who enrolled MFA is still challenged; the platform owner can't sign in by phone.
  The app's profile row is linked, not moved: `public.users.identity_id`. Existing app users get an identity at
  start-up (idempotent, `source = 'app_backfill'`; the phone counts as proved only if they had signed in before) and
  at sign-in. The app's old endpoints (`/api/v1/auth/otp/*`) now call the same service, so there is one code store and
  one set of limits; they still return the old JWT for app builds in use, plus the unified `session_token`. The app's
  API accepts either token. The old JWT refuses the built-in or a short key in production. Phone sign-in is a method
  in each app's setup (`loginMethods.phone`), on wherever a password or an email code is allowed.

- **D-94 Customers create their own business.** `POST /businesses` (any signed-in person) creates a workspace on the
  platform's one **Standard CRM** setup (`crm.products` key `standard_crm`, ensured at start-up) and makes the creator
  its active Super Admin in the same transaction; no owner involvement, no invitation. The person only types a name:
  the workspace code is derived from it. Limits are platform settings the owner can change
  (`/platform/settings/self-serve`: on/off, businesses per person, default 5), checked under a per-person lock.
  `GET /businesses` lists a person's businesses with their role. A person with no business may sign in (they are sent
  to create one); with self-serve off, joining is by invitation only as before. Workspaces record
  `created_by_identity`, `origin` (`owner` / `self_serve`) and a `profile` (industry, phone, address…); a directory
  listing can be linked as a business's public profile (`public.businesses.workspace_id`). Product and App stay as
  internal configuration; customers never see those words. Migration 0018.
- **D-95 One place builds the server; end-to-end tests.** Route wiring moved from `cmd/api/main.go` to
  `internal/server`, so `internal/e2e` can run the real server against a throwaway database (created and dropped per
  run) and drive it over HTTP. CORS allows only `ALLOWED_ORIGINS` and the native shells in production (any origin
  elsewhere); credentials stay off because the app uses bearer tokens.

- **D-96 Finance on the record engine; dashboard summary.** Income and Expenses are standard objects (module
  `finance`): amount, date, category, payment method, account / contact / opportunity, reference, repeats, notes. They
  get lists, filters, views, import/export, reports and permissions like any object; no separate finance tables.
  The default Staff permission set doesn't include them (Admin and Super Admin do). `GET /w/{code}/dashboard/summary`
  (`range=today|week|month|year|all|custom`, in the business's time zone) returns, for what the caller may read and
  within their record scope: active / new / converted / lost leads, contacts, accounts, open opportunities, pipeline
  and weighted pipeline value, won and lost deals, win rate, tasks due today / overdue / upcoming, upcoming meetings,
  open cases, income, expenses and net income (cancelled entries excluded; totals in the business currency, no
  conversion), plus short lists (follow-ups, recent leads, tasks, meetings, opportunities, contacts). Computed in SQL.
- **D-97 Commerce and knowledge objects.** Standard objects added: price books, quotes, sales orders, invoices,
  purchase orders, line items (one object used by quotes, orders, invoices, opportunities and price books) and
  knowledge articles (`solutions`). Modules `sales_docs`, `knowledge`, `finance`, `cards`. Existing standard objects
  gain fields once (marker `objects:standard-fields-v2`): opportunity pipeline, forecast category, lost reason, price
  book; task repeats and reminder; event attendees, reminder, type; case category, respond-by, closed-on, article;
  communication duration; catalog cost. Calls are Communications with channel Call; meetings are Calendar events.

### D-98 — Business cards are part of the CRM

A scanned card is saved by a member inside one business. `POST /w/{code}/cards/match` looks for the
person among **that business's** leads, contacts and accounts only (last 10 digits of a phone number,
lower-cased email, exact company name for accounts), respects read permission and "own records"
scope, and reports records the caller may not open only as a count (`hidden`). `POST /w/{code}/cards`
saves in one transaction: the card (or an existing `cardId` from the caller's vault), a new lead or
contact (optionally with its account, reusing an account of the same name), or an attachment to an
existing record that only fills empty fields; plus the `crm.card_links` row, a "Business card
scanned" timeline entry, an optional note and follow-up (a lead's next follow-up, otherwise a task).
Creating a lead or contact for a phone/email already in the business answers `409 possible_duplicate`
with the matches unless `allowDuplicate` is sent. `Idempotency-Key` is honoured.

The vault stays in `public.saved_cards` (no second card store); it gains `identity_id` and
`workspace_id`, and `user_id` becomes optional so CRM-only people can keep cards. There is no
separate permission object for cards: a card is visible to the person who saved it and to anyone who
can read a record it is linked to; creating/attaching needs the lead/contact/account permission.
Lead, contact and account pages show a "Business cards" related list.

### D-99 — Web CRM: phone sign-in, "Your businesses", business profile, summary, cards

`/crm/login` opens on a **Mobile** tab (the same number as the app; a new number creates the account
and lands on "Create a business"). `/crm/businesses` lists every business the person belongs to and
creates new ones; the sidebar's business menu always links to it. `GET/PATCH /w/{code}/business` is
the business profile (name, currency, time zone, contact and tax details; editing needs
`access.manage` or `members.manage`). The dashboard shows the D-96 summary with a date range. The
sidebar groups objects by module: CRM, Service, Sales, Finance. `/crm/w/{code}/cards` lists, adds and
converts business cards (D-98). Fast2SMS joins MSG91 and Twilio as an SMS provider
(`SMS_PROVIDER=fast2sms`, `SMS_AUTH_KEY`).

### D-100 — The mobile app is the CRM on a phone

Tabs: **Home · My CRM · Scan · My Cards · Browse**. The app keeps one session token (the unified
`crms_` bearer session, D-93) for both APIs; a token is never invented on the device, sign-out
revokes the session on the server, and a session from before the change is asked to sign in again
before the CRM opens. `CrmContext` holds the person's businesses and the open one (remembered per
device); switching it resets every CRM screen. Home is `/dashboard/summary` with a date range, quick
add and what's due. My CRM lists the modules the member's role allows (the same navigation the web
sidebar uses) with one search across leads, contacts, accounts, deals, tasks and cases. List, record
and form are **one generic implementation driven by `/crm/meta/{object}`** — fields, types, options,
lookups, required and statuses come from the server, so a custom field or object added on the web
appears in the app without a release. Lead conversion, status change, notes, call log, tasks and
meetings for a record are on the record screen. After a scan the app offers "Save to CRM"
(D-98), and a saved card shows what it is linked to. Record creation honours `Idempotency-Key`.
`DEV_MOCK_SMS=true` on a non-production server always previews codes (never calls a provider).

### D-101 — Plans belong to a business; limits are enforced on the server

`crm.plans` (Free · Pro · Business, editable by the owner), `crm.workspace_subscriptions` (one row
per business: plan, status, period end, source), `crm.subscription_events` and
`crm.usage_counters`. A business's plan is resolved in this order: its own live subscription →
a business the owner provisioned (no limits) → the creator holds the app's premium subscription
(Pro for the businesses they created — the app-store subscription stays per account, so nothing
changes in the stores) → the default plan. A lapsed subscription falls back to the default plan and
reports `expired`.

Limits (`members`, `records`, `cardScansPerMonth`; 0 = unlimited) are checked where the thing is
created — `createRecord`, every path that adds a membership (`platform.SeatCheck`), and a new card
scan — and answer `402 plan_limit` with the limit in `details`. Work the system does on its own
(workflows, the app connector) is never blocked. `GET /w/{code}/plan` shows any member the plan,
real usage and the plans on offer; only the platform owner changes plans
(`PUT /platform/plans/{key}`) or a business's subscription (`PUT /platform/subscriptions/{id}`),
both audited.

### D-102 — Add a teammate by mobile number

`POST /w/{code}/admin/members` with a phone and no email adds the person at once: the identity is
found or created by that number, the membership is active, and they get the role's default
permission set (roles are hierarchy positions, D-48). They sign in with a code sent to the number —
no email, password or invitation link. The number counts as verified only after that first sign-in.

### D-103 — Email and password on a phone account

`POST /me/email/request` sends a 6-digit code to an address the signed-in person wants on their
account; `POST /me/email/verify` puts it there once the code is typed back (an address counts only
when verified; it replaces an older address of the same account; one address belongs to one account).
`POST /me/password` sets a password — directly when the account never had one, with the current
password otherwise — and signs other devices out. `/me` reports `emailVerified`, `phoneVerified` and
`hasPassword`. The same account then signs in by mobile code, email code, or email + password.

### D-104 — One sign-in for the whole site

In a browser the session is the CRM's HttpOnly cookie, and the app API (`/api/v1`) accepts it too:
no token is handed to JavaScript. A request that changes data must carry the CSRF token, exactly as
CRM requests do. Native apps keep using the bearer session. The front end has one login
(`/` and `/crm/login` are the same screen: Mobile · Password · Email code); only the owner console has
its own (`/crm/owner/login`).

### D-105 — A business has one public listing

Creating a business also creates its directory listing (`public.businesses`, linked by
`workspace_id`) with its digital card and QR, so it appears in Browse and in the app's "My business"
screens. The directory never shows sample businesses: with no listings, search returns an empty list.
Search works with and without PostGIS (latitude/longitude columns and a great-circle distance).

### D-106 — Fresh start

`CRM_FRESH_START=erase-everything-<label>` on the host erases every customer's data in one
transaction and creates the baseline (see `internal/crm/freshstart.go`). Each value runs once and is
recorded; no API can trigger it. Kept: the platform owner's login, the platform and app-connector
workspaces with their setup, setups, plans, settings, categories. The baseline is one person
(+91 98765 43211) as Super Admin of "Ajay tech" and "Ajay finace", each with its own sample records
and public listing. After a fresh start demo data is never seeded again. Where `CRM_OWNER_EMAIL` is
set and the single owner has another address, the owner's address becomes that one.

### D-107 — One app shell, two layouts, one set of URLs

`src/entry.js` boots one app for every URL. Signed out, `/` and `/crm/login` are the same sign-in.
Signed in, `Shell` (`src/crm/app.tsx`) shows the phone layout (React Native Web, `src/MobileRoot.js`,
mounted in a portal on `<body>` so neither layout's CSS reaches the other) when the screen is under
768px or this is the native app **and** the phone layout has a screen for the address
(`src/navigation/routes.js`); otherwise the desktop CRM, which is responsive. The address bar is the
phone layout's navigation state: `/crm/w/{code}/home`, `/menu`, `/{object}`, `/{object}/{id}`,
`?new=1`, `?edit=1`, `/cards`, `?card=`, `?scan=1`, `/listing`, `/crm/browse`, `/crm/me`. The desktop
routes the same addresses (phone-only ones redirect to the nearest desktop page).

The phone layout keeps no session of its own: in a browser both layouts use the HttpOnly cookie
(D-104), in the native shell both use the bearer token kept by `crm/api/client.ts`. Its old sign-in,
splash and onboarding screens, the mock-driven owner screens and the sample directory data are
removed. An account without an app profile (signed up by email) gets the desktop layout on a phone.

### D-108 — Fresh start keeps one account (replaces the sample baseline of D-106)

A fresh start no longer seeds sample businesses. It keeps the platform owner, one person by mobile
number (default +91 98765 43211) and that person's business by name (default "Ajay traders") with
its records, setup and listing; everything else is erased, including that person's other businesses.
Records in the kept business that named an erased teammate pass to the business's owner. The kept
person and owner stay signed in. Whatever of the kept account is missing is created, empty. The
app's start-up seed is reference data only (directory categories).

### D-109 — First-time guidance

`GET /w/{code}/getting-started` lists the first steps for a business (first lead, scan a card, plan
a follow-up, complete the business profile, add a teammate, add your email) with `done` worked out
from the business's real data and the caller's permissions. The phone Home and the desktop dashboard
show it as a card until everything is done or it is hidden (per business, per device). The phone
layout also shows a four-step tour once per person per device. Browse lists other people's
businesses only; a person's own are under Profile → My Businesses (open the CRM, the business card
and listing, or add a business).

### D-110 — "New lead" on a directory listing

Someone else's listing (Browse) has a **New lead** action: it adds that business to the open
business's CRM as a lead (company, phones, email, website, address, source `directory` — a new
lead-source option). The sheet first runs the D-98 match against the viewer's own records and shows
anything already there (open it, or create another); a follow-up date and a note are optional. The
listing's owner and their CRM are not touched. Shown only to members who may create leads, never on
your own listing.

### D-111 — Relationships between any two records

Lookup fields say "this record's account"; they can't say "this contact also works for that
account", "she is the decision maker on this deal" or "this contract covers these assets".
`crm.record_relationships` holds such links between any two records of one business, typed by
`crm.relationship_types` (13 built in with `workspace_id` null; a business may add its own with
the metadata capability). A type can fix the object at each end and a cardinality
(one-to-one … many-to-many), enforced when a link is made. Both ends must be in the business of
the URL and readable by the caller: a record of another business is 404 even for someone who is
a member of both — there is no cross-business link and no shared person registry. A link shows
on both records with the inverse wording, as related lists (`rel:<type>:<dir>:<object>`) and in
the Relationships panel (add / remove). Adding and removing write the timeline and the audit
log. API: `GET/POST /w/{code}/crm/{object}/{id}/relationships`, `DELETE /w/{code}/relationships/{id}`,
`GET/POST /w/{code}/relationship-types`, `DELETE /w/{code}/relationship-types/{key}`.
Campaigns are not record objects, so lead ↔ campaign is not in this engine.

### D-112 — Forecasts are sums, not stored numbers

A forecast for a period is computed from opportunities whose `closeDate` is inside it: closed
won, commit / best case / pipeline by `forecastCategory` (empty = pipeline), omitted and lost
shown apart; forecast = closed won + commit; weighted = open amount × probability. Periods are
keys — `YYYY-MM`, `YYYY-Qn`, `FYYYYY` — on the business's financial year
(`workspaces.profile.fiscalStartMonth`, default April). One aggregate query groups by owner; team
rows add up their members, and the totals come from the deals themselves, so a person in two
teams is not counted twice. Row scope applies: "own" sees their own deals and those below them.
Stored: targets (`crm.forecast_quotas`: company, team or person per period) and submissions
(`crm.forecast_submissions`: a snapshot, the amount the person stands behind, and the manager's
approve / reject with an optional override). Targets and approval need the new capability
`forecast.manage`. API under `/w/{code}/forecast…`; page `/crm/w/{code}/forecasts`.

### D-113 — Payments are records; an invoice's paid amount is derived

New object `payments` and table `crm.payment_allocations` (payment, invoice, amount
`numeric(16,2)`, unique per pair). Many payments per invoice, many invoices per payment, the
unapplied rest stays on the payment. Only payments whose money has arrived (Paid, Partially
refunded) count, less the refunded share. Every change to a payment, an allocation or an
invoice total recomputes `amountPaid`, `balanceDue` and the invoice status in the same
transaction (`records/hooks.go` → `afterSave`); a typed-in paid amount doesn't survive. All sums
are SQL numeric. Refunds are recorded (`POST /payments/{id}/refund`), not sent to a gateway.
An invoice that carried a typed `amountPaid` from before gets one opening payment for that
amount on upgrade (marker `payments:opening-balances-v1`); nothing else is invented.
Payments are in the Finance module, so staff need Finance access to see or record them.

### D-114 — Vendors and services reuse what exists

A vendor is an account of type Vendor or Supplier (account types now also include Partner,
Reseller, Distributor, Competitor); purchase orders and expenses already point at accounts.
A service is a catalog item with `itemType` = service, plus `billingFrequency` and
`durationMinutes`. No new tables. The Vendors and Services menu entries are the same lists
through a fixed filter carried in the address (`?type=vendor`, `?itemType=service`), shared by
the desktop list and the phone list (`frontend/src/navigation/presets.js`).

### D-115 — SLA: policies, clocks, working hours

`sla_policies` records give first-response and resolution targets per priority (or any), with
optional working hours, work days and holidays. A case picks its policy: on the case →
its entitlement → an active entitlement of its contract or account → priority → default. Two
clocks per case live in `crm.sla_timers`. Leaving New answers the first response; Pending
pauses (resume shifts the due time by the working time waited); Resolved/Closed completes;
reopening restarts resolution. A new case always gets status New. The sweep
(`Handler.Sweep`, advisory lock, sleeps until the next due time, at most an hour) warns at 80%,
marks breaches once (case flag, timeline, notification) and escalates when the policy says so.
`CRM_SWEEPS=off` disables the background loop (tests call `Module.Sweep` directly).
Cases gained statuses Assigned and Pending, priority Critical, and links to asset, contract,
entitlement and product.

### D-116 — Contracts, assets, entitlements, appointments

Four standard objects in the generic engine (no new tables): `contracts` (term, value,
renewal notice; `POST /contracts/{id}/renew` creates the next term, marks the old one Renewed,
links them with `renewal_of` and copies what it covers), `assets` (serial, warranty, location,
parent asset), `entitlements` (account, contract, SLA policy, level, dates) and `appointments`
(distinct from calendar events: own statuses, service, assigned person, reminder, cancellation
reason). The sweep marks contracts Expiring inside their notice period (one renewal task for
the owner) and Expired after the end date, and unpaid invoices past due as Overdue.

### D-117 — Menu by area

The sidebar and the phone menu group objects as Sales, Products, Sales operations, Service,
Purchasing and Finance (a business's own objects stay under CRM / "More"). Forecasts is a
desktop page; on a phone its menu entry opens the same address in the desktop layout.

### D-118 — Multi-currency with the rate fixed on the record

`crm.currencies` (shared list) and `crm.exchange_rates` (per business, effective-dated; a new
rate ends the previous one, nothing is overwritten). Opportunities, quotes, orders, invoices,
payments, income, expenses and contracts carry `currency`, `exchangeRate` and the amount in
the business's base currency. The rate is looked up once, for the record's own date, in the
save hook (`records/currency.go`) and kept: later rates never touch existing records. A rate
typed on the record wins. A foreign currency with no rate is refused (422) rather than
guessed. Forecasts and attribution add up base amounts. Money arithmetic in Go is in whole
hundredths (`Cents`), never floats.

### D-119 — Price book entries

A price is a row in `crm.price_book_entries` (book, item, currency, quantity break, start
date → list price, selling price, cost, largest discount). The catalog price is only the
fallback when no entry exists and the document is in the base currency. Entries are
soft-deleted and versioned; every change is audited with old and new values. Managing prices
needs the capability `pricing.manage`.

### D-120 — CPQ on the existing catalog and line items

One engine (`records/pricing.go`) prices every document that has lines (quotes, sales orders,
invoices, credit notes, contracts, work orders, opportunities): price book → entry → price
rule → discount rule → line discount → tax, deterministic and in integers. Bundles
(`crm.product_bundle_items`) expand into component lines; `crm.pricing_rules` also holds
configuration (requires / excludes) and eligibility (customer type, territory) rules. Results
are stored on `line_items` as a snapshot; conversion quote → order → invoice copies lines
without re-pricing; lines of a document that left draft are locked (409) in both APIs.
`PUT /{object}/{id}/lines` replaces lines under a row lock on the document. Quotes can be
revised (`quoteVersion`, `previousQuoteId`). Someone without `pricing.manage` can't override
a price that the engine worked out.

### D-121 — Approvals by limit and role

`crm.approval_rules` (kind, limit, approver role) and `crm.approval_requests`. Kinds:
discount (percent off list on a quote), refund, credit note, debit note, write-off (amounts).
A record over a limit waits; a member in the approver role, a role above it in the hierarchy,
or with `approvals.manage` decides. The requester can't decide their own request unless they
hold `approvals.manage` (so a one-person business isn't stuck). An approval already given for
at least the same value isn't asked for again.

### D-122 — Contact roles are relationships with meaning

Not a new table: `crm.record_relationships` gained `role`, `is_primary`, `is_active`,
`start_date`, `end_date`, and a system type `contact_role` (contact → any record). One row per
contact per record; one primary contact per record (partial unique index). Own API
(`…/contact-roles`), hidden from the generic relationship list. Asset relationship types
(installed on, component of, replaced by, upgraded to, depends on) were added as system types.

### D-123 — Record teams give access

`crm.record_team_members` (record, person, team role, access level). The list query and the
single-record query accept a record whose team includes the viewer or someone in a role below
them; updates need `write`, deletes `full` (checked in `updateValues` / `deleteRecord`, so
every caller is covered). Managing a team: the owner or someone above them, a `full` member,
or the capability `record_teams.manage`. Reports, global search and dashboards still use
ownership only — a team member finds the record in its list and by link. An account's team
does not open the account's deals: each record has its own team.

### D-124 — Territories

The territory is an object (`territories`, tree by `parentTerritoryId`, cycle-checked) so it
gets lists, forms, lookups and reports for free; `crm.territory_assignments` is a table
because it needs dates, foreign keys to accounts, identities and teams, and a uniqueness
rule. A deal's `territoryId` resolves account → owner → owner's team at creation; open deals
follow their account when it is reassigned, closed deals keep theirs. The free-text
`territory` on deals is kept; a one-time backfill turns each distinct text into a territory
record and links the deals. Territory structure is readable by everyone who can read
territories; assigning needs `territory.manage`.

### D-125 — Campaign members; attribution is computed

`crm.campaign_members` (lead xor contact, status, responded, first/last touch); everyone an
email campaign is sent to becomes a member, and the migration turned existing recipients
into members. Cost columns were added to `crm.campaigns`. Attribution (first touch, last
touch, even) is worked out on request from members, opportunity contacts, contact roles and
lead conversions; the shares of a deal sum to exactly its amount. Nothing is stored, so
nothing can drift.

### D-126 — Refunds, credit notes, debit notes, adjustments

Four objects in the generic engine plus two allocation tables (`crm.refund_allocations`,
`crm.credit_allocations`). An invoice's balance is derived:
total + debit notes − payments (less refunds) − credit applied − write-offs, never negative.
The old `POST /payments/{id}/refund` now creates a refund record; a payment's
`refundedAmount` is derived from its succeeded refunds. Refunds come out of the unapplied
part of a payment first, then off its invoices, newest allocation first. A one-time backfill
creates a refund record for payments that already carried a refunded amount.

### D-127 — Work orders, resources, scheduling, entitlement usage, more SLA milestones

`work_orders`, `service_resources`, `resource_absences` are objects. Appointments gained
`resourceId`, `workOrderId`, `durationMinutes`. Saving an appointment locks its resource and
refuses a booking outside working hours, during an absence, without a needed skill, or over
capacity (409 / 422); `GET /scheduling/slots` offers only times that would be accepted.
Rescheduling creates a new appointment and marks the old one. A completed work order can be
invoiced (lines copied). `crm.entitlement_usage` counts cases and work-order hours;
`overagePolicy` blocks or flags. SLA policies gained assignment and customer-update
milestones, a warning percentage and an escalation contact. No GPS, routing or travel time.

### D-128 — Removing the connector workspace; sample data on request

The "Business Card Snap" workspace belongs to the app connector (D-36), which recreates it
at every start and files every app user in it as a lead. Since the app and the CRM are one
product (D-93) a business no longer needs it. With `CRM_CARDFLOW_SYNC=false` the connector
doesn't start, and a fresh start (D-108) then removes that workspace and its setup too; with
the connector on, the workspace is kept (emptied) as before. Turning the connector off also
removes the App users / Businesses pages and the app-ticket → Case mirror that lived in that
workspace; app support tickets themselves are unaffected.

`CRM_SAMPLE_DATA=<business code>` creates about 25 connected example records in one business,
once (marker `sample-data:<code>`): two leads, a customer and a vendor with contacts, a product
and a service in a default price book, a territory, two deals, a priced quote, an invoice
with a part payment, a contract with entitlement and SLA policy, an asset, a case, a
technician, a purchase order, an expense, a task and an event. They are made through the
normal record code path, are owned by the business's first member, and say "Sample record"
in their description. This replaces the "no sample data" rule of D-108 for the business the
owner names — nothing is seeded anywhere unless asked.

### D-129 — One-time removal of the test businesses on live (owner's instruction, 5 Oct 2026)

The owner asked for "Gova test", "surya work space" and "Business Card Snap" to be removed
from live with everything in them, without setting anything on the host. `crm/retire.go` does
it at start-up, once (marker `cleanup:test-workspaces-2026-10-05`), and only in a database
that has `gova-test` or `surya-work-space` — so it is a no-op locally and in other databases.
It is narrower than a fresh start: only rows of those three workspaces go (every `crm` table
with a `workspace_id`), their public listings are hidden, setups no business uses are
removed, and the app connector is retired (marker `connector:cardflow-retired`;
`CRM_CARDFLOW_SYNC=force` brings it back) so its workspace isn't recreated. People, saved
cards and other businesses are not touched. Because no backup can be taken from here, every
row is first copied to `crm.deleted_workspace_archive` (migration 0023) in the same
transaction. Afterwards "Ajay traders" gets the sample records of D-128.

### D-130 — Dashboard and menu layouts, per screen size

A business — and the owner console — can arrange its dashboard and its side menu: order
and show/hide, saved for everyone there, separately for desktop and for phones
(`crm.ui_layouts`: workspace, surface `dashboard` | `nav`, device `desktop` | `mobile`,
`{order, hidden}`; the owner console uses the platform workspace). Only the arrangement is
stored: permissions still decide what a person sees, and an item added to the product later
appears at the end. The Dashboard entry, Users & access and Profile & security can't be
hidden. Editing needs "Customize page layouts & fields" (Super Admin by default) through
"Edit menu" in the sidebar and "Edit layout" on the dashboard; one dialog has a Desktop and
a Mobile tab and saves both. The phone layout reads the mobile arrangement; it is edited
from the desktop dialog. Menu entries move within their section; sections keep their order.
The "Add existing app" button was removed from a product's Apps tab in the owner console
(a new app is still created there).

## D-131 — Phone number on the owner's "Invite admin"

The owner console's invite dialog takes an optional phone number next to name and email
(`POST /platform/workspaces/{id}/invitations`, field `phone`).

- A new person gets the number as a phone identifier, unverified: it becomes theirs when they
  sign in with a code sent to it, the same rule as adding a member by phone.
- A number that already belongs to somebody else is refused with a field error; nothing is saved.
- Someone who already has a login keeps their own number. The invitation never changes it,
  because a number is a way to sign in and only its holder should add one to a live account.
- The invitation itself is still delivered by email.

## D-132 — Signing in by phone accepts an open invitation

An invited person whose invitation carries a phone number (D-131) can sign in with a code
sent to that number and lands in the business: the sign-in accepts their open, unexpired
invitations and gives them the invited role, setups and permission sets. The inviter put
the number on the invitation, so the code proves they are the invited person, as the
emailed link does. The link still works and is how they set a password; the email address
stays unverified until then. Someone invited by email only is not affected.

## D-133 — The owner console signs in without two-step verification

At Ajay's request (2026-10-09) the platform owner is no longer asked for an authenticator
code when signing in to the owner console, even if one was set up, and is not made to set
one up. The owner's Profile page no longer shows the two-step section. Everyone else is
unchanged: admins on the live site must still use two-step verification (D-11), and anyone
who set it up is still asked for the code. The code is kept: deleting the `row.isOwner`
block in `identity/service.go` (and its twin in `identity/invitations.go`) switches it back
on. Trade-off: the owner account now relies on its password or email code alone.

## D-134 — Fixes and gaps from the October 2026 test round

Three end-to-end rounds (a normal business, a two-wheeler dealer, and the Salesforce
"Sales Overview" diagram) found these. Migration 0025 only adds.

- **Rules.** A contract can't end before it starts. A deal marked Closed lost needs a lost
  reason, as leads do. An account can't be placed under its own child, and a contact can't
  report to someone who reports to them (the check territories already had).
- **Closing a deal.** When a deal becomes won or lost and its close date is still in the
  future, the close date becomes today, so it counts in the period it was closed in. A past
  date is kept (imported history). A won deal turns a prospect account into an active customer.
- **Dashboard income** adds payments received (paid or partly refunded, less refunds) to the
  Income records. Someone who logs an Income record for the same money would count it twice.
- **Duplicates.** Documents and activities are no longer matched by name: a quote and its
  next version, or a contract and its renewal, are not duplicates.
- **Names.** An order made from "Quote — X" is "Order — X"; its invoice is "Invoice — X".
- **Workflows.** A Notify step with nobody to notify can't be published.
- **Campaigns.** A contact shows the campaigns of the lead it was converted from. A deal
  shows the campaigns that reached its people (the same people the results page credits);
  there is still no hand-picked "primary campaign" field.
- **Contacts** have "Reports to".
- **Partners.** New built-in relationship types: Partner / Reseller / Distributor /
  Implementation partner on a deal, and Reseller of / Distributor of between accounts.
- **Lists.** Appointments list who is coming, the service and the assigned resource.
  "Create a business" offers Automotive, Agriculture and Transport & logistics.

## D-135 — The remaining points from the test round

- A case can't be marked Resolved or Closed without a resolution.
- When a quote is accepted (turned into an order), its deal's amount becomes the quote's total.
- Service resources, territories, price books, products and SLA policies saved with no
  status start Active.
- Users & access shows a person's mobile number when they have no email.
- Sign-in codes on the page are a server setting, not code: they show only while
  `OTP_PREVIEW_INSECURE=true` (or a non-production preview) is set. Real use needs
  `SMS_PROVIDER` (msg91, twilio or fast2sms) with its keys, and that flag removed.

## D-136 — Integrity hardening after the schema review

An outside review of the ER diagrams listed nine structural concerns. Each was checked
against the real database and code. Migration 0026 only adds; every constraint is created
NOT VALID and then validated where the data allows, so a stray old row can't stop a deploy.

- **Same tenant (review #3).** For every foreign key between two tenant tables there is now a
  second key on `(workspace_id, column) → (workspace_id, id)`: a row can only reference a row
  of its own workspace. This includes the keys into `crm.object_records`.
- **Typed keys (#2).** `crm.check_record_type()` on the allocation, price-book, bundle, SLA,
  territory and entitlement tables: an `invoice_id` must be an invoice, not any record.
- **Money links (#1).** Invoices, payments and line items stay in `crm.object_records`, but
  `crm.check_money_links()` makes the database check their links itself (exists, same
  workspace, right kind). Moving them to their own tables is a larger change, not done here.
- **Tenant keys (#7).** The 18 tables that carried `workspace_id` without a key now have one.
- **Custom object keys (#4).** Keys stay unique across the platform, but a business is no
  longer blocked by another business's object: it gets a free variant (`site_visits_2`).
- **Deletes (#5).** Invoices, payments, refunds, credit notes, debit notes and adjustments can
  go to the recycle bin but can't be deleted for good, so allocations never cascade away.
- **Orphans (#8).** Deleting a record for good also clears its approval requests and card
  links (files, timeline, relationships, team members and favourites were already cleared).
- **Indexes (#9).** The generic table already had a GIN index and per-object expression
  indexes; account, contact and opportunity lookups are added.
- **Card links.** `card_links.card_id` now references `public.saved_cards`.
- **Not a defect (#6).** Person lookups (`assignedTo`, `managerId`, …) point at
  `crm.identities` and are checked for active membership on save; the diagram's "users"
  label was misleading.
- **Not done.** Row-level security in PostgreSQL; checking in the database that an owner is
  a member; real tables for financial documents; queues and email templates.

## D-137 — Who added what, and team performance

For a business with staff (a dealer with several salespeople), the Super Admin needs to see
who brought in each lead and how each person is doing.

- **Added by.** The "Created by" field is labelled "Added by" and is a default column of the
  leads, accounts and contacts lists (next to Owner). Export carries it.
- **Team performance** on the dashboard (`GET /w/{code}/dashboard/team`, section
  `section:team`): per person, leads added, leads converted, conversion %, contacts and
  accounts added, deals won and their value; a bar chart of leads per day (per month for
  long periods) and a line per person. Download as CSV. Only for people who see everyone's
  leads; staff who see only their own get 403 and the section is hidden.
- **Reports** can be downloaded as CSV from the report builder.
- **Bulk import** of leads already exists (Import from CSV). It needs the Import permission,
  which Staff don't have by default; the Super Admin can grant it in the permission set.

## D-138 — An Admin can add staff, and the users list says who added whom

- The Admin role (and its "Admin access" permission set) includes "Manage users": an Admin
  can add and manage staff, never with more access than their own (so not a Super Admin).
  Migration 0027 gives this once to the Admin set of businesses that already exist.
- Users & access shows an **Added by** column (the member who gave the person access).

## D-139 — Follow-ups from the dealer round

- **A deal's items follow the accepted quote.** When a quote is accepted, the deal's own
  line items are replaced by the quote's lines, so Amount and the Items total agree.
- **A reassigned case stays visible.** When a case's owner changes, the previous owner and
  the person who logged it are put on the case team with read access.
- **Staff can import.** The Staff role (and its "Staff access" set) includes Import on
  every object they can create; migration 0028 adds it once to existing businesses.
- **Staff still can't record payments.** Money in and out stays with Admins unless a
  permission set grants it (D-96); this was left as it is on purpose.

## D-140 — Bug tracker round (11 Oct 2026): 40 of 42 fixed

An outside end-to-end test and code review filed 42 bugs. Fixed here; each has a test or a
screen check unless noted.

**Security**
- SSO (SAML / OIDC) only signs in someone who is already an active member of that business,
  and never the platform owner (BUG-002).
- API keys and webhooks obey "never more than you have": a key can't use a permission set
  beyond its maker's access; a webhook only listens to objects its maker sees in full (006, 007).
- Nobody can give a role that ranks above their own; a role's standard set goes through the
  same limit check as a chosen one (008).
- Accepting an invitation with an existing password uses the same lockout as sign-in (009).
- Microsoft sign-in from the shared "common" endpoint is not treated as a verified email;
  a named tenant (`CRM_MICROSOFT_TENANT`) is (010).
- The emailed sign-in code travels in the URL fragment and is removed from the address bar (033).
- Changing a password on an account that has none is a clear 422, not a 500 (034).

**Users and access**
- "More than your access" ignores modules that are switched off in the business, so a
  Super Admin can assign the built-in Admin / Staff sets; the permission catalog lists only
  switched-on modules (003).
- Anyone invited without a chosen set gets their role's standard set, whichever way they
  are added (004).

**Records**
- Lead conversion: what the lead becomes belongs to the lead's owner; converting into an
  existing account fills that account's empty fields; a contact with the same email (or
  number) is linked, not duplicated (018, 029, 030).
- Payment allocation is limited by the invoice's real balance (credit notes, write-offs,
  refunds) (016). Restore from the bin checks unique fields (017).
- CSV export neutralises formula cells and fails loudly instead of ending early (019);
  import can match on a lookup field (031); the purge skips records that are never deleted (032).
- List and board totals are computed on the server in the business's currency (022, 023).

**Screens**
- The recycle bin is never remembered as a list's default view (005); a page past the end
  snaps back (011); a mistyped object is Not Found (013); sign-in notices show on every
  tab (014); failed actions always say so (020); switching business shows a loading state,
  not the previous business (021); dates and times follow the person's or the business's
  time zone (037); labels focus composite inputs (038); no "coming soon" pages or badges (042);
  plus 012, 024, 025, 027, 028, 035, 036, 039, 040, 041.
- The live-update stream was being cut by the server's 15-second write timeout; it now
  stays open (026).

**Not changed**
- BUG-001: sign-in codes on screen is a live setting (SMS provider + remove the preview flag).
- BUG-015: owner console without two-step verification is decision D-133.

## D-141 — Validation rules and default values per object

Gap tracker GAP-001 and GAP-014 (default values).

- **Validation rules.** Whoever may customise a business writes rules on any object
  (standard or custom) under *Rules & defaults* (list page → ⋯ menu, `/setup/{object}/rules`).
  A rule is a name, the same conditions lists and workflows use (D-54), a message and
  optionally the field the message shows at. A record that matches the conditions after a
  save is not saved — from a form, an import, the API, a bulk edit or a lead conversion.
  The check runs in the save's transaction after the write, so it sees the new values and
  a refused save leaves nothing behind. Work the system does on its own (workflows,
  sweeps) is not held back. Up to 30 rules per object; each can be switched off.
- **Default values.** The same page sets what a new record starts with when nothing is
  given, for standard and custom fields alike (`crm.field_defaults`). The form shows them
  before saving; the server applies them for imports and the API. Unique, system and file
  fields can't have one. Defaults are fixed values — no "today" or "me" yet.
- Tables `crm.validation_rules`, `crm.field_defaults` (migration 0029). Both changes are audited.

## D-142 — Login security per business

Gap tracker GAP-002 (the part that is not the SSO bug, which D-140 fixed).

- A business sets, under Settings → Single sign-on → *Login security*: the networks its
  people may work from (addresses or CIDR ranges), and after how many hours a sign-in
  must be repeated. Needs "Manage roles & permission sets".
- Both are checked on every member request in that business; the network list also holds
  API keys. A person's other businesses are not affected.
- A list that leaves out the saver's own address is refused, so nobody locks themselves out.
  The platform owner entering from the console is not held to either rule.
- The address is the one the proxy reports. Whether it can be trusted depends on the host
  putting the real client address in the forwarding header (see HANDOVER, hosting).
- Not built: a per-business password policy. A password belongs to the person, not to one
  business, so it stays one rule for everyone. Owner-console MFA is still D-133.

## D-143 — Pickers work the way a counter does

Asked for by the first dealership: staff know a customer by name or by the end of a phone
number, and should not have to fill in what the CRM already knows.

- **Search.** Every record picker (Contact, Account, Asset, Case, …) matches any part of
  the name, any run of three or more digits of a phone number however it was typed in
  ("3210", "98765 43210", "+91-98765"), and identifiers such as a serial or registration
  number. A record is also found through the person it belongs to: typing a customer's
  name or number in the Asset picker finds their vehicles.
- **Second line.** Each match shows phone, email, the owner and the identifier, so two
  customers with the same name can be told apart.
- **Fill.** Choosing a record fills the form's *empty* fields that the record answers
  (`GET /lookup/{object}/{id}/related`): a contact brings its account; an asset its owner,
  the owner's account, product and contract; an individual's account its one contact.
  Nothing already typed is overwritten, and a toast says what was filled.
- **Order.** With an account or contact already on the form, their records come first.
- The same access rules apply as before: a person limited to their own records neither
  finds nor learns about anyone else's. Fields hidden from the viewer are not searched or shown.
- **Shorter "New" forms.** Fields the CRM fills in itself or that only matter later
  (closed on, SLA clocks, cancellation reason, resolution…) stay on the record page and are
  left off the New form (`meta.createHidden`). A new record starts at its first status
  (New, Scheduled, Draft) instead of "None".

## D-144 — Quotes, orders and invoices as a document (Print / PDF)

Gap tracker GAP-003, PRD CRM-007.

- A **Print / PDF** button on a quote, sales order or invoice with items opens the
  document in its own window and starts the browser's print dialog; "Save as PDF" makes
  the file. It is real text on an A4 page, not a picture of the screen.
- It shows the business's name, address, phone, email, GSTIN and PAN (Settings →
  Business profile), the customer and their billing address, every line with rate,
  discount, tax rate and tax, and the totals. An invoice also shows what was paid,
  credited and is still due. With a GSTIN on the profile an invoice is titled "Tax Invoice".
- Figures are the server's (`/{object}/{id}/lines`); nothing is recalculated in the browser.
- Not built: e-signature, a stored copy of the PDF on the record, sending it by email in
  one step, HSN/SAC codes and the CGST/SGST/IGST split, per-branch number series.

## D-145 — Dealership pack (bikes and cars), first slice

From the Automotive use-case catalogue (`docs/usecases/`), flows FF2, FF3, FF5, FF6, FF7,
FF9 and the core of FF22 / FF23. Built on the object engine, so lists, filters, reports,
workflows, imports, permissions and the API work for these records as for any other.

- **Module `dealership`.** On for a business whose industry is Automotive, or that switches
  the pack on under Business profile → Industry packs (`profile.packs`). Other businesses
  don't see it. It has its own sidebar section.
- **Records.** Vehicle stock (VIN and engine number unique), Bookings, Test rides,
  Registrations, Service schedule, Odometer readings. They name themselves (no title to
  invent) and start at their first status. Vehicles on customers' hands stay Assets, which
  gain registration number, VIN, odometer, average daily use and next service.
- **One vehicle, one booking.** Only a vehicle In stock can be allocated, the row is locked
  while it is, a different model is refused, and "Allocated" / "Delivered" can only be set
  by the booking. Cancelling (a reason is required) or re-allocating frees the vehicle.
- **Delivery gate.** A booking is delivered only with a vehicle, the pre-delivery
  inspection passed, the handover ticked, the customer's sign-off and nothing left to pay
  on its invoice. A delivered booking can't be un-delivered.
- **What delivery creates.** The customer's vehicle (asset), a registration at
  "Temporary", the first odometer reading, the free-service schedule from the model's
  rule (first service after N days / km, then every N days / km — fields on the catalog
  item; defaults 30 days / 750 km, then 120 days / 3,000 km, 3 free), and a thank-you task.
- **Registration.** RC stages need the number; it is tidied and written to the vehicle,
  which can then be found by it (job card by registration number, D-143).
- **Service cycle.** A job card (work order) for a scheduled service marks it Booked, and
  completing the job — odometer required — closes it. Closing the last waiting service
  plans the next by days and by kilometres (using the vehicle's average daily use),
  whichever is earlier. An odometer never goes backwards. A due date moved by hand needs a
  reason. The hourly sweep turns a planned service into Due a week ahead and gives its
  owner a call task, once.
- **Test rides.** An expired licence refuses the ride; completing needs the licence check
  and the signed indemnity; a completed ride leaves a follow-up task.
- **Access.** New businesses get these objects in the Admin and Staff sets; existing
  businesses' built-in sets are topped up once. Staff see the whole stock to allocate from
  but can't add or change stock. Catalog items, price books, stock and resources can be
  picked by everyone in a picker.
- **Not in this slice:** on-road price breakdown as fixed components (use quote lines),
  exchange valuation, finance applications per lender, insurance policies, fleet bookings
  with many vehicles, checklist templates per model, e-signature and photos, stock transfer
  between branches, waiting list, parts.

## D-146 — Web-to-lead forms and the consent log

Gap tracker GAP-004; PRD CRM-001 and the first step of PRV-001 (catalogue group I, FF21 step 1).

- **Web forms** (Settings → Web forms; needs "Customize the product"). A form has a
  heading, the optional fields the business ticks (email, company, city, interest, message
  — name and mobile are always asked), who gets the leads, a consent line and a thank-you.
  It gets a public link (`/api/crm/v1/public/forms/{token}`) and an iframe snippet.
- **A submission becomes a lead** owned by the form's owner, source Website. Only the
  fields on the form are taken: a visitor can't choose the owner or set anything else. The
  same mobile again adds "Enquired again" to the lead already there instead of a duplicate.
  A site may also post JSON to the same address.
- **Abuse.** A hidden field catches simple bots (thanked, nothing saved); one address may
  send eight submissions in ten minutes; bodies are capped at 16 KB; a switched-off form is 404.
- **Consent log.** A new object, Consents: who (contact or lead), for what purpose, by
  which channel, the exact wording, when, how and the proof. A form with a consent line
  requires the tick and writes a consent record. A consent must be about someone; a
  withdrawal is dated and final (agreeing again is a new record); the wording can't be
  rewritten afterwards.
- **Not built:** refusing a message or a check when no consent covers it (nothing sends
  SMS or WhatsApp yet), consent expiry sweep, notice versions and languages, erasure and
  access requests, legal hold, retention, breach register, KYC by provider, CAPTCHA.

## D-147 — Dealership pack, second slice: price, exchange, loans, transfers

Automotive catalogue A16, B1–B11 (in part), C5 and FF4.

- **On-road price.** A booking carries the parts — ex-showroom, road tax and registration,
  insurance, handling, number plate, TCS, accessories, extended warranty — and the server
  adds them up, less discount and exchange value. Balance to pay is that less the advance.
  A booking with no parts keeps a typed on-road price. Rates are typed, not looked up.
- **Exchange vehicles.** An evaluation needs an offer; an offer is valid seven days unless
  set otherwise; an accepted offer comes off the booking's price and a declined one goes
  back on; a vehicle with a loan still running can't be taken in.
- **Loan applications**, one per lender per booking. The EMI is worked out from amount,
  rate and tenure. A rejection says why; disbursal only follows approval; approving one
  lender closes the customer's other applications and names the financier on the booking.
- **Stock transfers.** Only a free vehicle travels; on the way it can't be allocated or
  moved again; the receiving side confirms and the vehicle's location changes.
- Not built: fleet bookings with many vehicles, checklist templates per model, e-signature
  and photos, tax rates by model class, lender and insurer payout ageing reports.

## D-148 — Insurance pack, first slice

From the Insurance Agent catalogue: C1, C2, C6, C8 (per record), C11, D1, D4, D7, D11,
D12, G1–G6 and the core of J. Module `insurance`, on for a business whose industry is
Insurance or that switches the pack on.

- **Policies.** The agent types premium, tax, fee, commission (rate or amount), direct
  costs and how the premium is collected. The server shows what the customer pays in the
  year, the commission, the profit (commission + fee − costs) and, when the agent
  collects, the amount to remit to the insurer — never counted as income. Policy numbers
  are unique. A policy can't end before it starts.
- **Issue.** In force needs the policy number, start date and premium. Issuing writes the
  year's premium schedule by frequency (the instalments add up exactly) and the expected
  commission for that policy year.
- **Premiums.** Paid is dated with its amount; a part payment isn't Paid; remitting needs
  the customer's payment first. The hourly sweep marks a missed premium Overdue with a
  call task, and past the grace period Lapsed — and the policy with it, with a revival
  task. Paying the missed premiums brings a lapsed policy back in force.
- **Commission.** Received (plus TDS) against expected gives the difference and Short paid
  or Received.
- **Renewal.** Renewed opens the next term the day after as a proposal carrying everything
  over (once); issuing it expects the next policy year's commission as a renewal. The
  sweep reminds the owner 60, 30, 15, 7 and 1 days before the end, once per step, and
  stops when the next term exists.
- **Cancellation** needs a reason, cancels unpaid instalments, writes off expected
  commission and, for a free-look or non-payment cancellation, records the clawback.
- Not built: commission rules per plan and policy year, insurer statement import, quote
  comparison across insurers, claims as their own process, nominee and insured members as
  records, the yearly plan and project report, book import with staging, POSP payout
  split, licence validity blocks, masking of health data.

## D-149 — Salon and real-estate first slices, insurance rules and claims, privacy requests

Salon and real estate have no use-case catalogue, only sections 11 and 13 of the master
PRD. These slices build the records and the rules that section calls must-not-break;
everything else there is still open.

- **Insurance.** *Commission rules* per insurer, optionally per plan, class and policy
  year: a new policy with no rate typed takes the best-fitting rule (plan beats class beats
  general). *Claims*: dated at intimation, tied to the policyholder, settled only with an
  amount, rejected only with a reason, closed for good.
- **Salon** (module `salon`; industry Beauty & salon). *Product stock* with batch, unit,
  quantity, reorder level and expiry: status follows the numbers (Running low, Out of
  stock, Expired). *Product usage* takes stock off under a row lock — never below zero,
  never an expired or do-not-use product on a client, cost worked out, a recorded use
  can't be edited. *Kits* and *kit bookings*: no two live bookings of one kit overlap; only
  a Ready kit goes out; a return says how it came back — complete (needs cleaning unless
  ticked cleaned), damaged (says what), or items missing (the kit is Incomplete and can't be
  booked). *Client packages*: sessions used never exceed sessions bought, none after the
  validity date, Used up / Expired set by the numbers.
- **Real estate** (module `real_estate`). *Units & listings*; *holds & bookings* — one live
  hold or booking per unit under a row lock, a hold lasts three days unless set, booking
  needs the agreed price, commission worked out from the percentage, cancelling needs a
  reason and frees the unit, completing marks it Sold or Leased; the unit's status can only
  be changed through its booking. The hourly sweep expires holds that ran out. *Site
  visits* leave a follow-up task when completed.
- **Privacy requests** (admins only; staff sets don't get them): erasure, access,
  correction, stop contact, grievance. Dated, due in 30 days. Completing needs identity
  verified first. *Stop contact* withdraws every consent and puts the email on the campaign
  unsubscribe list. *Erasure* does that and blanks the person's details on the contact or
  lead, removes their notes and change history, and blanks the old values in the audit
  trail; it is refused while a legal hold (with its reason) stands. Invoices, payments,
  policies and bookings are kept and still point at the now-nameless record.
- **Names.** A business that makes its own object with the name of a pack object gets a
  variant key instead of an error, and pack rules run only on the built-in object — a
  business that took the name first keeps its object untouched.
- Not built: erasing copies held by third parties, files attached to the erased person,
  retention schedules, KYC; salon staff commission, deposits, wedding/event bookings as a
  record, purchase and reorder; real-estate payment milestones, channel-partner lead
  registration, rental schedules, document checklists; insurer statement import, quote
  comparison, the yearly plan and project report; dealer fleet bookings and checklist
  templates.

## D-150 — Real-estate objects get names no business can take

Found by the data test in account 8887776655 (15 Oct 2026): a business had made its own
object called "Site visits" before the real-estate pack existed. Object names are unique
across the platform, so the pack's own `site_visits` was never created and the menu item
was missing in every real-estate business. "properties" had the same risk.

- The pack's objects are now `property_units` and `property_visits`. Their screen names
  stay "Units & listings" and "Site visits"; record numbers keep their PRP / SIV prefix.
- On start-up, where the built-in object did get an old name, its records move to the new
  name with their notes, files, views, layouts, team members and history, the new object
  takes over the code prefix so numbers carry on, and the old definition is archived.
  Built-in definitions that linked to the old name (Holds & bookings → Unit) are relinked.
  A business's own object under an old name is never touched.
- The move runs in one transaction. If it fails it is logged and the CRM starts anyway with
  the old names — the first version of this move stopped the CRM from starting on the local
  copy (a foreign key on the object name; rolled back, nothing lost) and was fixed before push.
- Service staff who must find any customer's vehicle need record access beyond "own": the
  test account got a "Service desk" permission set for that. This is configuration, not code.

## D-151 — Customer care: the Upcoming cycle for every business

Every one of the 110 business PRDs (section 5, U01–U15) asks for the same cycle: see what is
coming up, call, note the outcome, book, mark it done, and have the next one planned. It is
built once, in a module every business gets (`care`):

- **Recurring schedules** (`care_schedules`): for a customer (and optionally their asset or
  contract), what comes up (service, renewal, follow-up, payment, review, recall…), every N
  days / weeks / calendar months / years, counted from when the last one was done or from
  the fixed plan, with an optional stop date. Month arithmetic is calendar-correct (31 Jan +
  1 month = 28/29 Feb).
- **Due items** (`due_items`): one occurrence. An active schedule always has exactly one
  waiting (locked while created; the hourly sweep repairs a missing one). Done needs the date
  it was done; skipped needs a reason; both plan the next occurrence once. Finished items
  stay finished. Pausing or ending a schedule skips what was waiting.
- **Call log** (`call_logs`): the outcome of every call or visit. No answer / busy → follow
  up tomorrow; connected / callback / interested need a follow-up date; booked marks the item
  Booked; declined or done elsewhere skips it (and plans the next). No call outcome ever
  marks the work itself done.
- **Upcoming page** (menu: Customer care → Upcoming): tiles for Overdue, Today, Next 3/7/10/30
  days, Not contacted, Call back today, Booked, Done — each with items and distinct
  customers, in the business's time zone, and each opening exactly the list it counts (the
  same query). Rows show the customer, a tap-to-call number, what is due, days left, the last
  call and the owner, with Call (claims the customer for 30 minutes so two people don't call
  at once — a second caller is told who), Book (a prefilled appointment), Done and Skip.
- Memberships' renewals and payment-plan instalments appear on the same list.
- Not built: calls placed through a telephony provider, SMS/WhatsApp reminders to the
  customer, an outcome funnel report (the report builder can group call outcomes), usage-
  based schedules (km/hours) outside the dealership pack.

## D-152 — Shared operations modules, for every business

The rest of what the 110 PRDs ask for again and again, built once without any trade-specific
code. All are normal records (lists, filters, reports, imports, API, workflows, permissions):

- **Stock** (`stock_lots`, `stock_moves`): item, branch/place, batch or serial, expiry,
  on hand / reserved / available, reorder level, hold. Stock changes only through movements
  (received, issued, returned, reserved, released, moved, damaged, counted) under a row
  lock: never below zero, never issued while expired or on hold, damage and counts need a
  reason, a move to another place lands on the same item and batch there.
- **Reservations** (`item_reservations`): any asset or service resource for a time window,
  never overlapping another live reservation, counting a gap before and after; holds expire;
  a return says how it came back (damage needs detail); deposit returned can't exceed taken.
- **Memberships & packages** (`memberships`): validity, sessions bought/used/left, freezes
  that push the end date, no use while frozen or outside validity; the renewal call goes on
  Upcoming and moves with the end date.
- **Checklists** (`checklist_templates`, `checklist_items`): for any record type and stage,
  steps that must be done before a record reaches that stage — the save is refused naming
  the open steps. Steps show on the record page with who ticked them and when.
- **Document versions** (`doc_revisions`): numbered versions of any document attached to a
  record; approval needs the customer's name; approving a new version replaces the old one;
  an approved version can't be edited.
- **Payment plans** (`instalments`): amounts due by date for an invoice, contract or deal;
  part paid / paid / overdue by the numbers; refundable deposits flagged as held money; each
  instalment sits on Upcoming until paid.
- **Commissions & payouts** (`payout_entries`): to a staff member or partner; amount from
  rate × basis; nobody approves their own; paid only after approval; clawback needs a reason.
- **Branches** (`business_branches`), with a branch field on deals, cases, work orders,
  appointments, quotes, orders, invoices, schedules, due items, stock and reservations.
- **Credit limit** on accounts: an order or invoice that takes the customer past it (counting
  unpaid invoices and confirmed orders) is refused unless a reason is written. Drafts are not checked.
- **Units** on catalog items (sold in, units per pack).
- **Service desk** permission set in every business (not assigned automatically): every
  customer, asset, case, job card, appointment, due item and call.
- Staff see the whole stock, branches and checklist templates but don't change them.
- Not built: unit conversion arithmetic, purchase orders from low stock, branch-scoped access,
  holiday calendars, languages other than English, e-signature.

## D-153 — Nothing in the code depends on which GitHub repository holds it

The Go module is named `cardflow-backend` (not a GitHub path). Moving the project only needs
deployment settings changed — listed in HANDOVER.md, "Moving the project to another GitHub
repository". The phone app's API address (`CRM_API_ORIGIN`) and the web dev server's API
target (`API_PROXY_TARGET`) are now build settings instead of being written in the code.

## D-154 — Gaps found by the round-5 end-to-end test, fixed generically

The round-5 test (three businesses' worth of real data on the local copy) found places where
data didn't flow on by itself or where a business couldn't adapt the CRM. Each is fixed once,
for every business:

- **Documents start with what they were made from.** A new quote for an opportunity starts with
  the opportunity's products, priced exactly as there; a new contract for an order (or quote, or
  opportunity) starts with what was sold, and its value is their total. Only a new document with
  no amount of its own inherits: revisions, renewals and conversions keep their own lines.
- **Workflows can reach the people and records around a record.** `{{trigger.owner.name}}`,
  `{{trigger.owner.email}}`, `{{trigger.owner.phone}}` (whoever the record belongs to — e.g. the
  person a case was just given to) and `{{trigger.related.<lookup>.<field>}}` (any linked record,
  e.g. `{{trigger.related.contactId.email}}` on an order or case) — so "email the customer when the
  order is confirmed" and "email the technician the case was assigned to" need no code.
- **Round robin respects leave.** Assignment (round robin, least busy, random) skips anyone whose
  linked service resource has an absence covering now; if everyone is away nobody is skipped.
  Booking a person who is away was already refused.
- **Built-in dropdowns take the business's own values.** An admin can add values after the
  built-in ones of any built-in picklist (a "Bike service" case category, a "Walk-in" source)
  from the page-layout editor. Built-in values can't be removed; an added value can be removed
  once no record uses it. Statuses are not extended this way. Values belong to one business
  (`crm.field_option_additions`).
- **Records made from a sale point back at it:** policies link to their opportunity and quote;
  memberships to the order they were sold on and the opportunity.
- An assignment the CRM made by itself (a renewal follow-up, the next service) now reads "The CRM
  assigned you …" instead of "Someone assigned you …".

Still open (found by the same test): dealership service dues are not on the shared Upcoming page;
no Projects module (milestones, timesheets); no guardian link for a student or patient who is a
minor; no medical-records module.

## D-155 — Onboarding details, each business's own login address, and data separation

**Create a business** asks in sections split by a line:
1. *About you* — name, date of birth, personal email, the mobile number they signed in with
   (shown, not typed), and the business / brand name. Only the two names are required.
2. *Your address* and, later, *Business address* — picked rather than typed: house no. /
   building, landmark, area; then the pincode (India Post: fills state, district, city and
   offers the areas it covers) or **Use my current location** (the device's location,
   reverse-geocoded by OpenStreetMap, one request a second, cached); country and state from
   lists. The business address can be "same as my address".
3. *Your business* — industry, website, business phone ("same as my mobile" by default),
   WhatsApp ("same as business phone" by default), business email, GSTIN. A GSTIN is checked
   for shape, check character and that its state code matches the business's state.
4. *Business card* — optional front and back photos (JPEG/PNG/WebP up to 5 MB, stored in
   `crm.business_card_images`, shown and replaceable in Business profile).

The person's own details are kept once (`crm.person_details`) and filled in again for their
next business. The business's details go in its profile (structured address keys plus a
one-line `address` for documents and older screens).

**Login address.** The business code (made from the name, unique) gives every business its
own sign-in page: `/<code>/login` names the business and, after sign-in, goes straight into
it. A business can add its own domain in Business profile (`crm.workspaces.custom_domain`,
unique, planned since 0001); opening the site on that domain shows that business's sign-in.
The domain also has to be added to the hosting (Vercel) — see HANDOVER.md.

**Data separation (why not one database or collection per business).** Separation is already
done by the server, never by the screens: every business's records carry its workspace id,
every query is built with it from the signed-in person's membership (the URL or the page can't
widen it), cross-business links are refused, and every main table is indexed by workspace id
first, so a business's queries read only its own rows however many businesses there are. A
schema or database per business would multiply migrations and connections without making this
stricter. It stays an option for a single very large customer later (move that business to
its own database with the same code).

## D-156 — Tenants: one permanent address per brand, sign-in only for its people

A **tenant** is the brand (`crm.tenants`): PSG, AK Finance, Ajay Bike Service. Its businesses
(PSG School, PSG College, PSG Medical College) are workspaces with `tenant_id` set; each keeps
its own records, team, roles and permissions exactly as before. The person who creates the
brand is its owner and Super Admin of each business; Admins and Staff are per business.

- **One address, never changing.** The tenant's slug is made from the first business /
  brand name (unique across tenants and businesses, never one of the site's own pages) and is
  not changed by renaming. Every page lives under it: `/psg/login`, `/psg/home`, `/psg/leads`,
  `/psg/leads/<id>`, `/psg/settings/business`. Switching between the tenant's businesses keeps
  the address; the open business is remembered per tenant in the browser (`?b=<code>` on a link
  opens a specific one and is then dropped from the address). Old links `/crm/w/<code>/…` and
  every server-made link (notifications, emails) redirect to the tenant's address; the platform
  owner's support visits keep `/crm/w/<code>`.
- **Sign-in on `/<tenant>/login` is only for its people.** Phone code, email code and password
  are checked against the active members of the tenant's businesses (any role) before a code is
  sent; anyone else gets "Account not found". No account can be created there, the Google /
  Microsoft buttons and the owner-console link aren't shown. The server still decides what each
  person may open in each business.
- **Sign-out keeps the address:** `/<tenant>/login?signedOut=1`. An expired session returns there.
- **The main page `/`** is for new and returning people: a returning person goes to their
  tenant's address, a new one creates their brand. `/crm/login` now redirects to `/`;
  `/crm/owner/login` is unchanged. "New business" from inside a tenant adds to that tenant (its
  owner or a Super Admin there only).
- **Existing data** (migration 0035, nothing removed): everything one person created themselves
  became one tenant, addressed by their first business's code; businesses set up from the owner
  console are a tenant each. A business's own domain moved to its tenant.

**Separate storage per brand.** Each business's data is already apart from every other's:
every row carries its business id, every query is built from the signed-in person's
membership, every main table is indexed by business first (so a query reads only that
business's rows however many tenants there are), and links across businesses are refused.
Physically separate tables or databases per tenant were not made: it would multiply migrations
and connections and turn every change into N changes, without making the separation stricter.
If one tenant grows very large, it can be moved to its own database with the same code.

The create form (D-155) no longer asks for the person's address; the business's is "Address".

## D-157 — A tenant's own domain is connected by the server

Saving a domain in Business profile adds it to the site's Vercel project through Vercel's API
(`VERCEL_API_TOKEN`, `VERCEL_PROJECT_ID`, optional `VERCEL_TEAM_ID` on Render); changing it
removes the old one. The profile shows the one DNS record the domain's owner adds at their
registrar — `CNAME <host> → cname.vercel-dns.com` for a subdomain, `A @ → 76.76.21.21` for the
bare domain, plus any TXT proof Vercel asks for — and "Check again" says when it is live.
Without the Vercel settings the same record is shown and the platform owner adds the domain
in Vercel. The tenant's /<slug>/… address needs no DNS and always works. A DNS record at the
customer's registrar can only be added by whoever owns the domain.

## D-158 — Every business has its own generated URL

Replaces D-156's one address per brand. Each business is its own tenant, addressed by a code
made at creation: DDMMYY (India time) + ISO week (2 digits) + the last 4 characters of its
GSTIN, PAN or TAN (0000 when a business made internally has none) + 6 digits from the next number of
`crm.business_code_seq` (shuffled, D-165), stored lower case (`27102644234f000501`), accepted in any case or with
dashes, shown as `271026-44-234F-000501`. The name is never in it and renaming never moves it.
Sign-in at `/<code>/login` checks only that business's members (same query path as D-156, one
business). The first-time form at `/` asks for the person's name and email, then the business
name, team size, industry, phone and email (each "same as mine") and one tax ID, which is
required; date of birth, address, website, WhatsApp and card photos moved to Business profile.
`mode: "first"` is refused (409 `already_registered`, listing their URLs) to anyone already a
Super Admin; they use Add business. A tax ID is one owner's: the same owner may reuse it,
another owner is refused. The tax ID shown on the profile cannot be edited — the URL was made
from it. New system roles Sales staff and Service staff (rank of Staff, under Admin) with their
own permission sets. Adding a member returns the URL and emails it when an email is known; SMS
waits for a provider template. Existing businesses got codes at start-up
(`MigrateBusinessAddresses`, safe to re-run); the old brand tenant is kept as `redirected`
with `redirect_to` the oldest business and its own domain moved there. Nothing is deleted.

## D-159 — Local and live each have their own database

Replaces the earlier "local runs use the live database". The code is the same everywhere; only
the settings differ. Live (Render) gets `DATABASE_URL` for Neon from its dashboard. A computer
uses `backend/.env` (git-ignored, never committed), whose `DATABASE_URL` is a local Postgres
(`crm_local`) with `CRM_APP_ENV=local` and `CRM_BASE_URL=http://localhost:8080`; the live
address is kept there only as a commented line. So a local run never shows or changes live
data, and local saves take milliseconds instead of crossing to US East. The platform owner is
made locally from `CRM_OWNER_EMAIL` and `CRM_OWNER_BOOTSTRAP_PASSWORD` (12+ characters,
changed at first sign-in), as on live. The automated tests are unaffected: e2e makes its own
throwaway database from the `DB_*` settings and sets its own `DATABASE_URL`.

## D-160 — "Create your own CRM" only registers

The site's own page (`/`) never signs anyone in: not staff, a Super Admin or the platform
owner. It loads with no API call (not even `/me`) and then makes two: `POST
/public/register/request` (send a code) and `POST /public/register/verify` (check it). Codes
there have their own purpose `register`, so a register code can't sign in and a sign-in code
can't register. A correct code returns a registration token (HMAC of identity + expiry with
the encryption key, 30 minutes, nothing stored, no cookie, no session) and, for a number
that already belongs to a business, the person (name, email, phone) and each business with
its role and URL: "You already have a CRM account — sign in at your business URL", with
"Email me my URLs" (`/public/register/send-urls`). Anyone may still create a business with
the token (`/public/register/business`, same rules and limits as Add business); it is linked
to them as Super Admin, and the next step is signing in at its URL. Sign-in exists only at
`/<code>/login` (and the owner console). The email sign-in link and the owner-console link
left `/`.

## D-161 — New businesses wait for the owner's approval (Frame 6)

Someone's first business from "Create your own CRM" (or from Add business, if they own no
approved business yet) is created `pending`: its code and URL are reserved
(DDMMYY + ISO week + last 4 of the GSTIN/PAN/TAN + 6-digit number), the form closes with
"we will review your application and contact you", and nobody can sign in there yet
(`business_pending`). The application is a lead (source Website) in the platform CRM; the
owner approves it from the lead, the Apps list or the business (`POST
/platform/applications/{id}/approve`), which opens the URL, makes the public listing and
sends the URL by email, SMS and WhatsApp. More businesses are added from inside (Add
business) and open at once (step 6). `/` never shows anything about a person: after the code
everyone gets the same form and the same "we will review" answer. On the server, someone who
already created a CRM gets nothing new; their URLs go to them by SMS, WhatsApp and email
("you already have an account, please use it"); someone whose application waits is told it
is being reviewed. "Forgot my CRM URL" (a popup: number, code, `POST
/public/register/request-url`) sends the URLs the same way, emails the owner, and answers the
same whether or not the number has a CRM. A member who never created a CRM (a partner) goes
through the new-business flow.
Each channel reports `sent`, `failed`, `not_set_up` or `no_address`: SMS text needs Twilio
or Fast2SMS (MSG91 sends only DLT templates); WhatsApp needs `WHATSAPP_TOKEN`,
`WHATSAPP_PHONE_NUMBER_ID` and an approved `WHATSAPP_TEMPLATE` with two body parameters
(name, text). The owner can switch reviews off (`skipReview` in the self-serve settings).
Owner console: **Products** are accounts (one mobile number each) with how many apps they
run (`/crm/owner/customers`); **Apps** are all businesses (`/crm/owner/workspaces`, with a
"To approve" filter). Fresh start takes `CRM_FRESH_START_PHONE=none` to keep only the owner.

## D-162 — Owner console: your team, and each person's businesses

Users in the owner console lists only the owner's own team: the platform owner and the
people in the platform workspace (admins, sales and marketing staff), via
`/platform/users?scope=team`; new users there join that team only. Customers' people are seen
under Products (one per mobile number, with their apps) and Apps. A platform-CRM lead,
contact or account shows the person behind it — by the application it came from, else by
mobile number or email — with every business they created (Approve while one waits) and the
ones they belong to (`GET /platform/records/{object}/{id}/businesses`). Approving and
setting up businesses stays with the owner for now; letting team staff do it needs its own
permission.

## D-163 — No count limits; RevenueCat removed

Plans that capped a business's members, records and card scans are gone (D-101 is
superseded): the `crm/plans` package, `/platform/plans`, `/platform/subscriptions`,
`/w/{code}/plan` and the seat check on every path that adds a member. Any number of people
can be added. The mobile app's RevenueCat billing is removed too — the webhook, `/billing/*`,
its config and SDKs, the paywall, the Plan and Transactions screens, the 5-saved-card and
2-business free limits and the premium-only card styles and colours: everything is open to
everyone. The App users screens no longer show or grant premium. Tables and columns stay
(migrations only add). Paying is coming back as Razorpay, per member (D-164).

## D-164 — Every member is paid for, with Razorpay

Each person in a customer's business is paid for, for 1, 3, 6 or 12 months at a time —
members only, never leads or other records. `crm.memberships.paid_until` holds how far; a
member with none, or past it, is locked: every `/w/{code}` call answers `402
payment_required` except `/context` and `/billing…`, and the screen shows the business
blurred behind the payment page. The first payment comes after the owner approves the
business (D-161): the Super Admin's first sign-in is locked until paid. There is no trial.
Who pays: anyone for themselves; for others, anyone ranked above them (role rank); a Super
Admin for everyone — several people in one payment. Adding a member offers "Pay now" right
away; unpaid, they stay locked. Payment: the server creates a Razorpay order (amount =
price × people), Checkout takes the money, the server checks the signature
(HMAC-SHA256 of order|payment with the key secret) and adds the months to each person
(from today or from their current end). The webhook `/public/billing/razorpay` (signed
with `RAZORPAY_WEBHOOK_SECRET`) settles payments the browser didn't report. Prices per
person are the owner's (`/crm/owner/billing`; start ₹499 / ₹1,399 / ₹2,599 / ₹4,799), with
a switch to stop charging and the list of payments. Never charged: the platform workspace,
the app connector's workspace and the platform owner. Charging is on only while
`RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` are set.

## D-165 — The six digits of a business code can't be guessed

The last six digits of a business code (D-158) are no longer the running number itself: the
next number of `crm.business_code_seq` goes through a keyed shuffle of 000000–999999 (a
Feistel network on 20 bits with HMAC-SHA256 rounds, walked back below a million). Each running
number still gets its own six digits, so codes stay unique, but seeing one code tells nothing
about the next business's. The key is made from the server's `CRM_ENCRYPTION_KEY_BASE64` at
start (`platform.SetCodeKey`), so it is not in the public code. Codes already given out never
change. A business waiting for approval keeps the code made at sign-up: start-up
(`MigrateBusinessAddresses`) used to give pending businesses a new one, so the URL changed
between sign-up and approval.

## D-166 — Giving a case to someone marks it Assigned

When a case still New gets an owner (an Admin assigns it, or someone takes it), it moves to
Assigned and `assignedAt` records when, with or without an SLA policy (before, `assignedAt`
was set only when the policy had an assignment clock, and the status stayed New). As with
setting Assigned by hand, leaving New also records the first response. A case already being
worked keeps its status and its first assignment time when it changes hands. Billing: after
a payment the page picks who to pay for again only from the refreshed list, so the people
just paid for are no longer ticked.

## D-167 — Every job card on a vehicle notes the odometer

Before, only a job card for a scheduled service (`serviceDueId`) needed the odometer to be
completed. Now any completed job card on a customer's vehicle — an asset with a VIN or a
registration number, e.g. a repair raised from a case — needs it, refuses a reading lower
than the last, and stores it as an odometer reading (source Service), so the vehicle shows the
latest km. Assets that aren't vehicles are not affected.

## D-168 — Plain refusals for roles; "New branch"

An Admin (or anyone allowed to manage users) giving a role above their own is told "You can't
give a role that ranks above your own." — the rank is checked before the permissions, which
used to answer with every permission the role had. When a permission list is shown it names
three and "and N more". The dashboard's "New …" buttons make the singular properly
("Branches" → "branch", "Cases" → "case", "Addresses" → "address").

## D-169 — Paid status everywhere; the bell tells the business what happened

- **Paid status** (Ajay, 2026-10-30): Users & access has a Billing column — "Not paid",
  "Expired <date>", "N days to expire" (a week or less; 1 day in red) or "Paid until <date>" —
  and each badge opens Billing. Billing uses the same badges.
- **Home** starts with two cards: *Assigned to me* (open leads, cases, job cards, appointments,
  tasks and opportunities the person owns, plus job cards and appointments booked on them as
  the service person) and *Billing* (your own paid status; for whoever pays for others, how
  many are not paid, run out within 7 days or are paid, and who needs paying).
- **Notifications**, besides "assigned you a …": a member added (the new person is welcomed,
  the other Admins and Super Admins are told); a member's first sign-in ever (to who added them
  and the leaders); a payment (the payer, each person paid for, the other Super Admins — a
  webhook-settled payment names the person who started it); paid time running out 7, 5, 3 and
  1 day before and when it ends (the person and the Super Admins, each step once:
  `crm.billing_reminders`, checked by the hourly sweep); a sale — deal won, invoice paid, new
  vehicle booking, vehicle delivered, policy in force — to the Admins, Super Admins and the
  record's owner (not whoever did it); work booked on a service person (a job card or
  appointment given their resource, or an appointment assigned to them).
- **The bell** shows only the open business's notifications, with Today / Unread / All tabs and
  counts, Mark all read, Clear all, and per item mark-as-read and clear (clear deletes it).
- The top bar finds the business from the memberships right after sign-in, so the bell is
  there before the first reload.

## D-170 — The customer happy flow is connected end to end

From Govardhan's flow and Ajay's "Ajays-CRM-Flow-v2" (2026-11-03):

- **No names to invent.** A built-in record that is about a customer or product names
  itself when the name is left empty ("Quote — Arjun Nair — Hero Glamour 125", "Payment
  ₹50,000 — Arjun Nair"). Products, price books, branches, service resources, SLA policies,
  checklists, articles, tasks and events still take a typed name.
- **Catalog is called Products** (one record per product or service; price books, quotes,
  stock and assets pick from it). Renamed once on existing data unless already renamed.
- **Converting a lead** asks who is buying (a person, a business, a business we know) and what
  they want: products and quantities, priced from the price book with GST shown live. The
  opportunity is always started (it can be unticked), named from the product, holding those
  lines; its amount is their total. No quote and no invoice are made at conversion.
- The opportunity's **Make quote** makes the quote from its products.
- **Money is taken against the quote** (Take payment; payments get a Quote link). A part payment
  accepts the quote, keeps Paid so far / Balance due on it and one open "Collect the balance"
  task. Paid in full: an order and the **invoice are made only then**, every payment is
  applied to the invoice (Paid, ₹0 due), the opportunity is Closed won for the invoice total
  and the balance task is completed. A declined, expired or unapproved quote refuses money.
- **Delivery** also opens the free-service ticket (a Service case on the bike: due date and km,
  "check before the service").
- **Documents**: a file on any record says what it is (PAN, Aadhaar, address proof, loan papers…)
  and can be verified (who and when, on the timeline). The tab is called Documents.
- **Customer page**: related lists in journey order, empty ones folded away.
- **Menu**: Customer journey (leads → … → service schedule), Products & stock, Follow-ups first.
- **Dashboard → What is happening**: this month's new leads, test rides, bought after a ride,
  test ride → purchase %, revenue won, loans waiting; the funnel; test ride → purchase by model;
  stock by model (low at 2 or fewer); today's follow-ups, rides, approvals, payments, balances,
  deliveries, documents to verify, service tickets, SLA breaches, services due, sales by person.

## D-171 — Catalog on top of Products; payment plans from the quote

- **Products** holds each product once with its price. **Catalog** (`catalog_entries`, under
  Products & stock) is what customers are shown about it, one entry per variant: brand, model
  year, colours, engine / material, power, mileage, top speed, tank / battery, size, weight,
  seat height, warranty, brochure link, photos, key features and full specifications — generic
  enough for any product. An entry can't be saved without its product and is named from it
  ("Hero Glamour 125 · Disc · Xtec"). Staff (Sales and Service staff included) read the catalog;
  admins change it. Existing staff sets got it once (`access:catalog-v1`), and the pack grants
  now reach the Sales staff and Service staff sets too.
- **Payment plan** on a quote splits what is still due into 2–60 instalments (first due date,
  days apart; the last one takes the paise left over). One plan per quote. Money taken against
  the quote pays the instalments in date order (Paid / Part paid); paying it all off makes the
  invoice as in D-170.

## D-172 — A plan on the application; the owner approves paid offline or to pay online

- The first-time "Set up your business" form shows the plans (the owner's prices per person
  for 1, 3, 6 and 12 months, from `GET /public/billing/plans`). Picking one is optional and
  nothing is paid there; it is kept on the business (`profile.plan`).
- The owner's list shows when they asked and the plan they are interested in. **Approve** opens
  a dialog: the plan (the requested one first), then either **Paid to us offline** — how (UPI,
  cash, bank, cheque), amount (the plan's price unless changed) and a reference; the applicant
  is paid for that period at once, so they open the business with no payment screen, and the
  payment is on the owner's Billing list as Offline — or **They pay online**, where the plan is
  what their payment screen starts on. The approval message says which.
- Business codes are shown in capitals with dashes everywhere in the owner console and the
  approval message (301026-44-K1Z4-182114). "Already have a business?" formats the code while
  it is typed: digits for the date and week, the tax-ID part may hold letters, digits after.
  The code stays 18 characters (6-2-4-6); URLs keep it in small letters without dashes.

## D-173 — One customer per record

- A record about a customer's vehicle, case, job card, invoice, order, quote, booking, deal or
  contract belongs to that record's customer: its contact and account are filled from the
  strongest of those (vehicle first) and can't be someone else — "This asset is Senthil
  Kumar's. Pick Senthil Kumar, or another asset." A person's vehicle (no account) can't be put
  under an account. With none of those, a contact brings their account, and a contact of
  another account (or a person on their own under an account) is refused. Checked on every
  create and edit by people, for every object; the CRM's own records are made consistent.
- On a dealer business a case needs the customer's vehicle (Vehicle / asset *).
- The new-record form puts the vehicle (or case, quote…) before Contact and Account; once picked
  they are filled from it and greyed out until it is cleared. Contract, Entitlement, Branch,
  Territory, Subscription, Knowledge article and "Part of" are folded under "More details" with
  a line on what each is.

## D-174 — One CRM for every trade: industry and business type

- Creating a business asks for the **Industry type** in a searchable single-select (type to
  narrow, arrow keys and Enter, one choice), then that industry's **business type** the same way
  — Automotive: Bike, Car, Both bike & car, Scooter, Motorcycle, Commercial vehicles, Electric
  vehicles; Insurance: agent, agency, broker, life, health, motor, general, corporate; Legal
  services (new): advocate, individual lawyer, law firm, legal consultancy, corporate, property,
  family, criminal, civil; and types for every other industry. Every list ends with Other, which
  asks for the type in the person's words; Industry **Other** asks "Enter your business
  industry" and gets the common CRM only. Under the boxes, one line says what the CRM will
  include. The sign-up form requires both (industry, and the type when the industry has types);
  Add business may leave them for later. Both are stored as the list writes them and can be
  changed on Business profile → Your trade, checked the same way.
- The list is data (`access/industry.go`, served at `GET /public/industries`): an industry is a
  key, label, search words, its types and the industry pack it switches on. A new trade or type
  is one line there; nothing else changes.
- Underneath, every business runs the same objects and flow (lead → opportunity → quote →
  payment → invoice → case). What the trade changes:
  - **Packs**: Automotive → Dealership, Insurance → Insurance, Real estate → Real estate,
    Beauty & salon → Salon, Legal services → the new **Legal** pack. Other trades get no pack
    and no pack menus (a law firm has no Vehicle stock; a dealer has no Client matters).
  - **Words**: a law firm's Contacts are Clients, Products are Legal services, Contracts are
    Engagement agreements, Appointments are Consultations and Cases are Support tickets (a
    support case is not a legal matter); an insurer's Products are Insurance plans; a clinic's
    Contacts are Patients; a school's Products are Courses; a car dealer's Test rides are Test
    drives (both: Test rides & drives). Only labels change — menu, list and form titles, and
    lookup fields that carried the old name. A dealer with no type picked keeps its words.
  - **Fields**: a field can be for some trades only. The lead form has a Requirement section
    with the trade's questions — dealer: looking for, brand, preferred model (a product),
    variant, exchange, budget, plans to buy, and for cars fuel and transmission; insurer:
    insurance type, policy type, coverage, expected premium, renewal date; law firm: legal
    service, matter category, consultation date, about the matter; real estate: buy/rent,
    locality, budget. Catalog entries get bike category, or car body type, transmission and
    seats, plus fuel. The vehicle fields the dealership pack had put on shared objects — VIN,
    registration, odometer and km on assets, service-every-km on products, top speed and mileage
    in the catalog, odometer on job cards — now show only to dealers (values are kept).
  - **Dashboard**: "What is happening" adds the pack's numbers — insurer: policies sold, premium
    collected, proposals waiting, renewals in 30 days, premiums late, claims open; law firm:
    active, new and completed matters, hearings today and in 7 days, consultations; real estate:
    units available, site visits, bookings; every business that sells: orders this month and
    invoices waiting for payment.
- **Legal pack**: Client matters (client required; category, legal service, client's role,
  court, court case number, opposite party and counsel, filed on, next hearing, assisting
  advocate, fee, engagement agreement, outcome; the owner is the advocate in charge) and
  Hearings (matter required; date and time, stage, court hall, judge, what happened, next date).
  A hearing's client comes from its matter and can't be another. The first hearing makes a new
  matter Active; the matter always shows its nearest scheduled hearing. Adjourned needs the next
  date; attended or adjourned with a next date books that hearing once. Closing a matter (decided,
  settled, withdrawn, closed) sets its closing date, and a closed matter takes no new hearing.
  The advocate (matter owner, and the hearing's owner) is notified the day before. New matters
  and matters decided in favour or settled are notified like sales.
- Inside a business the sidebar's sections work like an accordion: one open at a time — the
  section of the page you are on, or the first section — and opening another closes it; the
  open one can be closed too. The owner console keeps every section open. The whole sidebar
  still collapses to icons.
- Wording that assumed a showroom is gone from shared screens (branch help, convert dialog, web
  form placeholders).

## D-175 — One price plan at a time

- Only one active showroom (default) price book may cover a day, and only one active price
  book per customer. Starting a second — a New Year offer while "Showroom 2026" still runs —
  is refused: "Showroom 2026 is already the showroom's price book for these dates. Stop it
  first — set it to Inactive or end its Valid to — then start this one." So a quote always
  picks one price: the named book (a contract's), else the customer's own, else the
  showroom's running plan.
- A product's **Prices today** lists only the prices that apply today (entry and book active
  and in date), each marked Showroom price or "Only for <customer>". A stopped plan's and
  expired prices are folded under "Earlier and stopped prices"; nothing is deleted.

## D-176 — The new look, phase 1: design system, shell, dashboard, pipeline

- **Colours**: one primary, deep teal (#0F766E light, #14B8A6 dark), and two secondaries,
  midnight navy (#172554) and soft mint (#A7F3D0); the rest is neutral. They are tokens in
  `styles/crm.css` (light and dark, both designed, not inverted), so every page follows. The
  standard setup's old indigo accent no longer overrides them; a business that picked its own
  accent keeps it. Cards are rounder with softer shadows; the sign-in screens and old charts
  moved to the same palette. The light/dark toggle and its saved choice are unchanged.
- **Charts** (`components/charts`): one kit for every page — numbers count up from 0 (and from
  their last value when the data changes), lines draw left to right with the area filling
  under them and a hover tooltip, bars grow, the funnel's bands widen in turn, gauges sweep
  with a glowing end, heatmap cells appear in a stagger, plus health rings, sparklines,
  progress bars and a waterfall. "Reduce motion" shows them at once. They only draw values
  they are given.
- **Sidebar and top bar**: the active page is a navy pill (teal in dark mode), a "New deal"
  (or "New lead") button sits under the search, Dashboard, Pipeline and Forecast are on top;
  the top bar has a search pill and today's date with the week number.
- **Dashboard** (`GET /dashboard/overview?range=month|quarter|year`): the pipeline flow
  (leads of the period, every open stage, won) as a funnel with the win-rate gauge and the
  latest event; open pipeline; win rate with its weekly trend; average sales cycle; deals at
  risk (close date passed, or no update in 14 days); eight numbers — leads, open deals, won,
  revenue (money received), new customers, orders, pending payments, conversion — each
  against the same days of the period before with an 8-step trend; revenue and won over
  time; recent activity with filters; top products and services from invoices; the sales
  leaderboard; tasks and appointments in the next 7 days. Viewers who see only their own
  records get their own numbers; sections they can't read are left out. It refreshes every
  minute. The earlier dashboard sections stay below it.
- **Forecast**: on top of the existing tiles and table — the target as a semicircle gauge
  (closed won against it, with a mark where commit lands), commit / best case / gap; the path
  to target (closed, then commit, best case and the rest of the pipeline stacked); the
  leaderboard of people against their own targets; and closed won week by week
  (`GET /forecast/trend`), with best case and commit as they stand today and the pace so far
  carried forward as a dashed line, labelled as such.
- **Deal page**: above the usual record page — the deal value with a probability ring and
  "Mark won"; a stage tracker (done stages ticked, the current one with its days, click a
  stage to move the deal through the same rules); stakeholders around the customer from the
  deal's contact roles and primary contact; next steps from the deal's tasks (tick to
  complete, with how many are done); the deal breakdown from its product lines.
- **Customer health** (`/customers`, `GET /customers/health`): every account with owner, open
  pipeline, a health score (recency of the last touch up to 40, activity in 12 weeks up to
  25, deals won up to 20, a base of 15, less 15 for a deal past its close date and 15 for an
  overdue invoice — explained on the page), 12 weeks of engagement and the last touch,
  filtered Healthy / Watch / At risk; the chosen account's activity day by day (18 weeks),
  what kind it was, and its key contacts with their roles; a Contacts tab with paging.
  Engagement is what happened on the account, its contacts and the records that name it.
- **Pipeline** (`/pipeline`): the funnel, stage-by-stage conversion, win rate and the cycle on
  top; deals as a sortable, paged list (the default), a board to drag deals between stages
  (saved through the same rules as an edit — a refusal puts the card back and says why), or
  compact cards; search; "New deal".

## D-177 — Lost reasons, changing a sent quote's price, activity on the right, list summaries

- Closing a lead as lost (or a deal as closed lost), from the form, a list or the board, opens
  "Why was this lead lost?" with quick reasons and a box; the reason is saved with the change.
  Cancel leaves the record as it was. The server already refuses a lost lead or deal without
  a reason.
- A sent quote's prices stay fixed. **Change price** makes the next version (the sent one is
  kept as history, marked expired) and opens its items at once. The items editor takes a
  discount as a percent or as rupees off each unit, and **Round the total to (₹)** sets a
  whole-quote target: someone who may set prices gets exactly that total, tax included
  (each price scaled); anyone else gets the same discount on every line, as close as two
  decimals allow. Discounts past a price book's limit still go for approval.
- The payment plan popup shows quick choices (3/6/9/12 instalments; weekly, fortnightly,
  monthly) and the whole schedule with each date and amount. Every popup now has the same
  padding and rounded frame unless it sets its own.
- On every record page, Activity is a card at the top of the right-hand column; the tabs are
  Details, Emails, Related and Documents.
- The sidebar keeps a module lit on its records (Quotes stays active on a quote), and the
  collapsed sidebar shows its icons again (the tooltip had turned the link's styles into text).
- Every list starts with a summary: all records and each status as a chip with its count,
  counted with the same access rules as the list; a chip filters the list.
- Home no longer shows Recent cards for branches, consents, privacy requests and territories.

## D-178 — Vehicles in the common stock, stock overview, 3D funnel, lost reason shown

- Vehicles stay their own records (VIN, colour, booking) but are part of the common Stock: one
  stock line per model ("Vehicles") counts them, and every vehicle received, allocated,
  released, delivered or taken back writes its stock movement (with the vehicle, booking and
  customer). Vehicles from before are added once at start-up.
- Stock, Stock movements and Vehicle stock lists open with eight weeks of stock in against
  out, on hand by product (low lines flagged), promised stock and stock value
  (`GET /stock/summary`).
- The pipeline funnel is a glass cone with lit rings, particles drifting down, each ring's
  share of the stage before; hover shows count, value and conversion; click opens the stage
  (Pipeline filtered by `?stage=`, or Leads).
- A lost lead or deal shows "Closed lost" with its reason at the top of the record; a lost
  deal's stage tracker ends at Closed lost.

## D-179 — The product is Cogniz CRM

- The brand is **Cogniz CRM** everywhere it is shown or sent: page titles, the sign-in and
  owner console, the app name (default `CRM_APP_NAME`), the email sender name, recovery-code
  files, the address-lookup user agent, docs and comments. Mentions of Ajay the person stay.
- Two internal keys keep their old spelling on purpose: the business-code key
  (`platform/codes.go`), which every issued business URL depends on, and the local-only
  development encryption key. Nobody sees either.
- Live reads the name from the environment when set: `CRM_APP_NAME` and `CRM_SMTP_FROM` on
  Render must say Cogniz CRM too.

## D-180 — The owner's leads are people who want a CRM; converting one is approving it

- The owner console's Leads and Contacts count and list the owner's own (Platform CRM)
  records only, never the businesses' customers. Accounts and the Users card left the owner's
  menu and overview; "Products" (people who created a CRM) is called Contacts.
- The owner's lead form is the sign-up form: person, mobile, business name, team size,
  industry, business type, business phone and email, tax ID and the plan of interest. Trade
  fields (test rides, policies, matters) and trade lists never show on it; a business's own
  lead form never shows these fields.
- Convert on an owner lead is **Approve**, and needs a plan (paid in hand, or online later). A
  sign-up's waiting business opens; a lead the owner typed in gets its business made from the
  lead with its mobile number as Super Admin. Either way the URL is sent and the lead becomes
  a contact. `POST /platform/leads/{id}/approve`.
- The owner renews members of a business with a payment taken in hand: one or many members,
  a plan, a method and the amount; each member's paid date moves on. `POST /platform/workspaces/{id}/renew`.

## D-181 — The website at "/"; its forms are owner leads

- "/" is the public website (`frontend/src/crmwebsite`); the sign-up / sign-in moved to
  "/signup". On a business's own domain and in the phone app, "/" stays that sign-in.
- "Book a free call" and "Send an enquiry" post to `POST /public/enquiries` (no sign-in):
  checked again on the server, a hidden robot trap, at most 5 per address and 120 in all
  every ten minutes. Each files a lead in the owner's Platform CRM with source
  `website_call` / `website_enquiry` and `requestType` `call` / `enquiry`; a call request keeps
  its preferred date and time and a call status (awaiting confirmation until the team
  confirms it). One open lead per mobile number: a second request is added to it and noted.
  The owner gets a bell notification.
- The owner has **Call requests** and **Website enquiries** in the menu, as dashboard cards
  (new, pending, completed / converted) and as filtered lead lists with their own columns.
- Pictures on the site are real CRM screens from the demonstration business, labelled as
  sample data.

## D-182 — A business runs its own sales team: stages, roles, invites, currencies

Found while testing a staffing business end to end (Cloudlight QA run, 2026-11-16).

- **Own stages.** Whoever may customise a business sets its own deal stages (with win
  probabilities) and lead statuses in *Leads / Opportunities › ⋯ › Deal stages / Lead
  statuses* (`/setup/:object/stages`, `GET|PUT /crm/meta/:object/stages`). They replace the
  product setup's lists for that business only (`workspaces.stage_settings`). The closing
  steps keep their keys — `converted`, `lost`, `closed_won` (100%), `closed_lost` (0%) — and
  can be renamed. A stage records are still at can't be removed; an empty list goes back to
  the standard one.
- **Custom roles can be given.** A role the business made counts as its nearest built-in role
  for the user-type check (Sales Manager under Admin → Admin); built-in roles still match exactly.
- **Phone invites.** A business admin's invite keeps the phone number, and the invited person
  can sign in on the business's own address — the code accepts the invitation. A number is
  never added to someone who can already sign in.
- **Money is never mixed.** Reports and dashboards add deal amounts in the base currency
  (the stored base amount; other money fields at the record's rate). A report split by
  currency shows each row in its own currency and no grand total.
- **Billing page** lists only the seats you may pay for (yourself and people below you).
- **Lead conversion** carries the lead's custom values to the new deal too.
- **A business's own object** is added to its *Admin access* set when it's created; other
  sets get it when an admin adds it.

## D-183 — Insurance agent QA fixes

Found while running the Insurance Agent use-case catalogue end to end (2026-11-19).

- **Sales staff and Service staff can be given to a Team member** — they are Staff-level
  built-in roles (D-158), so wherever Staff is allowed, so are they.
- **Links must point at records you can open.** Creating or editing a record refuses a link
  (lead, contact, policy…) the person can't see, answered like a missing record. Shared pick
  lists (plans, price books, stock — `pickedByAll`) stay open to everyone, as in the picker.
- **A converted insurance lead's deal** starts from its expected premium and is named after
  the cover ("Kavitha — Health cover").
- **Issuing a policy wins its deal** on the issue date (B14), so targets count by issue date.
- **A renewal takes the rate card's rate for the next policy year** (J9: 25% → 7.5%); the old
  term's rate is kept only when the card has no rule for that year.

## D-184 — The rest of the Insurance Agent catalogue

Built after the catalogue run of 2026-11-19, on the insurance pack (D-148, D-183):

- **Policy years (J3, J4, J8–J11, J15):** a policy has a premium type (fixed, stepped, variable
  with a yearly increase), a policy term and a premium-paying term. Issuing the first term
  writes a Policy-year row per year — premium, firm or Estimated, commission % from the rate
  card, expected commission. A renewal's real premium and commission replace that year's
  estimate; commission that arrives is written against its year with the effective %.
  A changed premium rewrites the years not yet issued and the commission still expected.
- **Needs and pricing (B1, B2, B6, B7, J5, J6):** Fact-finds work out the life and health gap;
  a rate table by age feeds the Premium calculator, which shows the commission for year 1 and
  renewals. Insurance quotes carry the agent's commission; a quote shared by link
  (`/q/<token>`, 30 days, every open logged and notified) never shows it.
- **Money (C7–C9, C16, C20, G5, G12–G18):** insurer statement lines match policies and pay their
  commission (short payments flagged); a commission-invoice run bills an insurer once per
  commission with GST and TDS; a sub-agent's share is a direct cost and becomes a payout when
  the commission arrives. The dashboard shows commission received, due and clawed back and
  premium held for insurers; the Insurance report has cash today, the year by month, five
  years firm/Estimated with the plan beside it, commission % by year, and is Draft while
  anything is unreconciled.
- **Annual plan (J16–J24):** customers or a commission goal, product mix, premiums and rates →
  year-1 and year-2 (Estimated) commission, quotes and leads needed, monthly working; actuals
  by issue date, a monthly alert when behind; a re-plan supersedes the old version.
- **Compliance (F7, F8, I2–I4, I7, I11):** licences block sales after expiry and with insurers the
  seller isn't appointed with; consent requests by WhatsApp or voice allow two attempts and
  stop on a wrong number (sending through a provider is not connected yet); fact-finds and
  claims log every view; health and income are hidden from sales and calling staff in a new
  insurance business.
- **Claims and dates (D13, D15, D16, E4, E5, E10):** checklist templates can apply to some
  records only (a claim type, a plan); cashless claims have a 2-hour first-response clock and
  a missed one raises a task; escalations get a response date; maturity, payer and birthday
  (with marketing consent) reminders run once.
- **Existing book (H1–H21):** a template; rows loaded into a batch; a check that writes nothing
  (mobile, duplicate and unknown policy numbers and insurers, dates, status, sensitive data
  stripped); then an import that matches customers and leads by mobile, builds households,
  creates policies (transfers from another agent wait as Transfer pending until the insurer
  confirms) and reports what happened; a re-run creates nothing twice; a batch can be archived.
- The CRM's own work (imports, automation) is not held back by stage checklists, and writes
  every field even when the person whose save started it can't see some.

### D-185: The Lawyer CRM

- **Separate records:** Lead (person), Case intake (one issue), Client, Opportunity (fee deal),
  Quote (versions), Legal matter (the real case), Hearing (one date). Closed Won creates the
  matter, its case-type detail and its document checklist; it never closes the matter.
- **People decide:** the conflict check flags names and blocks conversion until an advocate
  records a decision. Statutory periods and tax treatment are starting rules the firm confirms.
- **Access follows assignment:** active advocates get the matter, its children and read on the
  client; ending an assignment removes it and keeps the history. Seniors see their juniors'
  work through the hierarchy. A clerk sees no fees; Accounts sees no case notes or documents.
- **New law firms** get the nine-stage pipeline, lead statuses and firm roles at creation.
  Existing law firms get the roles once at start-up, and the stages only if they set none of
  their own and no record sits on a step the new list lacks.
- **Accepting a quote** records the date, method, engagement letter, payment terms and advance;
  the advance becomes the matter's first payment milestone.
- **Unassigned leads** have no owner until someone is chosen.
- **Retention:** closing sets a retention date 8 years out (the firm can change it). A file on
  legal hold or in retention can't be deleted, nor can its attachments; nothing auto-deletes.
- **Money:** TDS counts as settled, so it never shows as outstanding. Closing needs no balance
  (or a write-off), no scheduled hearing, and the final order or settlement when in court.
- **Not built:** client portal, eCourts sync, e-signature, external storage, real WhatsApp/SMS.
  "Request missing documents" marks items requested and copies the message for a person to send.

### D-186: WhatsApp chat on records

- Each business connects its own WhatsApp Business number (Meta Cloud API). Today by pasting the
  test number's IDs and token on Settings › WhatsApp; Embedded Signup appears only when the server
  has `META_APP_ID` and `META_ES_CONFIG_ID` and Meta has approved the app as a Tech Provider.
- Tokens are stored encrypted and never returned. One webhook serves all businesses; the receiving
  phone number id picks the business. Signatures are checked with `META_APP_SECRET`; each event is
  processed once.
- The chat sits on leads, contacts, accounts, deals and quotes, keyed by the number. Free text,
  products and quote PDFs go inside the 24-hour window; outside it, text goes through the CRM's own
  `cogniz_message` template once Meta approves it, and a quote goes as a note first.
- Replies from unknown numbers become leads. Ticks only move forward. Meta's common errors are shown
  in plain words (131030 test list, 131026 not on WhatsApp).

### D-187: Legal blueprint validation (Gova, 23 Nov 2026)

- **Conflict checks:** nothing found still waits for the main advocate (Awaiting decision). Clear,
  Waived (with reason) or Conflict are final and never deleted. Conversion, linking an intake to a
  deal, and winning a deal all need Clear or Waived. Intakes cleared automatically before this stay
  as they were. A new party on a live matter runs a new check and tells the primary advocate.
- **Access follows the matter:** anything added to a matter is owned by the matter's owner, so a
  reassigned junior loses even what they added. Lists, search, pickers, exports, report rows and
  file links use one rule: owner, roles below, the record's team, minus **ethical walls**. Only the
  main advocate sets walls. Refused file opens are logged.
- **Deadlines:** periods come from the firm's own Deadline rules when set, else starting values. A
  computed date is unconfirmed until an advocate confirms it; changing it needs a reason and keeps
  the old date; deadlines are superseded, never deleted.
- Others: a legal lead needs a mobile or email; retired services can't be picked; GSTIN/PAN formats;
  superseded quotes are locked; the uploader can't verify their own document; reopening needs a
  reason; campaigns are off for law firms; a client with a live matter can't be erased.
- Core fixes for every business: money received on a draft invoice makes it Part paid or Paid; task
  "Remind me" now actually reminds the owner, once. The matter number stays MAT-… (renaming would
  break existing codes).

### D-188: The rest of the legal blueprint

- **Confidentiality:** a client can be Normal, Confidential or Restricted. Restricted clients are
  hidden from search, lists and pickers for anyone who isn't the main advocate, the owner, or on
  the client's team.
- **Workload board** (Legal › Workload): open matters, hearings, hearings not updated, deadlines
  and overdue tasks per advocate. The main advocate sees everyone; others see their team.
- **Escalation:** an overdue deadline or matter task goes to the primary advocate on day 1, their
  senior on day 2 and the main advocate on day 3, once each.
- **Vakalatnama:** marking a hearing Attended without a filed vakalatnama needs a written reason.
- **Tamil:** a client who prefers Tamil gets document requests, quote notes and product details in
  Tamil, and a Tamil message template once Meta approves it.
- **DPDP:** a breach log with the detailed report due 72 hours after discovery (alerts before and
  after); for law firms, an erasure request emails a notice and can be completed only 48 hours
  later, and never during a live matter. Periods are starting values for the lawyer to confirm.
- **Time entries** add to the matter's time, billable value and a derived profit (fee received −
  firm-borne expenses − time value). **In-house requests:** a Legal requester sees only their own
  requests; accepting one opens an internal matter for the chosen counsel.
- **Client portal:** a private 90-day link per matter shows the next hearing, approved
  non-privileged updates and the document checklist. The client uploads files (PDF or photo) and
  signs documents by typing their name (time, IP, browser and file hash recorded; not Aadhaar eSign).
- **eCourts:** the matter has an eCourts button that copies the CNR and opens the official search.
  Automatic status sync is not built: eCourts has no public API and uses a CAPTCHA.
- **External storage:** with `CRM_FILES_IN_S3=true` and the S3 settings, CRM files go to the
  private bucket encrypted with the CRM key, up to 100 MB each.

### D-189: Team work

- One page (Team work, in every menu) lists each person's pending work: tasks, lead follow-ups,
  service due, job cards and appointments, split into overdue, today and the next 7 days.
- Admins (and the owner) see every member with counts and open anyone's list; a manager sees
  their team; everyone else sees only their own ("My work"). Done items never show.

### D-190: Furniture showroom pack, phase 1

- A business whose industry or business type says Furniture gets the furniture pack (the pack
  match now reads the business type too).
- Products get furniture fields: brand, model, category, product type, size in cm (inches worked
  out), seats, bed size, material, finish, upholstery, storage, assembly, packing, delivery days,
  MRP, floor price, margin and margin % (worked out from cost), HSN, warranty per part, display.
- A three-level category tree is created with the shop (Living room › Sofas › L-shape…).
- Build variants makes one product per size × colour × material × fabric with its own SKU and
  price (base + extra per option); running it again adds only what is missing.
- Roles: Sales executive, Service executive, Delivery person, Accountant. Cost, floor price and
  margin are hidden from sales and delivery; the accountant reads and changes nothing.
- A product on a quote or order can't be deleted, only discontinued; barcodes are unique.

### D-191: Phone layout around the CRM

- The phone's footer is five CRM tabs: Home, Customers (Leads · Contacts · Accounts), Products
  (Products · Catalog · Price books · Vehicle stock…), Sales (Opportunities · Test rides · Quotes…)
  and Service (Assets · Invoices · Cases · Service schedule…). A tab shows only the lists the person
  has; a switch row at the top moves between them. Scan, My Cards and Browse open from Home and the
  settings menu instead of the footer.
- Home: the owner and admins see Team follow-ups (missed and today per person, tap to see the
  items), My day, and the business numbers. Everyone else sees My day and quick add buttons.
- Settings (gear on Home) opens the full module menu with team and business profile.

## Seed

- Local/dev: platform workspace `platform`, system roles, owner `ajay@gmail.com` / `Ajay1234`.
  Idempotent. Refused (D-06) when `CRM_APP_ENV=production`.

## D-192 — Billing on the phone (2026-12-03)

The phone layout has its own Billing screen at the same URL as the desktop (`/crm/w/<code>/settings/billing`): plan cards, who to pay for with Select all, paid-until badges, and a sticky total with Pay through Razorpay (same order and verify calls as the desktop). My CRM → More shows the Billing row whenever the business's menu has Billing (billing enforced). My CRM tiles are now a compact three-across grid.

## D-193 — Phone layout v2: role footers, search, drawer, role Homes, product photos (2026-12-06)

The phone layout gives each person the footer and Home of their role (owner, admin, sales, service, customer), named in the business's industry words (navigation/mobile-config.js is the one place that decides; MOBILE_HIDDEN takes desktop-only items out of phone menus without breaking links). A header with one search (phone and vehicle numbers match however they are spaced; codes open directly; "new lead" opens the form; voice where the platform offers it), a side drawer with every other list, phone Settings with the plan card, Approvals and Team work screens. `GET /w/{code}/mobile/home` feeds the Homes in one call, scoped like the dashboard; staff get only their own numbers and a team count, never money. Monthly targets per person (`crm.member_targets`, `PUT /mobile/targets`, owners and admins). Products have a Photos field (objects:photos-v1); the first image is the cover (`GET /mobile/covers`) on the phone grid, the desktop list and gallery, WhatsApp product shares (when the chat is open) and quote PDFs. On by default; `localStorage.mobileV2 = '0'` shows the old layout.

## D-194 — Page by page everywhere; sample product pictures (2026-12-06)

Every list is fetched one page at a time from the server: record lists already were (limit/offset/total); approvals, price-book entries, customer health (with a server-side name search) and business cards now take `limit`/`offset` and return `total` too. The phone lists show 20 a page with Previous/Next instead of growing as you scroll; the desktop uses one ListPager. Products without a photo show a drawn sample picture chosen from the name, category and industry (helmet, bike, car, health or motor policy, sofa, phone, course…; crm/lib/product-art.ts), never stored; a real photo replaces it.

## D-195 — WhatsApp on a record asks which WhatsApp (2026-12-10)

Tapping WhatsApp on a lead, contact, account, deal or quote asks "Business WhatsApp" (the CRM's own chat over the WhatsApp Business API, with products, quotes and templates, kept on the record) or "My WhatsApp" (opens the phone's WhatsApp app with the number). Records without the business chat go straight to the phone's app.

## D-196 — Search plus a Filter button on every phone list (2026-12-10)

Every phone list has its search box beside a Filter button; the status choices (All, New, Working…) live in the filter sheet instead of a row of tabs, and an active filter shows as a chip that clears it. The same for every industry and role.

## D-197 — Live file links: preview, download, thumbnail; replace, cover, category (2026-12-14)

Every uploaded file (product photos, customer documents, PDFs, videos) is stored once, in the database or encrypted in the bucket, and is reached by signed links that need no sign-in: `/api/crm/v1/public/files/{id}/preview|download|thumb?exp=&sig=`. The signature is an HMAC of id, mode and expiry with a key derived from the CRM encryption key; nothing is stored, and a changed mode or expiry is refused. Links the app shows last one to two hours (rounded to the hour so a picture keeps one URL and stays cached); `POST /files/{id}/share` makes a 1–30 day link for a customer and logs it on the record. Preview shows images, PDFs, video and audio in the browser; download saves with the file's own name; anything else (and SVG, and HTML, which is stored as text) is never shown as a page — every answer is `nosniff` and sandboxed. Range requests work (video seeking). Photos get a 480 px JPEG thumbnail at upload (older ones on first use) for lists and covers. Every file answer (`/files`, uploads, record values of Files fields, `/mobile/covers`) carries `previewUrl`, `downloadUrl` and, for images, `thumbUrl`. `PUT /files/{id}` replaces a file in the same place (field position, category, document type, cover); deleting or replacing erases the original bytes and thumbnail (and the bucket object), so every old link stops working at once. Files have a category (given or filed automatically: product, photo, document, video, file) and one cover photo per record (`PATCH /files/{id} {"cover": true}`), which lists, quotes and WhatsApp shares use. Desktop and phone both offer preview, download, copy/send link, replace, set cover and delete.

## D-198 — File storage per business: free space, yearly plans, isolation (2026-12-14)
Every business gets free file space — 100 MB to start, changed by the platform owner in Owner → Billing → File storage (one number for all businesses). For more, a business buys a yearly plan in Settings → Storage (desktop and phone): **500 MB, 1 GB or 10 GB**, priced by the owner (₹199 / ₹349 / ₹1,999 a year to start), paid with Razorpay through the same orders as members (`kind = 'storage'`); the owner can also record a plan paid in hand (cash, UPI, bank, cheque) or give one free. While a plan is active it is the business's total space (never less than the free space; the biggest active plan wins). Buying starts the plan today — unless an active plan at least as big is already running, in which case the new year starts the moment that one ends, so renewing early never loses days; an upgrade starts today. Plans smaller than what the business already keeps can't be bought. When a plan ends, nothing is deleted: the files stay and keep working, but uploads, replacements and portal uploads above the limit are refused with 507 `storage_full` until the business renews or deletes files. Only the business's Super Admin and Admins buy; everyone sees the usage (photos, PDFs, videos, other documents), the plan, its end date and days left. The platform's own workspaces have no limit.
Space counts the live files of the business only (deleted and replaced files are erased and stop counting at once). A replace counts only the difference.
**Isolation.** Every file row belongs to one business (`workspace_id`) and one record; every signed-in file route looks the file up by id *and* the caller's business, so another business — even one guessing ids, even through its own URL — gets 404, and its storage never counts another's files. Signed public links are HMACs over the file id and expiry, so they can't be forged or retargeted. In a bucket, each object's key is `crm-files/<business id>/<random id>` (never a file name), and bytes are encrypted with the CRM key before they leave the server.
**Providers.** Files sit in the database today and move to any S3-compatible bucket by configuration (`CRM_FILES_IN_S3`; AWS S3, Cloudflare R2, Google Cloud Storage's S3 interface, MinIO, DigitalOcean Spaces). Storage goes through one small interface (`records.FileStore`: put, get, and optional delete), so Azure Blob or Google's native API is one new driver of three methods — nothing else in the CRM changes, and because objects are encrypted and named by business, moving providers is a straight copy of objects.

## D-199 — Files saved before live links are brought up to date; the owner's Files check (2026-12-14)
Files uploaded before D-197 (product photos, lead and customer documents, quotation and delivery PDFs, in every business) already have live links: links are made from the file's id and signed on the fly, so nothing has to be copied or converted. What older files lacked is caught up at every server start, in small batches and only where missing: a category (product, photo, document, video, file — the same rule as new uploads), a 480 px thumbnail for JPEG/PNG photos, and a cover for products and other pictured records that had photos but no cover (the photo they already showed first). Nothing is moved, renamed or deleted, and a second run changes nothing; a photo that can't be thumbnailed keeps showing the photo itself. The same code runs locally and on live (on the first start after deploy).
The owner sees it in Owner → Billing → Files check (`GET /platform/files/health`): files and space in all businesses, where they are kept (database or bucket), how many older files are still to catch up, files whose bytes are missing, and the five oldest files with their Preview/Download links to open. "Check every file" (`?verify=1`) reads every file back and lists any that can't be read or don't match their saved size.
Other stored pictures are outside this: WhatsApp media stays with its message (opened inside the CRM chat), and the CardFlow card app's own card images keep their own links.

## D-200 — Moving a whole database through the app (one-time, token-gated) (2026-12-14)
Live's database can only be reached from its own server (the office network refuses the database host), so a full move goes through the app. `go run ./cmd/crmexport` reads every table of schemas `crm` and `public` from a source database and writes a bundle (COPY rows, sequences) sealed with the **target's** encryption key. `POST /api/crm/v1/platform/transfer/import` exists only while `CRM_TRANSFER_UNTIL` (a date at most 3 days ahead; it switches itself off after) or `CRM_TRANSFER_TOKEN` (32+ characters, then required in `X-Transfer-Token`) is set on the target, and accepts only a bundle sealed with the target's own encryption key. `?mode=inspect` (the default) only reports the target's businesses, people, files and last activity next to the bundle's, plus anything that would stop it; `?mode=apply` replaces every row in one transaction — if anything fails, nothing changes — then the server restarts. Rules kept by the move: each server keeps its own record of applied schema changes and both must match; tables that belong to a database extension (such as PostGIS's `spatial_ref_sys` on Neon) are left alone; where the target's older app tables (`public`) lack some of the source's columns, only the columns both have are loaded and the rest are listed in the reply; sign-ins, one-time codes, saved request keys, password resets and the event queue are not carried (the queue would replay every past change, with its emails and WhatsApp messages); the platform owner keeps the target's password; the CRM's rule triggers are paused only inside the transaction (the source data was valid) and foreign-key loops (a business pointing at a lead that points back) are loaded empty and filled in at the end. Remove the variable as soon as the move is done; the route disappears with it.
On 2026-12-14 local replaced live this way (Ajay's choice), after a Neon branch `backup-before-local-import-2026-12-14` was made of live. Generated sample pictures (the Hero bike PNGs, the test JPEGs) were left out and removed from the products' photo lists, so those products show the drawn sample picture; the local WhatsApp connection was left out (its token was sealed with the local key).

## D-201 — Access is worked out in linear time (2026-12-15)
Every request inside a business works out the person's access (`access.ForMembership` → `Combine` → `Normalize`). `Normalize` looked each object up by copying the whole permission catalog, and `Combine` normalized every role once per catalog object, so each request cost (objects)² work. With 111 objects defined as data that was ~0.1 s of CPU per request on a laptop and 4–50 s on the free Render instance (0.1 CPU) right after live received the full local data. Lookups now use an index built when the custom objects change (first object with a key wins, as before), and each role's rules are normalized once per request. Same results; a business request is ~5 ms locally, and the end-to-end suite went from ~280 s to ~20 s.

## D-202 — Products sent as photos, card view, clearer price books, documents on the phone (2026-12-15)

WhatsApp: staff pick products from a popup of photo cards (name, price), up to 10 at once, on the desktop and the phone. Inside the 24-hour window each product goes as its cover photo with name and price as the caption, so WhatsApp shows them together as an album. Outside it WhatsApp takes only an approved template, so the names and prices go now and each photo waits in `crm.whatsapp_pending` (migration 0049) and is sent by itself the moment the customer replies; quote PDFs sent outside the window wait the same way. A waiting share lasts 7 days and is claimed before sending, so a repeated webhook never sends it twice. Photos sent or received show inline in the chat. WhatsApp takes only JPEG and PNG photos, so uploads in other formats (AVIF, WebP, HEIC) are turned into JPEG in the browser first; photos uploaded earlier in those formats need uploading again to be shared.

Lists of things with photos (products, catalog, stock) have a List / Cards switch, remembered per list. A price book page leads with its price list as a full-width table: MRP, offer price, what the customer saves, the largest extra discount, and the dates with "on now / ends in N days". Related lists format amounts and dates ("Amount ₹1,56,794.40", "5 Nov 2026") instead of raw values. Quotes, orders and invoices have View (the document as the customer gets it, before printing) on the desktop, and "View quotation / invoice" with Print / Save as PDF on the phone.

## D-203 — The app opens, loads and signs in with motion; phone sign-in lands on the phone layout (2026-12-15)

Signing in on a phone now opens the phone layout (bottom tabs) straight away. Before, the first screen after sign-in was the desktop page at phone width, because the business addresses (/<code>/…) were only learned by the next /me fetch; sign-in now uses the same /me fetch that learns them.

The native app is called "Cogniz CRM" on the phone (Android label, iOS display name, Capacitor appName). The app id stays app.cardflow.mobile so the new build installs over the old one.

The strips behind the phone's status bar and gesture bar take the app's colours — the screen background on top, the tab bar's at the bottom — in the app's own light or dark theme, not the phone's setting; the native shell is told (window.CognizBars.setDark) so its icons stay readable.

One loader everywhere: a 3D stack of the logo's record cards that float apart and together while turning (public/index.html styles, CzLoader component). It is the opening screen (shown before any script loads, at least ~1.1 s, ending by diving into the app once the session is known), the full-page and workspace loaders on the desktop, and the phone's loading states. Changing the desktop theme reveals the new colours in a circle from the switch (View Transitions; instant where unsupported or with reduced motion).

Sign-in codes (mobile and email): while the server checks, the six digits lift into a turning 3D ring and a magnifying glass sweeps over them; right code — each digit flips green, a tick pops with a short chime, and the scene dives into the CRM; wrong code — a red shake and the form returns with its message. The check is shown for at least 1.3 s, which adds about 2.8 s to a successful sign-in.

## D-204 — The phone shows only the CRM's own notifications (2026-12-16)

The native app no longer schedules the old CardFlow reminders (every 5 minutes: "log in and connect…", "publish your business…", "back up your contacts…"). Every start clears them — queued and already in the tray — so phones that scheduled them stop showing them.

What the phone shows now is the bell: while the app is open or recently used, each new unread notification of the open business (checked every minute) appears as a phone notification, and tapping it opens its record. The first check of a business only remembers where the list is, so old notifications are never replayed. Settings → Notifications has one switch for this. Alerts while the app is fully closed need server push (Firebase / APNs), which is not set up.

## D-205 — Billing a vehicle asks its chassis, engine and RC date; billing a phone asks both IMEIs; one photo per product (2026-12-16)

A dealer can't bill a vehicle, and a mobile shop can't bill a phone, without the numbers that make that unit the customer's. The server checks every way an invoice becomes billed (status changed from draft, or the invoice made by a full payment on a quote): when a line is a vehicle or a phone, it refuses with `unit_numbers_needed` (422) and lists one unit per piece sold. The app opens a popup — vehicle: chassis number (VIN), engine number, the date the RC is expected; phone: IMEI 1 and IMEI 2 — and sends the answers back in the `X-Unit-Numbers` header on the same request. Wrong answers come back field by field (chassis/engine 6–20 letters or digits, IMEI 15 digits, no repeats, not sold before, RC date today or later). "Not now" keeps the invoice a draft.

What an item is: its new "Numbers asked at billing" setting (vehicle / phone / none) decides; without it, an item with a service plan or a vehicle category is a vehicle, and an item with a phone's name is a phone; services and accessories (helmet, guard, cover, glass, charger…) ask nothing. Automotive businesses are asked about vehicles, mobile shops about phones.

Billing then makes the customer's vehicle (asset) with its numbers — reusing the booking's vehicle if there is one — opens its registration with the RC date, gives the person who billed a task "Get the RC" due that day, and writes the numbers on the invoice (printed under "Vehicle details" / "Phone details"). A phone gets a year's warranty. Vehicles waiting for their RC show on the dashboard ("RC pending", desktop and phone, late ones in red), as a chip on the vehicle in lists and cards, and as a box on the vehicle's page to type the RC number; saving it moves the registration to "RC issued" and closes the task.

Price books show their prices as a list or as photo cards (desktop and phone). The product's photos are the master: the catalog, price book, stock and customer vehicles show the product's photo (their own only when the product has none), and a catalog entry's gallery is its product's photos. "Colours available" is picked from colour chips (stored as before, "Red, Black, Blue") and shown as colour dots.

## D-206 — The phone app opens with the Cogniz logo, smoothly; no doubled gaps above the header and below the tab bar (2026-12-16)

The Android app's icon is the Cogniz CRM logo (teal tile, white lines and dot), drawn from the web `LogoMark`: legacy, round and adaptive icons (with a monochrome layer for themed icons). The old CardFlow dark purple opening picture is gone: the phone's own opening screen is the light app background with the logo in the middle, and the web opening screen (public/index.html) starts from that same logo in the same place, so the start is one motion. The web opening screen now animates only transform and opacity (the logo's bars draw in, the dot pops, a gentle pulse and a running bar), stays at least 0.65 s and fades out in 0.3 s when the first screen is ready.

The phone layout left the status-bar and gesture-bar room twice: once on the page box (`#root` / `.cf-phone-root`, from the measured insets) and again in the header, tab bar and other bars (`env(safe-area-inset-*)`). Those boxes now set `--cz-in-top/bottom: 0px`, and the bars inside them use that, so they keep only their own 10px; sheets shown outside the box still keep clear of the bars.

## D-207 — Phone lists: search behind the filter button, page arrows only at the end of the list (2026-12-16)

On the phone, every list (products, customers, deals…) shows the title and count with the ＋ and a filter button beside it; the separate search row is gone. The filter button opens "Search and filter": a search box, the statuses, and "Show N results". What's in use shows as chips under the tabs (tap to clear) and the button turns dark with a dot. The page arrows are the last thing in the list, so they come up only once you reach the last card and scroll away when you go back up; the cards get the whole screen.

## D-208 — Stay signed in for a month on browsers and until sign-out in the app; one sign-in per kind of device (2026-12-16)

The phone app opens straight into the business while its sign-in lasts: "/" in the app now checks the session (it used to always show "Create your own CRM", which looked like being signed out). The app's sign-in slides with every use and only ends when the app isn't opened for 6 months (5-year ceiling). A browser stays signed in for 30 days — Admins too; only the owner console still ends after 30 minutes unused.

A person can be signed in on one computer browser, one phone browser, the phone app and one tablet at the same time (kind from the browser and the app's own hint: X-Device-Kind tablet/phone). Each device keeps its own id (X-Device-Id, in local storage): signing in again on the same device quietly replaces its old sign-in. Signing in on a second device of a kind already in use puts the new sign-in on hold (crm.sessions.device_hold): it can see no data, and the next step is "/crm/device-check" — "You're already signed in on Chrome on Windows, last used …" with "Sign out there and continue here" or "Cancel". The device that was signed out gets `signed_in_elsewhere` and its sign-in page says why. The owner console isn't limited. Migration 0050 adds device_kind, device_id, device_hold and revoked_reason.

## D-209 — Storage is the whole team's: anyone can see and buy it, everyone sees who bought it (2026-12-16)

Storage was already per business (a plan sets the business's space for every member). Now the Storage page is in everyone's settings (computer and phone), anyone in the business can buy a plan, and the page tells everyone "Your team already has the 1 GB plan, bought by Ramesh on 16 Dec — everyone shares this space, no one else needs to buy it". Each plan in the history shows who bought it.

## D-210 — Every record photo is 4:3, cropped before it is uploaded (2026-12-16)

Product, vehicle and other record photos are saved 4 wide × 3 high so cards, lists, quotes and shares never stretch. A photo of any other shape opens a crop window (computer and phone alike, src/crm/lib/photo-crop.ts): the frame is fixed at 4:3, the person drags and zooms (pinch, wheel, slider; "Fit whole photo" puts the whole picture on white; "Fill the frame"), then saves. Photos already 4:3 go straight up. Saved at most 1600 × 1200 JPEG. Phone photo thumbnails and product cards, and the desktop photo box, show photos at 4:3. Documents and PDFs aren't touched.

## D-211 — The business sidebar's sections look like menu entries (2026-12-16)

The section names were small grey capitals in a long list. Each section is now a full row like the pages above it: a small coloured icon picked from the section's name (Customer journey → people, Products & stock → box, Service → spanner…; any other name gets its first page's icon and a steady colour), the name in normal case, a count badge and an arrow that turns when it opens. A divider separates the sections from Dashboard, Team work, Pipeline and Forecast. Sections still open one at a time; they now slide open, with their pages under a thin guide line, and a closed section holding the page you are on shows a dot. The owner console's sidebar is unchanged.

## D-212 — Facebook & Instagram lead ads come straight into the CRM; every lead says where it came from (2026-12-31)

Settings › **Facebook & Instagram leads** (businesses) and Platform CRM › Facebook & Instagram leads (owner console). "Connect Facebook" opens Facebook Login for Business (server-side redirect, configuration "Cogniz Lead Ads" in the platform's Meta app: pages_show_list, pages_read_engagement, pages_manage_metadata, pages_manage_ads, leads_retrieval, business_management, ads_read). The person picks their Pages; we keep each Page's token encrypted (never sent out), subscribe the Page to `leadgen`, and load its instant forms. A Page belongs to one business.

A new lead reaches us by webhook (`/public/meta/webhook`, signed with the app secret; the server registers this webhook with Meta itself, so nothing is copied by hand) and is fetched with the Page token. It becomes a lead with source **Facebook ad** or **Instagram ad**, the campaign, ad and form in "Where this lead came from", the form's custom answers in the description, owned by the person chosen for that form (else whoever connected the Page), who is notified. The same mobile number (or email) adds an "enquired again" note to the open lead instead of a second lead. Each Meta lead is saved once (meta_lead_events). Every 5 minutes the server retries failed fetches and asks each Page's forms for leads the webhook missed; connecting also brings in the last 90 days. "Check for new leads" does it at once. The page shows Pages, forms (who gets their leads), counts and the latest ad leads with their campaign.

Lead sources gain Facebook ad, Instagram ad, WhatsApp, Google ad and YouTube; leads started from a WhatsApp chat now say WhatsApp. Test mode: only people with a role on the Meta app can connect until Meta's App Review; test leads come from Meta's Lead Ads Testing Tool. Migration 0051.

## D-213 — Ad campaigns in the CRM: status, spend, reach and leads, one click to Ads Manager (2026-12-31)

Facebook & Instagram leads gets two tabs. **Campaigns** (first): every campaign in the ad accounts shared when connecting Facebook (ads_read; the person's long-lived token, about 60 days, stored encrypted; connecting again renews it), with its status in plain words (Running, Paused, In review, Rejected, Has issues, Needs payment method…), budget, spent, people reached, clicks, Meta's lead count, the leads that came into the CRM and how many were converted, and cost per lead — for today, 7, 30, 90 days or all time, running first. Each campaign has **View** (opens it in Ads Manager) and opens in place to show its ads (status, numbers, Open), spend by day and the CRM leads it brought. Campaigns known only from their leads still show, with the CRM's numbers. Numbers are cached three minutes; Refresh fetches again. **Pages, forms & leads**: View Page, Lead forms, Leads Center and View form links; per form a **Bike / product** (the business's models, else products) that every lead from the form comes in with; the latest leads link their campaign and ad to Ads Manager, or say "No ad (form only)". Each Meta lead keeps its campaign, ad set and ad ids. A lead whose fields the CRM won't take (letters in a phone, Meta's test placeholders) is still saved, without those fields, with what was sent in its description. Migration 0052.
