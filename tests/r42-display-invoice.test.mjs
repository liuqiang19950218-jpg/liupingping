import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";
import ts from "typescript";
import test from "node:test";
const root = fileURLToPath(new URL("..", import.meta.url));
// In-process route tests execute real guards and ledger functions. Only session
// storage and SQL transport are fixtures. These are NOT real PG/account acceptance.
globalThis.__r42 = { auth: null, fail: false, reads: 0 };
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const suffix of ["", ".ts", ".mjs"]) if (existsSync(base + suffix)) return { url: pathToFileURL(base + suffix).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const path = url.startsWith("file:") ? fileURLToPath(url).replaceAll("\\", "/") : "";
    if (path.endsWith("/lib/server/auth/accounts.ts")) return { format: "module", shortCircuit: true, source: "export async function readAuthContext(){return globalThis.__r42.auth;}" };
    if (path.endsWith("/lib/server/recon/recon.ts")) return { format: "module", shortCircuit: true, source: `
      export const isValidQuarterCode = (code) => /^\\d{4}-Q[1-4]$/.test(code);
      export const getQuarter = async () => ({code:"2026-Q2"});
      const fixture = (key, scope) => { const data=globalThis.__r42.fixture[key];
        if(scope.kind==="ALL")return data;
        const ids=new Set(globalThis.__r42.fixture.rows.filter(row=>scope.regions.includes(row.region)).map(row=>row.id));
        return key==="rows"?data.filter(row=>ids.has(row.id)):data.filter(row=>ids.has(row.reconciliationId)); };
      export const getReconciliations = async (code,scope) => fixture("rows",scope);
      export const getDifferenceItemsByQuarter = async (code,scope) => fixture("differences",scope);
      export const getFollowupsByQuarter = async (code,scope) => fixture("followups",scope);
      export const getMaterialStatusByQuarter = async (code,scope) => fixture("materials",scope);
      export const getSpdDashboardByQuarter = async (code,scope) => {fixture("rows",scope); return null;};
    ` };
    if (path.endsWith("/db/postgres.ts")) return { format: "module", shortCircuit: true, source: `
      export const sanitizePostgresError = () => "fixture failure";
      export const withPostgresTransaction = async (fn) => fn(client);
      export const withPostgresClient = async (fn) => fn(client);
      const client = { async query(sql, params) {
        globalThis.__r42.reads++;
        if(globalThis.__r42.fail) throw new Error("fixture DB offline");
        if(sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") return {rows:[],rowCount:0};
        if(sql.includes("SELECT name FROM recon.regions")) return {rows:globalThis.__r42.fixture.regions.filter(name=>!params?.[0]||params[0].includes(name)).map(name=>({name})),rowCount:14};
        if(sql.includes("COUNT(*)::int AS total")) return { rows: [], rowCount: 0 };
        if(sql.includes("FROM recon.quarters")) return {rows:[{id:"quarter"}],rowCount:1};
        if(sql.includes("SELECT reg.name AS region")) return {rows:[{region:params[0]}],rowCount:1};
        if(sql.includes("ledger_verification_entries")) {
          const no = Array.isArray(params[0]) ? params[0][0] : params[0];
          const rows = no === "12345678" ? [{id:"00000000-0000-4000-8000-000000000001",invoiceNumber:no, invoiceDate:"2026-04-01",invoiceAmount:"100.00",datasetType:"CURRENT_YEAR_QUARTER",datasetId:"fixture"}] : [];
          return {rows,rowCount:rows.length};
        }
        throw new Error("Unexpected SQL: " + sql);
      }};` };
    if (path.endsWith(".ts") && path.startsWith(root.replaceAll("\\", "/"))) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(path,"utf8"), { compilerOptions: { module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2022 } }).outputText };
    return next(url, context);
  }
});
const context = await import("../lib/server/auth/context.ts");
const { buildGlobalDisplay } = await import("../lib/dashboard-display.ts");
const { aggregateCockpit, canUseCockpitFilters } = await import("../lib/cockpit-global-aggregate.mjs");
const { authorizeReconciliation } = await import("../lib/server/auth/write-policy.ts");
const resolveRoute = await import("../app/api/quarter/[code]/ledger/resolve/route.ts");
const verifyRoute = await import("../app/api/quarter/[code]/ledger/verify/route.ts");
const accounts = [{accountId:"ADMIN",accountType:"ADMIN_ACCOUNT",regionScope:{kind:"ALL"}}, ...context.REGION_ACCOUNTS.map(([accountId,region])=>({accountId,accountType:"REGION_ACCOUNT",regionScope:{kind:"SELECTED",regions:[region]}}))];
const regions=context.REGION_ACCOUNTS.map(([,region])=>region);
const filters={region:"全部",accountSet:"全部",owner:"全部",customer:"",cleared:"全部",follow:"全部"};
const rows=regions.flatMap((region,i)=>["已对清","未对清","未对账"].map((status,j)=>({id:`${i}-${j}`,quarterCode:"2026-Q2",region,accountSet:i%2?"A":"B",ownerName:i%2?"甲":"乙",customer:`${region}${j}`,reconciliationStatus:status,companyReceivable:"100.00",customerBookAmount:j===2?null:"90.00",reconciliationDifference:j===2?null:"10.00",solution:"原因：缺资料；措施：跟进",solutionDate:"2026-04-01"})));
const materials=rows.flatMap((row,i)=>[{id:`m${i}`,reconciliationId:row.id,materialType:"对账函",provided:i%2===0,rawValue:i%2===0?"已盖章":"未盖章"}]);
const differences=rows.map((row,i)=>({id:`d${i}`,quarterCode:"2026-Q2",reconciliationId:row.id,category:"transit",invoiceNo:"SECRET-INVOICE",invoiceDate:"2026-04-01",differenceAmount:"10.00",differenceDescription:"未对账原因"}));
const followups=rows.map((row)=>({reconciliationId:row.id,followStatus:"pending"}));
globalThis.__r42.fixture={rows,materials,differences,followups,regions};
const displayRoute=await import("../app/api/quarter/[code]/dashboard-display/route.ts");
const cockpitRoute=await import("../app/api/quarter/[code]/cockpit-summary/route.ts");
test("fixture GET handlers: fifteen authenticated sessions get identical dashboard aggregates and locally scoped cockpit responses; anonymous denied",async()=>{
 let expected;
 for(const auth of accounts){globalThis.__r42.auth=auth;
  const response=await displayRoute.GET(new Request("http://localhost/api/quarter/2026-Q2/dashboard-display"),{params:Promise.resolve({code:"2026-Q2"})});
  assert.equal(response.status,200);const payload=await response.json();if(!expected)expected=payload;assert.deepEqual(payload,expected,auth.accountId);
  for(const change of [{},{accountSet:"A"},{cleared:"未对清"},{follow:"pending"}]){
   const query=new URLSearchParams({...filters,...change});const result=await cockpitRoute.GET(new Request("http://localhost/cockpit?"+query),{params:Promise.resolve({code:"2026-Q2"})});assert.equal(result.status,200);
   const data=await result.json();assert.equal(data.aging.length,4);assert.ok(data.aging.every(bucket=>!Object.hasOwn(bucket,"details")));
   if(auth.accountType==="ADMIN_ACCOUNT")globalThis.__r42[query]=data;else { assert.equal(data.metrics.allCustomerCount,change.accountSet && regions.indexOf(auth.regionScope.regions[0])%2===0 ? 0 : 3); assert.ok(data.regions.every(row=>auth.regionScope.regions.includes(row.region))); }
  }
 }
 globalThis.__r42.auth=null;assert.equal((await displayRoute.GET(new Request("http://localhost/display"),{params:Promise.resolve({code:"2026-Q2"})})).status,401);
});
test("synthetic: all fifteen accounts agree on global lists, seven material types, replies and filtered cockpit KPIs",()=>{
 const expected=buildGlobalDisplay(rows,materials,differences,null,"2026-Q2");
 assert.equal(expected.metrics.unclear,14); assert.equal(expected.metrics.unaccounted,14); assert.equal(expected.special.replyRates.length,14);assert.equal(expected.special.collection.length,7);
 assert.equal(expected.special.collection.find(x=>x.kind==="transit").total,28);
 assert.equal(expected.special.replyRates.reduce((n,r)=>n+r.total,0),28);
 const serialized=JSON.stringify(expected); for(const field of ["SECRET-INVOICE","customerBookAmount","attachmentKeys","reconciliationId"])assert.ok(!serialized.includes(field));
 for(const auth of accounts){
  assert.deepEqual(buildGlobalDisplay(rows,materials,differences,null,"2026-Q2"),expected,auth.accountId);
  for(const change of [{},{accountSet:"A"},{owner:"甲"},{cleared:"未对清"},{follow:"pending"},{region:"苏州",accountSet:"A"}]){
   const f={...filters,...change};assert.equal(canUseCockpitFilters(auth,f),auth.accountType==="ADMIN_ACCOUNT"||f.region==="全部"||auth.regionScope.regions.includes(f.region));
   const run=customerScope=>aggregateCockpit({reconciliations:rows,differences,followups,materials,regionNames:regions,filters:f,customerScope});
   assert.deepEqual(run(auth.regionScope.regions??null),run(null),auth.accountId+JSON.stringify(f));
  }
  if(auth.accountType==="REGION_ACCOUNT"){
   assert.equal(canUseCockpitFilters(auth,{...filters,customer:"南京"}),true);
   assert.equal(canUseCockpitFilters(auth,{...filters,region:auth.regionScope.regions[0],customer:"客户"}),true);
  }
 }
});
test("synthetic security matrix: ADMIN all regions; fourteen accounts own region only; tampered identifiers rejected for writes",async()=>{
 for(const auth of accounts)for(const region of regions){
  const allowed=auth.accountType==="ADMIN_ACCOUNT"||auth.regionScope.regions.includes(region);
  assert.equal(context.canEditRegion(auth,region),allowed);
  assert.deepEqual(context.readScope(auth,"quarterly_detail"),auth.regionScope);
  const client={query:async()=>({rowCount:1,rows:[{region}]})};
  if(allowed)assert.equal(await authorizeReconciliation(client,auth,"tampered-id"),region);
  else await assert.rejects(authorizeReconciliation(client,auth,"tampered-id"),error=>error.status===403);
 }
 for(const file of ["reconciliations/route.ts","difference-items/route.ts","reconciliations/[id]/difference-items/route.ts","reconciliations/[id]/material-status/route.ts"]){const source=readFileSync(resolve(root,"app/api/quarter/[code]",file),"utf8");assert.match(source,/readScope/);assert.match(source,/quarterly_detail/);}
});
const call=(route,body)=>route.POST(new Request("http://localhost/api/quarter/2026-Q2/ledger/verify",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}),{params:Promise.resolve({code:"2026-Q2"})});
test("fixture route execution: fifteen accounts resolve and verify; anonymous and invalid input denied; real match algorithm preserves negatives",async()=>{
 for(const auth of accounts){
  globalThis.__r42.auth=auth;
  const resolved=await call(resolveRoute,{invoiceNumbers:["12345678"]});assert.equal(resolved.status,200,auth.accountId);assert.equal((await resolved.json()).results[0].status,"resolved");
  const verified=await call(verifyRoute,{invoiceNo:"12345678",invoiceDate:"2026-04-01",amount:"100.00"});assert.equal(verified.status,200,auth.accountId);assert.equal((await verified.json()).matched,true);
  const missed=await call(verifyRoute,{invoiceNo:"99999999",invoiceDate:"2026-04-01",amount:"100.00"});assert.equal((await missed.json()).matched,false);
  assert.equal((await call(verifyRoute,{})).status,400);
  assert.equal((await call(resolveRoute,{invoiceNumbers:"bad"})).status,400);
 }
 globalThis.__r42.auth=null;const reads=globalThis.__r42.reads;
 for(const route of [resolveRoute,verifyRoute])assert.equal((await call(route,{})).status,401);
 assert.equal(globalThis.__r42.reads,reads);
 globalThis.__r42.auth=accounts[1];globalThis.__r42.fail=true;
 try{assert.equal((await call(verifyRoute,{invoiceNo:"12345678",invoiceDate:"2026-04-01",amount:"100.00"})).status,500);}finally{globalThis.__r42.fail=false;}
});
test("presentation boundaries: global projections separate from regional raw data; extra summary removed while original panels remain",()=>{
 const read=p=>readFileSync(resolve(root,p),"utf8");
 const cockpit=read("app/ManagementCockpit.tsx");assert.doesNotMatch(cockpit,/global-region-summary|全区域对账汇总（PostgreSQL）/);
 assert.equal(existsSync(resolve(root,"app/global-region-summary.css")),false);
 for(const kept of ["metric-grid","区域对账表现","DifferenceAgingAnalysisCard","DifferenceStructureChart","risks","AgingDetailDrawer"])assert.ok(cockpit.includes(kept));
 const provider=read("app/dashboard-postgres-data.tsx");assert.match(provider,/getDashboardDisplay/);assert.match(provider,/reconciliationApi.list\(quarterCode, controller.signal, purpose\)/);
 const special=read("app/Q1SpecialPanels.tsx");assert.match(special,/const data = display \? \{ \.\.\.display.special/);assert.match(special,/canDrill\(region\)/);
 assert.match(read("app/Q1ActionPanel.tsx"),/canDrillCustomerList/);
});
