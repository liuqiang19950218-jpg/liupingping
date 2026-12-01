-- REVIEW CANDIDATE ONLY. Never run before Hermes approves the test migration plan.
-- Test-only target guard; this file is not in the ordinary migrations directory.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'quarterly_recon_v3_test' THEN
    RAISE EXCEPTION 'V3 test database only';
  END IF;
  IF current_setting('server_version_num')::integer < 160000 OR
     current_setting('server_version_num')::integer >= 170000 THEN
    RAISE EXCEPTION 'PostgreSQL 16 required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='quarterly_app' AND NOT rolcanlogin
      AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls) THEN
    RAISE EXCEPTION 'quarterly_app permission group not prepared';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version='010_independent_account_authorization') OR
     NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version='011_account_write_safety') THEN
    RAISE EXCEPTION '010 and 011 must be applied once before compatibility patch';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_default_acl d, LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclobjtype IN ('r','S') AND a.grantee=0) THEN
    RAISE EXCEPTION 'PUBLIC default table or sequence grants require review';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_default_acl d, LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclobjtype IN ('r','S')
      AND a.grantee=(SELECT oid FROM pg_roles WHERE rolname='quarterly_app')) THEN
    RAISE EXCEPTION 'quarterly_app default table or sequence grants require review';
  END IF;
END $$;

-- Both base-import paths already write/read this field, but none of the
-- specified original migrations creates it in a fresh V3 test database.
ALTER TABLE recon.reconciliations ADD COLUMN IF NOT EXISTS source_row_key text;

GRANT USAGE ON SCHEMA recon TO quarterly_app;
-- Replace the broad 005-008 grants with an explicit runtime contract. The
-- server AuthContext still enforces individual account and regional policy.
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA recon FROM quarterly_app, PUBLIC;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA recon FROM quarterly_app, PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA recon REVOKE ALL ON TABLES FROM quarterly_app, PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA recon REVOKE ALL ON SEQUENCES FROM quarterly_app, PUBLIC;

GRANT SELECT, INSERT ON TABLE recon.quarters, recon.regions, recon.account_sets,
  recon.customers, recon.reconciliations, recon.import_batches,
  recon.difference_items, recon.followup_items, recon.followup_events,
  recon.material_status, recon.spd_dashboard_rows, recon.ledger_datasets,
  recon.ledger_verification_entries, recon.migration_manifests TO quarterly_app;
GRANT SELECT ON TABLE recon.ledger_invoices TO quarterly_app;
GRANT INSERT ON TABLE recon.audit_logs TO quarterly_app;

GRANT UPDATE (company_receivable, customer_book_amount, reconciliation_difference,
  reconciliation_status, solution_date, solution, bad_debt_amount, bad_debt_reason,
  adjustment_amount, adjustment_reason, financial_attention, process_stage,
  owner_name, manual_resolution_status, updated_at, version)
  ON TABLE recon.reconciliations TO quarterly_app;
GRANT UPDATE (category, invoice_no, invoice_date, difference_amount,
  difference_description, attachment_keys, verification_status, updated_at,
  version, deleted_at, deleted_by_account_id, deleted_reason)
  ON TABLE recon.difference_items TO quarterly_app;
GRANT UPDATE (follow_status, risk_level, process_stage, expected_complete_at,
  next_follow_up_at, latest_follow_up_at, closed_at, updated_at, version,
  deleted_at, deleted_by_account_id, deleted_reason)
  ON TABLE recon.followup_items TO quarterly_app;
GRANT UPDATE (provided, raw_value, source_batch_id, updated_at,
  deleted_at, deleted_by_account_id, deleted_reason)
  ON TABLE recon.material_status TO quarterly_app;
GRANT UPDATE (deleted_at, deleted_by_account_id, deleted_reason)
  ON TABLE recon.spd_dashboard_rows TO quarterly_app;
GRANT UPDATE (is_active) ON TABLE recon.ledger_datasets TO quarterly_app;
GRANT UPDATE (status, inserted_count, updated_count, skipped_count)
  ON TABLE recon.import_batches TO quarterly_app;

GRANT SELECT ON TABLE recon.auth_accounts TO quarterly_app;
GRANT UPDATE (password_hash,password_changed_at,active,session_limit,updated_at)
  ON TABLE recon.auth_accounts TO quarterly_app;
GRANT SELECT, INSERT ON TABLE recon.auth_sessions TO quarterly_app;
GRANT UPDATE (revoked_at,revoked_reason) ON TABLE recon.auth_sessions TO quarterly_app;
GRANT SELECT, INSERT ON TABLE recon.auth_login_attempts TO quarterly_app;
GRANT INSERT ON TABLE recon.auth_audit_logs TO quarterly_app;
GRANT SELECT, INSERT ON TABLE recon.account_attachments TO quarterly_app;
GRANT UPDATE (deleted_at,deleted_by_account_id,deleted_reason)
  ON TABLE recon.account_attachments TO quarterly_app;
GRANT USAGE ON SEQUENCE recon.auth_login_attempts_id_seq TO quarterly_app;
GRANT USAGE ON SEQUENCE recon.auth_audit_logs_id_seq TO quarterly_app;
GRANT USAGE ON SEQUENCE recon.audit_logs_id_seq TO quarterly_app;

-- A forward repair keeps the existing 011 file and its execution history intact.
DROP TRIGGER IF EXISTS v3_record_provenance ON recon.account_attachments;
CREATE TRIGGER v3_record_provenance BEFORE INSERT OR UPDATE OR DELETE
  ON recon.account_attachments FOR EACH ROW
  EXECUTE FUNCTION recon.v3_record_provenance();

INSERT INTO recon.schema_migrations(version)
VALUES ('012_v3_permissions_trigger_candidate') ON CONFLICT(version) DO NOTHING;
COMMIT;
