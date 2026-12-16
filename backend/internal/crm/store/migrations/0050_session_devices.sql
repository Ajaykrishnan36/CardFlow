-- One sign-in per kind of device (D-208): a person may be signed in on one computer browser,
-- one phone browser, one phone app and one tablet at a time. A sign-in on a second device of
-- the same kind waits (device_hold) until the person chooses to sign the other one out.
-- Only additions.
ALTER TABLE crm.sessions ADD COLUMN IF NOT EXISTS device_kind text;
ALTER TABLE crm.sessions ADD COLUMN IF NOT EXISTS device_id text;
ALTER TABLE crm.sessions ADD COLUMN IF NOT EXISTS device_hold boolean NOT NULL DEFAULT false;
ALTER TABLE crm.sessions ADD COLUMN IF NOT EXISTS revoked_reason text;
CREATE INDEX IF NOT EXISTS sessions_identity_live_idx ON crm.sessions (identity_id) WHERE revoked_at IS NULL;
