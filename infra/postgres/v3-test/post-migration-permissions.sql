-- Read-only inspection. Every result must be reviewed; false means acceptance fails.
BEGIN READ ONLY;
DO $$ BEGIN
  IF current_database() <> 'quarterly_recon_v3_test' THEN
    RAISE EXCEPTION 'V3 test database only';
  END IF;
END $$;

SELECT current_database() AS database_name,
       current_setting('server_version') AS postgres_version,
       current_user AS connected_role;

SELECT version, applied_at FROM recon.schema_migrations ORDER BY applied_at, version;

SELECT rolname, rolcanlogin, rolinherit, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
FROM pg_roles WHERE rolname='quarterly_app';

SELECT member.rolname AS application_role, m.inherit_option, m.set_option, m.admin_option
FROM pg_auth_members m JOIN pg_roles grp ON grp.oid=m.roleid
JOIN pg_roles member ON member.oid=m.member
WHERE grp.rolname='quarterly_app';

SELECT 'auth_accounts' AS object,
       has_table_privilege('quarterly_app','recon.auth_accounts','SELECT') AS can_read,
       has_column_privilege('quarterly_app','recon.auth_accounts','password_hash','UPDATE') AS can_update_password
UNION ALL SELECT 'auth_sessions',
       has_table_privilege('quarterly_app','recon.auth_sessions','SELECT'),
       has_table_privilege('quarterly_app','recon.auth_sessions','INSERT')
UNION ALL SELECT 'auth_login_attempts',
       has_table_privilege('quarterly_app','recon.auth_login_attempts','SELECT'),
       has_table_privilege('quarterly_app','recon.auth_login_attempts','INSERT')
UNION ALL SELECT 'auth_audit_logs',
       has_table_privilege('quarterly_app','recon.auth_audit_logs','INSERT'),
       NOT has_table_privilege('quarterly_app','recon.auth_audit_logs','DELETE')
UNION ALL SELECT 'account_attachments',
       has_table_privilege('quarterly_app','recon.account_attachments','SELECT'),
       has_table_privilege('quarterly_app','recon.account_attachments','INSERT');

SELECT 'spd_dashboard_rows' AS object,
       NOT has_table_privilege('quarterly_app','recon.spd_dashboard_rows','DELETE') AS no_physical_delete
UNION ALL SELECT 'ledger_datasets',
       NOT has_table_privilege('quarterly_app','recon.ledger_datasets','DELETE')
UNION ALL SELECT 'ledger_verification_entries',
       NOT has_table_privilege('quarterly_app','recon.ledger_verification_entries','DELETE');

SELECT 'auth_login_attempts_id_seq' AS object,
       has_sequence_privilege('quarterly_app','recon.auth_login_attempts_id_seq','USAGE') AS permitted
UNION ALL SELECT 'auth_audit_logs_id_seq',
       has_sequence_privilege('quarterly_app','recon.auth_audit_logs_id_seq','USAGE')
UNION ALL SELECT 'audit_logs_id_seq',
       has_sequence_privilege('quarterly_app','recon.audit_logs_id_seq','USAGE');

SELECT c.relname AS sequence_name,
  has_sequence_privilege('quarterly_app',c.oid,'USAGE') AS usage_ok,
  NOT has_sequence_privilege('quarterly_app',c.oid,'SELECT') AS no_sequence_read,
  NOT has_sequence_privilege('quarterly_app',c.oid,'UPDATE') AS no_setval
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='recon' AND c.relkind='S';

SELECT has_column_privilege('quarterly_app','recon.reconciliations','customer_book_amount','UPDATE') AS normal_save,
  has_column_privilege('quarterly_app','recon.difference_items','deleted_at','UPDATE') AS soft_delete,
  NOT has_column_privilege('quarterly_app','recon.difference_items','created_by_account_id','UPDATE') AS ownership_protected,
  NOT has_column_privilege('quarterly_app','recon.auth_audit_logs','actor_account_id','UPDATE') AS audit_protected;

SELECT tgname, tgenabled, pg_get_triggerdef(t.oid) AS definition
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
WHERE c.oid='recon.account_attachments'::regclass AND NOT t.tgisinternal;

-- Complete object inventory. Every expected row must be true; unexpected
-- objects require a new explicit matrix review instead of inferred grants.
WITH expected(name, can_select, can_insert) AS (VALUES
  ('schema_migrations',false,false),('migration_checksums',false,false),
  ('users',false,false),('roles',false,false),('user_roles',false,false),
  ('quarters',true,true),('regions',true,true),('account_sets',true,true),
  ('customers',true,true),('import_batches',true,true),('reconciliations',true,true),
  ('ledger_invoices',true,false),('difference_items',true,true),
  ('followup_items',true,true),('followup_events',true,true),
  ('material_status',true,true),('file_objects',false,false),
  ('audit_logs',false,true),('legacy_snapshots',false,false),
  ('migration_manifests',true,true),('spd_dashboard_rows',true,true),
  ('ledger_datasets',true,true),('ledger_verification_entries',true,true),
  ('auth_accounts',true,false),('auth_sessions',true,true),
  ('auth_login_attempts',true,true),('auth_audit_logs',false,true),
  ('account_attachments',true,true)
)
SELECT e.name,
  has_table_privilege('quarterly_app',format('recon.%I',e.name),'SELECT')=e.can_select AS select_ok,
  has_table_privilege('quarterly_app',format('recon.%I',e.name),'INSERT')=e.can_insert AS insert_ok,
  NOT has_table_privilege('quarterly_app',format('recon.%I',e.name),'UPDATE') AS no_table_update,
  NOT has_table_privilege('quarterly_app',format('recon.%I',e.name),'DELETE') AS no_physical_delete,
  owner.rolname <> 'quarterly_app' AS not_owned_by_app_group,
  c.relrowsecurity,c.relforcerowsecurity
FROM expected e JOIN pg_class c ON c.oid=format('recon.%I',e.name)::regclass
JOIN pg_roles owner ON owner.oid=c.relowner ORDER BY e.name;

SELECT c.relname AS unexpected_object FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='recon' AND c.relkind IN ('r','p','S')
  AND c.relname NOT IN ('schema_migrations','migration_checksums','users','roles','user_roles',
    'quarters','regions','account_sets','customers','import_batches','reconciliations',
    'ledger_invoices','difference_items','followup_items','followup_events','material_status',
    'file_objects','audit_logs','legacy_snapshots','migration_manifests','spd_dashboard_rows',
    'ledger_datasets','ledger_verification_entries','auth_accounts','auth_sessions',
    'auth_login_attempts','auth_audit_logs','account_attachments',
    'audit_logs_id_seq','auth_login_attempts_id_seq','auth_audit_logs_id_seq');

SELECT version,sha256 FROM recon.migration_checksums ORDER BY version;
SELECT c.relname AS object, owner.rolname AS owner, c.relrowsecurity,c.relforcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
JOIN pg_roles owner ON owner.oid=c.relowner
WHERE n.nspname='recon' AND c.relkind IN ('r','p') ORDER BY c.relname;
SELECT n.nspname,c.relname,a.privilege_type AS public_privilege
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace,
  LATERAL aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END,c.relowner))) a
WHERE n.nspname='recon' AND c.relkind IN ('r','p','S') AND a.grantee=0;
SELECT defaclobjtype,defaclacl FROM pg_default_acl WHERE defaclobjtype IN ('r','S');
ROLLBACK;
