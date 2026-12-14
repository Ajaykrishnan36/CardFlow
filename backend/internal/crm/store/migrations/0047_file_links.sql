-- Live file links (D-197): every file has signed Preview and Download links that work without
-- signing in, a small thumbnail for lists, a category and one cover photo per record.
-- Only additions.
ALTER TABLE crm.files ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE crm.files ADD COLUMN IF NOT EXISTS is_cover boolean NOT NULL DEFAULT false;
ALTER TABLE crm.files ADD COLUMN IF NOT EXISTS thumb bytea;
ALTER TABLE crm.files ADD COLUMN IF NOT EXISTS purged_at timestamptz;
CREATE INDEX IF NOT EXISTS files_ws_category_idx ON crm.files (workspace_id, category) WHERE deleted_at IS NULL;
