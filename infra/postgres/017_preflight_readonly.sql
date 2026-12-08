-- Read-only 017 preflight. Run with a reviewed read-only identity on the
-- intended PostgreSQL 16 database; review every result before any migration.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT current_database() AS database_name, current_user AS role_name,
       current_setting('server_version_num')::integer AS server_version_num,
       pg_is_in_recovery() AS is_replica;
SELECT version, applied_at FROM recon.schema_migrations
 WHERE version IN ('006_ledger_verification_runtime','017_historical_ledger_import_audit')
 ORDER BY version;
SELECT name, to_regclass(name) AS actual
 FROM (VALUES ('recon.ledger_datasets'),('recon.ledger_verification_entries'),
              ('recon.ledger_import_batches'),('recon.ledger_import_source_keys')) AS t(name);
SELECT table_name, column_name, data_type, udt_name, is_nullable
 FROM information_schema.columns
 WHERE table_schema='recon' AND table_name IN
   ('ledger_datasets','ledger_verification_entries','ledger_import_batches','ledger_import_source_keys')
 ORDER BY table_name, ordinal_position;
SELECT c.relname AS table_name, con.conname, con.contype,
       pg_get_constraintdef(con.oid) AS definition
 FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
 JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='recon' AND c.relname IN
   ('ledger_datasets','ledger_verification_entries','ledger_import_batches','ledger_import_source_keys')
 ORDER BY c.relname, con.conname;
SELECT tablename,indexname,indexdef FROM pg_indexes
 WHERE schemaname='recon' AND tablename IN
   ('ledger_datasets','ledger_verification_entries','ledger_import_batches','ledger_import_source_keys')
 ORDER BY tablename,indexname;
SELECT rolname,rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls
 FROM pg_roles WHERE rolname IN ('quarterly_app','quarterly_ledger_importer') ORDER BY rolname;
SELECT dataset_type,version,is_active,quarter_id,count(*) AS datasets,sum(row_count) AS declared_rows
 FROM recon.ledger_datasets GROUP BY dataset_type,version,is_active,quarter_id
 ORDER BY dataset_type,version,quarter_id;
SELECT d.id,d.dataset_type,d.version,d.is_active,d.quarter_id,d.row_count,
       count(e.id) AS actual_rows,count(DISTINCT e.source_row_key) AS unique_source_keys,
       count(DISTINCT (e.invoice_no_normalized,e.invoice_date,e.invoice_amount)) AS unique_business_keys
 FROM recon.ledger_datasets d LEFT JOIN recon.ledger_verification_entries e ON e.dataset_id=d.id
 GROUP BY d.id ORDER BY d.dataset_type,d.version;
COMMIT;
