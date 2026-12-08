-- REVIEW ONLY. Never execute in 8011/8000 without DBA approval, backup, and role review.
-- This is a proposed source for the NOLOGIN group required by 017.
DO $role_review$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'quarterly_ledger_importer') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_roles WHERE rolname = 'quarterly_ledger_importer'
        AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb
        AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls
    ) THEN
      RAISE EXCEPTION 'Existing quarterly_ledger_importer role has unsafe attributes';
    END IF;
  ELSE
    CREATE ROLE quarterly_ledger_importer NOLOGIN NOSUPERUSER NOCREATEDB
      NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
  END IF;
END;
$role_review$;
-- No membership, password, object grant, or application account is created here.
-- 017 grants only the reviewed object privileges after its own preflight.
