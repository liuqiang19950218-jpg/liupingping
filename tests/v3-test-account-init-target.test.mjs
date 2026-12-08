import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

const enabled = process.execArgv.includes("--experimental-test-module-mocks");

test("real initializer uses connectVerified and fails closed before account access", {
  skip: !enabled && "Run with --experimental-test-module-mocks (Node 24) to test the production ESM call chain",
}, async (t) => {
  const identity = JSON.parse(await readFile(new URL("../infra/postgres/v3-test/instance-identity.json", import.meta.url), "utf8"));
  const correctPorts = JSON.stringify({
    [`${identity.serverPort}/tcp`]: [{ HostIp: identity.publishedAddress, HostPort: identity.publishedPort }],
  });
  const correctContainer = [identity.containerId, `/${identity.containerName}`, identity.network,
    identity.volume, correctPorts].join("|");
  let containerOutput = correctContainer;
  let connectedRow = {
    database: identity.database, role: "synthetic_migration_role", version: 160015,
    port: identity.serverPort, system_identifier: identity.systemIdentifier,
  };
  let failConnect = false;
  let permissionRow = { schema_use: false };
  const clients = [];
  const queries = [];
  class FakeClient {
    constructor() { this.closed = false; clients.push(this); }
    async connect() { if (failConnect) throw new Error("simulated connection failure"); }
    async query(sql) {
      queries.push(sql);
      if (sql.includes("pg_control_system()")) return { rows: [connectedRow] };
      if (sql.includes("has_schema_privilege")) return { rows: [permissionRow] };
      if (sql.includes("FROM recon.auth_accounts")) return { rows: [] };
      throw new Error(`Unexpected query after target check: ${sql}`);
    }
    async end() { this.closed = true; }
  }
  const fakeExec = () => {
    if (containerOutput instanceof Error) throw containerOutput;
    return containerOutput;
  };
  t.mock.module("pg", { exports: { Client: FakeClient } });
  t.mock.module("node:child_process", { exports: { execFileSync: fakeExec } });
  assert.equal((await import("pg")).Client, FakeClient);
  assert.equal((await import("node:child_process")).execFileSync, fakeExec);

  const originalTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  const originalRaw = Object.getOwnPropertyDescriptor(process.stdin, "setRawMode");
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
  Object.defineProperty(process.stdin, "setRawMode", { configurable: true, value: () => {} });
  t.after(() => {
    if (originalTTY) Object.defineProperty(process.stdin, "isTTY", originalTTY);
    else delete process.stdin.isTTY;
    if (originalRaw) Object.defineProperty(process.stdin, "setRawMode", originalRaw);
    else delete process.stdin.setRawMode;
  });
  const originalUrl = process.env.V3_TEST_MIGRATION_DATABASE_URL;
  const originalRole = process.env.V3_TEST_MIGRATION_ROLE;
  const originalProductionUrl = process.env.DATABASE_URL;
  t.after(() => {
    if (originalUrl === undefined) delete process.env.V3_TEST_MIGRATION_DATABASE_URL;
    else process.env.V3_TEST_MIGRATION_DATABASE_URL = originalUrl;
    if (originalRole === undefined) delete process.env.V3_TEST_MIGRATION_ROLE;
    else process.env.V3_TEST_MIGRATION_ROLE = originalRole;
    if (originalProductionUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalProductionUrl;
  });
  const validUrl = new URL(`postgresql://127.0.0.1:${identity.publishedPort}/${identity.database}`);
  validUrl.username = "synthetic_migration_role";
  validUrl.password = randomBytes(16).toString("hex");
  process.env.V3_TEST_MIGRATION_DATABASE_URL = validUrl.toString();
  process.env.V3_TEST_MIGRATION_ROLE = "synthetic_migration_role";
  process.env.DATABASE_URL = "postgresql://ignored.example/production";

  // Dynamic import evaluates the real production script after module hooks.
  const initializer = await import("../scripts/initialize-v3-test-accounts.mjs");
  const target = await import("../scripts/v3-test-db-target.mjs");
  await t.test("approved V3 identity passes the real connectVerified", async () => {
    const verified = await target.connectVerified("V3_TEST_MIGRATION_DATABASE_URL");
    assert.equal(verified.role, "synthetic_migration_role");
    await verified.client.end();
  });
  await t.test("missing expected identity configuration is rejected", () => {
    for (const field of ["systemIdentifier", "containerId", "database", "publishedPort", "serverPort", "sshHost"])
      assert.throws(() => target.assertApprovedIdentityConfig({ ...identity, [field]: undefined }), field);
  });

  async function rejectedBeforeAccountQuery(change) {
    const start = queries.length;
    await change();
    await assert.rejects(initializer.initializeV3TestAccounts());
    assert.ok(queries.slice(start).every((sql) => !sql.includes("FROM recon.auth_accounts") &&
      !sql.includes("UPDATE recon.") && !sql.includes("INSERT INTO recon.") && sql !== "BEGIN"));
    assert.ok(clients.every((client) => client.closed));
  }

  // The valid instance reaches the initializer's separate permission gate.
  await t.test("initializer uses the verified connection and rejects missing privileges", async () => {
    await rejectedBeforeAccountQuery(async () => {});
    assert.ok(queries.some((sql) => sql.includes("has_schema_privilege")));
  });
  await t.test("valid identity and permissions reach seed checks without writing", async () => {
    permissionRow = {
      schema_use: true, account_read: true, password_write: true,
      password_time_write: true, updated_time_write: true, audit_write: true,
      audit_sequence_use: true,
      rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false,
      rolreplication: false, rolbypassrls: false,
    };
    const start = queries.length;
    await assert.rejects(initializer.initializeV3TestAccounts(), /15 个测试账号/);
    assert.ok(queries.slice(start).some((sql) => sql.includes("FROM recon.auth_accounts")));
    assert.ok(queries.slice(start).every((sql) => !sql.includes("UPDATE recon.") &&
      !sql.includes("INSERT INTO recon.") && sql !== "BEGIN"));
    permissionRow = { schema_use: false };
  });
  await t.test("missing audit sequence privilege stops initialization", async () => {
    permissionRow = {
      schema_use: true, account_read: true, password_write: true,
      password_time_write: true, updated_time_write: true, audit_write: true,
      audit_sequence_use: false, rolcanlogin: true, rolsuper: false,
      rolcreatedb: false, rolcreaterole: false, rolreplication: false,
      rolbypassrls: false,
    };
    await rejectedBeforeAccountQuery(async () => {});
    permissionRow = { schema_use: false };
  });
  await t.test("system_identifier mismatch is rejected", async () =>
    rejectedBeforeAccountQuery(async () => { connectedRow = { ...connectedRow, system_identifier: "0" }; }));
  connectedRow = { ...connectedRow, system_identifier: identity.systemIdentifier };
  await t.test("connected database name mismatch is rejected", async () =>
    rejectedBeforeAccountQuery(async () => { connectedRow = { ...connectedRow, database: "other_database" }; }));
  connectedRow = { ...connectedRow, database: identity.database };
  await t.test("connected server port mismatch is rejected", async () =>
    rejectedBeforeAccountQuery(async () => { connectedRow = { ...connectedRow, port: "5433" }; }));
  connectedRow = { ...connectedRow, port: identity.serverPort };
  await t.test("PostgreSQL major version mismatch is rejected", async () =>
    rejectedBeforeAccountQuery(async () => { connectedRow = { ...connectedRow, version: 150015 }; }));
  connectedRow = { ...connectedRow, version: 160015 };
  await t.test("connected role mismatch is rejected", async () =>
    rejectedBeforeAccountQuery(async () => { connectedRow = { ...connectedRow, role: "wrong_role" }; }));
  connectedRow = { ...connectedRow, role: "synthetic_migration_role" };
  await t.test("missing instance identifier is rejected", async () =>
    rejectedBeforeAccountQuery(async () => { connectedRow = { ...connectedRow, system_identifier: undefined }; }));
  connectedRow = { ...connectedRow, system_identifier: identity.systemIdentifier };
  await t.test("container identity mismatch is rejected", async () =>
    rejectedBeforeAccountQuery(async () => { containerOutput = correctContainer.replace(identity.containerId, "missing"); }));
  containerOutput = correctContainer;
  await t.test("unavailable container attestation is rejected", async () =>
    rejectedBeforeAccountQuery(async () => { containerOutput = new Error("simulated SSH failure"); }));
  containerOutput = correctContainer;
  await t.test("connectVerified connection failure stops initialization", async () =>
    rejectedBeforeAccountQuery(async () => { failConnect = true; }));
  failConnect = false;

  for (const [label, database, host, port] of [
    ["production database", "quarterly_recon_prod", "127.0.0.1", identity.publishedPort],
    ["staging database", "quarterly_recon_staging", "127.0.0.1", identity.publishedPort],
    ["local port mismatch", identity.database, "127.0.0.1", "5432"],
    ["server address mismatch", identity.database, "192.168.51.182", identity.publishedPort],
  ]) {
    await t.test(`${label} is rejected before connection`, async () => rejectedBeforeAccountQuery(async () => {
      const url = new URL(validUrl);
      url.pathname = `/${database}`;
      url.hostname = host;
      url.port = port;
      process.env.V3_TEST_MIGRATION_DATABASE_URL = url.toString();
    }));
  }
  process.env.V3_TEST_MIGRATION_DATABASE_URL = validUrl.toString();
  assert.ok(queries.some((sql) => sql.includes("pg_control_system()")), "real connectVerified was used");
});
