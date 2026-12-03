-- Files kept outside the database (D-188): when the server is set up with an S3-compatible
-- bucket, a file's encrypted bytes live there and only the key is kept here. Only additions.
ALTER TABLE crm.files ADD COLUMN IF NOT EXISTS storage_key text;
