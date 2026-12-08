import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { readCockpitSnapshot } from "../lib/server/recon/cockpit-read-snapshot.mjs";

test("R4.4.1 display reads SPD aggregate with the same read-only repeatable-read client", async () => {
  const route = readFileSync("app/api/quarter/[code]/dashboard-display/route.ts", "utf8");
  const spd = readFileSync("lib/server/recon/spd-summary.ts", "utf8");
  assert.match(route, /spdSummary: \(client: PostgresClient\) => getSpdGlobalSummary\(code, client\)/);
  assert.doesNotMatch(route, /const globalSpd = await getSpdGlobalSummary\(code\)/);
  assert.match(spd, /snapshotClient \? read\(snapshotClient\) : withPostgresClient\(read\)/);
  for (const failing of [null, "spdSummary"]) {
    const calls=[];let closed=false;const client={query:async(sql)=>{calls.push(sql);if(failing===sql)throw Error("fixture failure");}};
    const readers=Object.fromEntries(["reconciliations","differences","followups","materials","regionNames","spdSummary"].map(name=>[name,async(received)=>{assert.equal(received,client);calls.push(name);if(name===failing)throw Error("fixture failure");return name;} ]));
    const withClient=async(fn)=>{try{return await fn(client);}finally{closed=true;}};
    if(failing)await assert.rejects(readCockpitSnapshot(withClient,readers),/fixture failure/);
    else assert.equal((await readCockpitSnapshot(withClient,readers)).spdSummary,"spdSummary");
    assert.equal(calls[0],"BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    assert.equal(calls.at(-1),failing?"ROLLBACK":"COMMIT");assert.equal(closed,true);
  }
});

test("historical region table keeps its original five columns without a detail navigation", () => {
  const table=readFileSync("app/ReconciliationHistoryDashboard.tsx","utf8");
  const display=readFileSync("lib/dashboard-display.ts","utf8");
  const headers=[...table.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map((match)=>match[1]);
  assert.deepEqual(headers,["区域","对账客户","已对清","未对清","对清率"]);
  assert.match(table,/customerTotal: row\.customerCount/);
  assert.doesNotMatch(table,/materialPopulation:|materialCollectionRate:|pendingConfirmation: row\.pendingConfirmation/);
  assert.match(display,/regions: summary\.regions/);
  const start=table.indexOf('{sortedRegions.map((item, index) => <tr');
  const regionRows=table.slice(start,table.indexOf('</tbody>',start));
  assert.doesNotMatch(regionRows,/onClick=|window\.location|location\.href|reconciliation-open-current-detail/);
});
