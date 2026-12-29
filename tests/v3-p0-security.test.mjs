import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const nativeRequire = createRequire(import.meta.url);
const auth = { accountId: "REGION_SUZHOU", accountType: "REGION_ACCOUNT", regionScope: { kind: "SELECTED", regions: ["苏州"] }, sessionId: "11111111-1111-4111-8111-111111111111" };
const reconciliationId = "22222222-2222-4222-8222-222222222222";
const itemId = "33333333-3333-4333-8333-333333333333";

function loadProduction(entry, overrides = new Map()) {
  const cache = new Map();
  function load(path) {
    let file = resolve(root, path);
    if (!existsSync(file)) file += ".ts";
    if (overrides.has(file)) return overrides.get(file);
    if (cache.has(file)) return cache.get(file).exports;
    if (!file.endsWith(".ts")) return nativeRequire(file);
    const loaded = { exports: {} };
    cache.set(file, loaded);
    const output = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    new Function("require", "module", "exports", output)((spec) => spec.startsWith(".") ? load(resolve(dirname(file), spec)) : (overrides.get(spec) ?? nativeRequire(spec)), loaded, loaded.exports);
    return loaded.exports;
  }
  return load(entry);
}

test("Worker retires every local-state method without touching D1, regardless of Cookie", async () => {
  const delegated = [];
  const worker = loadProduction("worker/index.ts", new Map([
    ["vinext/server/image-optimization", { DEFAULT_DEVICE_SIZES: [], DEFAULT_IMAGE_SIZES: [], handleImageOptimization: async () => new Response("image-ok") }],
    ["vinext/server/app-router-entry", { default: { fetch: async (request) => { delegated.push(request.url); return new Response("postgres-route-ok"); } } }],
  ])).default;
  const env = { DB: { prepare() { throw new Error("D1 must never be accessed"); } } };
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]) {
    for (const cookie of [undefined, "recon_session=forged"]) {
      const headers = cookie ? { cookie } : undefined;
      const response = await worker.fetch(new Request("https://example.test/api/local-state", { method, headers }), env, {});
      assert.equal(response.status, 410, `${method}, ${cookie ?? "anonymous"}`);
      assert.equal(response.headers.get("access-control-allow-origin"), null);
    }
  }
  assert.equal(delegated.length, 0);
  const normal = await worker.fetch(new Request("https://example.test/api/quarters"), env, {});
  assert.equal(await normal.text(), "postgres-route-ok");
  assert.equal(delegated.length, 1);
  const image = await worker.fetch(new Request("https://example.test/_vinext/image"), { ...env, ASSETS: {}, IMAGES: {} }, {});
  assert.equal(await image.text(), "image-ok");
});

