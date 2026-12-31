-- Facebook & Instagram lead ads (D-212). A business connects its Facebook Pages; every lead
-- from those Pages' instant forms becomes a lead in that business. A Page belongs to one
-- business at a time. Page tokens are stored encrypted and never sent to a browser.

CREATE TABLE IF NOT EXISTS crm.meta_lead_pages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  page_id         text NOT NULL UNIQUE,
  page_name       text NOT NULL DEFAULT '',
  picture_url     text NOT NULL DEFAULT '',
  token_enc       bytea NOT NULL,
  subscribed      boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'connected',
  last_error      text NOT NULL DEFAULT '',
  connected_by    uuid,
  last_lead_at    timestamptz,
  last_sync_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meta_lead_pages_ws_idx ON crm.meta_lead_pages (workspace_id);

-- The page's instant forms, with who gets their leads.
CREATE TABLE IF NOT EXISTS crm.meta_lead_forms (
  form_id         text PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  page_id         text NOT NULL,
  name            text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT '',
  owner_id        uuid,
  leads           integer NOT NULL DEFAULT 0,
  last_lead_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meta_lead_forms_page_idx ON crm.meta_lead_forms (page_id);

-- Every lead Meta told us about (webhook or the catch-up check), once.
CREATE TABLE IF NOT EXISTS crm.meta_lead_events (
  leadgen_id      text PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  page_id         text NOT NULL,
  form_id         text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'new',
  error           text NOT NULL DEFAULT '',
  lead_id         uuid,
  name            text NOT NULL DEFAULT '',
  platform        text NOT NULL DEFAULT '',
  campaign        text NOT NULL DEFAULT '',
  ad_name         text NOT NULL DEFAULT '',
  via             text NOT NULL DEFAULT 'webhook',
  tries           integer NOT NULL DEFAULT 0,
  lead_created_at timestamptz,
  received_at     timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz
);
CREATE INDEX IF NOT EXISTS meta_lead_events_ws_idx ON crm.meta_lead_events (workspace_id, received_at DESC);
CREATE INDEX IF NOT EXISTS meta_lead_events_retry_idx ON crm.meta_lead_events (status) WHERE status IN ('new', 'failed');
