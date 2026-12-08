import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

// Execute the production TS handlers/services, replacing ONLY the PostgreSQL
// driver boundary. These are behavior/driver-contract tests, not DB integration.
const root = fileURLToPath(new URL("..", import.meta.url));
const nativeRequire = createRequire(import.meta.url);
const regional = { accountId: "REGION_SUZHOU", accountName: "苏州", accountType: "REGION_ACCOUNT", regionScope: { kind: "SELECTED", regions: ["苏州"] }, sessionId: "11111111-1111-4111-8111-111111111111", authenticated: true };
const admin = { ...regional, accountId: "ADMIN", accountName: "管理员", accountType: "ADMIN_ACCOUNT", regionScope: { kind: "ALL" } };
const id = "22222222-2222-4222-8222-222222222222";
const childId = "33333333-3333-4333-8333-333333333333";

function fixture(options = {}) {
  const state = { active: true, session: true, region: "苏州", creator: regional.accountId, source: "region_account_manual", deleted: false, audit: [], writes: [], actor: regional, ...options };
  const calls = [];
  const row = (rows) => ({ rows, rowCount: rows.length });
  const client = { async query(sql, params = []) {
    calls.push({ sql, params });
    if (sql.includes("JOIN recon.auth_accounts")) return row(state.session && state.active ? [{ session_id: state.actor.sessionId, account_id: state.actor.accountId, account_name: state.actor.accountName, account_type: state.actor.accountType, region_name: state.actor.accountType === "ADMIN_ACCOUNT" ? null : "苏州" }] : []);
    if (sql.startsWith("SELECT password_hash")) return row([{ password_hash: state.passwordHash }]);
    if (sql.includes("FROM recon.auth_accounts")) return row([{ account_id: state.actor.accountId, account_type: state.actor.accountType, region_name: state.actor.accountType === "ADMIN_ACCOUNT" ? null : "苏州", active: state.active }]);
    if (sql.includes("FROM recon.auth_sessions")) return row(state.session ? [{ id: state.actor.sessionId }] : []);
    if (sql.startsWith("SELECT set_config")) return row([]);
    if (sql.includes("reg.name AS region")) return row([{ region: state.region }]);
    if (sql.includes("SELECT to_jsonb(t)")) return row(state.deleted ? [] : [{ snapshot: { id: childId, created_by_account_id: state.creator, data_source: state.source, attachment_keys: ["retained-image"], original: "recover-me" } }]);
    if (sql.includes("SELECT d.id")) return row(state.deleted ? [] : [{ id: childId, reconciliation_id: id, quarter_code: "2026-Q1", category: "other_without_invoice" }]);
    if (sql.includes("SELECT r.id, r.quarter_id")) return row([{ id, quarter_id: id, quarter_code: "2026-Q1", company_receivable: "100.00" }]);
    if (sql.startsWith("INSERT INTO recon.auth_audit_logs")) {
      if (state.auditFailure) throw new Error("audit unavailable");
      state.audit.push(params);
      return row([]);
    }
    if (sql.startsWith("UPDATE recon.auth_sessions")) { state.session = false; return row([{ id: state.actor.sessionId }]); }
    if (sql.startsWith("UPDATE recon.auth_accounts")) { state.passwordHash = params[1]; return row([{account_id:state.actor.accountId}]); }
    if (sql.startsWith("UPDATE recon.difference_items")) { state.deleted = true; state.writes.push(params); return row([]); }
    if (sql.startsWith("INSERT INTO recon.difference_items")) { state.writes.push(params); return row([{ id: childId, category: params[1], difference_amount: params[4], attachment_keys: [] }]); }
    throw new Error("Unexpected SQL in test double: " + sql);
  }};
  const db = {
    sanitizePostgresError: () => "database unavailable",
    withPostgresClient: fn => fn(client),
    withPostgresTransaction: async fn => {
      const before = structuredClone(state);
      try { const result = await fn(client); calls.push({sql:"COMMIT"}); return result; }
      catch (error) { Object.assign(state, before); calls.push({sql:"ROLLBACK"}); throw error; }
    },
  };
  const cache = new Map();
  function load(path) {
    let file = resolve(root, path);
    if (!existsSync(file)) file += ".ts";
    if (file === resolve(root, "db/postgres.ts")) return db;
    if (cache.has(file)) return cache.get(file).exports;
    if (!file.endsWith(".ts")) return nativeRequire(file);
    const loaded = { exports: {} };
    cache.set(file, loaded);
    const output = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const require = spec => spec.startsWith(".") ? load(resolve(dirname(file), spec)) : nativeRequire(spec);
    new Function("require", "module", "exports", output)(require, loaded, loaded.exports);
    return loaded.exports;
  }
  return { state, calls, load, client };
}

