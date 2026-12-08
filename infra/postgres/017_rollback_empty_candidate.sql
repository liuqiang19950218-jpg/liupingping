-- Candidate rollback for an UNUSED 017 migration only. Review target and ACL
-- baseline before execution. A populated import requires backup restoration.
BEGIN;
DO $rollback$
BEGIN
  IF to_regclass('recon.schema_migrations') IS NULL
     OR to_regclass('recon.ledger_import_batches') IS NULL
     OR to_regclass('recon.ledger_import_source_keys') IS NULL THEN
    RAISE EXCEPTION '017 objects are incomplete; inspect before rollback';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM recon.schema_migrations
                 WHERE version = '017_historical_ledger_import_audit') THEN
    RAISE EXCEPTION '017 marker is missing; inspect before rollback';
  END IF;
  IF EXISTS (SELECT 1 FROM recon.ledger_import_batches LIMIT 1)
     OR EXISTS (SELECT 1 FROM recon.ledger_import_source_keys LIMIT 1) THEN
    RAISE EXCEPTION '017 contains import provenance; restore from reviewed backup instead';
  END IF;
END;
$rollback$;
REVOKE SELECT ON recon.ledger_import_batches, recon.ledger_import_source_keys FROM quarterly_app;
REVOKE SELECT, INSERT ON recon.ledger_import_batches, recon.ledger_import_source_keys FROM quarterly_ledger_importer;
REVOKE SELECT ON recon.schema_migrations FROM quarterly_ledger_importer;
REVOKE SELECT, INSERT ON recon.ledger_datasets FROM quarterly_ledger_importer;
REVOKE UPDATE (row_count) ON recon.ledger_datasets FROM quarterly_ledger_importer;
REVOKE SELECT, INSERT ON recon.ledger_verification_entries FROM quarterly_ledger_importer;
DROP TABLE recon.ledger_import_source_keys;
DROP TABLE recon.ledger_import_batches;
DELETE FROM recon.schema_migrations WHERE version = '017_historical_ledger_import_audit';
COMMIT;
