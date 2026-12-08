import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import pg from 'pg';

const root = new URL('../infra/postgres/', import.meta.url);
const candidate = JSON.parse(readFileSync(new URL('full-chain-candidate.json', root), 'utf8'));
const source = new URL('migrations/', root);
const versions = candidate.migrations.map((entry) => entry.version);

test('full-chain candidate lists every original migration byte and keeps test-only 012 outside the source chain', () => {
  assert.equal(candidate.status, 'CANDIDATE_NOT_APPROVED');
  const sourceVersions = readdirSync(source).filter((name) => /^\d{3}_.+\.sql$/.test(name))
    .map((name) => name.slice(0, -4)).sort();
  assert.deepEqual(versions, sourceVersions);
  assert.equal(new Set(versions).size, versions.length);
  assert.deepEqual(versions.map((name) => name.slice(0, 3)),
    ['001','002','003','004','005','006','007','008','009','010','011','013','014','015','017','018','019']);
  for (const entry of candidate.migrations) {
    const actual = createHash('sha256').update(readFileSync(new URL(`${entry.version}.sql`, source)))
      .digest('hex').toUpperCase();
    assert.equal(actual, entry.sha256, entry.version);
  }
  assert.equal(candidate.migrations.find((entry) => entry.version === '013_import_authorization')?.sha256,
    '43F45F59EC93BAE8266551198B6D167DEF6639DCC9513A07073B07D2F3A13DE7');
  assert.match(readFileSync(new URL('014_complete_business_audit.sql', source), 'utf8'), /'auth_import_grants'/);
  assert.match(readFileSync(new URL('018_runtime_least_privilege.sql', source), 'utf8'),
    /REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA recon FROM quarterly_app, PUBLIC/);
  assert.match(readFileSync(new URL('019_complete_audit_coverage.sql', source), 'utf8'),
    /'auth_import_grants'/);
});

const migrationUrl = process.env.V3_ISOLATED_PG16_MIGRATION_URL;
const runtimeUrl = process.env.V3_ISOLATED_PG16_RUNTIME_URL;
const localOnly = (value, expectedUser) => {
  const url = new URL(value);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '55432');
  assert.equal(url.pathname, '/quarterly_recon');
  assert.equal(decodeURIComponent(url.username), expectedUser);
  return url.href;
};

