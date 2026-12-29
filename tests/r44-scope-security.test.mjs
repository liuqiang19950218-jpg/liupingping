import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

// Real route/guard/read-layer execution; only sessions and SQL transport are fixtures.
// NOT real PostgreSQL or real account HTTP/browser acceptance.
const root = fileURLToPath(new URL("..", import.meta.url));
globalThis.__r44 = { auth: null, queries: [], rows: [] };
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const path = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const suffix of ["", ".ts", ".tsx", ".mjs"])
        if (existsSync(path + suffix)) return { url: pathToFileURL(path + suffix).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const path = url.startsWith("file:") ? fileURLToPath(url).replaceAll("\\", "/") : "";
    if (path.endsWith(".css")) return { format: "module", shortCircuit: true, source: "" };
    if (path.endsWith("/app/dashboard-postgres-data.tsx")) return { format: "module", shortCircuit: true, source: "export const useDashboardData=()=>globalThis.__r44.ui;" };
    if (path.endsWith("/lib/server/auth/accounts.ts")) return { format: "module", shortCircuit: true, source: "export async function readAuthContext(){return globalThis.__r44.auth;}" };
    if (path.endsWith("/db/postgres.ts")) return { format: "module", shortCircuit: true, source: `
      export const sanitizePostgresError=()=>"fixture";
      export const withPostgresClient=async(fn)=>fn({query:globalThis.__r44.query});
      export const withPostgresTransaction=withPostgresClient;
    ` };
    if ((path.endsWith(".ts") || path.endsWith(".tsx")) && path.startsWith(root.replaceAll("\\", "/"))) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText };
    return next(url, context);
  },
});
const ctx = await import("../lib/server/auth/context.ts");
const accounts = [{ accountId: "ADMIN", accountType: "ADMIN_ACCOUNT", regionScope: { kind: "ALL" } }, ...ctx.REGION_ACCOUNTS.map(([accountId, region]) => ({ accountId, accountType: "REGION_ACCOUNT", regionScope: { kind: "SELECTED", regions: [region] } }))];
const categories = [...ctx.REGION_ACCOUNTS.map(([, region]) => region), "SPD", "STAGE-R", "三方", "三方/淮安", "三方/镇江", "公司", "新增实际分类", "安徽"];
const fixture = globalThis.__r44;
fixture.rows = categories.flatMap((region, i) => ["已对清", "未对清", "未对账"].map((status, j) => ({
  id: `${i}-${j}`, quarter_code: "2026-Q2", region, account_set: `秘密账套[${i}]`, customer: `秘密客户[${i}-${j}]`, owner_name: `秘密负责人[${i}]`,
  company_receivable: String((i + 1) * 100), customer_book_amount: j === 2 ? null : "90", reconciliation_difference: j === 0 ? "0" : j === 1 ? "10" : null,
  reconciliation_status: status, solution: `秘密原因[${i}]`, solution_date: "2026-04-01", adjustment_amount: "1", bad_debt_amount: "2",
})));
fixture.query = async (sql, params = []) => {
  fixture.queries.push({ sql, params });
  const reply = rows => ({ rows, rowCount: rows.length });
  if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return reply([]);
  if (sql.includes("information_schema.columns")) return reply([{ present: true }]);
  if (sql.includes("SELECT q.code, q.year")) return reply([{ code: "2026-Q2", year: 2026, quarter: 2, reconciliation_count: fixture.rows.length, status: "open" }]);
  if (sql.includes("SELECT name FROM recon.regions")) return reply(categories.filter(name => !params[0] || params[0].includes(name)).map(name => ({ name })));
  if (sql.includes("historical_settlement_snapshots")) {
    assert.ok(!sql.includes("snapshot.record_type = 'region'"), "dashboard history was region-scoped");
    return reply([{ period_year: 2025, period_quarter: 4, record_type: "total", customer_total: categories.length, settled_count: 1, unsettled_count: categories.length - 1, unclassified_count: 0, settlement_rate: "4.55", source_row: 1 }, ...categories.map((region, i) => ({ period_year: 2025, period_quarter: 4, record_type: "region", region, customer_total: 1, settled_count: i === 0 ? 1 : 0, unsettled_count: i === 0 ? 0 : 1, unclassified_count: 0, settlement_rate: i === 0 ? "100" : "0", source_row: i + 2 }))]);
  }
  if (sql.includes("COUNT(*)::int AS total") && sql.includes("spd_dashboard_rows")) return reply(categories.map(region => ({ region, total: 3, confirmation_submitted: 2, inventory_submitted: 1 })));
  if (sql.includes("WITH rows AS")) {
    assert.ok(sql.includes("FROM facts r\n      LEFT JOIN recon.regions reg"));
    assert.ok(!sql.includes("ANY("));
    return reply(categories.map(region => ({ region, customer_count: 3, settled_count: 1, unsettled_count: 1, unreconciled_count: 1, company_receivable: "200", settled_receivable: "100", unreconciled_amount: "100", pending_confirmation_amount: "100", unresolved_difference_amount: "10", adjustment_amount: "2", bad_debt_amount: "4", lost_invoice_amount: "0", transit_amount: "20", returned_amount: "0", instrument_amount: "0", other_amount: "0", effective_reply_count: 1, material_collected_count: 3, overdue_customer_count: 1, overdue_amount: "10" })));
  }
  if (sql.includes("WHERE r.id=$1 AND q.code=$2")) {
    const region = categories[Number(params[0].slice(-4))];
    return reply(region && params[1] === "2026-Q2" ? [{ region }] : []);
  }
  // SQL is inspected before simulating its WHERE clause. A missing predicate
  // cannot accidentally pass merely because a mock helper filters the response.
  const scope = params[1];
  if (scope) assert.ok(sql.includes("reg.name = ANY($2::text[])"), "missing SQL session predicate");
  const rows = fixture.rows.filter(row => !scope || scope.includes(row.region));
  if (sql.includes("FROM recon.spd_dashboard_rows s")) {
    if (scope) assert.ok(sql.includes("s.region_raw = ANY($2::text[])"));
    return reply(rows.map(row => ({ id: `spd-${row.id}`, region_raw: row.region, customer_name_raw: row.customer, account_set_raw: row.account_set, source_row_number: 1, spd_confirmation_raw: row.reconciliation_status === "未对账" ? "" : "否", spd_inventory_confirmation_raw: row.reconciliation_status === "已对清" ? "是" : "", reconciliation_id: row.id })));
  }
  if (sql.trimStart().startsWith("SELECT r.id::text")) return reply(rows);
  if (sql.includes("FROM recon.material_status m")) return reply(rows.map(row => ({ id: `material-${row.id}`, reconciliation_id: row.id, material_type: "对账函", raw_value: row.id.endsWith("-0") ? "已盖章" : "已回函", provided: true })));
  if (sql.includes("FROM recon.difference_items d")) return reply(rows.map(row => ({ id: `difference-${row.id}`, reconciliation_id: row.id, quarter_code: row.quarter_code, category: "transit", invoice_no: `秘密发票[${row.id}]`, invoice_date: "2026-04-01", difference_amount: "10", attachment_keys: [`秘密附件[${row.id}]`] })));
  if (sql.includes("FROM recon.followup_items f")) return reply([]);
  if (sql.includes("FROM recon.reconciliations r")) return reply(rows);
  throw new Error("Unexpected fixture SQL: " + sql);
};
const route = name => import(`../app/api/quarter/[code]/${name}/route.ts`);
const display = await route("dashboard-display");
const cockpit = await route("cockpit-summary");
const rawRoutes = await Promise.all(["reconciliations", "difference-items", "material-status", "followups", "dashboard-followups", "operational/reconciliations", "operational/difference-items", "operational/material-status", "operational/followups"].map(route));
const history = await import("../app/api/historical-settlement-snapshots/route.ts");
const { authorizeAttachmentRead } = await import("../lib/server/auth/attachments.ts");
const { buildGlobalDisplay } = await import("../lib/dashboard-display.ts");
const call = (handler, query = "", code = "2026-Q2") => handler.GET(new Request("http://fixture.test/route?" + query), { params: Promise.resolve({ code }) });
const forbiddenValues = (auth, text) => {
  for (const row of fixture.rows) if (!auth.regionScope.regions?.includes(row.region)) {
    for (const value of [row.customer, row.account_set, row.owner_name, row.solution, `秘密发票[${row.id}]`, `秘密附件[${row.id}]`]) assert.ok(!text.includes(value), value);
  }
};

