-- 014: Complete row-level business audit using the existing authentication log.
-- The trigger runs as the migration owner so quarterly_app needs no audit-table
-- write grant. Audit INSERT and the business mutation share one transaction.
BEGIN;

CREATE OR REPLACE FUNCTION recon.v3_business_audit() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, recon
AS $function$
DECLARE
  v_actor text := nullif(current_setting('recon.actor_account_id', true), '');
  v_before jsonb;
  v_after jsonb;
  v_resource_id text;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Trusted actor is required for business audit';
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_before := to_jsonb(OLD);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_after := to_jsonb(NEW);
  END IF;
  -- Authentication changes are auditable without retaining reusable secrets.
  v_before := v_before - 'password_hash' - 'token_hash';
  v_after := v_after - 'password_hash' - 'token_hash';

  v_resource_id := coalesce(v_after, v_before) ->> 'id';
  IF TG_TABLE_NAME = 'account_attachments' THEN
    v_resource_id := coalesce(v_after, v_before) ->> 'object_key';
  ELSIF TG_TABLE_NAME IN ('auth_accounts', 'auth_import_grants') THEN
    v_resource_id := coalesce(v_after, v_before) ->> 'account_id';
  END IF;

  IF v_resource_id IS NULL OR v_resource_id = '' THEN
    RAISE EXCEPTION 'Cannot audit %.% without a resource identifier', TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;

  IF current_setting('recon.audit_test_failure', true) = 'on' THEN
    RAISE EXCEPTION 'V3 audit rollback probe';
  END IF;

  INSERT INTO recon.auth_audit_logs(actor_account_id, action, result, details)
  VALUES (
    v_actor,
    'BUSINESS_' || TG_OP,
    'success',
    jsonb_build_object(
      'resource', TG_TABLE_NAME,
      'resource_id', v_resource_id,
      'before', v_before,
      'after', v_after
    )
  );

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION recon.v3_business_audit() FROM PUBLIC;
-- Authentication, logout, soft-delete and attachment audit inserts still run
-- through the application role. The runtime never mutates recorded audit rows.
GRANT SELECT, INSERT ON TABLE recon.auth_audit_logs TO quarterly_app;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE recon.auth_audit_logs FROM quarterly_app, PUBLIC;

DO $migration$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'quarters', 'regions', 'account_sets', 'customers',
    'difference_items', 'followup_items', 'followup_events', 'material_status',
    'reconciliations', 'account_attachments', 'import_batches',
    'migration_manifests', 'spd_dashboard_rows', 'ledger_datasets',
    'ledger_verification_entries', 'auth_accounts', 'auth_sessions',
    'auth_import_grants'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS v3_business_audit ON recon.%I', v_table);
    EXECUTE format(
      'CREATE TRIGGER v3_business_audit AFTER INSERT OR UPDATE OR DELETE ON recon.%I FOR EACH ROW EXECUTE FUNCTION recon.v3_business_audit()',
      v_table
    );
  END LOOP;
END;
$migration$;

INSERT INTO recon.schema_migrations(version)
VALUES ('014_complete_business_audit') ON CONFLICT(version) DO NOTHING;
COMMIT;
