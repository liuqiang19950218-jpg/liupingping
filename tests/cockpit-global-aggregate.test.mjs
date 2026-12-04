import assert from "node:assert/strict";
import test from "node:test";
import { aggregateCockpit } from "../lib/cockpit-global-aggregate.mjs";

// Synthetic fixtures test calculations and filter combinations. They are not
// substitutes for 14-region production data or real authenticated HTTP tests.
const regionNames = ["安徽", "南京", "南通", "苏州", "无锡", "血站", "连云港", "宿迁", "淮安", "扬州", "常州", "镇江", "泰州", "徐州"];
const filters = { region: "全部", accountSet: "全部", owner: "全部", customer: "", cleared: "全部", follow: "全部" };
const record = (id, region, accountSet, ownerName, customer, reconciliationStatus, companyReceivable, reconciliationDifference, extra = {}) => ({
  id, region, accountSet, ownerName, customer, reconciliationStatus,
  companyReceivable: String(companyReceivable), reconciliationDifference: String(reconciliationDifference),
  adjustmentAmount: "0", badDebtAmount: "0", solution: "", solutionDate: "", manualResolutionStatus: null,
  ...extra,
});
const reconciliations = [
  record("n1", "南京", "A", "李", "南京甲", "已对清", 100, 10, { solutionDate: "2026-11-01" }),
  record("n2", "南京", "B", "王", "南京乙", "未对清", -40, 5, { solutionDate: "2026-11-02", adjustmentAmount: "-3", badDebtAmount: "4" }),
  record("n3", "南京", "A", "李", "南京未对账", "未对账", 30, 0),
  record("s1", "苏州", "A", "李", "苏州甲", "已对清", 200, 15, { solutionDate: "2026-11-03" }),
  record("s2", "苏州", "B", "赵", "苏州乙", "未对清", 80, 20, { solutionDate: "2026-11-04", adjustmentAmount: "7" }),
  record("y1", "扬州", "A", "王", "扬州甲", "已对清", 50, 0),
];
const differences = [
  { reconciliationId: "n1", category: "transit", differenceAmount: "8" },
  { reconciliationId: "n1", category: "lost", differenceAmount: "2" },
  { reconciliationId: "n2", category: "returned", differenceAmount: "5" },
  { reconciliationId: "s1", category: "lost_invoice", differenceAmount: "15" },
];
const followups = [
  { reconciliationId: "n1", followStatus: "pending", latestEvent: null },
  { reconciliationId: "n2", followStatus: "closed", latestEvent: null },
  { reconciliationId: "n3", followStatus: "pending", latestEvent: null },
  { reconciliationId: "s1", followStatus: "pending", latestEvent: null },
  { reconciliationId: "s2", followStatus: "reopened", latestEvent: null },
];
const materials = [{ reconciliationId: "n1", materialType: "对账函", rawValue: "已回函", provided: true }];
const run = (changes = {}, customerScope = null) => aggregateCockpit({
  reconciliations, differences, followups, materials, regionNames,
  filters: { ...filters, ...changes }, customerScope,
});

test("default aggregate uses all regions and preserves the V3 reconciled denominator", () => {
  const result = run();
  assert.equal(result.regions.length, 14);
  assert.equal(result.metrics.total, 5);
  assert.equal(result.metrics.allCustomerCount, 6);
  assert.equal(result.metrics.unaccounted, 1);
  assert.equal(result.metrics.clear, 3);
  assert.equal(result.metrics.unclear, 2);
  assert.equal(result.metrics.rate, 60);
  assert.equal(result.metrics.reconciliationTotal, 390);
  assert.equal(result.metrics.settledReceivable, 350);
  assert.equal(result.metrics.pendingConfirmation, 120);
});

test("regional account and admin receive the same aggregate without customer search", () => {
  assert.deepEqual(run({}, ["南京"]), run());
});
test("region filter still reads a different region's aggregate", () => {
  const result = run({ region: "苏州" }, ["南京"]);
  assert.equal(result.metrics.total, 2);
  assert.equal(result.metrics.reconciliationTotal, 280);
  assert.deepEqual(result.regions.map((row) => row.region), ["苏州"]);
});
test("account-set filter applies across regions", () => {
  assert.equal(run({ accountSet: "A" }).metrics.total, 3);
  assert.equal(run({ accountSet: "A" }).metrics.unaccounted, 1);
});
test("owner filter applies across regions", () => {
  assert.equal(run({ owner: "李" }).metrics.total, 2);
  assert.equal(run({ owner: "李" }).metrics.reconciliationTotal, 300);
});
test("admin customer search covers all regions", () => {
  assert.equal(run({ customer: "甲" }).metrics.total, 3);
});
test("regional customer search is limited to session regions", () => {
  const result = run({ customer: "甲" }, ["南京"]);
  assert.equal(result.metrics.total, 1);
  assert.equal(result.metrics.reconciliationTotal, 100);
  assert.equal(result.regions.find((row) => row.region === "苏州").customerCount, 0);
});
test("admin and regional account agree when customer search targets the account's own region", () => {
  const ownFilters = { region: "南京", customer: "甲" };
  assert.deepEqual(run(ownFilters, ["南京"]), run(ownFilters));
});
test("changing region while searching for a foreign customer cannot expose its amount", () => {
  const result = run({ region: "苏州", customer: "苏州甲" }, ["南京"]);
  assert.equal(result.metrics.total, 0);
  assert.equal(result.metrics.reconciliationTotal, 0);
});
test("aggregate response contains no customer, invoice or record identifiers", () => {
  const payload = JSON.stringify(run());
  for (const sensitive of ["南京甲", "苏州乙", '"id"', '"invoiceNo"', '"ownerName"']) {
    assert.equal(payload.includes(sensitive), false);
  }
});
test("settlement filter preserves the separate unreconciled count", () => {
  const result = run({ cleared: "已对清" });
  assert.equal(result.metrics.total, 3);
  assert.equal(result.metrics.unaccounted, 1);
  assert.equal(result.metrics.rate, 100);
});
test("follow-up filter applies across regions", () => {
  const result = run({ follow: "pending" });
  assert.equal(result.metrics.total, 2);
  assert.equal(result.metrics.unaccounted, 1);
});
test("multiple filters use the same all-region source", () => {
  const result = run({ accountSet: "A", owner: "李", follow: "pending", cleared: "已对清" });
  assert.equal(result.metrics.total, 2);
  assert.equal(result.metrics.reconciliationTotal, 300);
});
test("clearing filters restores all-region values", () => {
  assert.equal(run({ region: "南京", owner: "李" }).metrics.total, 1);
  const restored = run({ ...filters });
  assert.equal(restored.metrics.total, 5);
  assert.equal(restored.metrics.reconciliationTotal, 390);
  assert.equal(restored.regions.length, 14);
});
test("regional totals and category totals reconcile to the KPI", () => {
  const result = run();
  assert.equal(result.regions.reduce((sum, row) => sum + row.customerCount, 0), result.metrics.total);
  assert.equal(result.regions.reduce((sum, row) => sum + row.pendingConfirmation, 0), result.metrics.pendingConfirmation);
  assert.equal(result.regions.reduce((sum, row) => sum + row.unreconciledCount, 0), result.metrics.unaccounted);
  assert.equal(result.categories.find((row) => row.name === "丢票金额")?.value, 17);
});