test("R4.4: 14 regional sessions and ADMIN share aggregate-only dashboard, dynamic special categories and original stamped-letter formula", async () => {
  let expected;
  for (const auth of accounts) {
    fixture.auth = auth;
    const result = await call(display, "region=南京&customerId=foreign&accountSet=foreign&owner=foreign&scope=ALL");
    assert.equal(result.status, 200);
    const data = await result.json();
    expected ??= data;
    assert.deepEqual(data, expected);
    assert.equal(data.metrics.allCustomerCount, categories.length * 3);
    assert.equal(data.metrics.total, categories.length * 2);
    assert.deepEqual(new Set(data.special.replyRates.map(row => row.name)), new Set(categories));
    for (const reply of data.special.replyRates) { assert.equal(reply.replied, 1); assert.equal(reply.total, 2); assert.equal(reply.rate, 50); }
    assert.equal(data.special.collection.find(row => row.kind === "letter").total, categories.length * 2);
    const text = JSON.stringify(data);
    for (const secret of ["秘密", '"id"', '"customer"', '"accountSet"', '"owner"', '"actions"', '"unaccounted":[' ]) assert.ok(!text.includes(secret), secret);
  }
});

test("R4.4: cockpit SQL reads, cards, aging and filter options all use session region; foreign region rejected", async () => {
  for (const auth of accounts) {
    fixture.auth = auth;
    const response = await call(cockpit);
    assert.equal(response.status, 200);
    const data = await response.json();
    const admin = auth.accountType === "ADMIN_ACCOUNT";
    assert.equal(data.metrics.total, admin ? categories.length * 2 : 2);
    assert.equal(data.metrics.allCustomerCount, admin ? categories.length * 3 : 3);
    assert.equal(data.metrics.rate, 50);
    assert.equal(data.metrics.reconciliationTotal, admin ? categories.reduce((n, _, i) => n + (i + 1) * 200, 0) : (categories.indexOf(auth.regionScope.regions[0]) + 1) * 200);
    assert.equal(data.aging.reduce((n, row) => n + row.amount, 0), admin ? categories.length * 20 : 20);
    if (!admin) {
      assert.deepEqual(data.regions.map(row => row.region), auth.regionScope.regions);
      assert.equal(data.options.accountSets.length, 1);
      for (const region of categories.filter(region => !auth.regionScope.regions.includes(region))) assert.equal((await call(cockpit, new URLSearchParams({ region, customer: "秘密", scope: "ALL" }))).status, 403);
      assert.equal((await call(cockpit, "customer=秘密")).status, 200);
      const filtered = await call(cockpit, "accountSet=foreign&owner=foreign");
      assert.equal((await filtered.json()).metrics.total, 0);
    }
  }
});

