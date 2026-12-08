-- New candidate migration: durable import provenance. Approved migrations unchanged.
-- Run only after the separate read-only 017 preflight and reviewed backup.
BEGIN;
DO $$
BEGIN
  IF to_regclass('recon.schema_migrations') IS NULL
     OR to_regclass('recon.ledger_datasets') IS NULL
     OR to_regclass('recon.ledger_verification_entries') IS NULL THEN
    RAISE EXCEPTION '017 prerequisite ledger tables are missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version = '006_ledger_verification_runtime') THEN
    RAISE EXCEPTION '017 prerequisite migration 006 is unrecorded';
  END IF;
  IF to_regclass('recon.ledger_import_batches') IS NOT NULL
     OR to_regclass('recon.ledger_import_source_keys') IS NOT NULL
     OR EXISTS (SELECT 1 FROM recon.schema_migrations WHERE version = '017_historical_ledger_import_audit') THEN
    RAISE EXCEPTION '017 already exists or has a partial marker; inspect, do not silently accept';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'quarterly_ledger_importer') THEN
    RAISE EXCEPTION 'provision the reviewed quarterly_ledger_importer role before 017';
  END IF;
END $$;
CREATE TABLE recon.ledger_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_version text NOT NULL UNIQUE,
  dataset_id uuid NOT NULL REFERENCES recon.ledger_datasets(id),
  manifest jsonb NOT NULL,
  before_summary jsonb NOT NULL,
  after_summary jsonb NOT NULL,
  inserted_count integer NOT NULL CHECK (inserted_count >= 0),
  committed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE recon.ledger_import_source_keys (
  batch_id uuid NOT NULL REFERENCES recon.ledger_import_batches(id),
  source_path text NOT NULL CHECK (source_path IN ('A','B')),
  source_row_key text NOT NULL,
  PRIMARY KEY (batch_id, source_path, source_row_key)
);
GRANT SELECT ON recon.ledger_import_batches, recon.ledger_import_source_keys TO quarterly_app;
GRANT USAGE ON SCHEMA recon TO quarterly_ledger_importer;
GRANT SELECT ON recon.schema_migrations TO quarterly_ledger_importer;
GRANT SELECT, INSERT ON recon.ledger_datasets TO quarterly_ledger_importer;
GRANT UPDATE (row_count) ON recon.ledger_datasets TO quarterly_ledger_importer;
GRANT SELECT, INSERT ON recon.ledger_verification_entries TO quarterly_ledger_importer;
GRANT SELECT, INSERT ON recon.ledger_import_batches, recon.ledger_import_source_keys TO quarterly_ledger_importer;
INSERT INTO recon.schema_migrations(version) VALUES ('017_historical_ledger_import_audit')
;
COMMIT;
