import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { aggregateCockpit } from "../lib/cockpit-global-aggregate.mjs";

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");

test("ProblemDashboard preserves the full filter intersection for every drawer route", async () => {
  const [dashboard, drawer, tracker] = await Promise.all([
    read("app/ProblemDashboard.tsx"),
    read("app/ProblemFollowupDrawer.tsx"),
    read("app/UnresolvedFollowupDashboard.tsx"),
  ]);

  for (const key of ["baseOwner", "problemRisk", "problemCause", "baseStage", "problemAging", "problemFollow"]) {
    assert.match(dashboard, new RegExp(key));
    assert.match(tracker, new RegExp(key));
  }
  assert.match(dashboard, /\.\.\.selectedFilterContext,[\s\S]*?\.\.\.drawerFilterContext/);
  assert.match(tracker, /filterProblemItemList\(\[\{/);
  assert.match(drawer, /filterContext\.stage === "已关闭" \|\| filterContext\.baseStage === "已关闭"/);
  assert.match(dashboard, /key=\{JSON\.stringify\(activeDrawerFilterContext\)\}/);
});

test("all dashboard detail state is invalidated and KPI totals come from server aggregation", async () => {
  const [cockpit, followup] = await Promise.all([
    read("app/ManagementCockpit.tsx"),
    read("app/UnresolvedFollowupDashboard.tsx"),
  ]);

  assert.match(cockpit, /getCockpitSummary\(f\.quarter/);
  assert.match(cockpit, /const m = cockpitSummary\?\.metrics/);
  assert.doesNotMatch(cockpit, /globalDefault|localMetrics|localRegionRows/);
  assert.match(cockpit, /setModal\(null\);[\s\S]*?setAgingBucket\(null\);[\s\S]*?if \(key === "quarter"\)/);
  assert.match(cockpit, /row\.quarter === f\.quarter[\s\S]*?row\.filled[\s\S]*?\(f\.follow === "全部" \|\| row\.followStatus === f\.follow\)/);
  assert.match(followup, /const regionStats = useMemo[\s\S]*?const list =[\s\S]*?\? overdue/);
  assert.match(followup, /const selectedOverdue = \[\.\.\.overdue\]/);
  assert.match(followup, /待解决清单（\{pendingCount\}）/);
  assert.match(followup, /已解决档案（\{resolvedCount\}）/);
  const data = aggregateCockpit({ reconciliations: [
    { id: "a", region: "南京", accountSet: "A", ownerName: "甲", customer: "客户甲", reconciliationStatus: "已对清", companyReceivable: "100", reconciliationDifference: "0" },
    { id: "b", region: "苏州", accountSet: "B", ownerName: "乙", customer: "客户乙", reconciliationStatus: "未对清", companyReceivable: "40", reconciliationDifference: "5" },
  ], differences: [], followups: [], materials: [], regionNames: ["南京", "苏州"], filters: { region: "全部", accountSet: "全部", owner: "全部", customer: "", cleared: "全部", follow: "全部" } });
  assert.equal(data.metrics.total, 2);
  assert.equal(data.regions.reduce((sum, row) => sum + row.customerCount, 0), data.metrics.total);
});