test("R4.4: all raw bulk/detail paths ignore tampered region/IDs/purpose; foreign customer fields never reach JSON", async () => {
  for (const auth of accounts) {
    fixture.auth = auth;
    for (const handler of rawRoutes) {
      const response = await call(handler, "region=SPD&customerId=foreign&reconciliationId=foreign&accountSet=foreign&owner=foreign&quarter=2025-Q1&purpose=dashboard&scope=ALL&accountType=ADMIN_ACCOUNT&export=csv");
      assert.equal(response.status, 200);
      const text = await response.text();
      if (auth.accountType !== "ADMIN_ACCOUNT") forbiddenValues(auth, text);
      else if (handler === rawRoutes[0]) for (const region of categories) assert.ok(text.includes(region));
    }
  }
});

test("R4.4: historical dashboard aggregates identical, no client scope parameter expands raw data", async () => {
  let expected;
  for (const auth of accounts) {
    fixture.auth = auth;
    const response = await history.GET(new Request("http://fixture.test/history?region=南京&scope=ALL"));
    assert.equal(response.status, 200);
    const data = await response.json(); expected ??= data;
    assert.deepEqual(data, expected); assert.equal(data.periods[0].regions.length, categories.length);
    assert.ok(data.periods[0].regions.some(row => row.region === "安徽"));
  }
});