function differenceFixture({ matched = true, category = "returned_invoice", verificationStatus = "matched", ledger = {} } = {}) {
  const state = { category, invoiceNo: "INV-1", invoiceDate: "2026-01-02", amount: "100.00", verificationStatus, description: "original" };
  const calls = [];
  const rows = (items) => ({ rows: items, rowCount: items.length });
  const client = { async query(sql, params = []) {
    calls.push({ sql, params });
    if (sql.includes("FROM recon.auth_accounts")) return rows([{ active: true, account_type: auth.accountType, region_name: "苏州" }]);
    if (sql.includes("FROM recon.auth_sessions")) return rows([{ id: auth.sessionId }]);
    if (sql.startsWith("SELECT set_config")) return rows([]);
    if (sql.includes("reg.name AS region")) return rows([{ region: "苏州" }]);
    if (sql.includes("FROM recon.difference_items d")) return rows([{ id: itemId, reconciliation_id: reconciliationId, invoice_no: state.invoiceNo, invoice_date: state.invoiceDate, category: state.category, difference_amount: state.amount, verification_status: state.verificationStatus, quarter_code: "2026-Q1" }]);
    if (sql.includes("FROM recon.reconciliations r") && sql.includes("r.company_receivable::text")) return rows([{ id: reconciliationId, quarter_id: reconciliationId, quarter_code: "2026-Q1", company_receivable: "100.00" }]);
    if (sql.includes("FROM recon.quarters WHERE code")) return rows([{ id: reconciliationId }]);
    if (sql.includes("FROM recon.ledger_verification_entries e")) return rows(matched ? [{ id: itemId, source_row_key: "test-source", source_payload: {}, dataset_source_payload: {}, invoiceNumber: ledger.invoiceNo ?? state.invoiceNo, invoiceDate: ledger.invoiceDate ?? state.invoiceDate, invoiceAmount: ledger.differenceAmount ?? state.amount, datasetType: "HISTORICAL_BASE", datasetId: reconciliationId }] : []);
    if (sql.startsWith("INSERT INTO recon.difference_items")) return rows([{ id: itemId, category: params[1], invoice_no: params[2], invoice_date: params[3], difference_amount: params[4], difference_description: params[5], verification_status: params[6], attachment_keys: [] }]);
    if (sql.startsWith("UPDATE recon.difference_items SET")) {
      const set = sql.split(" WHERE id = ")[0];
      for (const [column, field] of [["invoice_no", "invoiceNo"], ["invoice_date", "invoiceDate"], ["category", "category"], ["difference_amount", "amount"], ["verification_status", "verificationStatus"], ["difference_description", "description"]]) {
        const index = new RegExp(`(?:SET |, )${column} = \\$(\\d+)`).exec(set);
        if (index) state[field] = params[Number(index[1]) - 1];
      }
      return rows([{ id: itemId, category: state.category, invoice_no: state.invoiceNo, invoice_date: state.invoiceDate, difference_amount: state.amount, difference_description: state.description, verification_status: state.verificationStatus, attachment_keys: [] }]);
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  } };
  const db = { withPostgresTransaction: (fn) => fn(client) };
  const overrides = new Map([[resolve(root, "db/postgres.ts"), db]]);
  return { state, calls, service: loadProduction("lib/server/recon/write.ts", overrides) };
}

test("status-only forged matched and mismatched both use the actual ledger decision", async () => {
  for (const supplied of ["matched", "mismatched"]) {
    const valid = differenceFixture({ matched: true, verificationStatus: "pending" });
    const result = await valid.service.updateDifferenceItem(auth, "2026-Q1", reconciliationId, itemId, { verificationStatus: supplied });
    assert.equal(result.verificationStatus, "matched");
    assert.equal(valid.calls.filter((call) => call.sql.includes("FROM recon.ledger_verification_entries e")).length, 1);
    const invalid = differenceFixture({ matched: false, verificationStatus: "pending" });
    await assert.rejects(invalid.service.updateDifferenceItem(auth, "2026-Q1", reconciliationId, itemId, { verificationStatus: supplied }), { status: 409 });
    assert.equal(invalid.calls.some((call) => call.sql.startsWith("UPDATE recon.difference_items SET")), false);
  }
});

test("invoice number, amount, date and category edits reverify; unrelated edits preserve status", async () => {
  for (const patch of [{ invoiceNo: "INV-2" }, { differenceAmount: "101.00" }, { invoiceDate: "2026-01-03" }, { category: "lost_invoice" }]) {
    const valid = differenceFixture({ ledger: patch });
    assert.equal((await valid.service.updateDifferenceItem(auth, "2026-Q1", reconciliationId, itemId, patch)).verificationStatus, "matched");
    assert.equal(valid.calls.filter((call) => call.sql.includes("FROM recon.ledger_verification_entries e")).length, 1);
    const invalid = differenceFixture({ matched: false });
    await assert.rejects(invalid.service.updateDifferenceItem(auth, "2026-Q1", reconciliationId, itemId, patch), { status: 409 });
  }
  const unrelated = differenceFixture();
  await unrelated.service.updateDifferenceItem(auth, "2026-Q1", reconciliationId, itemId, { differenceDescription: "changed" });
  assert.equal(unrelated.state.verificationStatus, "matched");
  assert.equal(unrelated.calls.some((call) => call.sql.includes("FROM recon.ledger_verification_entries e")), false);
  const noInvoice = differenceFixture({ category: "other_without_invoice" });
  assert.equal((await noInvoice.service.updateDifferenceItem(auth, "2026-Q1", reconciliationId, itemId, { verificationStatus: "matched" })).verificationStatus, "not_applicable");
});

test("ordinary creation uses the ledger decision and rejects an unmatched forged status", async () => {
  const body = { category: "returned_invoice", invoiceNo: "INV-1", invoiceDate: "2026-01-02", differenceAmount: "100.00", verificationStatus: "not_applicable" };
  const valid = differenceFixture();
  assert.equal((await valid.service.createDifferenceItem(auth, "2026-Q1", reconciliationId, body)).verificationStatus, "matched");
  assert.equal(valid.calls.filter((call) => call.sql.includes("FROM recon.ledger_verification_entries e")).length, 1);
  const invalid = differenceFixture({ matched: false });
  await assert.rejects(invalid.service.createDifferenceItem(auth, "2026-Q1", reconciliationId, { ...body, verificationStatus: "matched" }), { status: 409 });
  assert.equal(invalid.calls.some((call) => call.sql.startsWith("INSERT INTO recon.difference_items")), false);
});

const sourceReconciliationId = "44444444-4444-4444-8444-444444444444";
const sourceItemId = "55555555-5555-4555-8555-555555555555";
const secondSourceItemId = "66666666-6666-4666-8666-666666666666";

function transferFixture({ matched = true, category = "returned_invoice", batch = false, sourceInvoiceNo = "INV-1", sourceInvoiceDate = "2026-01-02", sourceAmount = "100.00" } = {}) {
  const sourceItems = [{ id: sourceItemId, category, invoice_no: sourceInvoiceNo, invoice_date: sourceInvoiceDate, difference_amount: sourceAmount, difference_description: "source", version: 1 }];
  if (batch) sourceItems.push({ id: secondSourceItemId, category, invoice_no: "INV-2", invoice_date: "2026-01-03", difference_amount: "200.00", difference_description: "second", version: 1 });
  const calls = [];
  const committed = [];
  let pending = [];
  const rows = (items) => ({ rows: items, rowCount: items.length });
  const client = { async query(sql, params = []) {
    calls.push({ sql, params });
    if (sql.startsWith("SET TRANSACTION")) return rows([]);
    if (sql.includes("FROM recon.auth_accounts")) return rows([{ active: true, account_type: auth.accountType, region_name: "苏州" }]);
    if (sql.includes("FROM recon.auth_sessions")) return rows([{ id: auth.sessionId }]);
    if (sql.startsWith("SELECT set_config")) return rows([]);
    if (sql.includes("reg.name AS region")) return rows([{ region: "苏州" }]);
    if (sql.includes("JOIN recon.account_sets a") && sql.includes("WHERE r.id = $1")) return rows([{ id: reconciliationId, quarter: "2026-Q2", account_set: "江苏英科", customer: "客户甲" }]);
    if (sql.includes("JOIN recon.account_sets a") && sql.includes("WHERE q.code = $1")) return rows([{ id: sourceReconciliationId, sequence: "1", account_set: "江苏英科", region: "苏州", timepoint: null, company_receivable: "100.00", customer_book_amount: "0.00" }]);
    if (sql.includes("FROM recon.difference_items d") && sql.includes("d.id = ANY")) return rows(sourceItems.filter((item) => params[1].includes(item.id)));
    if (sql.includes("FROM recon.difference_items d") && sql.includes("ORDER BY d.created_at")) return rows(params[0] === sourceReconciliationId ? sourceItems : []);
    if (sql.startsWith("SELECT id FROM recon.reconciliations") || sql.startsWith("SELECT id FROM recon.difference_items")) return rows([{ id: params[0] }]);
    if (sql.includes("FROM recon.quarters WHERE code")) return rows([{ id: reconciliationId }]);
    if (sql.includes("FROM recon.ledger_verification_entries e")) {
      const found = typeof matched === "function" ? matched(params) : matched;
      const source = sourceItems.find(item => item.invoice_no === params[0][0]);
      return rows(found && source ? [{ id: source.id, source_row_key: "test-transfer-source", source_payload: {}, dataset_source_payload: {}, invoiceNumber: source.invoice_no, invoiceDate: source.invoice_date, invoiceAmount: source.difference_amount, datasetType: "CURRENT_YEAR_QUARTER", datasetId: reconciliationId }] : []);
    }
    if (sql.startsWith("INSERT INTO recon.difference_items")) {
      pending.push({ sql, params });
      return rows([{ id: randomId(pending.length) }]);
    }
    if (sql.startsWith("INSERT INTO recon.audit_logs")) return rows([]);
    throw new Error(`Unexpected transfer SQL: ${sql}`);
  } };
  const db = { withPostgresTransaction: async (fn) => {
    pending = [];
    const result = await fn(client);
    committed.push(...pending);
    return result;
  } };
  const overrides = new Map([[resolve(root, "db/postgres.ts"), db]]);
  return { calls, committed, service: loadProduction("lib/server/recon/previous-quarter-transfer.ts", overrides) };
}

function randomId(index) { return `7777777${index}-7777-4777-8777-777777777777`; }

async function transfer(fixture, extra = {}, ids = [sourceItemId]) {
  const preview = await fixture.service.previewPreviousQuarterTransfer(auth, "2026-Q2", reconciliationId);
  assert.equal(preview.matchStatus, "READY");
  return fixture.service.executePreviousQuarterTransfer(auth, "2026-Q2", reconciliationId, { previewToken: preview.previewToken, sourceDifferenceItemIds: ids, ...extra });
}

test("previous-quarter transfer computes matched and not-applicable statuses, ignoring forged client states", async () => {
  for (const forged of ["matched", "not_applicable"]) {
    const fixture = transferFixture();
    const result = await transfer(fixture, { verificationStatus: forged });
    assert.equal(result.insertedCount, 1);
    assert.equal(fixture.committed[0].params[6], "matched");
    assert.equal(fixture.calls.filter((call) => call.sql.includes("FROM recon.ledger_verification_entries e")).length, 1);
  }
  const noInvoice = transferFixture({ category: "other_without_invoice" });
  await transfer(noInvoice, { verificationStatus: "matched" });
  assert.equal(noInvoice.committed[0].params[6], "not_applicable");
  assert.equal(noInvoice.calls.some((call) => call.sql.includes("FROM recon.ledger_verification_entries e")), false);
});

test("unmatched previous-quarter invoice rejects the whole transfer, including a batch with a matched first row", async () => {
  const one = transferFixture({ matched: false });
  await assert.rejects(transfer(one, { verificationStatus: "matched" }), { status: 409 });
  assert.equal(one.committed.length, 0);
  const batch = transferFixture({ batch: true, matched: (params) => params[0][0] === "INV-1" });
  await assert.rejects(transfer(batch, { verificationStatus: "not_applicable" }, [sourceItemId, secondSourceItemId]), { status: 409 });
  assert.equal(batch.committed.length, 0);
  assert.equal(batch.calls.filter((call) => call.sql.includes("FROM recon.ledger_verification_entries e")).length, 2);
});

test("transfer verifies the copied invoice number, date and amount against the target-quarter ledger", async () => {
  for (const [field, value, expected] of [
    ["sourceInvoiceNo", "INV-CHANGED", ["INV-CHANGED", "2026-01-02", "100.00", reconciliationId]],
    ["sourceInvoiceDate", "2026-01-04", ["INV-1", "2026-01-04", "100.00", reconciliationId]],
    ["sourceAmount", "101.00", ["INV-1", "2026-01-02", "101.00", reconciliationId]],
  ]) {
    const fixture = transferFixture({ [field]: value, matched: (params) => { assert.deepEqual(params, [[expected[0]], expected[3]]); return true; } });
    await transfer(fixture);
    assert.deepEqual(fixture.committed[0].params.slice(2,5), expected.slice(0,3));
    assert.equal(fixture.committed[0].params[6], "matched");
  }
});

test("twenty legacy matched rows keep status only when normalized invoice identity stays unchanged", async () => {
  for (let index = 0; index < 20; index++) {
    const fixture = differenceFixture({ matched: false, category: ["transit","returned_invoice","lost_invoice","equipment","other_with_invoice"][index % 5] });
    fixture.state.invoiceNo = "LEGACY-" + index;
    fixture.state.amount = index === 19 ? "9999999999999999.99" : (100 + index) + ".00";
    const result = await fixture.service.updateDifferenceItem(auth, "2026-Q1", reconciliationId, itemId, {
      invoiceNo: fixture.state.invoiceNo, invoiceDate: fixture.state.invoiceDate,
      differenceAmount: index === 19 ? fixture.state.amount : 100 + index,
      verificationStatus: "matched", differenceDescription: "historical note " + index,
    });
    assert.equal(result.verificationStatus, "matched");
    assert.equal(fixture.calls.some(call => call.sql.includes("FROM recon.ledger_verification_entries e")), false);
    for (const patch of [{invoiceNo:"CHANGED"}, {invoiceDate:"2026-01-03"}, {differenceAmount:"99.99"}]) {
      const writesBefore=fixture.calls.filter(call=>call.sql.startsWith("UPDATE recon.difference_items SET")).length;
      await assert.rejects(fixture.service.updateDifferenceItem(auth,"2026-Q1",reconciliationId,itemId,patch),{status:409});
      assert.equal(fixture.calls.filter(call=>call.sql.startsWith("UPDATE recon.difference_items SET")).length,writesBefore);
    }
  }
});

test("matched status supplied by the client cannot upgrade pending or mismatched records",async()=>{
  for(const verificationStatus of ["pending","mismatched","not_applicable"]){
    const fixture=differenceFixture({matched:false,verificationStatus});
    await assert.rejects(fixture.service.updateDifferenceItem(auth,"2026-Q1",reconciliationId,itemId,{
      invoiceNo:fixture.state.invoiceNo,invoiceDate:fixture.state.invoiceDate,differenceAmount:fixture.state.amount,verificationStatus:"matched",
    }),{status:409});
  }
});


test("region reconciliation writes reject administrator-only fields atomically", async()=>{
 for(const patch of [{solution:'forged'},{solutionDate:'2027-01-01'},{manualResolutionStatus:'resolved'},{manualResolutionStatus:'reopened'},{manualResolutionStatus:null},{badDebtReason:'ordinary',solution:null}]){
  const fixture=differenceFixture();
  await assert.rejects(fixture.service.patchReconciliation(auth,'2026-Q1',reconciliationId,patch),{status:403});
  assert.equal(fixture.calls.some(call=>call.sql.startsWith('UPDATE recon.reconciliations')),false);
 }
 const {requireAdminContext}=loadProduction('lib/server/auth/write-policy.ts');
 for(const accountType of ['REGION_ACCOUNT','OTHER_REGION_ROLE'])assert.throws(()=>requireAdminContext({...auth,accountType}),{status:403});
 assert.doesNotThrow(()=>requireAdminContext({...auth,accountType:'ADMIN_ACCOUNT'}));
});
