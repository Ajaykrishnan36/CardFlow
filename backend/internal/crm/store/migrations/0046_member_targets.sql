-- Monthly sales targets per person (D-193): what a person should sell in a month (units, and
-- optionally an amount), set by an owner or admin. The phone's Sales Home shows a ring
-- against it. Only additions.
CREATE TABLE IF NOT EXISTS crm.member_targets (
  workspace_id uuid NOT NULL REFERENCES crm.workspaces(id) ON DELETE CASCADE,
  identity_id uuid NOT NULL,
  month date NOT NULL,
  units integer NOT NULL DEFAULT 0 CHECK (units >= 0),
  amount numeric(18, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  set_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, identity_id, month)
);