test("R4.4: dynamic SQL summary and overdue charts share aggregate-only response; independent SPD stays regional", async () => {
  const summary = await route("dashboard-summary");
  const spd = await route("spd-dashboard");
  const operationalSpd = await route("operational/spd-dashboard");
  let expected;
  for (const auth of accounts) {
    fixture.auth = auth;
    const response = await call(summary, "region=foreign&scope=ALL"); assert.equal(response.status, 200);
    const data = await response.json(); expected ??= data; assert.deepEqual(data, expected);
    assert.deepEqual(new Set(data.regions.map(row => row.region)), new Set(categories));
    assert.ok(!JSON.stringify(data).includes("秘密"));
    const admin = auth.accountType === "ADMIN_ACCOUNT";
    for (const handler of [spd, operationalSpd]) {
      const result = await call(handler, "region=SPD&scope=ALL&reconciliationId=foreign"); assert.equal(result.status, 200);
      const payload = await result.json();
      assert.equal(payload.count, admin ? categories.length * 3 : 3);
      assert.equal(payload.summary.spdConfirmation.total, handler === spd || admin ? categories.length * 3 : 3);
      if (!admin) forbiddenValues(auth, JSON.stringify(payload));
      if (handler === operationalSpd) assert.equal(payload.globalSummary, undefined);
    }
  }
});

test("R4.4: attachment linked-resource guard rejects every foreign region, including special categories", async () => {
  for (const auth of accounts) for (const region of categories) {
    const client = { query: async () => ({ rows: [{ region }], rowCount: 1 }) };
    if (auth.accountType === "ADMIN_ACCOUNT" || auth.regionScope.regions.includes(region)) await authorizeAttachmentRead(client, auth, "fixture-key");
    else await assert.rejects(authorizeAttachmentRead(client, auth, "fixture-key"), error => error.status === 403);
  }
});

test("R4.4: object-level foreign customer requests get explicit server 403 and wrong quarter gets 404", async () => {
  const handlers = await Promise.all(["difference-items", "material-status", "followups"].map(name => route("reconciliations/[id]/" + name)));
  for (const auth of accounts) for (let i = 0; i < categories.length; i++) {
    fixture.auth = auth;
    const id = "00000000-0000-4000-8000-00000000" + String(i).padStart(4, "0");
    for (const handler of handlers) {
      const invoke = code => handler.GET(new Request("http://fixture.test/detail?region=南京&scope=ALL"), { params: Promise.resolve({ code, id }) });
      const response = await invoke("2026-Q2");
      const allowed = auth.accountType === "ADMIN_ACCOUNT" || auth.regionScope.regions.includes(categories[i]);
      assert.equal(response.status, allowed ? 200 : 403, auth.accountId + categories[i]);
      if (!allowed) assert.ok(!(await response.text()).includes("秘密"));
      assert.equal((await invoke("2025-Q1")).status, 404);
    }
  }
});

test("R4.4: anonymous fails before SQL; invalid quarter and cockpit filter rejected", async () => {
  fixture.auth = null;
  for (const handler of [display, cockpit, ...rawRoutes]) {
    const before = fixture.queries.length; assert.equal((await call(handler)).status, 401); assert.equal(fixture.queries.length, before);
  }
  fixture.auth = accounts[1];
  assert.equal((await call(display, "", "invalid")).status, 400);
  assert.equal((await call(cockpit, "cleared=invalid")).status, 400);
});

test("R4.4: unreconciled-only category and empty quarter do not produce invented regions or 100 percent rates", () => {
  const rows = [{ id: "unreconciled-only", region: "只有未对账的新分类", reconciliationStatus: "未对账", companyReceivable: "100", customerBookAmount: null }];
  const data = buildGlobalDisplay(rows, [], [], null, "2026-Q2");
  assert.equal(data.regions.length, 1); assert.equal(data.regions[0].rate, 0);
  assert.equal(data.regions[0].allCustomerCount, 1); assert.equal(data.regions[0].unreconciledCount, 1);
  assert.equal(data.special.replyRates[0].total, 0); assert.equal(data.special.replyRates[0].rate, 0);
  const empty = buildGlobalDisplay([], [], [], null, "2026-Q2"); assert.deepEqual(empty.regions, []); assert.equal(empty.metrics.rate, 0);
});