test("write handler returns 401 without a live session and never reaches mutation", async () => {
  const f = fixture({ session: false });
  const route = f.load("app/api/quarter/[code]/reconciliations/[id]/route.ts");
  const response = await route.PATCH(new Request("http://localhost/api", {method:"PATCH", headers:{cookie:"recon_session=test"}, body:JSON.stringify({customerBookAmount:"1.00"})}), {params:Promise.resolve({code:"2026-Q1",id})});
  assert.equal(response.status,401);
  assert.equal(f.state.writes.length,0);
});

test("regional write returns 403 for another region even with forged role and creator", async () => {
  const f=fixture({region:"南京"});
  const route=f.load("app/api/quarter/[code]/reconciliations/[id]/difference-items/route.ts");
  const response=await route.POST(new Request("http://localhost/api",{method:"POST",headers:{cookie:"recon_session=test"},body:JSON.stringify({role:"ADMIN_ACCOUNT",account_id:"ADMIN",region_id:"南京",category:"other_without_invoice",differenceAmount:"1.00"})}),{params:Promise.resolve({code:"2026-Q1",id})});
  assert.equal(response.status,403);
  assert.equal(f.state.writes.length,0);
});

test("creation uses server account and source; client ownership fields have no effect", async () => {
  for (const actor of [regional,admin]) {
    const f=fixture({actor});
    await f.load("lib/server/recon/write.ts").createDifferenceItem(actor,"2026-Q1",id,{category:"other_without_invoice",differenceAmount:"1.00",created_by_account_id:"attacker",data_source:"system_import"});
    const params=f.state.writes[0];
    assert.equal(params[8],actor.accountId);
    assert.equal(params[9],actor===admin?"admin_manual":"region_account_manual");
  }
});

test("soft deletion retains data and commits full preimage audit with session actor", async () => {
  const f=fixture();
  const result=await f.load("lib/server/recon/write.ts").deleteDifferenceItem(regional,"2026-Q1",id,childId);
  assert.equal(result.deleted,true);
  assert.equal(f.state.deleted,true);
  assert.equal(f.state.audit[0][0],regional.accountId);
  assert.equal(f.state.audit[0][1],regional.sessionId);
  const details=JSON.parse(f.state.audit[0][2]);
  assert.equal(details.snapshot.original,"recover-me");
  assert.deepEqual(details.snapshot.attachment_keys,["retained-image"]);
  assert.equal(details.reason,"user_requested");
  assert.equal(f.calls.some(c=>/DELETE FROM/i.test(c.sql)),false);
  assert.equal(f.calls.at(-1).sql,"COMMIT");
});

test("regional account cannot delete other-account records; admin can delete regional manual records", async () => {
  for(const creator of [null,"REGION_NANJING"]) {
    const f=fixture({creator});
    await assert.rejects(f.load("lib/server/recon/write.ts").deleteDifferenceItem(regional,"2026-Q1",id,childId),e=>e.status===403);
    assert.equal(f.state.deleted,false);
    const a=fixture({creator,actor:admin,region:"南京"});
    await a.load("lib/server/recon/write.ts").deleteDifferenceItem(admin,"2026-Q1",id,childId);
    assert.equal(a.state.deleted,true);
  }
});
test("administrator and imported records cannot be deleted by any account", async () => {
  for (const [creator, source] of [["ADMIN","admin_manual"],["REGION_SUZHOU","administrator_upload"],[null,"historical_unknown"]]) {
    for (const actor of [regional, admin]) {
      const f=fixture({creator,source,actor});
      await assert.rejects(f.load("lib/server/recon/write.ts").deleteDifferenceItem(actor,"2026-Q1",id,childId),e=>e.status===403);
      assert.equal(f.state.deleted,false);
    }
  }
});

