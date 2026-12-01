// Run only after Hermes has approved the dedicated test DB migrations.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connectVerified } from "../scripts/v3-test-db-target.mjs";
import { runMigrations } from "../scripts/v3-test-migration-runner.mjs";

const blocked = process.env.V3_TEST_MIGRATION_PROBES !== "approved" ||
  !process.env.V3_TEST_MIGRATION_DATABASE_URL || !process.env.V3_TEST_APP_DATABASE_URL;
const gate = { skip: blocked && "BLOCKED_DB_ISOLATION: Hermes approval, dedicated credentials and completed migrations required" };

test("recorded 008 and 011 are checksum/DDL verified skips, never replayed", gate, async () => {
  for (const version of ["008_manual_resolution_status", "011_account_write_safety"]) {
    const result = await runMigrations({ only: version });
    assert.deepEqual(result, { version, status: "SKIPPED_VERIFIED" });
  }
  const { client } = await connectVerified("V3_TEST_MIGRATION_DATABASE_URL");
  try {
    const trigger = await client.query(`SELECT count(*)::int AS count FROM pg_trigger t
      JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='recon' AND c.relname='account_attachments'
        AND t.tgname='v3_record_provenance' AND NOT t.tgisinternal`);
    assert.equal(trigger.rows[0].count, 1);
  } finally { await client.end(); }
});

test("migration advisory lock excludes a concurrent migration session", gate, async () => {
  const first = (await connectVerified("V3_TEST_MIGRATION_DATABASE_URL")).client;
  const second = (await connectVerified("V3_TEST_MIGRATION_DATABASE_URL")).client;
  const key = "v3_test_schema_migrations";
  try {
    await first.query("SELECT pg_advisory_lock(hashtext($1))", [key]);
    const contested = await second.query("SELECT pg_try_advisory_lock(hashtext($1)) AS acquired", [key]);
    assert.equal(contested.rows[0].acquired, false);
  } finally {
    await first.query("SELECT pg_advisory_unlock(hashtext($1))", [key]).catch(() => {});
    await first.end().catch(() => {});
    await second.end().catch(() => {});
  }
});

test("failed test-only DDL transaction leaves no completion object", gate, async () => {
  const { client } = await connectVerified("V3_TEST_MIGRATION_DATABASE_URL");
  const table = `v3_rollback_probe_${randomBytes(6).toString("hex")}`;
  try {
    await client.query("BEGIN");
    await client.query(`CREATE TABLE recon.${table} (id int PRIMARY KEY)`);
    await assert.rejects(client.query(`INSERT INTO recon.${table}(id) VALUES (1),(1)`),
      (error) => error.code === "23505");
    await client.query("ROLLBACK");
    const after = await client.query("SELECT to_regclass($1) IS NULL AS absent", [`recon.${table}`]);
    assert.equal(after.rows[0].absent, true);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
});
