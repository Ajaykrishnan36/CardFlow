-- File storage per business (D-198): every business gets free space (100 MB to start, set by
-- the owner). More space is a yearly plan — 500 MB, 1 GB or 10 GB — paid through Razorpay
-- (or recorded by the owner when paid in hand). A plan sets the business's total space while
-- it is active; renewing queues the next year after the current one. Storage is paid through
-- the same orders as members, marked kind = 'storage'. Only additions.
ALTER TABLE crm.billing_orders ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'members';
ALTER TABLE crm.billing_orders ADD COLUMN IF NOT EXISTS storage_plan text;
ALTER TABLE crm.billing_orders ADD COLUMN IF NOT EXISTS storage_mb int;

CREATE TABLE IF NOT EXISTS crm.storage_packs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  plan         text NOT NULL,
  mb           int  NOT NULL CHECK (mb > 0),
  starts_at    timestamptz NOT NULL DEFAULT now(),
  ends_at      timestamptz NOT NULL,
  order_id     uuid REFERENCES crm.billing_orders(id) ON DELETE SET NULL,
  method       text NOT NULL DEFAULT 'razorpay',
  note         text,
  created_by   uuid REFERENCES crm.identities(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS storage_packs_ws_idx ON crm.storage_packs (workspace_id, ends_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS storage_packs_order_idx ON crm.storage_packs (order_id) WHERE order_id IS NOT NULL;
