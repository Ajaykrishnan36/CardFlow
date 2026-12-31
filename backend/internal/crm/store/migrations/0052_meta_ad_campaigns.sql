-- Ad campaigns in the CRM (D-213). The ad accounts a business shares when it connects
-- Facebook, so the CRM can show each campaign's status, spend, reach, clicks and leads next
-- to the leads it brought. The person's Facebook token is stored encrypted, never sent out.

CREATE TABLE IF NOT EXISTS crm.meta_ad_accounts (
  workspace_id    uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  account_id      text NOT NULL,
  name            text NOT NULL DEFAULT '',
  currency        text NOT NULL DEFAULT '',
  account_status  integer NOT NULL DEFAULT 0,
  business_name   text NOT NULL DEFAULT '',
  token_enc       bytea NOT NULL,
  token_expires   timestamptz,
  connected_by    uuid,
  last_error      text NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, account_id)
);

-- Which campaign, ad set and ad each Meta lead came from.
ALTER TABLE crm.meta_lead_events ADD COLUMN IF NOT EXISTS campaign_id text NOT NULL DEFAULT '';
ALTER TABLE crm.meta_lead_events ADD COLUMN IF NOT EXISTS adset_id text NOT NULL DEFAULT '';
ALTER TABLE crm.meta_lead_events ADD COLUMN IF NOT EXISTS ad_id text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS meta_lead_events_campaign_idx ON crm.meta_lead_events (workspace_id, campaign_id);

-- The bike / product a form is about: its leads come in with it filled.
ALTER TABLE crm.meta_lead_forms ADD COLUMN IF NOT EXISTS item_object text NOT NULL DEFAULT '';
ALTER TABLE crm.meta_lead_forms ADD COLUMN IF NOT EXISTS item_id text NOT NULL DEFAULT '';
ALTER TABLE crm.meta_lead_forms ADD COLUMN IF NOT EXISTS item_label text NOT NULL DEFAULT '';
