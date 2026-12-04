import assert from "node:assert/strict";
import test from "node:test";
import { aggregateCockpit } from "../lib/cockpit-global-aggregate.mjs";
import { MATERIALS, isCollected, isSpdCollected, materialValue, pgSheet } from "../lib/dashboard-special-data.ts";
import { materialProvided } from "../lib/server/recon/remaining-imports-common.ts";

const filters = { region: "全部", accountSet: "全部", owner: "全部", customer: "", cleared: "全部", follow: "全部" };
const recon = (id, region, reconciliationStatus = "已对清") => ({
  id, region, accountSet: "A", ownerName: "测试", customer: id,
  reconciliationStatus, companyReceivable: "0", customerBookAmount: "0", reconciliationDifference: "0",
});
const material = (id, materialType, rawValue, provided = materialProvided(rawValue)) => ({
  id: `${id}-${materialType}`, reconciliationId: id, materialType, rawValue, provided,
});
const summarize = (reconciliations, materials) => aggregateCockpit({
  reconciliations, materials, differences: [], followups: [], regionNames: [], filters,
}).regions;

test("the seven existing category predicates and import value mapping stay unchanged", () => {
  assert.equal(MATERIALS.length, 7);
  const byKind = Object.fromEntries(MATERIALS.map((item) => [item.kind, item]));
  assert.equal(isCollected(byKind.confirmation.name, "已回函"), true);
  assert.equal(isCollected(byKind.confirmation.name, "未回函"), false);
  assert.equal(isCollected(byKind.letter.name, "已盖章"), true);
  assert.equal(isCollected(byKind.letter.name, "未盖章"), true);
  assert.equal(isCollected(byKind.letter.name, "未回函"), false);
  for (const kind of ["delivery", "transit", "writeoff"]) {
    assert.equal(isCollected(byKind[kind].name, "已提供"), true);
    assert.equal(isCollected(byKind[kind].name, "未提供"), false);
  }
  for (const kind of ["spd", "stock"]) {
    assert.equal(isSpdCollected("否"), true);
    assert.equal(isSpdCollected(""), false);
    assert.ok(byKind[kind].aliases.length);
  }
  assert.equal(materialProvided("已盖章"), false);
  assert.equal(materialProvided("否"), false);
  assert.equal(materialValue(material("c", byKind.letter.name, "已盖章")), "已盖章");
  assert.equal(materialValue(material("c", byKind.delivery.name, "", true)), "");
  assert.equal(materialValue(material("c", byKind.delivery.name, null, true)), "已提供");
  const sheet = pgSheet([recon("c", "南京")], [material("c", byKind.letter.name, "已盖章")], [], "2026-Q2");
  assert.equal(sheet.rows[0][sheet.headers.indexOf(byKind.letter.name)], "已盖章");
});

test("customer-level existing OR counts a customer once using category rules instead of provided alone", () => {
  const definitions = Object.fromEntries(MATERIALS.map((item) => [item.kind, item]));
  const cases = [
    ["confirmation", "已回函", false],
    ["letter", "已盖章", false],
    ["spd", "否", false],
    ["stock", "否", false],
    ["delivery", "已提供", true],
    ["transit", "已提供", true],
    ["writeoff", "已提供", true],
  ];
  const reconciliations = cases.map((_, index) => recon(`positive-${index}`, index % 2 ? "南京" : "SPD"));
  const materials = cases.map(([kind, rawValue, provided], index) => material(`positive-${index}`, definitions[kind].name, rawValue, provided));
  materials.push(material("positive-0", definitions.delivery.name, "已提供", true));
  materials.push(material("positive-0", definitions.letter.name, "已盖章", false));
  materials.push(material("positive-1", definitions.letter.name, "已盖章", false));
  const regions = summarize(reconciliations, materials);
  assert.equal(regions.reduce((sum, item) => sum + item.materialCollectedCount, 0), 7);
  assert.ok(regions.every((item) => item.materialCollectionRate === 100));

  const falseDespiteProvided = summarize(
    [recon("negative", "三方", "未对清")],
    [material("negative", definitions.delivery.name, "未提供", true)],
  )[0];
  assert.equal(falseDespiteProvided.materialCollectedCount, 0);
  assert.equal(falseDespiteProvided.materialCollectionRate, 0);
  assert.equal(summarize([recon("fallback", "STAGE-R")], [material("fallback", definitions.writeoff.name, null, true)])[0].materialCollectedCount, 1);
});

test("unreconciled rows never change the numerator or denominator, including zero population", () => {
  const letter = MATERIALS.find((item) => item.kind === "letter");
  const base = [recon("settled", "三方/淮安"), recon("unsettled", "三方/淮安", "未对清")];
  const collected = [material("settled", letter.name, "已盖章", false)];
  const before = summarize(base, collected)[0];
  assert.equal(before.customerCount, 2);
  assert.equal(before.materialCollectedCount, 1);
  assert.equal(before.materialCollectionRate, 50);
  const added = summarize([...base, recon("unreconciled-with", "三方/淮安", "未对账"), recon("unreconciled-without", "三方/淮安", "未对账")],
    [...collected, material("unreconciled-with", letter.name, "已盖章", false)])[0];
  assert.equal(added.customerCount, 2);
  assert.equal(added.materialCollectedCount, 1);
  assert.equal(added.materialCollectionRate, 50);
  const empty = summarize([recon("only-unreconciled", "STAGE-R", "未对账")], [material("only-unreconciled", letter.name, "已盖章", false)])[0];
  assert.equal(empty.customerCount, 0);
  assert.equal(empty.materialCollectedCount, 0);
  assert.equal(empty.materialCollectionRate, 0);
});
