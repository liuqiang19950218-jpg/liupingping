import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { hashInitialPassword } from "../scripts/account-initial-password.mjs";

// Real authentication, password hashing, session and change-password functions;
// SQL transport is in memory. NOT real DB or real fifteen-account HTTP acceptance.
const root = fileURLToPath(new URL("..", import.meta.url));
globalThis.__r44auth = { rows: new Map(), sessions: [], queries: [], attempts: [] };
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
    if (path.endsWith("/db/postgres.ts")) return { format: "module", shortCircuit: true, source: "export const withPostgresClient=async(fn)=>fn({query:globalThis.__r44auth.query}); export const withPostgresTransaction=withPostgresClient; export const sanitizePostgresError=()=>\"fixture\";" };
    if (path.endsWith(".ts") && path.startsWith(root.replaceAll("\\", "/"))) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return next(url, context);
  },
});
const ctx = await import("../lib/server/auth/context.ts");
const pwd = await import("../lib/server/auth/password.ts");
const auth = await import("../lib/server/auth/accounts.ts");
const loginRoute = await import("../app/api/auth/login/route.ts");
const passwordRoute = await import("../app/api/auth/password/route.ts");
const state = globalThis.__r44auth;
const initialPassword = "123456";
const initialHashes = new Map();
for (const [accountId] of [["ADMIN", "管理员"], ...ctx.REGION_ACCOUNTS]) {
  initialHashes.set(accountId, await hashInitialPassword(accountId, initialPassword));
}
for (const [account_id, account_name] of [["ADMIN", "管理员"], ...ctx.REGION_ACCOUNTS, ["REGION_ANHUI", "安徽"]]) state.rows.set(account_id, {
  account_id, account_name, account_type: account_id === "ADMIN" ? "ADMIN_ACCOUNT" : "REGION_ACCOUNT", region_name: account_id === "ADMIN" ? null : account_name,
  password_hash: initialHashes.get(account_id) ?? null, active: account_id !== "REGION_ANHUI", session_limit: 7,
});
state.query = async (sql, params = []) => {
  state.queries.push({ sql, params });
  const result = rows => ({ rows, rowCount: rows.length });
  if (sql.includes("set_config") || sql.includes("pg_advisory_xact_lock") || sql.includes("INSERT INTO recon.auth_audit_logs")) return result([]);
  if (sql.includes("SELECT count(*)") && sql.includes("auth_login_attempts")) return result([{ count: 0 }]);
  if (sql.includes("INSERT INTO recon.auth_login_attempts")) { state.attempts.push(params); return result([]); }
  if (sql.includes("SELECT count(*)") && sql.includes("auth_sessions")) return result([{ count: state.sessions.filter(row => row.account_id === params[0] && !row.revoked).length }]);
  if (sql.includes("INSERT INTO recon.auth_sessions")) {
    const row = { account_id: params[0], token_hash: params[1], session_id: `session-${state.sessions.length}`, revoked: false };
    state.sessions.push(row); return result([row]);
  }
  if (sql.includes("SELECT s.id::text AS session_id")) {
    const session = state.sessions.find(row => row.token_hash === params[0] && !row.revoked);
    return result(session && state.rows.get(session.account_id)?.active ? [{ ...state.rows.get(session.account_id), session_id: session.session_id }] : []);
  }
  if (sql.startsWith("SELECT id FROM recon.auth_sessions")) return result(state.sessions.filter(row => row.session_id === params[0] && row.account_id === params[1] && !row.revoked).map(row => ({ id: row.session_id })));
  if (sql.startsWith("UPDATE recon.auth_sessions")) {
    if (sql.includes("password_changed")) for (const row of state.sessions.filter(row => row.account_id === params[0])) row.revoked = true;
    return result([]);
  }
  if (sql.startsWith("UPDATE recon.auth_accounts SET password_hash")) { state.rows.get(params[0]).password_hash = params[1]; return result([]); }
  if (sql.includes("FROM recon.auth_accounts WHERE account_id=$1")) return result(state.rows.has(params[0]) ? [state.rows.get(params[0])] : []);
  throw new Error("Unexpected authentication SQL: " + sql);
};
const login = (accountId, password) => loginRoute.POST(new Request("http://fixture.test/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ accountId, password }) }));

test("R4.4: all 15 accounts use the same initial password rule and independently salted hashes", async () => {
  assert.equal(initialHashes.size, 15);
  assert.equal(new Set(initialHashes.values()).size, 15);
  for (const [accountId, hash] of initialHashes) {
    assert.match(hash, /^scrypt\$16384\$8\$1\$/);
    assert.equal(await pwd.verifyPassword(initialPassword, hash), true, accountId);
    assert.equal(await pwd.verifyPassword("wrong", hash), false, accountId);
    assert.equal(await pwd.verifyPassword(initialPassword, await hashInitialPassword(accountId, initialPassword)), true);
    assert.equal(await pwd.verifyPassword("other-long-password", await hashInitialPassword(accountId, "other-long-password")), true);
    await assert.rejects(hashInitialPassword(accountId, "12345"));
  }
  const response = await login("盐城", initialPassword);
  assert.equal(response.status, 200);
  const { user } = await response.json();
  assert.equal(user.accountId, "REGION_YANCHENG"); assert.equal(user.name, "盐城"); assert.equal(user.accountType, "REGION_ACCOUNT"); assert.deepEqual(user.regionScope, { kind: "SELECTED", regions: ["盐城"] });
  assert.ok(response.headers.get("set-cookie").includes("HttpOnly; SameSite=Strict"));
  await assert.rejects(pwd.hashPassword("123456"));
});

test("R4.4: retired 安徽 and REGION_ANHUI rejected before DB even if an old credential remains active; old session invalid", async () => {
  const before = state.queries.length;
  for (const name of ["安徽", "REGION_ANHUI", " region_anhui "]) assert.equal((await login(name, initialPassword)).status, 401);
  assert.equal(state.queries.length, before);
  assert.equal(ctx.accountRegion("REGION_ANHUI"), null);
  state.sessions.push({ account_id: "REGION_ANHUI", token_hash: pwd.tokenHash("old-anhui-token"), session_id: "old-anhui", revoked: false });
  assert.equal(await auth.readAuthContext("recon_session=old-anhui-token"), null);
});

test("R4.4: all 15 accounts accept the common initial password with unchanged mapping and session limits", async () => {
  for (const [accountId, name] of [["ADMIN", "管理员"], ...ctx.REGION_ACCOUNTS]) {
    const response = await login(name, initialPassword); assert.equal(response.status, 200, accountId);
    const body = await response.json();
    assert.equal(body.user.accountId, accountId);
    assert.equal(response.headers.get("location"), null);
    assert.equal(body.user.mustChangePassword, undefined);
    assert.equal(state.rows.get(accountId).password_hash, initialHashes.get(accountId));
  }
  const row = state.rows.get("REGION_NANJING"); row.session_limit = 5;
  while (state.sessions.filter(session => session.account_id === row.account_id && !session.revoked).length < 5) assert.equal((await login("南京", initialPassword)).status, 200);
  const result = await auth.loginAccount("南京", initialPassword, null, null);
  assert.deepEqual(result, { ok: false, reason: "SESSION_LIMIT" });
});

test("R4.4: 盐城 can change own password through existing route, revoke sessions, reject old initial secret and keep all other passwords", async () => {
  const result = await auth.loginAccount("盐城", "123456", null, null); assert.equal(result.ok, true);
  const otherHashes = [...state.rows].filter(([id]) => id !== "REGION_YANCHENG").map(([id, row]) => [id, row.password_hash]);
  const nextPassword = "changed-yancheng-password";
  const request = body => new Request("http://fixture.test/api/auth/password", { method: "POST", headers: { cookie: `recon_session=${result.token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const failed = await passwordRoute.POST(request({ currentPassword: "wrong", newPassword: nextPassword })); assert.equal(failed.status, 403);
  const response = await passwordRoute.POST(request({ currentPassword: "123456", newPassword: nextPassword })); assert.equal(response.status, 200);
  assert.equal(await auth.readAuthContext(`recon_session=${result.token}`), null);
  assert.equal((await login("盐城", "123456")).status, 401);
  assert.equal((await login("盐城", nextPassword)).status, 200);
  for (const [id, hash] of otherHashes) assert.equal(state.rows.get(id).password_hash, hash);
});

test("R4.4: migration and initialization static safeguards preserve history, disable credential and remain idempotent", () => {
  const migration = readFileSync(new URL("../infra/postgres/migrations/015_r44_yancheng_account.sql", import.meta.url), "utf8");
  assert.match(migration, /BEGIN;/); assert.match(migration, /COMMIT;/);
  assert.match(migration, /active=false,password_hash=NULL/); assert.match(migration, /account_id='REGION_ANHUI'/);
  assert.match(migration, /UPDATE recon.auth_sessions SET revoked_at/);
  assert.match(migration, /auth_accounts_anhui_retired_check/);
  assert.match(migration, /'REGION_YANCHENG','盐城','REGION_ACCOUNT','盐城'/);
  assert.match(migration, /ON CONFLICT \(account_id\) DO NOTHING/);
  assert.doesNotMatch(migration, /(?:UPDATE|DELETE FROM) recon\.(?:customers|reconciliations|audit_logs|auth_audit_logs)\b/i);
  assert.doesNotMatch(migration, /DELETE FROM recon.auth_accounts|\bGRANT\b|\bREVOKE\b|123456/i);
  for (const name of ["initialize-account-password.mjs", "initialize-v3-test-accounts.mjs"]) {
    const source = readFileSync(new URL("../scripts/" + name, import.meta.url), "utf8");
    assert.ok(!source.includes("REGION_ANHUI")); assert.ok(source.includes("REGION_YANCHENG"));
    assert.ok(source.includes("hashInitialPassword")); assert.ok(source.includes("password_hash IS NULL"));
  }
});
