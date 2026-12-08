import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { testConnectionString, requiredRole, verifyContainerIdentity } from "../scripts/v3-test-db-target.mjs";
import { assert008FirstInitialization, unwrapTransaction } from "../scripts/v3-test-migration-runner.mjs";

test("V3 database guard rejects unconfigured and non-test targets before connecting", () => {
  const name = "V3_TEST_APP_DATABASE_URL";
  const original = process.env[name];
  try {
    delete process.env[name];
    assert.throws(() => testConnectionString(name));
    const target = new URL("postgresql://127.0.0.1:15435/quarterly_recon_v3_test");
    target.username = "synthetic_test_role";
    target.password = randomBytes(12).toString("hex");
    process.env[name] = target.toString();
    assert.equal(testConnectionString(name), target.toString());
    const mutations = [
      (url) => { url.port = "5432"; },
      (url) => { url.pathname = "/quarterly_recon"; },
      (url) => { url.hostname = "192.168.51.182"; },
      (url) => { url.search = "?host=production"; },
      (url) => { url.username = ""; },
    ];
    for (const mutate of mutations) {
      const invalid = new URL(target);
      mutate(invalid);
      process.env[name] = invalid.toString();
      assert.throws(() => testConnectionString(name));
    }
  } finally {
    if (original === undefined) delete process.env[name]; else process.env[name] = original;
  }
});

test("role names must be supplied explicitly and cannot contain SQL syntax", () => {
  const name = "V3_TEST_APP_ROLE";
  const original = process.env[name];
  try {
    delete process.env[name];
    assert.throws(() => requiredRole(name));
    process.env[name] = "app;DROP_ROLE";
    assert.throws(() => requiredRole(name));
  } finally {
    if (original === undefined) delete process.env[name]; else process.env[name] = original;
  }
});

test("candidate SQL is test guarded and grants only named objects", async () => {
  const sql = await readFile(new URL("../infra/postgres/v3-test/012_v3_permissions_trigger_candidate.sql", import.meta.url), "utf8");
  assert.match(sql, /current_database\(\) <> 'quarterly_recon_v3_test'/);
  assert.doesNotMatch(sql, /GRANT\s+ALL\s+ON\s+ALL\s+TABLES/i);
  assert.match(sql, /GRANT USAGE ON SEQUENCE recon\.auth_login_attempts_id_seq/);
  assert.match(sql, /GRANT USAGE ON SEQUENCE recon\.auth_audit_logs_id_seq/);
  assert.match(sql, /GRANT USAGE ON SEQUENCE recon\.audit_logs_id_seq/);
  assert.match(sql, /DROP TRIGGER IF EXISTS v3_record_provenance ON recon\.account_attachments/);
  assert.match(sql, /REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA recon FROM quarterly_app, PUBLIC/);
  assert.doesNotMatch(sql, /GRANT\s+DELETE/i);
});

test("008 wrapper delegates to the guarded checksum runner", async () => {
  const script = await readFile(new URL("../scripts/v3-test-apply-008-once.mjs", import.meta.url), "utf8");
  assert.match(script, /runMigrations\(\{ only: "008_manual_resolution_status" \}\)/);
  assert.match(script, /--approved-apply/);
  const runner = await readFile(new URL("../scripts/v3-test-migration-runner.mjs", import.meta.url), "utf8");
  for (const required of ["pg_advisory_lock", "migration_checksums", "assert008FirstInitialization", "ROLLBACK", "COMMIT"])
    assert.ok(runner.includes(required), required);
});

test("approved migration list matches exact source bytes and preserves original transaction envelope", async () => {
  const manifest = JSON.parse(await readFile(new URL("../infra/postgres/v3-test/approved-migrations.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.map(x => x.version.slice(0,3)), ["001","004","005","006","007","008","010","011","012"]);
  for (const entry of manifest) {
    const url = entry.version.startsWith("012_")
      ? new URL(`../infra/postgres/v3-test/${entry.version}.sql`, import.meta.url)
      : new URL(`../infra/postgres/migrations/${entry.version}.sql`, import.meta.url);
    const bytes = await readFile(url);
    assert.equal(createHash("sha256").update(bytes).digest("hex").toUpperCase(), entry.sha256);
    const body = unwrapTransaction(bytes.toString("utf8"));
    assert.doesNotMatch(body, /^BEGIN;|^COMMIT;/m);
  }
  assert.throws(() => unwrapTransaction("BEGIN;\nBEGIN;\nCOMMIT;"));
});

test("physical container identity rejects an unapproved clone", () => {
  const ports = JSON.stringify({"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"15435"}]});
  const approved = `afa0bff7e1c594e3fe7c38bb2e4a61e77c8ec87af1f9fb5f3014cec9fbd68fc2|/quarterly-recon-v3-test-postgres|quarterly-recon-v3-test-net|quarterly-recon-v3-test-pg16-data:/var/lib/postgresql/data|${ports}`;
  assert.doesNotThrow(() => verifyContainerIdentity(() => approved));
  assert.throws(() => verifyContainerIdentity(() => approved.replace("afa0bff7", "00000000")));
  assert.throws(() => verifyContainerIdentity(() => approved.replace("15435", "15436")));
});

test("008 first-run gate refuses populated business data and partial DDL", async () => {
  const client = (populated, partial) => ({
    async query(sql) {
      if (sql.includes("column_name IN ('source_payload','owner_name')")) return { rows: [{ count: 2 }] };
      if (sql.includes("information_schema.columns")) return { rows: [{ present: partial }] };
      if (sql.includes("pg_constraint")) return { rows: [{ present: false }] };
      if (sql.includes("SELECT EXISTS (SELECT 1 FROM recon.")) return { rows: [{ populated }] };
      throw new Error(`unexpected query: ${sql}`);
    },
  });
  await assert.doesNotReject(assert008FirstInitialization(client(false, false)));
  await assert.rejects(assert008FirstInitialization(client(true, false)));
  await assert.rejects(assert008FirstInitialization(client(false, true)));
});
