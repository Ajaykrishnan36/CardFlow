-- WhatsApp shares that wait for the customer's reply (D-202). Outside the 24-hour window
-- WhatsApp takes only an approved template, so product photos and quote PDFs can't go first:
-- the template note goes now and each waiting photo or PDF is sent the moment the customer
-- writes back (the window is then open). A share waits up to 7 days. Only additions.
CREATE TABLE IF NOT EXISTS crm.whatsapp_pending (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  peer         text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('product', 'quote')),
  ref_id       uuid NOT NULL,
  lang         text NOT NULL DEFAULT '',
  lead_id      uuid,
  contact_id   uuid,
  account_id   uuid,
  sent_by      uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz
);
CREATE INDEX IF NOT EXISTS whatsapp_pending_waiting ON crm.whatsapp_pending (workspace_id, peer, created_at) WHERE sent_at IS NULL;
