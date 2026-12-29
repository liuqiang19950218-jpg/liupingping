import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readCockpitSnapshot } from "../lib/server/recon/cockpit-read-snapshot.mjs";

const route = await readFile(new URL("../app/api/quarter/[code]/cockpit-summary/route.ts", import.meta.url), "utf8");
const recon = await readFile(new URL("../lib/server/recon/recon.ts", import.meta.url), "utf8");
const db = await readFile(new URL("../db/postgres.ts", import.meta.url), "utf8");

function fakeConnection(failAt) {
  const calls = [];
  let released = false;
  let active = false;
  const client = { async query(sql) {
    calls.push(sql);
    if (sql.startsWith("BEGIN")) { active = true; return { rows: [] }; }
    if (sql === "COMMIT" || sql === "ROLLBACK") { active = false; return { rows: [] }; }
    if (sql === failAt) throw new Error("query failed");
    assert.equal(active, true, "a read escaped the transaction");
    return { rows: [{ snapshot: "fixed-snapshot", value: sql }] };
  } };
  const withClient = async (callback) => {
    try { return await callback(client); }
    finally { released = true; }
  };
  const readers = Object.fromEntries(["reconciliations", "differences", "followups", "materials", "regionNames"]
    .map((name) => [name, async (received) => {
      assert.strictEqual(received, client);
      return (await received.query(`READ ${name}`)).rows[0];
    }]));
  return { calls, client, withClient, readers, get released() { return released; } };
}

test("four cockpit reads and region names share one repeatable-read read-only snapshot and release connection", async () => {
  const fake = fakeConnection();
  const result = await readCockpitSnapshot(fake.withClient, fake.readers);
  assert.deepEqual(fake.calls, [
    "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    "READ reconciliations", "READ differences", "READ followups", "READ materials", "READ regionNames", "COMMIT",
  ]);
  assert.deepEqual(Object.keys(result), ["reconciliations", "differences", "followups", "materials", "regionNames"]);
  assert.equal(new Set(Object.values(result).map((value) => value.snapshot)).size, 1);
  assert.equal(fake.released, true);
});

test("a middle query failure rolls back and releases the same connection", async () => {
  const fake = fakeConnection("READ followups");
  await assert.rejects(readCockpitSnapshot(fake.withClient, fake.readers), /query failed/);
  assert.equal(fake.calls.at(-1), "ROLLBACK");
  assert.ok(!fake.calls.includes("COMMIT"));
  assert.equal(fake.released, true);
});

test("route passes one client to all four existing readers and preserves auth and response wiring", () => {
  assert.match(route, /requireModuleRead\(request, "management_cockpit"\)/);
  assert.match(route, /canUseCockpitFilters\(auth, filters\)/);
  assert.match(route, /readCockpitSnapshot\(withPostgresClient, \{/);
  for (const [reader, name] of [
    ["reconciliations", "getReconciliations"], ["differences", "getDifferenceItemsByQuarter"],
    ["followups", "getFollowupsByQuarter"], ["materials", "getMaterialStatusByQuarter"],
  ]) {
    assert.match(route, new RegExp(`${reader}: \\(client: PostgresClient\\) => ${name}\\(code, scope, ${reader === "reconciliations" ? "auth, " : ""}client\\)`));
    assert.match(recon, reader === "reconciliations"
      ? /function getReconciliations\(code: string, scope: RegionScope, auth: AuthContext, snapshotClient\?: PostgresClient\)/
      : new RegExp(`function ${name}\\(code: string, scope: RegionScope = \\{ kind: "ALL" \\}, snapshotClient\\?: PostgresClient\\)`));
  }
  assert.match(route, /aggregateCockpit\(\{ reconciliations, differences, followups, materials, regionNames, filters, customerScope, onEligible:/);
  assert.match(route, /Response\.json\(\{ quarter: code, \.\.\.summary, aging \}, \{ headers \}\)/);
  assert.match(db, /finally \{\s*await client\.end\(\);\s*\}/);
});

test("isolated PostgreSQL confirms one backend, repeatable-read, read-only, stable snapshot", { skip: !process.env.V3_CLONE_APP_DATABASE_URL }, async () => {
  const { Client } = await import("pg");
  let opened = 0;
  let closed = 0;
  const withClient = async (callback) => {
    const client = new Client({ connectionString: process.env.V3_CLONE_APP_DATABASE_URL });
    await client.connect(); opened += 1;
    try { return await callback(client); }
    finally { await client.end(); closed += 1; }
  };
  const read = async (client) => (await client.query(`SELECT pg_backend_pid() AS backend,
    current_setting('transaction_isolation') AS isolation,
    current_setting('transaction_read_only') AS read_only,
    pg_current_snapshot()::text AS snapshot`)).rows[0];
  const result = await readCockpitSnapshot(withClient, {
    reconciliations: read, differences: read, followups: read, materials: read, regionNames: read,
  });
  assert.equal(opened, 1);
  assert.equal(closed, 1);
  const rows = Object.values(result);
  assert.equal(new Set(rows.map((row) => row.backend)).size, 1);
  assert.equal(new Set(rows.map((row) => row.snapshot)).size, 1);
  for (const row of rows) {
    assert.equal(row.isolation, "repeatable read");
    assert.equal(row.read_only, "on");
  }
});
