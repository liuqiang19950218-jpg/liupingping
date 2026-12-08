-- 013: Explicit import authorization for the goods/invoice/receivables team.
-- A row is the grant. Deleting the row revokes access; ADMIN is not seeded.
-- is_leader is optional workflow metadata and is not required for import access.
BEGIN;

CREATE TABLE IF NOT EXISTS recon.auth_import_grants (
  account_id text PRIMARY KEY REFERENCES recon.auth_accounts(account_id),
  is_leader boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The runtime must be able to read its explicit grant. No INSERT/UPDATE/DELETE
-- privilege is granted, and no account is automatically authorized.
GRANT SELECT ON TABLE recon.auth_import_grants TO quarterly_app;

INSERT INTO recon.schema_migrations(version)
VALUES ('013_import_authorization') ON CONFLICT(version) DO NOTHING;
COMMIT;
