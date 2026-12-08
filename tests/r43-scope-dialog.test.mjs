import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "node:http";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
const root=fileURLToPath(new URL("..",import.meta.url));
globalThis.__r43={auth:null,queries:[]};
registerHooks({
 resolve(specifier,context,next){if(specifier.startsWith(".")&&context.parentURL?.startsWith("file:")){const p=resolve(dirname(fileURLToPath(context.parentURL)),specifier);for(const suffix of ["",".ts",".tsx",".mjs"])if(existsSync(p+suffix))return {url:pathToFileURL(p+suffix).href,shortCircuit:true};}return next(specifier,context);},
 load(url,context,next){const path=url.startsWith("file:")?fileURLToPath(url).replaceAll("\\","/"):"";
  if(path.endsWith(".css"))return {format:"module",shortCircuit:true,source:""};
  if(path.endsWith("/app/dashboard-postgres-data.tsx"))return {format:"module",shortCircuit:true,source:"export function useDashboardData(){return globalThis.__r43.ui;}"};
  if(path.endsWith("/lib/server/auth/accounts.ts"))return {format:"module",shortCircuit:true,source:"export async function readAuthContext(cookie){return globalThis.__r43.sessions[cookie]??null;}"};
  if(path.endsWith("/db/postgres.ts"))return {format:"module",shortCircuit:true,source:`
   export const sanitizePostgresError=()=>"fixture";
   export const withPostgresClient=async(fn)=>fn({query:async(sql,params=[])=>{
    globalThis.__r43.queries.push({sql,params});
    if(sql.includes("FROM recon.quarters q")&&!sql.includes("spd_dashboard_rows"))return {rows:[{code:"2026-Q2",year:2026,quarter:2,cutoff_date:null,status:"open",reconciliation_count:14}]};
    if(sql.includes("COUNT(*)::int AS total")){
     if(!sql.includes("btrim(s.spd_confirmation_raw, $2::text)"))throw new Error("original trim rule not preserved");
     if(!params[1].includes(String.fromCodePoint(0xFEFF))||!params[1].includes(String.fromCodePoint(0xA0)))throw new Error("Unicode trim characters missing");
     const groups=new Map();for(const row of globalThis.__r43.spd){if(row.deleted)continue;const g=groups.get(row.region_raw)??{region:row.region_raw,total:0,confirmation_submitted:0,inventory_submitted:0};g.total++;if(row.spd_confirmation_raw?.trim())g.confirmation_submitted++;if(row.spd_inventory_confirmation_raw?.trim())g.inventory_submitted++;groups.set(row.region_raw,g);}return {rows:[...groups.values()]};
    }
    if(sql.includes("FROM recon.spd_dashboard_rows s")){
     const scope=params[1];if(scope){if(!sql.includes("s.region_raw = ANY($2::text[])"))throw new Error("raw SQL not scoped");if(!sql.includes("reg.name = ANY($2::text[])"))throw new Error("linked ID guard missing");}
     return {rows:globalThis.__r43.spd.filter(row=>!row.deleted&&(!scope||(scope.includes(row.region_raw)&&(!row.reconciliation_id||scope.includes(row.linkedRegion))))) };
    }
    throw new Error("Unexpected SQL "+sql);
   }});`};
  if((path.endsWith(".ts")||path.endsWith(".tsx"))&&path.startsWith(root.replaceAll("\\","/"))){let source=readFileSync(path,"utf8");if(path.endsWith("/app/Q1SpecialPanels.tsx"))source=source.replace("function CollectionDrilldownDialog(","export function CollectionDrilldownDialog(").replace("function buildCollectionDrilldown(","export function buildCollectionDrilldown(");return {format:"module",shortCircuit:true,source:ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText};}
  return next(url,context);
 }
});
const ctx=await import("../lib/server/auth/context.ts");
const accounts=[{accountId:"ADMIN",accountType:"ADMIN_ACCOUNT",regionScope:{kind:"ALL"}},...ctx.REGION_ACCOUNTS.map(([accountId,region])=>({accountId,accountType:"REGION_ACCOUNT",regionScope:{kind:"SELECTED",regions:[region]}}))];
const regions=ctx.REGION_ACCOUNTS.map(([,region])=>region);
globalThis.__r43.sessions=Object.fromEntries(accounts.map(auth=>[auth.accountId,auth]));
globalThis.__r43.spd=regions.flatMap((region,i)=>["是","否","",null," \t\n"].map((value,j)=>({id:`spd-${i}-${j}`,source_row_number:i*5+j,account_set_raw:`账套${i}`,region_raw:region,customer_name_raw:`秘密客户${i}-${j}`,spd_confirmation_raw:value,spd_inventory_confirmation_raw:j===1?"否":"",reconciliation_id:j===3?null:`rec-${i}-${j}`,linkedRegion:region})));
// A deliberately inconsistent linked source row must fail closed for both regions.
globalThis.__r43.spd.push({id:"mismatch",region_raw:regions[0],linkedRegion:regions[1],customer_name_raw:"不一致客户",reconciliation_id:"foreign-id",spd_confirmation_raw:"是",spd_inventory_confirmation_raw:""});
const spdRoute=await import("../app/api/quarter/[code]/spd-dashboard/route.ts");
const scope=await import("../lib/detail-scope-summary.ts");
const aging=await import("../lib/difference-aging-data.ts");
const agingUI=await import("../app/DifferenceAgingAnalysis.tsx");
const special=await import("../lib/dashboard-special-data.ts");
const specialUI=await import("../app/Q1SpecialPanels.tsx");
test("HTTP fixture: fifteen SPD sessions; global aggregates identical; SQL-scoped JSON contains only authorized names and IDs, tampering denied",async()=>{
 const server=createServer(async(req,res)=>{try{const response=await spdRoute.GET(new Request("http://localhost"+req.url,{headers:{cookie:req.headers.cookie??""}}),{params:Promise.resolve({code:"2026-Q2"})});res.writeHead(response.status,Object.fromEntries(response.headers));res.end(await response.text());}catch(error){res.statusCode=500;res.end(String(error));}});
 await new Promise(done=>server.listen(0,"127.0.0.1",done));const url=`http://127.0.0.1:${server.address().port}/api/quarter/2026-Q2/spd-dashboard`;let globalExpected;
 try{
  for(const auth of accounts){for(const query of ["","?region=苏州&scope=ALL&accountType=ADMIN_ACCOUNT&customerId=foreign-id"]){
   const response=await fetch(url+query,{headers:{cookie:auth.accountId}});assert.equal(response.status,200);const json=await response.json();
   if(!globalExpected)globalExpected=json.globalSummary;assert.deepEqual(json.globalSummary,globalExpected);assert.equal(json.globalSummary.regions.length,14);assert.equal(json.summary.spdConfirmation.submitted,29);
   assert.equal(json.count,auth.accountType==="ADMIN_ACCOUNT"?71:5);
   if(auth.accountType==="REGION_ACCOUNT"){
    const region=auth.regionScope.regions[0];assert.ok(json.items.every(row=>row.region===region));const text=JSON.stringify(json);
    for(const row of globalThis.__r43.spd)if(row.region_raw!==region||row.id==="mismatch"){assert.ok(!text.includes('"'+row.customer_name_raw+'"'));if(row.reconciliation_id)assert.ok(!text.includes('"'+row.reconciliation_id+'"'));}
   }
   assert.ok(!JSON.stringify(json.globalSummary).includes("秘密客户"));assert.ok(!JSON.stringify(json.globalSummary).includes("reconciliationId"));
  }}
  const before=globalThis.__r43.queries.length;assert.equal((await fetch(url)).status,401);assert.equal(globalThis.__r43.queries.length,before);
 }finally{await new Promise(done=>server.close(done));}
});
const cockpitRows=regions.map((region,i)=>({id:`customer-${i}`,quarter:"2026-Q2",region,accountSet:"A",customer:`账龄客户[${i}]`,owner:"负责人",filled:true,cleared:false,followStatus:"pending",differenceInvoices:[{category:"transit",invoice:`发票${i}`,date:"2026-04-01",amount:i+1,note:"原因"}]}));
test("aging: management cockpit cards and drawers share session-scoped amounts and customers",()=>{
 const globalBuckets=aging.buildDifferenceAgingBuckets(cockpitRows,"2026-Q2");
 for(const auth of accounts){
  const localRows=auth.accountType==="ADMIN_ACCOUNT"?cockpitRows:cockpitRows.filter(row=>auth.regionScope.regions.includes(row.region));
  const localBuckets=aging.buildDifferenceAgingBuckets(localRows,"2026-Q2");
  for(const bucket of globalBuckets){const combined=localBuckets.find(x=>x.level===bucket.level);const value=scope.agingScopeSummary(combined);assert.equal(value.globalAmount,combined.amount);assert.equal(value.globalCustomerCount,combined.customerCount);assert.equal(value.ownAmount,combined.details.reduce((n,x)=>n+x.differenceAmount,0));assert.equal(value.ownCustomerCount,combined.details.length);
   const html=renderToStaticMarkup(React.createElement(agingUI.AgingDetailDrawer,{bucket:combined,detailLabel:scope.detailScopeLabel(auth.accountType==="ADMIN_ACCOUNT",auth.regionScope.regions??[],"客户"),onClose(){},onOpenReconciliation(){},formatAmount:String}));assert.ok(!html.includes("当前范围统计金额"));assert.ok(!html.includes("可查看明细金额"));assert.ok(!html.includes("当前范围统计客户数"));assert.ok(!html.includes("可查看明细客户数"));for(const label of ["客户数","发票数","差额总金额","平均账龄","aging-drawer-filters","aging-customer-list"])assert.ok(html.includes(label));for(const row of cockpitRows)if(auth.accountType!=="ADMIN_ACCOUNT"&&!auth.regionScope.regions.includes(row.region))assert.ok(!html.includes(row.customer));
  }
  const html=renderToStaticMarkup(React.createElement(agingUI.DifferenceAgingAnalysisCard,{buckets:globalBuckets.map(b=>({...b,details:[]})),onOpen(){},formatAmount:String}));assert.ok(!html.includes("disabled"));assert.ok(html.includes("14家客户"));
 }
});
test("materials: seven original populations and status rules; separate global summaries and regional rows for fifteen accounts; rendered scope wording",()=>{
 const records=regions.flatMap((region,i)=>["已对清","未对清","未对账"].map((status,j)=>({id:`r${i}-${j}`,quarterCode:"2026-Q2",region,accountSet:"A",customer:`资料客户${i}-${j}`,companyReceivable:"100",customerBookAmount:j===2?null:"90",reconciliationDifference:j===0?"0":"10",reconciliationStatus:status})));
 const materials=records.flatMap(row=>special.MATERIALS.map((m,i)=>({reconciliationId:row.id,materialType:m.name,rawValue:i===1?"已盖章":i===0?"已回函":"已提供",provided:true})));
 const differences=[];const sheet=special.pgSheet(records,materials,differences,"2026-Q2");const spd={quarter:"2026-Q2",items:regions.map((region,i)=>({region,accountSet:"A",customer:`SPD客户${i}`,spdConfirmation:i%2?"是":"否",spdInventoryConfirmation:""}))};
 const global=special.specialData(sheet,special.pgSpdSheet(spd));assert.equal(global.collection.find(x=>x.kind==="transit").total,14);assert.equal(global.collection.find(x=>x.kind==="letter").total,28);assert.equal(global.collection.find(x=>x.kind==="spd").completed,14);
 for(const auth of accounts){const admin=auth.accountType==="ADMIN_ACCOUNT";const own=record=>admin||auth.regionScope.regions.includes(record.region);const ownSheet=special.pgSheet(records.filter(own),materials,differences,"2026-Q2");const ownSpd=special.pgSpdSheet({...spd,items:spd.items.filter(own)});
  for(const m of special.MATERIALS){const data=specialUI.buildCollectionDrilldown({type:"material",material:m},ownSheet,ownSpd);const ownSummary=scope.collectionScopeSummary(data);assert.equal(ownSummary.total,admin?global.collection.find(x=>x.kind===m.kind).total:(m.kind==="transit"||m.kind==="spd"||m.kind==="stock"?1:2));assert.ok(data.rows.every(own));
   const html=renderToStaticMarkup(React.createElement(specialUI.CollectionDrilldownDialog,{data,globalSummary:global.collection.find(x=>x.kind===m.kind),detailLabel:scope.detailScopeLabel(admin,auth.regionScope.regions??[],"资料"),onClose(){}}));assert.ok(html.includes("全区域统计"));assert.ok(html.includes(admin?"全区域资料明细":"区域可查看明细"));assert.ok(!html.includes("明细范围与来源看板保持一致"));
  }
 }
});
