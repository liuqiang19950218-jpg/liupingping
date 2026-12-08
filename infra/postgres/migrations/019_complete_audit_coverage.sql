-- 019: forward repair for 8011's nine-trigger 014 variant. Earlier 014/015
-- bytes and migration records remain unchanged. Candidate pending review.
BEGIN;
DO $preflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version='013_import_authorization')
     OR NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version='014_complete_business_audit')
     OR NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version='015_r44_yancheng_account')
     OR NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version='018_runtime_least_privilege') THEN
    RAISE EXCEPTION '019 audit repair prerequisite migration is missing';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname='recon' AND c.relname='auth_import_grants'
               AND c.relkind NOT IN ('r','p')) THEN
    RAISE EXCEPTION 'auth_import_grants is not a table';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION recon.v3_business_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, recon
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
  IF TG_OP IN ('UPDATE', 'DELETE') THEN v_before := to_jsonb(OLD); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN v_after := to_jsonb(NEW); END IF;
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
  VALUES (v_actor, 'BUSINESS_' || TG_OP, 'success',
    jsonb_build_object('resource', TG_TABLE_NAME, 'resource_id', v_resource_id,
                       'before', v_before, 'after', v_after));
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION recon.v3_business_audit() FROM PUBLIC;

DO $triggers$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'quarters', 'regions', 'account_sets', 'customers',
    'difference_items', 'followup_items', 'followup_events', 'material_status',
    'reconciliations', 'account_attachments', 'import_batches',
    'migration_manifests', 'spd_dashboard_rows', 'ledger_datasets',
    'ledger_verification_entries', 'auth_accounts', 'auth_sessions',
    'auth_import_grants'
  ] LOOP
    IF to_regclass(format('recon.%I',v_table)) IS NULL THEN
      RAISE EXCEPTION '019 audit target missing: %',v_table;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='recon' AND c.relname=v_table
        AND t.tgname='v3_business_audit' AND NOT t.tgisinternal) THEN
      EXECUTE format('CREATE TRIGGER v3_business_audit AFTER INSERT OR UPDATE OR DELETE ON recon.%I FOR EACH ROW EXECUTE FUNCTION recon.v3_business_audit()',v_table);
    END IF;
  END LOOP;
END;
$triggers$;

INSERT INTO recon.schema_migrations(version)
VALUES ('019_complete_audit_coverage') ON CONFLICT(version) DO NOTHING;
COMMIT;
