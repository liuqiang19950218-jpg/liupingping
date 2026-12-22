import assert from "node:assert/strict";
import test from "node:test";
import { latestFollowupDate, followupOverdueDays } from "../lib/followup-overdue.mjs";
import { isResolvedArchiveReconciliation } from "../lib/closed-reconciliation-qualification.mjs";

test("solution deadline, subsequent followups and no-date archive keep the approved rule", () => {
  const today = new Date(2026,11,22);
  const item = {firstTime:"2026-09-01",followUps:[]};
  assert.equal(followupOverdueDays(item,today),112);
  item.followUps.push({time:"2026-12-21T08:00:00",solution:"二次跟进"});
  assert.equal(followupOverdueDays(item,today),1);
  item.followUps.push({time:"2026-12-22",solution:"再次跟进"});
  assert.equal(followupOverdueDays(item,today),0);
  item.followUps.push({time:"2026-12-20",solution:"补录旧跟进"});
  assert.equal(latestFollowupDate(item),"2026-12-22");
  assert.equal(followupOverdueDays(item,today),0);
  assert.equal(followupOverdueDays({firstTime:"2026-12-23"},today),0);
  assert.equal(isResolvedArchiveReconciliation({solution:"已填写方案",solutionDate:null}),true);
  assert.equal(isResolvedArchiveReconciliation({solution:"已填写方案",solutionDate:"2026-09-01"}),false);
});
