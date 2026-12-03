-- WhatsApp chat (D-186): each business connects its own WhatsApp Business number. Messages in
-- both directions are kept per business and shown on the lead, contact, account or deal with
-- the same number. The access token is stored encrypted. Only additions.
CREATE TABLE IF NOT EXISTS crm.whatsapp_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL UNIQUE REFERENCES crm.workspaces(id),
  phone_number_id text NOT NULL UNIQUE,
  waba_id text NOT NULL DEFAULT '',
  display_phone text NOT NULL DEFAULT '',
  business_name text NOT NULL DEFAULT '',
  token_enc bytea NOT NULL,
  pin_enc bytea,
  connected_via text NOT NULL DEFAULT 'manual',
  status text NOT NULL DEFAULT 'connected',
  webhook_subscribed boolean NOT NULL DEFAULT false,
  templates jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_error text NOT NULL DEFAULT '',
  connected_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_checked_at timestamptz
);

CREATE TABLE IF NOT EXISTS crm.whatsapp_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id),
  wa_message_id text,
  direction text NOT NULL,
  peer text NOT NULL,
  peer_name text NOT NULL DEFAULT '',
  kind text NOT NULL DEFAULT 'text',
  body text NOT NULL DEFAULT '',
  template_name text NOT NULL DEFAULT '',
  media bytea,
  media_type text NOT NULL DEFAULT '',
  media_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'sent',
  error_code integer,
  error_text text NOT NULL DEFAULT '',
  lead_id uuid,
  contact_id uuid,
  account_id uuid,
  quote_id uuid,
  sent_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  status_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_messages_wamid ON crm.whatsapp_messages (workspace_id, wa_message_id) WHERE wa_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS whatsapp_messages_peer ON crm.whatsapp_messages (workspace_id, peer, created_at);

-- Every webhook delivery Meta retries is processed once.
CREATE TABLE IF NOT EXISTS crm.whatsapp_events (
  event_key text PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now()
);
