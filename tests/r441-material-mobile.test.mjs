import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { aggregateCockpit } from "../lib/cockpit-global-aggregate.mjs";

const filters = { region: "全部", accountSet: "全部", owner: "全部", customer: "", cleared: "全部", follow: "全部" };
const row = (id, region, reconciliationStatus) => ({
  id, region, accountSet: "A", ownerName: "测试", customer: id,
  reconciliationStatus, companyReceivable: "0", reconciliationDifference: "0",
});
const material = (id) => ({ reconciliationId: id, materialType: "对账函", provided: true, rawValue: "已盖章" });
const summarize = (reconciliations, materials) => aggregateCockpit({
  reconciliations, materials, differences: [], followups: [], regionNames: [], filters,
}).regions;

test("material collection uses 60 settled plus 20 unsettled customers and counts each customer once", () => {
  const reconciliations = [
    ...Array.from({ length: 60 }, (_, i) => row(`clear-${i}`, "南京", "已对清")),
    ...Array.from({ length: 20 }, (_, i) => row(`unclear-${i}`, "南京", "未对清")),
    ...Array.from({ length: 20 }, (_, i) => row(`unreconciled-${i}`, "南京", "未对账")),
  ];
  const materials = [
    ...reconciliations.slice(0, 64).map((item) => material(item.id)),
    material("clear-0"), material("clear-0"),
    ...reconciliations.slice(80, 90).map((item) => material(item.id)),
  ];
  const region = summarize(reconciliations, materials)[0];
  assert.equal(region.settledCount, 60);
  assert.equal(region.unsettledCount, 20);
  assert.equal(region.unreconciledCount, 20);
  assert.equal(region.customerCount, 80);
  assert.equal(region.allCustomerCount, 100);
  assert.equal(region.materialCollectedCount, 64);
  assert.equal(region.materialCollectionRate, 80);

  const withoutUnreconciled = summarize(reconciliations.slice(0, 80), materials)[0];
  assert.equal(withoutUnreconciled.materialCollectionRate, 80);
  const moreUnreconciled = summarize([
    ...reconciliations,
    row("extra-with-material", "南京", "未对账"),
    row("extra-without-material", "南京", "未对账"),
  ], [...materials, material("extra-with-material")])[0];
  assert.equal(moreUnreconciled.materialCollectionRate, 80);
  assert.equal(moreUnreconciled.materialCollectedCount, 64);
  assert.equal(summarize(reconciliations, [...materials, material("unclear-4")])[0].materialCollectionRate, 81.25);
});

test("empty denominator and special categories use the same rule without NaN", () => {
  const reconciliations = [
    row("spd-clear", "SPD", "已对清"), row("spd-unreconciled", "SPD", "未对账"),
    row("stage-unclear", "STAGE-R", "未对清"),
    row("third-clear", "三方", "已对清"),
    row("third-unreconciled", "三方", "未对账"),
    row("third-huai-an", "三方/淮安", "未对账"),
  ];
  const regions = summarize(reconciliations, [material("spd-clear"), material("spd-unreconciled"), material("third-unreconciled"), material("third-huai-an")]);
  const byName = Object.fromEntries(regions.map((item) => [item.region, item]));
  assert.deepEqual(Object.keys(byName).sort(), ["SPD", "STAGE-R", "三方", "三方/淮安"].sort());
  assert.equal(byName.SPD.materialCollectionRate, 100);
  assert.equal(byName["STAGE-R"].materialCollectionRate, 0);
  assert.equal(byName["三方"].materialCollectionRate, 0);
  assert.equal(byName["三方/淮安"].customerCount, 0);
  assert.equal(byName["三方/淮安"].materialCollectedCount, 0);
  assert.equal(byName["三方/淮安"].materialCollectionRate, 0);
  assert.ok(regions.every((item) => Number.isFinite(item.materialCollectionRate)));
});

test("material rate stays server-side while the original region table keeps five columns", () => {
  const component = readFileSync("app/ReconciliationHistoryDashboard.tsx", "utf8");
  const css = readFileSync("app/reconciliation-dashboard-mobile-v1.css", "utf8");
  const aggregate = readFileSync("lib/cockpit-global-aggregate.mjs", "utf8");
  assert.match(aggregate, /materialCollectionRate: subset\.length \? \(materialCollectedCount \/ subset\.length\) \* 100 : 0/);
  const headers = [...component.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map((match) => match[1]);
  assert.deepEqual(headers,["区域","对账客户","已对清","未对清","对清率"]);
  assert.doesNotMatch(component,/materialPopulation:|materialCollectionRate:|unreconciledCount: row\.unreconciledCount/);
  assert.doesNotMatch(css,/The existing phone card layout|all eleven live summary columns/);
});
