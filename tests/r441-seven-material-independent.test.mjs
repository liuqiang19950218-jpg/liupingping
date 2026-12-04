import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { MATERIALS, pgSheet, pgSpdSheet, specialData, withSpdSummary } from "../lib/dashboard-special-data.ts";

const row = (id, region, status, book = null, difference = "0", customer = id) => ({
  id, region, accountSet: "A", customer, reconciliationStatus: status,
  companyReceivable: "100", customerBookAmount: book, reconciliationDifference: difference,
});
const entry = (item, type, rawValue, provided = false) => ({
  id: `${item.id}-${type}`, reconciliationId: item.id, materialType: type, rawValue, provided,
});
const collection = (rows, materials = [], spdItems = []) => specialData(
  pgSheet(rows, materials, [], "2026-Q2"),
  pgSpdSheet({ quarter: "2026-Q2", items: spdItems }),
).collection;
const byKind = (result, kind) => result.find((item) => item.kind === kind);

test("four ordinary categories independently count settled and unsettled status, not unreconciled or book amount", () => {
  const rows = Array.from({ length: 20 }, (_, i) => row(`x${i}`, "徐州", i < 10 ? "已对清" : "未对清"));
  const unreconciled = [row("with-material", "徐州", "未对账", "10"), row("without-material", "徐州", "未对账")];
  const materials = [
    ...rows.map((item) => entry(item, "确认函", "已回函")),
    ...rows.slice(0, 19).map((item) => entry(item, "对账函", "已盖章")),
    ...unreconciled.flatMap((item) => [entry(item, "确认函", "已回函"), entry(item, "对账函", "已盖章")]),
  ];
  const result = collection([...rows, ...unreconciled], materials);
  assert.deepEqual([byKind(result, "letter").completed, byKind(result, "letter").total, byKind(result, "letter").rate], [19, 20, 95]);
  assert.deepEqual([byKind(result, "confirmation").completed, byKind(result, "confirmation").total, byKind(result, "confirmation").rate], [20, 20, 100]);
  for (const kind of ["delivery", "writeoff"]) assert.deepEqual([byKind(result, kind).completed, byKind(result, kind).total], [0, 20]);
  assert.equal(byKind(collection(rows, materials), "letter").rate, 95);
  const changed = collection(rows, [...materials, entry(rows[19], "对账函", "已盖章")]);
  assert.equal(byKind(changed, "letter").rate, 100);
  assert.equal(byKind(changed, "confirmation").rate, 100);
});

test("each ordinary material uses its own original isCollected status rule", () => {
  const rows = [row("a", "南京", "已对清"), row("b", "STAGE-R", "未对清"), row("c", "三方", "已对清")];
  const materials = [
    entry(rows[0], "确认函", "已回函"), entry(rows[1], "确认函", "未盖章"),
    entry(rows[0], "对账函", "未盖章"), entry(rows[1], "对账函", "未回函"),
    entry(rows[2], "催款函送达证明", "已提供"), entry(rows[1], "精准核销", "是"),
  ];
  const result = collection(rows, materials);
  assert.equal(byKind(result, "confirmation").completed, 1);
  assert.equal(byKind(result, "letter").completed, 1);
  assert.equal(byKind(result, "delivery").completed, 1);
  assert.equal(byKind(result, "writeoff").completed, 1);
  for (const kind of ["confirmation", "letter", "delivery", "writeoff"]) {
    assert.equal(byKind(result, kind).total, 3);
    assert.ok(Number.isFinite(byKind(result, kind).rate));
  }
});

test("SPD confirmation and inventory stay independent of ordinary customer population", () => {
  const normal = Array.from({ length: 20 }, (_, i) => row(`n${i}`, "徐州", "已对清"));
  const spdItems = [
    { accountSet: "A", region: "SPD", customer: "甲", spdConfirmation: "是", spdInventoryConfirmation: "" },
    { accountSet: "A", region: "SPD", customer: "乙", spdConfirmation: "否", spdInventoryConfirmation: "否" },
    { accountSet: "A", region: "SPD", customer: "丙", spdConfirmation: "", spdInventoryConfirmation: "已提供" },
  ];
  const result = collection(normal, [], spdItems);
  assert.deepEqual([byKind(result, "spd").completed, byKind(result, "spd").total], [2, 3]);
  assert.deepEqual([byKind(result, "stock").completed, byKind(result, "stock").total], [2, 3]);
  assert.equal(byKind(collection([], [], spdItems), "spd").total, 3);
  const summary = { spdConfirmation: { total: 5, submitted: 3, unsubmitted: 2, submissionRate: 60 }, spdInventoryConfirmation: { total: 5, submitted: 1, unsubmitted: 4, submissionRate: 20 } };
  const overridden = withSpdSummary({ collection: result, replyRates: [], lost: [], unaccounted: [] }, { quarter: "2026-Q2", summary, items: [] });
  assert.deepEqual([byKind(overridden.collection, "spd").completed, byKind(overridden.collection, "spd").total, byKind(overridden.collection, "spd").rate], [3, 5, 60]);
  assert.deepEqual([byKind(overridden.collection, "stock").completed, byKind(overridden.collection, "stock").total, byKind(overridden.collection, "stock").rate], [1, 5, 20]);
  const route = readFileSync("app/api/quarter/[code]/spd-dashboard/import/route.ts", "utf8");
  const summarySql = readFileSync("lib/server/recon/spd-summary.ts", "utf8");
  assert.match(route, /importQuarterSpdDashboard/);
  assert.match(summarySql, /FROM recon\.spd_dashboard_rows/);
  assert.doesNotMatch(summarySql, /material_status/);
});

test("transit keeps the original difference predicate and row counting without deduplication", () => {
  const rows = [
    row("t1", "南通", "未对清", "10", "5", "同名客户"),
    row("t2", "南通", "未对清", "10", "-5", "同名客户"),
    row("zero", "南通", "未对清", "10", "0"),
    row("unreconciled", "南通", "未对账", null, "5"),
  ];
  const materials = [entry(rows[0], "在途证明", "已提供"), entry(rows[1], "在途证明", "是"), entry(rows[2], "在途证明", "已提供"), entry(rows[3], "在途证明", "已提供")];
  const transit = byKind(collection(rows, materials), "transit");
  assert.deepEqual([transit.completed, transit.total, transit.rate], [2, 2, 100]);
  const source = readFileSync("lib/dashboard-special-data.ts", "utf8");
  assert.match(source, /const transitApplicable = reconciled\.filter\(\(row\) => hasReconciliationDifference\(row, headers\)\)/);
  assert.match(source, /Math\.abs\(numberOf\(cell\(row, headers, "\\u5bf9\\u8d26\\u5dee\\u989d"\)\)\) > 0\.000001/);
});

test("all seven categories with zero denominator have finite rates and independent results", () => {
  assert.equal(MATERIALS.length, 7);
  const result = collection([], [], []);
  assert.equal(result.length, 7);
  for (const item of result) {
    assert.equal(item.completed, 0);
    assert.equal(item.total, 0);
    assert.ok(Number.isFinite(item.rate));
  }
});