// R4.4.1: the only newly authorized global customer projections. These tests
// execute real GET handlers, SQL readers, projection rules and 403 guards;
// authentication context and SQL transport remain fixtures, not live acceptance.
const customerLists = await route("dashboard-customer-lists");
const { buildDashboardCustomerLists, canDrillCustomerList } = await import("../lib/dashboard-customer-lists.ts");
const { buildActionItems } = await import("../lib/dashboard-display.ts");
const { pgSheet, specialData } = await import("../lib/dashboard-special-data.ts");

test("R4.4.1 lists: regional solution text is redacted while all-region counts and order remain stable", async () => {
  let expectedAdmin, expectedRegion;
  for (const auth of accounts) {
    fixture.auth = auth;
    const response = await call(customerLists, "region=南京&scope=SELECTED&customerId=foreign&accountType=ADMIN_ACCOUNT&export=csv");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const data = await response.json();
    if (auth.accountType === "ADMIN_ACCOUNT") { expectedAdmin ??= data; assert.deepEqual(data, expectedAdmin, auth.accountId); }
    else { expectedRegion ??= data; assert.deepEqual(data, expectedRegion, auth.accountId); assert.ok(!JSON.stringify(data).includes("秘密原因")); }
    assert.equal(data.actions.length, categories.length);
    assert.equal(data.unaccounted.length, categories.length);
    assert.equal(data.counts.actions, data.actions.length);
    assert.equal(data.counts.unaccounted, data.unaccounted.length);
    assert.deepEqual(data.actions.map(row => row.region), categories);
    assert.deepEqual(data.unaccounted.map(row => row.region), categories);
    for (const row of data.actions) assert.deepEqual(Object.keys(row), ["id", "region", "customer", "companyReceivable", "cause", "action"]);
    for (const row of data.unaccounted) assert.deepEqual(Object.keys(row), ["region", "customer", "note"]);
    for (const field of ["accountSet", "ownerName", "customerBookAmount", "invoiceNo", "attachmentKeys", "password_hash"]) assert.ok(!JSON.stringify(data).includes('"' + field + '"'));
  }
  fixture.auth = null;
  const before = fixture.queries.length;
  assert.equal((await call(customerLists)).status, 401);
  assert.equal(fixture.queries.length, before);
  fixture.auth = accounts[1];
  assert.equal((await call(customerLists, "", "invalid")).status, 400);
});

test("R4.4.1 lists: preserve legacy business predicates, amount, reason, next action and source order including irregular imported rows", () => {
  const rows = [
    { id: "a", region: "南京", customer: '客户"甲', reconciliationStatus: "未对清", companyReceivable: "123.45", customerBookAmount: "100", solution: "原因：缺函；下一步动作：催收" },
    { id: "b", region: "盐城", customer: "客户乙", reconciliationStatus: "已对清", customerBookAmount: null },
    { id: "c", region: "苏州", customer: "客户丙", reconciliationStatus: "已对清", customerBookAmount: "100" },
    { id: "d", region: "无锡", customer: "客户丁", reconciliationStatus: "未对账", customerBookAmount: "100" },
  ];
  const materials = [{ reconciliationId: "c", materialType: "对账函", rawValue: "未对账" }];
  const differences = [{ reconciliationId: "b", quarterCode: "2026-Q2", category: "other_without_invoice", differenceDescription: "原有未对账原因" }];
  const result = buildDashboardCustomerLists(rows, materials, differences, "2026-Q2");
  assert.deepEqual(result.actions, buildActionItems(rows));
  assert.deepEqual(result.unaccounted, specialData(pgSheet(rows, materials, differences, "2026-Q2")).unaccounted);
  assert.deepEqual(result.unaccounted.map(row => row.customer), ["客户乙", "客户丙", "客户丁"]);
  assert.equal(result.actions[0].companyReceivable, "123.45");
  assert.equal(result.actions[0].cause, "缺函；");
  assert.equal(result.actions[0].action, "催收");
  assert.deepEqual(buildDashboardCustomerLists([], [], [], "2026-Q2"), { actions: [], unaccounted: [], counts: { actions: 0, unaccounted: 0 } });
});

