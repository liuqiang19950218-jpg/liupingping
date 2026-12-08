-- 018: forward-only runtime ACL correction after the original 002/006 grants.
-- Preserve the bytes and checksums of every earlier migration.
BEGIN;
DO $preflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'quarterly_app'
                 AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb
                 AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls) THEN
    RAISE EXCEPTION 'quarterly_app must be a restricted NOLOGIN group';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
             WHERE r.rolname = 'quarterly_app') THEN
    RAISE EXCEPTION 'quarterly_app inherits another role; inspect before ACL repair';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             JOIN pg_roles r ON r.oid = c.relowner
             WHERE n.nspname = 'recon' AND r.rolname = 'quarterly_app') THEN
    RAISE EXCEPTION 'quarterly_app owns recon objects; ACL repair cannot restrict ownership';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version = '002_runtime_access')
     OR NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version = '006_ledger_verification_runtime')
     OR NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version = '010_independent_account_authorization')
     OR NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version = '011_account_write_safety')
     OR NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version = '013_import_authorization')
     OR NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version = '014_complete_business_audit')
     OR NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version = '015_r44_yancheng_account')
     OR NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version = '017_historical_ledger_import_audit') THEN
    RAISE EXCEPTION '018 prerequisite migration records are incomplete';
  END IF;
END;
$preflight$;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA recon FROM quarterly_app, PUBLIC;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA recon FROM quarterly_app, PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA recon REVOKE ALL ON TABLES FROM quarterly_app, PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA recon REVOKE ALL ON SEQUENCES FROM quarterly_app, PUBLIC;
REVOKE CREATE ON SCHEMA recon FROM quarterly_app, PUBLIC;
GRANT USAGE ON SCHEMA recon TO quarterly_app;

GRANT SELECT, INSERT ON TABLE recon.quarters, recon.regions, recon.account_sets,
  recon.customers, recon.reconciliations, recon.import_batches,
  recon.difference_items, recon.followup_items, recon.followup_events,
  recon.material_status, recon.spd_dashboard_rows, recon.ledger_datasets,
  recon.ledger_verification_entries, recon.migration_manifests TO quarterly_app;
GRANT SELECT ON TABLE recon.ledger_invoices,
  recon.historical_settlement_snapshots TO quarterly_app;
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
GRANT UPDATE (password_hash, password_changed_at, active, session_limit, updated_at)
  ON TABLE recon.auth_accounts TO quarterly_app;
GRANT SELECT, INSERT ON TABLE recon.auth_sessions, recon.auth_login_attempts TO quarterly_app;
GRANT UPDATE (revoked_at, revoked_reason) ON TABLE recon.auth_sessions TO quarterly_app;
GRANT INSERT ON TABLE recon.auth_audit_logs TO quarterly_app;
GRANT SELECT, INSERT ON TABLE recon.account_attachments TO quarterly_app;
GRANT UPDATE (deleted_at, deleted_by_account_id, deleted_reason)
  ON TABLE recon.account_attachments TO quarterly_app;
GRANT USAGE ON SEQUENCE recon.audit_logs_id_seq,
  recon.auth_login_attempts_id_seq, recon.auth_audit_logs_id_seq TO quarterly_app;

DO $postflight$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_default_acl d,
             LATERAL aclexplode(d.defaclacl) a
             WHERE d.defaclobjtype IN ('r','S')
               AND (a.grantee = 0 OR a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'quarterly_app'))) THEN
    RAISE EXCEPTION 'broad PUBLIC/application default ACL remains under another owner';
  END IF;
  IF has_schema_privilege('quarterly_app','recon','CREATE')
     OR has_table_privilege('quarterly_app','recon.ledger_datasets','DELETE')
     OR has_table_privilege('quarterly_app','recon.ledger_verification_entries','DELETE')
     OR has_table_privilege('quarterly_app','recon.auth_import_grants','SELECT')
     OR has_table_privilege('quarterly_app','recon.ledger_import_batches','INSERT') THEN
    RAISE EXCEPTION 'runtime least-privilege postcondition failed';
  END IF;
END;
$postflight$;
INSERT INTO recon.schema_migrations(version)
VALUES ('018_runtime_least_privilege') ON CONFLICT (version) DO NOTHING;
COMMIT;
