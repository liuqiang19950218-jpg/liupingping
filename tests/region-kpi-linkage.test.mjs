import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { aggregateCockpit, canUseCockpitFilters } from "../lib/cockpit-global-aggregate.mjs";

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");

test("dashboard KPI sources derive from their complete active filter collection", async () => {
  const [cockpit, followup, problem] = await Promise.all([
    read("app/ManagementCockpit.tsx"),
    read("app/UnresolvedFollowupDashboard.tsx"),
    read("app/ProblemDashboard.tsx"),
  ]);

  assert.match(cockpit, /getCockpitSummary\(f\.quarter/);
  assert.match(cockpit, /row\.quarter === f\.quarter[\s\S]*?row\.filled[\s\S]*?f\.region === "全部" \|\| row\.region === f\.region/);
  assert.match(cockpit, /f\.accountSet === "全部" \|\| row\.accountSet === f\.accountSet/);
  assert.match(cockpit, /f\.owner === "全部" \|\| row\.owner === f\.owner/);
  assert.match(cockpit, /!f\.customer \|\| row\.customer\.includes\(f\.customer\)/);
  assert.match(cockpit, /row\.quarter === f\.quarter[\s\S]*?row\.filled[\s\S]*?matchesSettlementFilter\(row, f\.cleared\)/);
  const region = { accountType: "REGION_ACCOUNT", regionScope: { kind: "SELECTED", regions: ["南京"] } };
  const admin = { accountType: "ADMIN_ACCOUNT", regionScope: { kind: "ALL" } };
  const base = { region: "全部", accountSet: "全部", owner: "全部", customer: "", cleared: "全部", follow: "全部" };
  assert.equal(canUseCockpitFilters(region, base), true);
  assert.equal(canUseCockpitFilters(region, { ...base, region: "苏州" }), false);
  for (const change of [{ accountSet: "A" }, { owner: "李" }, { cleared: "已对清" }, { follow: "pending" }]) {
    assert.equal(canUseCockpitFilters(region, { ...base, ...change }), true);
    assert.equal(canUseCockpitFilters(region, { ...base, region: "南京", ...change }), true);
    assert.equal(canUseCockpitFilters(admin, { ...base, ...change }), true);
  }
  assert.equal(canUseCockpitFilters(region, { ...base, region: "苏州", accountSet: "A", owner: "李" }), false);
  assert.equal(canUseCockpitFilters(region, { ...base, customer: "客户" }), true);
  assert.equal(canUseCockpitFilters(region, { ...base, region: "苏州", customer: "客户" }), false);
  assert.equal(canUseCockpitFilters(region, { ...base, region: "南京", customer: "客户" }), true);
  assert.equal(typeof aggregateCockpit, "function");

  assert.match(followup, /const filteredPending = useMemo/);
  assert.match(followup, /filterFollowupTrackerItemsByState\(items, \{ \.\.\.activeFilterState, tab: "pending" \}\)/);
  for (const source of ["filteredPending.length", "overdue.length", "filteredFinanceItems.length", "filteredWeekNew"]) {
    assert.match(followup, new RegExp(source.replaceAll(".", "\\.")));
  }

  assert.match(problem, /const filteredOpenTrackerProblems = useMemo/);
  assert.match(problem, /selectedProblemIds\.has\(item\.id\)/);
  assert.doesNotMatch(problem, /countProblemDashboardStage\(currentOpenTrackerProblems/);
  assert.match(problem, /countProblemDashboardStage\(filteredOpenTrackerProblems, "leader_review"\)/);
});
