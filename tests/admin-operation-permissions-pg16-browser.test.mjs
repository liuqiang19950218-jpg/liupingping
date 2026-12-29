import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdir, readFile, mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { randomBytes, scryptSync } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { chromium } from 'playwright';
import * as XLSX from 'xlsx';
import { buildLedgerProvenance } from '../scripts/ledger-provenance.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const database=process.env.V3_INVOICE_IDENTITY_DATABASE_URL;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const invoice='25322000000066038610';
const fixture=buildLedgerProvenance({V3_LEGACY_LEDGER_KEYS:path.join(root,'tests/fixtures/ledger-source-keys.fixture.json'),V3_LEGACY_LEDGER_LOOKUP:path.join(root,'tests/fixtures/ledger-source-lookup.fixture.json')});
const legacyMetadata={canonical_surface:'union(pathA lookup YYYY-MM-DD, pathB keyset)',legacy_sha256_keys:fixture.keysSha256,legacy_sha256_lookup:fixture.lookupSha256};

test('PG16 administrator-only operations: authenticated 403 and PC/mobile role matrix', {skip:!database,timeout:600_000},async t=>{
  const target=new URL(database);
  assert.equal(target.hostname,'127.0.0.1');
  assert.match(target.pathname,/^\/(v3_invoice_identity_test|v3_account_init_ci_test)$/);
  const client=new pg.Client({connectionString:database});await client.connect();
  let owned=false,server,browser;
  const evidence=process.env.V3_INVOICE_EVIDENCE_DIR || path.join(os.tmpdir(),'v3-invoice-identity-evidence');
  await mkdir(evidence,{recursive:true});
  try {
    assert.equal((await client.query("SELECT to_regnamespace('recon') AS n")).rows[0].n,null,'dedicated empty schema required');
    const version=Number((await client.query('SHOW server_version_num')).rows[0].server_version_num);
    assert.ok(version>=160000 && version<170000);
    owned=true;
    // Existing schema definitions in this disposable test database only.
    // The 002 CONNECT grant is redirected to this explicitly checked test DB.
    await client.query("DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='quarterly_app') THEN CREATE ROLE quarterly_app NOLOGIN; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='quarterly_ledger_importer') THEN CREATE ROLE quarterly_ledger_importer NOLOGIN; END IF; END $$");
    for(const name of (await readdir(path.join(root,'infra/postgres/migrations'))).filter(name=>name.endsWith('.sql')).sort()) {
      let sql=await readFile(path.join(root,'infra/postgres/migrations',name),'utf8');
      if(name.startsWith('002_')) sql=sql.replace('ON DATABASE quarterly_recon TO', `ON DATABASE ${target.pathname.slice(1)} TO`);
      await client.query(sql);
    }
    await client.query("SELECT set_config('recon.actor_account_id','ADMIN',false)");
    await client.query('TRUNCATE recon.auth_accounts CASCADE');
    const password='Invoice-test-only!2026',salt=randomBytes(16);
    const hash=`scrypt$16384$8$1$${salt.toString('base64url')}$${scryptSync(password,salt,64).toString('base64url')}`;
    await client.query("INSERT INTO recon.auth_accounts(account_id,account_name,account_type,region_name,password_hash) VALUES('ADMIN','隔离管理员','ADMIN_ACCOUNT',null,$1),('REGION_SUZHOU','苏州','REGION_ACCOUNT','苏州',$1),('REGION_NANJING','南京','REGION_ACCOUNT','南京',$1),('REGION_BLOOD_STATION','血站','REGION_ACCOUNT','血站',$1)",[hash]);
    const quarters=(await client.query("INSERT INTO recon.quarters(code,year,quarter,cutoff_date) VALUES('2026-Q1',2026,1,'2026-03-31'),('2026-Q2',2026,2,'2026-06-30') RETURNING id,code")).rows;
    const q1=quarters.find(row=>row.code==='2026-Q1').id,q2=quarters.find(row=>row.code==='2026-Q2').id;
    const region=(await client.query("INSERT INTO recon.regions(code,name) VALUES('IDENTITY_SZ','苏州') RETURNING id")).rows[0].id;
    const accountSet=(await client.query("INSERT INTO recon.account_sets(code,name) VALUES('IDENTITY_TEST','身份核验测试账套') RETURNING id")).rows[0].id;
    const parents=[];
    for(const name of ['金额重复累计验收客户','历史兼容隔离客户']) {
      const customer=(await client.query('INSERT INTO recon.customers(name,region_id) VALUES($1,$2) RETURNING id',[name,region])).rows[0].id;
      parents.push((await client.query("INSERT INTO recon.reconciliations(quarter_id,account_set_id,customer_id,company_receivable,customer_book_amount,reconciliation_difference,reconciliation_status,owner_name,solution,solution_date) VALUES($1,$2,$3,1800,0,1800,'未对清','测试销售','隔离验收',CURRENT_DATE) RETURNING id",[q2,accountSet,customer])).rows[0].id);
    }
    await client.query("UPDATE recon.reconciliations SET manual_resolution_status='resolved' WHERE id=$1",[parents[1]]);
    const extraParents={};
    for(const[accountId,regionName]of [['REGION_NANJING','南京'],['REGION_BLOOD_STATION','血站']]){
      const regionId=(await client.query('INSERT INTO recon.regions(code,name) VALUES($1,$2) RETURNING id',[accountId,regionName])).rows[0].id;
      const customerId=(await client.query('INSERT INTO recon.customers(name,region_id) VALUES($1,$2) RETURNING id',[`隔离${regionName}客户`,regionId])).rows[0].id;
      extraParents[accountId]=(await client.query("INSERT INTO recon.reconciliations(quarter_id,account_set_id,customer_id,company_receivable,customer_book_amount,reconciliation_difference,reconciliation_status,owner_name,solution,solution_date) VALUES($1,$2,$3,800,0,800,'未对清','测试销售','隔离验收',CURRENT_DATE) RETURNING id",[q2,accountSet,customerId])).rows[0].id;
    }
    const state=await mkdtemp(path.join(os.tmpdir(),'v3-identity-worker-'));
    const port=27183,origin=`http://127.0.0.1:${port}`;
    server=spawn(process.execPath,['node_modules/wrangler/bin/wrangler.js','dev','--config','dist/server/wrangler.json','--ip','127.0.0.1','--port',String(port),'--persist-to',state,'--var',`DATABASE_URL:${database}`],{cwd:root,stdio:['ignore','pipe','pipe']});
    let log='';server.stdout.on('data',value=>{log+=value;});server.stderr.on('data',value=>{log+=value;});
    const deadline=Date.now()+90_000;
    while(!log.includes('Ready on') || !await fetch(`${origin}/api/version`).then(r=>r.ok).catch(()=>false)) {
      if(server.exitCode!==null || Date.now()>deadline) throw new Error(`Worker readiness failed: ${log}`);
      await pause(250);
    }
    browser=await chromium.launch({headless:true,...(process.platform==='linux'?{args:['--no-sandbox']}: {})});

    const contexts={};
    const regionalAccounts=['REGION_SUZHOU','REGION_NANJING','REGION_BLOOD_STATION'];
    for(const accountId of ['ADMIN',...regionalAccounts]){const ctx=await browser.newContext();contexts[accountId]=ctx;const response=await ctx.request.post(`${origin}/api/auth/login`,{headers:{Origin:origin},data:{accountId,password}});assert.equal(response.status(),200,await response.text());}
    const url=id=>`${origin}/api/quarter/2026-Q2/reconciliations/${id}`;
    const event={eventType:'follow_up',content:'正常跟进验收',occurredAt:new Date().toISOString()};
    const regionClient=contexts.REGION_SUZHOU,admin=contexts.ADMIN;
    for(const accountId of regionalAccounts.slice(1)){
      const id=extraParents[accountId];
      assert.equal((await contexts[accountId].request.post(url(id)+'/followups',{headers:{Origin:origin},data:{event}})).status(),201);
      assert.equal((await admin.request.patch(url(id),{headers:{Origin:origin},data:{manualResolutionStatus:'resolved'}})).status(),200);
    }
    const original=(await client.query('SELECT solution,solution_date::text,manual_resolution_status FROM recon.reconciliations ORDER BY id')).rows;
    const readPaths=['reconciliations','operational/reconciliations','dashboard-display','dashboard-customer-lists','cockpit-summary'];
    for(const accountId of regionalAccounts)for(const readPath of readPaths){
      const endpoint=`${origin}/api/quarter/2026-Q2/${readPath}`;
      const regional=await contexts[accountId].request.get(endpoint);assert.equal(regional.status(),200,await regional.text());
      const body=await regional.text();assert.ok(!body.includes('隔离验收'),`${readPath} exposed solution`);
      assert.ok(!body.includes('manualResolutionStatus'),`${readPath} exposed manual status`);
      if(readPath.endsWith('reconciliations')){
        const rows=JSON.parse(body).reconciliations;assert.ok(rows.length);
        for(const row of rows)for(const key of ['solution','solutionDate','manualResolutionStatus'])assert.ok(!Object.hasOwn(row,key),`${readPath} exposed ${key}`);
      }
    }
    const adminRead=await admin.request.get(`${origin}/api/quarter/2026-Q2/reconciliations`);
    assert.equal(adminRead.status(),200);
    assert.ok((await adminRead.json()).reconciliations.some(row=>row.solution==='隔离验收'&&row.solutionDate&&row.manualResolutionStatus==='resolved'));
    const businessSnapshot=async()=>(await client.query("SELECT (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM recon.reconciliations r) reconciliation,(SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM recon.followup_items f) followups,(SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM recon.followup_events e) events")).rows[0];
    const beforeDenied=await businessSnapshot();
    const denied=[['PATCH',url(parents[0]),{solution:'FORGED',accountType:'ADMIN_ACCOUNT'}],['PATCH',url(parents[0]),{solutionDate:'2027-01-01'}],['PATCH',url(parents[0]),{manualResolutionStatus:'resolved'}],['PATCH',url(parents[1]),{manualResolutionStatus:'reopened'}],['POST',url(parents[1])+'/followups',{event}],['POST',url(parents[1])+'/followups/events',event],['PATCH',url(parents[1])+'/followups',{event}],['PATCH',url(parents[0]),{badDebtReason:'normal',solution:null}]];
    for(const[method,target,data]of denied){const response=await regionClient.request.fetch(target,{method,headers:{Origin:origin},data});assert.equal(response.status(),403,await response.text());}
    for(const accountId of regionalAccounts.slice(1)){
      const request=contexts[accountId].request,id=extraParents[accountId];
      for(const[method,target,data]of [['PATCH',url(id),{solution:'FORGED',accountType:'ADMIN_ACCOUNT'}],['PATCH',url(id),{solutionDate:null,badDebtReason:'mixed'}],['PATCH',url(id),{manualResolutionStatus:'reopened'}],['PATCH',url(id)+'/followups',{processStage:'FORGED',riskLevel:'high',event:null}],['DELETE',url(id)+'/followups',undefined]]){
        const response=await request.fetch(target,{method,headers:{Origin:origin},...(data===undefined?{}:{data})});assert.equal(response.status(),403,await response.text());
      }
    }
    assert.deepEqual(await businessSnapshot(),beforeDenied,'rejected writes preserve all business row fields');
    assert.deepEqual((await client.query('SELECT solution,solution_date::text,manual_resolution_status FROM recon.reconciliations ORDER BY id')).rows,original,'403 attempts do not change historical fields or state');
    assert.equal((await client.query('SELECT count(*)::int n FROM recon.followup_items')).rows[0].n,2);
    assert.equal((await regionClient.request.patch(url(parents[0]),{headers:{Origin:origin},data:{badDebtReason:'区域正常差额原因',adjustmentReason:'区域正常调账原因'}})).status(),200);
    assert.equal((await regionClient.request.post(url(parents[0])+'/followups',{headers:{Origin:origin},data:{event}})).status(),201);
    assert.equal((await regionClient.request.post(url(parents[0])+'/followups/events',{headers:{Origin:origin},data:event})).status(),201);
    assert.equal((await regionClient.request.patch(url(parents[0])+'/followups',{headers:{Origin:origin},data:{processStage:'区域正常跟进',riskLevel:'low'}})).status(),200);
    const regionPatch=await regionClient.request.patch(url(parents[0]),{headers:{Origin:origin},data:{badDebtReason:'区域二次填写'}});
    assert.equal(regionPatch.status(),200);
    const regionalPatchRow=(await regionPatch.json()).reconciliation;
    for(const key of ['solution','solutionDate','manualResolutionStatus'])assert.ok(!Object.hasOwn(regionalPatchRow,key));
    const adminPatch=await admin.request.patch(url(parents[0]),{headers:{Origin:origin},data:{solution:'管理员修改',solutionDate:'2027-01-02',manualResolutionStatus:'resolved'}});
    assert.equal(adminPatch.status(),200);assert.equal((await adminPatch.json()).reconciliation.solution,'管理员修改');
    assert.equal((await admin.request.post(url(parents[1])+'/followups',{headers:{Origin:origin},data:{event}})).status(),201);
    assert.equal((await admin.request.post(url(parents[1])+'/followups/events',{headers:{Origin:origin},data:event})).status(),201);
    const beforeArchiveDenials=await businessSnapshot();
    const archiveDenied=[
      ['PATCH',parents[0],{processStage:'恶意阶段'}],['PATCH',parents[0],{riskLevel:'high',processStage:'混合字段',event:null,accountType:'ADMIN_ACCOUNT'}],
      ['PATCH',parents[0],{riskLevel:'high',event:undefined}],['PATCH',parents[0],{expectedCompleteAt:null}],
      ['DELETE',parents[0],undefined],['DELETE',parents[1],undefined],
    ];
    for(const[method,id,data]of archiveDenied){const response=await regionClient.request.fetch(url(id)+'/followups',{method,headers:{Origin:origin},...(data===undefined?{}:{data})});assert.equal(response.status(),403,await response.text());}
    assert.deepEqual(await businessSnapshot(),beforeArchiveDenials,'archive 403 preserves every business row');
    assert.equal((await admin.request.patch(url(parents[1])+'/followups',{headers:{Origin:origin},data:{processStage:'管理员处理',riskLevel:'high'}})).status(),200);
    assert.equal((await admin.request.delete(url(parents[0])+'/followups',{headers:{Origin:origin}})).status(),200,'admin may delete a synthetic region-created archived followup');
    assert.equal((await admin.request.patch(url(parents[0]),{headers:{Origin:origin},data:{manualResolutionStatus:'reopened'}})).status(),200);
    for(const width of[1440,390,320])for(const accountId of['ADMIN','REGION_SUZHOU']){
      const ctx=await browser.newContext({viewport:{width,height:1000},isMobile:width<761,hasTouch:width<761});
      assert.equal((await ctx.request.post(`${origin}/api/auth/login`,{headers:{Origin:origin},data:{accountId,password}})).status(),200);
      const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(origin,{waitUntil:'domcontentloaded'});await page.locator('.current-year-linked-summary:not([aria-busy]) .summary-metric').first().waitFor({timeout:60000});
      const nav=page.locator(width<761?'.mobile-bottom-nav':'.side-nav nav');await nav.getByRole('button',{name:/本季度/}).first().click();await page.waitForLoadState('networkidle');
      const row=page.locator(width<761?'.mobile-reconciliation-card':'.local-table tbody tr').filter({hasText:'金额重复累计验收客户'}).first();await row.locator(width<761?'button':'.fill-button').first().click();await page.locator('.sales-modal').waitFor();
      const isAdmin=accountId==='ADMIN';assert.equal(await page.locator('.sales-modal').getByText('解决时间',{exact:true}).count(),isAdmin?1:0);assert.equal(await page.locator('.sales-modal').getByText('解决方案',{exact:true}).count(),isAdmin?1:0);assert.ok(await page.locator('.sales-modal').getByText('死账原因',{exact:true}).count());
      assert.equal(await page.locator('.local-table thead').getByText('解决时间',{exact:true}).count(),isAdmin?1:0);
      assert.equal(await page.locator('.local-table thead').getByText('解决方案',{exact:true}).count(),isAdmin?1:0);
      await page.screenshot({path:path.join(evidence,`fields-${accountId}-${width}.png`),fullPage:true});
      await page.locator('.sales-modal').getByRole('button',{name:/关闭/}).first().click();
      await page.evaluate(()=>{const create=URL.createObjectURL.bind(URL);URL.createObjectURL=blob=>{window.__reconciliationExportBlob=blob;return create(blob);};});
      await page.locator(width<761?'.mobile-reconciliation-export':'.toolbar-actions .export-button').click();
      const bytes=await page.evaluate(async()=>{const blob=window.__reconciliationExportBlob;if(!blob)throw new Error('XLSX export did not create a file Blob');return Array.from(new Uint8Array(await blob.arrayBuffer()));});
      const workbook=XLSX.read(Uint8Array.from(bytes),{type:'array'});
      const exported=XLSX.utils.sheet_to_json(workbook.Sheets['本季度对账明细'],{header:1});
      assert.equal(exported[0].includes('解决方案'),isAdmin);assert.equal(exported[0].includes('解决时间'),isAdmin);
      assert.ok(!exported[0].includes('manualResolutionStatus'));
      assert.equal(exported.some(row=>row.includes('管理员修改')),isAdmin);
      await nav.getByRole('button',{name:/未解决客户跟进/}).first().click();await page.getByRole('tab',{name:/待解决清单/}).waitFor();
      const cards=page.locator(width<761?'.uf-mobile-list':'.uf-table-wrap');
      assert.equal(await cards.getByRole('button',{name:'已解决',exact:true}).count()>0,isAdmin);assert.ok(await cards.getByRole('button',{name:'跟进填写',exact:true}).count()>0);assert.ok(await cards.getByRole('button',{name:'查看详情',exact:true}).count()>0);
      await page.getByRole('tab',{name:/已解决档案/}).click();await cards.getByRole('button',{name:'查看详情',exact:true}).first().waitFor();assert.equal(await cards.getByRole('button',{name:'撤销',exact:true}).count()>0,isAdmin);assert.equal(await cards.getByRole('button',{name:'跟进填写',exact:true}).count()>0,isAdmin);assert.ok(await cards.getByRole('button',{name:'查看详情',exact:true}).count()>0);
      await page.screenshot({path:path.join(evidence,`archive-${accountId}-${width}.png`),fullPage:true});
      await cards.getByRole('button',{name:'查看详情',exact:true}).first().click();await page.getByRole('dialog',{name:/详情/}).waitFor();
      assert.equal(await page.locator('.uf-detail-actions').getByRole('button',{name:'跟进填写',exact:true}).count()>0,isAdmin);
      await page.locator('.uf-detail').getByRole('button',{name:'关闭',exact:true}).first().click();
      await page.reload();await page.locator('.current-year-linked-summary:not([aria-busy]) .summary-metric').first().waitFor();
      await nav.getByRole('button',{name:/未解决客户跟进/}).first().click();await page.getByRole('tab',{name:/已解决档案/}).click();await cards.getByRole('button',{name:'查看详情',exact:true}).first().waitFor();
      assert.equal(await cards.getByRole('button',{name:'撤销',exact:true}).count()>0,isAdmin);
assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.equal((await ctx.request.delete(`${origin}/api/auth/me`,{headers:{Origin:origin}})).status(),200);
      const other=accountId==='ADMIN'?'REGION_SUZHOU':'ADMIN';assert.equal((await ctx.request.post(`${origin}/api/auth/login`,{headers:{Origin:origin},data:{accountId:other,password}})).status(),200);
      await page.reload();await page.locator('.current-year-linked-summary:not([aria-busy]) .summary-metric').first().waitFor();await nav.getByRole('button',{name:/未解决客户跟进/}).first().click();await page.getByRole('tab',{name:/已解决档案/}).click();await cards.getByRole('button',{name:'查看详情',exact:true}).first().waitFor();assert.equal(await cards.getByRole('button',{name:'撤销',exact:true}).count()>0,!isAdmin);
      assert.deepEqual(errors,[]);await ctx.close();
    }
    await writeFile(path.join(evidence,'admin-permissions-results.json'),JSON.stringify({denied:denied.length+regionalAccounts.slice(1).length*5+archiveDenied.length,roles:['ADMIN',...regionalAccounts],widths:[1440,390,320],originalFields:original.length,historicalGuardPreserved:true,ordinaryRegionWrites:true,adminWrites:true},null,2));
    for(const ctx of Object.values(contexts))await ctx.close();
  } finally {
    await browser?.close();
    if(server && server.exitCode===null) {
      if(process.platform==='win32'){const killer=spawn('taskkill',['/PID',String(server.pid),'/T','/F'],{stdio:'ignore'});await once(killer,'exit');}else{server.kill();await once(server,'exit');}
    }
    if(owned){await client.query('ROLLBACK');await client.query('DROP SCHEMA IF EXISTS recon CASCADE');}
    await client.end();
  }
});