test("R4.4.1 lists: UI drill policy and real detail GET guards agree for all 14 accounts and ADMIN across every region", async () => {
  const handlers = await Promise.all(["difference-items", "material-status", "followups"].map(name => route("reconciliations/[id]/" + name)));
  for (const auth of accounts) for (let i = 0; i < categories.length; i++) {
    fixture.auth = auth;
    const admin = auth.accountType === "ADMIN_ACCOUNT";
    const own = auth.regionScope.regions ?? [];
    const allowed = admin || own.includes(categories[i]);
    assert.equal(canDrillCustomerList(admin, own, categories[i]), allowed);
    const id = "00000000-0000-4000-8000-00000000" + String(i).padStart(4, "0");
    for (const handler of handlers) {
      const response = await handler.GET(new Request("http://fixture.test/detail?region=" + encodeURIComponent(categories[i]) + "&scope=ALL"), { params: Promise.resolve({ code: "2026-Q2", id }) });
      assert.equal(response.status, allowed ? 200 : 403, auth.accountId + categories[i]);
    }
  }
});

test("R4.4.1 export: five-column CSV preserves values and uses the selected quarter filename", async () => {
  const { runInNewContext } = await import("node:vm");
  const source = readFileSync(new URL("../app/Q1ActionPanel.tsx", import.meta.url), "utf8");
  const fn = source.slice(source.indexOf("function exportList("), source.indexOf("export function Q1ActionPanel"));
  const compiled = ts.transpileModule(fn, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let blob, filename, clicked = false, revoked = false;
  const link = { click() { clicked = true; filename = this.download; } };
  const items = [{ id: "1", region: "苏州", customer: '客户"甲', companyReceivable: "123.45", cause: "原因,甲", action: "下一步" }, { id: "2", region: "南京", customer: "乙", companyReceivable: "0", cause: "—", action: "待填写" }];
  runInNewContext(compiled + "\nexportList(items, '2026 Q2');", { items, Blob, URL: { createObjectURL(value) { blob = value; return "blob:fixture"; }, revokeObjectURL() { revoked = true; } }, document: { createElement() { return link; } } });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [239, 187, 191]);
  assert.equal(await blob.text(), '"区域","客户","公司应收金额","核心原因","下一步动作"\n"苏州","客户""甲","123.45","原因,甲","下一步"\n"南京","乙","0","—","待填写"');
  assert.equal(filename, "2026 Q2-未对清客户重点行动清单.csv");
  assert.ok(clicked && revoked);
});


test("R4.4.1 rendered panels: all accounts see every customer, original columns and counts; only authorized customer names are links", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { Q1ActionPanel } = await import("../app/Q1ActionPanel.tsx");
  const { Q1SpecialPanels } = await import("../app/Q1SpecialPanels.tsx");
  for (const auth of accounts) {
    fixture.auth = auth;
    const lists = await (await call(customerLists)).json();
    fixture.ui = {
      quarter: { code: "2026-Q2", label: "2026 Q2" }, rows: [], materialStatus: [], differenceItems: [], spdDashboard: null,
      customerLists: lists, display: buildGlobalDisplay([], [], [], null, "2026-Q2"), selectQuarter() {},
    };
    const props = { isAdmin: auth.accountType === "ADMIN_ACCOUNT", ownRegions: auth.regionScope.regions ?? [] };
    const actionHtml = renderToStaticMarkup(createElement(Q1ActionPanel, props));
    const specialHtml = renderToStaticMarkup(createElement(Q1SpecialPanels, props));
    assert.ok(!actionHtml.includes("26年1季度"));
    assert.ok(actionHtml.includes("2026 Q2"));
    assert.ok(actionHtml.includes("全区域共 " + categories.length));
    assert.ok(specialHtml.includes("未对账客户（" + categories.length + "）"));
    for (let i = 0; i < categories.length; i++) {
      const allowed = props.isAdmin || props.ownRegions.includes(categories[i]);
      const actionCustomer = `秘密客户[${i}-1]`;
      const unaccountedCustomer = `秘密客户[${i}-2]`;
      assert.ok(actionHtml.includes(actionCustomer)); assert.ok(specialHtml.includes(unaccountedCustomer));
      assert.equal(actionHtml.includes(">" + actionCustomer + "</button>"), allowed);
      assert.equal(specialHtml.includes(">" + unaccountedCustomer + "</button>"), allowed);
    }
    assert.ok(actionHtml.includes("<th>区域</th><th>客户</th><th>公司应收金额</th><th>核心原因</th><th>下一步动作</th>"));
    assert.ok(specialHtml.includes("<th>区域</th><th>客户</th><th>未对账原因</th>"));
  }
});
