-- Pending; requires 010. Never run against production for validation.
-- Existing creators remain unknown; no historical ownership is inferred.
BEGIN;

CREATE OR REPLACE FUNCTION recon.v3_record_provenance() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor text := nullif(current_setting('recon.actor_account_id',true),'');
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'V3 business history cannot be physically deleted';
  ELSIF TG_OP = 'INSERT' THEN
    IF actor IS NULL THEN RAISE EXCEPTION 'V3 authenticated transaction required'; END IF;
    NEW.created_by_account_id := actor;
    NEW.data_source := coalesce(nullif(current_setting('recon.data_source',true),''),'historical_unknown');
  ELSE
    NEW.created_by_account_id := OLD.created_by_account_id;
    NEW.data_source := OLD.data_source;
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['quarters','customers','regions','account_sets',
    'reconciliations','difference_items','followup_items','followup_events',
    'material_status','spd_dashboard_rows','import_batches','ledger_datasets',
    'ledger_verification_entries']
  LOOP
    EXECUTE format('ALTER TABLE recon.%I ADD COLUMN IF NOT EXISTS created_by_account_id text, ADD COLUMN IF NOT EXISTS data_source text NOT NULL DEFAULT ''historical_unknown''', t);
    EXECUTE format('DROP TRIGGER IF EXISTS v3_record_provenance ON recon.%I', t);
    EXECUTE format('CREATE TRIGGER v3_record_provenance BEFORE INSERT OR UPDATE OR DELETE ON recon.%I FOR EACH ROW EXECUTE FUNCTION recon.v3_record_provenance()', t);
  END LOOP;
END $$;

ALTER TABLE recon.spd_dashboard_rows ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by_account_id text, ADD COLUMN IF NOT EXISTS deleted_reason text;
DROP INDEX IF EXISTS recon.spd_dashboard_rows_quarter_source_row_key;
CREATE UNIQUE INDEX spd_dashboard_rows_quarter_source_row_key ON recon.spd_dashboard_rows(quarter_id,source_row_key) WHERE deleted_at IS NULL;
-- Retain deleted followups and their events; permit a new active followup.
ALTER TABLE recon.followup_items DROP CONSTRAINT IF EXISTS followup_items_reconciliation_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS followup_items_active_reconciliation_v3 ON recon.followup_items(reconciliation_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS recon.account_attachments (
  object_key text PRIMARY KEY,
  reconciliation_id uuid NOT NULL REFERENCES recon.reconciliations(id),
  created_by_account_id text NOT NULL REFERENCES recon.auth_accounts(account_id),
  data_source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by_account_id text,
  deleted_reason text
);
CREATE TRIGGER v3_record_provenance BEFORE INSERT OR UPDATE OR DELETE ON recon.account_attachments
FOR EACH ROW EXECUTE FUNCTION recon.v3_record_provenance();

INSERT INTO recon.schema_migrations(version) VALUES ('011_account_write_safety') ON CONFLICT(version) DO NOTHING;
COMMIT;
