import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { scryptSync, timingSafeEqual } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const urlText = process.env.V3_ACCOUNT_INIT_TEST_DATABASE_URL;
const accounts = [
  ["REGION_YANCHENG", "盐城"], ["REGION_NANJING", "南京"],
  ["REGION_NANTONG", "南通"], ["REGION_SUZHOU", "苏州"],
  ["REGION_WUXI", "无锡"], ["REGION_BLOOD_STATION", "血站"],
  ["REGION_LIANYUNGANG", "连云港"], ["REGION_SUQIAN", "宿迁"],
  ["REGION_HUAIAN", "淮安"], ["REGION_YANGZHOU", "扬州"],
  ["REGION_CHANGZHOU", "常州"], ["REGION_ZHENJIANG", "镇江"],
  ["REGION_TAIZHOU", "泰州"], ["REGION_XUZHOU", "徐州"],
  ["ADMIN", null],
];
const script = fileURLToPath(new URL("../scripts/initialize-account-password.mjs", import.meta.url));

function verify(password, stored) {
  const [algorithm, cost, blockSize, parallelization, saltText, keyText] = stored.split("$");
  assert.equal(algorithm, "scrypt");
  assert.deepEqual([cost, blockSize, parallelization], ["16384", "8", "1"]);
  const salt = Buffer.from(saltText, "base64url");
  const expected = Buffer.from(keyText, "base64url");
  assert.equal(salt.length, 16);
  assert.equal(expected.length, 64);
  const actual = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(actual, expected);
}

function initialize(url, accountId) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, DATABASE_URL: url, RECON_ACCOUNT_ID: accountId },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => resolve({ code, stderr }));
    child.stdin.end("123456\n");
  });
}

test("isolated PG16 initializes all 15 accounts, preserves mapping and rolls back failures", {
  skip: !urlText && "NOT_RUN: dedicated V3_ACCOUNT_INIT_TEST_DATABASE_URL required",
  timeout: 180_000,
}, async () => {
  const url = new URL(urlText);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/v3_account_init_ci_test");
  const client = new Client({ connectionString: urlText });
  await client.connect();
  let created = false;
  try {
    const identity = (await client.query("SELECT current_database() AS db, current_setting('server_version_num')::int AS version, to_regnamespace('recon') IS NOT NULL AS schema_exists")).rows[0];
    assert.equal(identity.db, "v3_account_init_ci_test");
    assert.ok(identity.version >= 160000 && identity.version < 170000);
    assert.equal(identity.schema_exists, false, "test database must be empty");
    await client.query("CREATE SCHEMA recon");
    created = true;
    await client.query("CREATE TABLE recon.auth_accounts (account_id text PRIMARY KEY, account_name text NOT NULL, account_type text NOT NULL, region_name text, active boolean NOT NULL, password_hash text, password_changed_at timestamptz, updated_at timestamptz)");
    await client.query("CREATE TABLE recon.auth_audit_logs (actor_account_id text, action text, target_account_id text, result text, details jsonb)");
    for (const [id, name] of accounts) await client.query("INSERT INTO recon.auth_accounts(account_id,account_name,account_type,region_name,active) VALUES($1,$2,$3,$4,true)", [id, name ?? "管理员", id === "ADMIN" ? "ADMIN_ACCOUNT" : "REGION_ACCOUNT", name]);
    await client.query("INSERT INTO recon.auth_accounts(account_id,account_name,account_type,region_name,active) VALUES('REGION_ANHUI','安徽','REGION_ACCOUNT','安徽',false)");

    for (const [id] of accounts) {
      const result = await initialize(urlText, id);
      assert.equal(result.code, 0, `${id}: ${result.stderr}`);
    }
    const rows = (await client.query("SELECT account_id,account_name,account_type,region_name,active,password_hash,password_changed_at FROM recon.auth_accounts ORDER BY account_id")).rows;
    assert.equal(rows.length, 16);
    const byId = new Map(rows.map(row => [row.account_id, row]));
    assert.equal(byId.get("REGION_ANHUI").active, false);
    assert.equal(byId.get("REGION_ANHUI").password_hash, null);
    assert.equal(byId.get("REGION_YANCHENG").active, true);
    const hashes = [];
    for (const [id, name] of accounts) {
      const row = byId.get(id);
      assert.equal(row.region_name, name);
      assert.equal(row.account_type, id === "ADMIN" ? "ADMIN_ACCOUNT" : "REGION_ACCOUNT");
      assert.match(row.password_hash, /^scrypt\$16384\$8\$1\$/);
      assert.ok(row.password_changed_at);
      assert.equal(verify("123456", row.password_hash), true, id);
      assert.equal(verify("wrong", row.password_hash), false, id);
      hashes.push(row.password_hash);
    }
    assert.equal(new Set(hashes).size, 15);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.auth_audit_logs")).rows[0].n, 15);
    const repeated = await initialize(urlText, "REGION_YANCHENG");
    assert.notEqual(repeated.code, 0);
    assert.equal((await client.query("SELECT password_hash FROM recon.auth_accounts WHERE account_id='REGION_YANCHENG'")).rows[0].password_hash, byId.get("REGION_YANCHENG").password_hash);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.auth_audit_logs")).rows[0].n, 15);

    await client.query("UPDATE recon.auth_accounts SET password_hash=NULL WHERE account_id='REGION_YANCHENG'");
    await client.query("CREATE FUNCTION recon.reject_init_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced audit failure'; END $$");
    await client.query("CREATE TRIGGER reject_init_audit BEFORE INSERT ON recon.auth_audit_logs FOR EACH ROW EXECUTE FUNCTION recon.reject_init_audit()");
    const failed = await initialize(urlText, "REGION_YANCHENG");
    assert.notEqual(failed.code, 0);
    assert.match(failed.stderr, /forced audit failure/);
    assert.equal((await client.query("SELECT password_hash FROM recon.auth_accounts WHERE account_id='REGION_YANCHENG'")).rows[0].password_hash, null);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.auth_audit_logs")).rows[0].n, 15);
  } finally {
    if (created) await client.query("DROP SCHEMA recon CASCADE");
    await client.end();
  }
});