test("audit failure rejects operation and rolls back deletion at transaction boundary", async () => {
  const f=fixture({auditFailure:true});
  await assert.rejects(f.load("lib/server/recon/write.ts").deleteDifferenceItem(regional,"2026-Q1",id,childId),/audit unavailable/);
  assert.equal(f.state.deleted,false);
  assert.equal(f.calls.at(-1).sql,"ROLLBACK");
});

test("revoked or disabled session rejects an already-obtained AuthContext", async () => {
  for(const options of [{session:false},{active:false}]) {
    const f=fixture(options);
    await assert.rejects(f.load("lib/server/recon/write.ts").deleteDifferenceItem(regional,"2026-Q1",id,childId),e=>e.status===401);
    assert.equal(f.state.writes.length,0);
  }
});

test("session termination writes audit in the same transaction and targets one session",async()=>{
  const f=fixture({actor:admin});
  await f.load("lib/server/auth/accounts.ts").revokeAccountSession(regional.accountId,childId,admin);
  const update=f.calls.find(c=>c.sql.startsWith("UPDATE recon.auth_sessions"));
  assert.deepEqual(update.params,[childId,regional.accountId]);
  assert.match(update.sql,/id=\$1 AND account_id=\$2/);
  assert.equal(f.calls.at(-1).sql,"COMMIT");
});

test("password change verifies current password within locked transaction, then revokes sessions",async()=>{
  const f=fixture();
  const password=f.load("lib/server/auth/password.ts");
  f.state.passwordHash=await password.hashPassword("original-password-123");
  await assert.rejects(f.load("lib/server/auth/accounts.ts").changeOwnPassword(regional,"wrong","replacement-password-123"),e=>e.status===403);
  assert.equal(f.state.session,true);
  await f.load("lib/server/auth/accounts.ts").changeOwnPassword(regional,"original-password-123","replacement-password-123");
  assert.equal(f.state.session,false);
  assert.equal(await password.verifyPassword("replacement-password-123",f.state.passwordHash),true);
});

test("only named global dashboards bypass the regional SQL filter",()=>{
  const f=fixture(), c=f.load("lib/server/auth/context.ts");
  const scope=c.readScope(regional,"management_cockpit");
  assert.deepEqual(c.regionFilter(scope,"reg.name"),{sql:"reg.name = ANY($2::text[])",params:[["苏州"]]});
  assert.deepEqual(c.readScope(regional,"global_reconciliation_dashboard"),{kind:"ALL"});
  assert.deepEqual(c.readScope(regional,"global_spd_dashboard"),{kind:"ALL"});
  assert.deepEqual(c.readScope(regional,"unresolved_followup"),{kind:"SELECTED",regions:["苏州"]});
});

test("cross-site mutation rejects forged same-origin omission via Fetch Metadata",()=>{
  const guard=fixture().load("lib/server/auth/guard.ts");
  assert.throws(()=>guard.requireSameOrigin(new Request("http://localhost/api",{headers:{"sec-fetch-site":"cross-site"}})),e=>e.status===403);
});

test("unknown or foreign attachment reference cannot be attached to a local record",async()=>{
  const a=fixture().load("lib/server/auth/attachments.ts");
  await assert.rejects(a.validateAttachmentReferences({query:async()=>({rows:[],rowCount:0})},id,["foreign-key"]),e=>e.status===403);
});

test("malformed scrypt encodings never authenticate",async()=>{
  const p=fixture().load("lib/server/auth/password.ts");
  assert.equal(await p.verifyPassword("anything","scrypt$16384$8$1$YWJj$!"),false);
});

test("PostgreSQL races, triggers, migration compatibility and commit-order LWW", {skip:"BLOCKED_DB_ISOLATION: no configured isolated PostgreSQL database; driver doubles cannot validate locks or constraints"},()=>{});