test('isolated PG16 has the complete source chain, restricted runtime ACL, and transactional rollback', {
  skip: !migrationUrl || !runtimeUrl ? 'NOT_RUN: independent local PG16 URLs required' : false,
}, async () => {
  const migrator = new pg.Client({ connectionString: localOnly(migrationUrl, 'v3_migrator') });
  const runtime = new pg.Client({ connectionString: localOnly(runtimeUrl, 'v3_runtime') });
  await migrator.connect();
  await runtime.connect();
  try {
    const identity = await migrator.query("SELECT current_setting('server_version_num')::int AS version, host(inet_server_addr()) AS host, inet_server_port() AS port");
    assert.ok(identity.rows[0].version >= 160000 && identity.rows[0].version < 170000);
    assert.equal(identity.rows[0].host, '127.0.0.1');
    assert.equal(identity.rows[0].port, 55432);
    const history = await migrator.query('SELECT version FROM recon.schema_migrations ORDER BY version');
    assert.deepEqual(history.rows.map((row) => row.version), versions);
    const accounts = await migrator.query(`SELECT count(*) FILTER (WHERE active AND account_type='REGION_ACCOUNT')::int AS regions,
      count(*) FILTER (WHERE active AND account_type='ADMIN_ACCOUNT')::int AS admins,
      bool_and(session_limit BETWEEN 5 AND 7) AS limits FROM recon.auth_accounts`);
    assert.deepEqual(accounts.rows[0], { regions: 14, admins: 1, limits: true });
    const grants = await migrator.query(`SELECT
      has_schema_privilege('v3_runtime','recon','CREATE') AS schema_create,
      has_table_privilege('v3_runtime','recon.ledger_datasets','DELETE') AS dataset_delete,
      has_table_privilege('v3_runtime','recon.ledger_verification_entries','DELETE') AS entry_delete,
      has_table_privilege('v3_runtime','recon.auth_import_grants','SELECT') AS legacy_import_grant_read,
      has_table_privilege('v3_runtime','recon.ledger_import_batches','INSERT') AS provenance_insert,
      has_table_privilege('v3_runtime','recon.ledger_datasets','INSERT') AS admin_import_insert,
      has_column_privilege('v3_runtime','recon.ledger_datasets','is_active','UPDATE') AS active_update,
      has_table_privilege('quarterly_ledger_importer','recon.ledger_import_batches','INSERT') AS importer_provenance_insert`);
    assert.deepEqual(grants.rows[0], {
      schema_create: false, dataset_delete: false, entry_delete: false,
      legacy_import_grant_read: false, provenance_insert: false,
      admin_import_insert: true, active_update: true, importer_provenance_insert: true,
    });
    const broad = await migrator.query(`SELECT count(*)::int AS total FROM pg_default_acl d,
      LATERAL aclexplode(d.defaclacl) a WHERE d.defaclobjtype IN ('r','S')
      AND (a.grantee=0 OR a.grantee=(SELECT oid FROM pg_roles WHERE rolname='quarterly_app'))`);
    assert.equal(broad.rows[0].total, 0);
    await assert.rejects(runtime.query('DELETE FROM recon.ledger_datasets WHERE false'),
      (error) => error.code === '42501');
    await assert.rejects(runtime.query('SELECT 1 FROM recon.auth_import_grants LIMIT 0'),
      (error) => error.code === '42501');
    await migrator.query('BEGIN');
    try {
      await migrator.query('CREATE TABLE recon.v3_migration_failure_probe(id integer)');
      await assert.rejects(migrator.query('SELECT 1/0'), (error) => error.code === '22012');
    } finally {
      await migrator.query('ROLLBACK');
    }
    assert.equal((await migrator.query("SELECT to_regclass('recon.v3_migration_failure_probe') IS NULL AS absent")).rows[0].absent, true);
    await migrator.query(readFileSync(new URL('018_runtime_least_privilege.sql', source), 'utf8'));
    assert.equal((await migrator.query("SELECT count(*)::int AS total FROM recon.schema_migrations WHERE version='018_runtime_least_privilege'")).rows[0].total, 1);
    await migrator.query('DROP TRIGGER v3_business_audit ON recon.auth_import_grants');
    assert.equal((await migrator.query(`SELECT count(*)::int AS total FROM pg_trigger
      WHERE tgrelid='recon.auth_import_grants'::regclass AND tgname='v3_business_audit' AND NOT tgisinternal`)).rows[0].total, 0);
    await migrator.query(readFileSync(new URL('019_complete_audit_coverage.sql', source), 'utf8'));
    assert.equal((await migrator.query(`SELECT count(*)::int AS total FROM pg_trigger
      WHERE tgrelid='recon.auth_import_grants'::regclass AND tgname='v3_business_audit' AND NOT tgisinternal`)).rows[0].total, 1);
    await migrator.query('BEGIN');
    try {
      await migrator.query("SELECT set_config('recon.actor_account_id','ADMIN',true)");
      await migrator.query("UPDATE recon.auth_accounts SET password_hash='TEST_SECRET_NOT_A_PASSWORD' WHERE account_id='ADMIN'");
      const audit = await migrator.query("SELECT count(*)::int AS leaked FROM recon.auth_audit_logs WHERE details::text LIKE '%TEST_SECRET_NOT_A_PASSWORD%'");
      assert.equal(audit.rows[0].leaked, 0);
      await migrator.query("INSERT INTO recon.auth_import_grants(account_id) VALUES('REGION_SUZHOU')");
      const legacyGrantAudit = await migrator.query(`SELECT count(*)::int AS total FROM recon.auth_audit_logs
        WHERE details->>'resource'='auth_import_grants' AND details->>'resource_id'='REGION_SUZHOU'`);
      assert.equal(legacyGrantAudit.rows[0].total, 1);
    } finally {
      await migrator.query('ROLLBACK');
    }
  } finally {
    await runtime.end();
    await migrator.end();
  }
});
