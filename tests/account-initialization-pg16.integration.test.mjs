import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "pg";
import ts from "typescript";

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
const root = fileURLToPath(new URL("..", import.meta.url)).replaceAll("\\", "/");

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
  const priorDatabaseUrl = process.env.DATABASE_URL;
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
    await client.query("CREATE TABLE recon.auth_accounts (account_id text PRIMARY KEY, account_name text NOT NULL, account_type text NOT NULL, region_name text, active boolean NOT NULL, session_limit int NOT NULL DEFAULT 7, password_hash text, password_changed_at timestamptz, updated_at timestamptz)");
    await client.query("CREATE TABLE recon.auth_audit_logs (actor_account_id text, action text, target_account_id text, target_session_id bigint, result text, details jsonb)");
    await client.query("CREATE TABLE recon.auth_login_attempts (account_id text, ip_address inet, succeeded boolean, attempted_at timestamptz NOT NULL DEFAULT now())");
    await client.query("CREATE TABLE recon.auth_sessions (id bigserial PRIMARY KEY, account_id text, token_hash text, expires_at timestamptz, ip_address inet, user_agent text, created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz, revoked_reason text)");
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
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.auth_audit_logs WHERE action='INITIAL_PASSWORD'")).rows[0].n, 15);

    registerHooks({
      resolve(specifier, context, next) {
        if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
          const path = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
          for (const suffix of ["", ".ts", ".mjs"]) if (existsSync(path + suffix)) return { url: pathToFileURL(path + suffix).href, shortCircuit: true };
        }
        return next(specifier, context);
      },
      load(url, context, next) {
        const path = url.startsWith("file:") ? fileURLToPath(url).replaceAll("\\", "/") : "";
        if (path.endsWith(".ts") && path.startsWith(root)) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
        return next(url, context);
      },
    });
    process.env.DATABASE_URL = urlText;
    const auth = await import("../lib/server/auth/accounts.ts");
    for (const [id, name] of accounts) {
      const login = await auth.loginAccount(id, "123456", null, null);
      assert.equal(login.ok, true, id);
      assert.equal(login.user.accountId, id);
      assert.equal(login.user.regionScope.kind, id === "ADMIN" ? "ALL" : "SELECTED");
      if (id !== "ADMIN") assert.deepEqual(login.user.regionScope.regions, [name]);
      assert.equal((await auth.loginAccount(id, "wrong", null, null)).ok, false, id);
    }
    const yanchengLogin = await auth.loginAccount("REGION_YANCHENG", "123456", null, null);
    assert.equal(yanchengLogin.ok, true);
    await auth.changeOwnPassword(yanchengLogin.user, "123456", "changed-yancheng-password");
    assert.equal((await auth.loginAccount("REGION_YANCHENG", "123456", null, null)).ok, false);
    assert.equal((await auth.loginAccount("REGION_YANCHENG", "changed-yancheng-password", null, null)).ok, true);
    assert.equal((await auth.loginAccount("REGION_NANJING", "123456", null, null)).ok, true);
    const signIn = async (id, rememberMe) => {
      const login = await auth.loginAccount(id, "123456", null, null, rememberMe);
      assert.equal(login.ok, true);
      const cookie = `recon_session=${login.token}`;
      const lifetime = async () => (await client.query(
        "SELECT extract(epoch FROM expires_at - created_at)::int AS seconds, token_hash FROM recon.auth_sessions WHERE id=$1",
        [login.user.sessionId],
      )).rows[0];
      const issued = await lifetime();
      assert.equal(issued.seconds, rememberMe ? 2592000 : 43200);
      assert.notEqual(issued.token_hash, login.token);
      return { ...login, cookie, lifetime };
    };
    const admin = await signIn("ADMIN", false);
    const remembered = await signIn("REGION_SUZHOU", true);
    assert.deepEqual((await auth.readAuthContext(remembered.cookie)).regionScope, { kind: "SELECTED", regions: ["苏州"] });
    assert.deepEqual((await auth.readAuthContext(admin.cookie)).regionScope, { kind: "ALL" });
    // Reads near expiry cannot slide the cutoff. Only a fresh login starts a new term.
    await client.query("UPDATE recon.auth_sessions SET expires_at=clock_timestamp() + interval '1 minute' WHERE id=$1", [remembered.user.sessionId]);
    const beforeRead = await remembered.lifetime();
    assert.equal((await auth.readAuthContext(remembered.cookie)).sessionId, remembered.user.sessionId);
    assert.deepEqual(await remembered.lifetime(), beforeRead);
    await client.query("UPDATE recon.auth_sessions SET expires_at=now() WHERE id=$1", [remembered.user.sessionId]);
    assert.equal(await auth.readAuthContext(remembered.cookie), null);
    const fresh = await signIn("REGION_SUZHOU", true);
    assert.notEqual(fresh.user.sessionId, remembered.user.sessionId);
    assert.notEqual(fresh.token, remembered.token);
    const sessionRoute = await import("../app/api/auth/me/route.ts");
    const logoutResponse = await sessionRoute.DELETE(new Request("https://logout-test.example/api/auth/me", {
      method: "DELETE", headers: { origin: "https://logout-test.example", cookie: fresh.cookie },
    }));
    assert.equal(logoutResponse.status, 200);
    assert.match(logoutResponse.headers.get("set-cookie"), /HttpOnly; SameSite=Strict; Max-Age=0; Secure/);
    assert.equal(await auth.readAuthContext(fresh.cookie), null);
    const terminated = await signIn("REGION_SUZHOU", true);
    await auth.revokeAccountSession(terminated.user.accountId, terminated.user.sessionId, admin.user);
    assert.equal(await auth.readAuthContext(terminated.cookie), null);
    const disabled = await signIn("REGION_SUZHOU", true);
    await auth.updateAccount(disabled.user.accountId, false, undefined, admin.user);
    assert.equal(await auth.readAuthContext(disabled.cookie), null);
    await auth.updateAccount(disabled.user.accountId, true, undefined, admin.user);
    assert.equal(await auth.readAuthContext(disabled.cookie), null);
    const reset = await signIn("REGION_SUZHOU", true);
    await auth.setAccountPassword(reset.user.accountId, "reset-suzhou-test-password", admin.user);
    assert.equal(await auth.readAuthContext(reset.cookie), null);
    const changedHash = (await client.query("SELECT password_hash FROM recon.auth_accounts WHERE account_id='REGION_YANCHENG'")).rows[0].password_hash;
    const repeated = await initialize(urlText, "REGION_YANCHENG");
    assert.notEqual(repeated.code, 0);
    assert.equal((await client.query("SELECT password_hash FROM recon.auth_accounts WHERE account_id='REGION_YANCHENG'")).rows[0].password_hash, changedHash);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.auth_audit_logs WHERE action='INITIAL_PASSWORD'")).rows[0].n, 15);

    await client.query("UPDATE recon.auth_accounts SET password_hash=NULL WHERE account_id='REGION_YANCHENG'");
    await client.query("CREATE FUNCTION recon.reject_init_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced audit failure'; END $$");
    await client.query("CREATE TRIGGER reject_init_audit BEFORE INSERT ON recon.auth_audit_logs FOR EACH ROW EXECUTE FUNCTION recon.reject_init_audit()");
    const failed = await initialize(urlText, "REGION_YANCHENG");
    assert.notEqual(failed.code, 0);
    assert.match(failed.stderr, /forced audit failure/);
    assert.equal((await client.query("SELECT password_hash FROM recon.auth_accounts WHERE account_id='REGION_YANCHENG'")).rows[0].password_hash, null);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.auth_audit_logs WHERE action='INITIAL_PASSWORD'")).rows[0].n, 15);
  } finally {
    if (priorDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = priorDatabaseUrl;
    if (created) await client.query("DROP SCHEMA recon CASCADE");
    await client.end();
  }
});
