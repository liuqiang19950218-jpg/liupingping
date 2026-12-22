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
import { buildLedgerProvenance } from '../scripts/ledger-provenance.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const database=process.env.V3_INVOICE_IDENTITY_DATABASE_URL;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const invoice='25322000000066038610';
const fixture=buildLedgerProvenance({V3_LEGACY_LEDGER_KEYS:path.join(root,'tests/fixtures/ledger-source-keys.fixture.json'),V3_LEGACY_LEDGER_LOOKUP:path.join(root,'tests/fixtures/ledger-source-lookup.fixture.json')});
const legacyMetadata={canonical_surface:'union(pathA lookup YYYY-MM-DD, pathB keyset)',legacy_sha256_keys:fixture.keysSha256,legacy_sha256_lookup:fixture.lookupSha256};

test('PG16 source classification, actual HTTP save/verify and PC/phone acceptance', {skip:!database,timeout:600_000},async t=>{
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
    await client.query("INSERT INTO recon.auth_accounts(account_id,account_name,account_type,region_name,password_hash) VALUES('ADMIN','隔离管理员','ADMIN_ACCOUNT',null,$1),('REGION_SUZHOU','苏州','REGION_ACCOUNT','苏州',$1)",[hash]);
    const quarters=(await client.query("INSERT INTO recon.quarters(code,year,quarter,cutoff_date) VALUES('2026-Q1',2026,1,'2026-03-31'),('2026-Q2',2026,2,'2026-06-30') RETURNING id,code")).rows;
    const q1=quarters.find(row=>row.code==='2026-Q1').id,q2=quarters.find(row=>row.code==='2026-Q2').id;
    const region=(await client.query("INSERT INTO recon.regions(code,name) VALUES('IDENTITY_SZ','苏州') RETURNING id")).rows[0].id;
    const accountSet=(await client.query("INSERT INTO recon.account_sets(code,name) VALUES('IDENTITY_TEST','身份核验测试账套') RETURNING id")).rows[0].id;
    const parents=[];
    for(const name of ['金额重复累计验收客户','历史兼容隔离客户']) {
      const customer=(await client.query('INSERT INTO recon.customers(name,region_id) VALUES($1,$2) RETURNING id',[name,region])).rows[0].id;
      parents.push((await client.query("INSERT INTO recon.reconciliations(quarter_id,account_set_id,customer_id,company_receivable,customer_book_amount,reconciliation_difference,reconciliation_status,owner_name,solution,solution_date) VALUES($1,$2,$3,1800,0,1800,'未对清','测试销售','隔离验收',CURRENT_DATE) RETURNING id",[q2,accountSet,customer])).rows[0].id);
    }
    let datasetVersion=0;
    const dataset=async(type,quarter,active,metadata={})=>(await client.query('INSERT INTO recon.ledger_datasets(dataset_type,quarter_id,version,is_active,source_sha256,source_payload,row_count) VALUES($1,$2,$3,$4,$5,$6,0) RETURNING id',[type,quarter,++datasetVersion,active,`isolated-${randomBytes(8).toString('hex')}`,metadata])).rows[0].id;
    const historical=await dataset('HISTORICAL_BASE',null,true,legacyMetadata);
    const current=await dataset('CURRENT_YEAR_QUARTER',q2,true);
    const q1dataset=await dataset('CURRENT_YEAR_QUARTER',q1,true);
    const inactive=await dataset('HISTORICAL_BASE',null,false);
    const add=async(ds,no,amount,key,payload={},date='2025-02-10')=>client.query('INSERT INTO recon.ledger_verification_entries(dataset_id,source_row_key,invoice_no_raw,invoice_no_normalized,invoice_date_raw,invoice_date,invoice_amount,source_payload) VALUES($1,$2,$3,$3,$4,$5,$6,$7)',[ds,key,no,date.replaceAll('-',''),date,amount,payload]);
    for(const raw of JSON.parse(await readFile(path.join(root,'tests/fixtures/ledger-source-keys.fixture.json'),'utf8'))) {
      const [no,day,amount]=raw.split('|');await add(historical,no,amount,raw,{},`${day.slice(0,4)}-${day.slice(4,6)}-${day.slice(6)}`);
    }
    const lookup=JSON.parse(await readFile(path.join(root,'tests/fixtures/ledger-source-lookup.fixture.json'),'utf8'));
    for(const [no,value] of Object.entries(lookup)) for(const date of value.dates) {
      const key=`${no}|${date.replaceAll('-','')}|${value.amount.toFixed(2)}`;
      if(!(await client.query('SELECT 1 FROM recon.ledger_verification_entries WHERE dataset_id=$1 AND source_row_key=$2',[historical,key])).rowCount) await add(historical,no,value.amount,key,{},date);
    }
    for(const [index,amount] of [300,1500,1800].entries()) await add(current,'INDEPENDENT',amount,`independent-${index}`,{sourceOrdinal:index});
    for(const [index,amount] of [300,1500,2000].entries()) await add(current,'THREE',amount,`three-${index}`,{sourceOrdinal:index});
    for(let index=0;index<4;index++) await add(current,'FOUR',100,`four-${index}`,{sourceOrdinal:index});
    const knownSource=row=>({sourceFileSha256:'a'.repeat(64),sourceSheet:'真实独立行',sourceRowNumber:row,sourceOrdinal:row});
    await add(current,'CROSS-FORMAT',50,'unknown-format-link',knownSource(9));
    await add(current,'EQUAL',300,'equal-1',knownSource(1));await add(current,'EQUAL',300,'equal-2',knownSource(2));
    await add(current,'REUSED',300,'reused-1',knownSource(3));await add(current,'REUSED',1500,'reused-2',knownSource(4));
    // A second historical version may be inactive; an active quarterly dataset
    // with reliable references proves cross-dataset identity without content DISTINCT.
    await add(q1dataset,'INDEPENDENT',999,'wrong-quarter');await add(inactive,'INDEPENDENT',999,'inactive');
    await client.query("SELECT set_config('recon.actor_account_id','REGION_SUZHOU',false)");
    const item=(await client.query("INSERT INTO recon.difference_items(reconciliation_id,category,invoice_no,invoice_date,difference_amount,verification_status,created_by_account_id,data_source) VALUES($1,'transit','LEGACY','2025-01-01',100,'matched','REGION_SUZHOU','region_account_manual') RETURNING id",[parents[0]])).rows[0].id;
    // Actual private snapshot is optional on CI, mandatory in local delivery.
    const actual=process.env.V3_MATCHED167_SNAPSHOT ? JSON.parse(await readFile(process.env.V3_MATCHED167_SNAPSHOT,'utf8')) : null;
    const compatibility=actual ?? Array.from({length:167},(_,index)=>({category:'transit',invoice_no:`HISTORY-${index}`,invoice_date:'2025-01-01',difference_amount:'12.34'}));
    assert.equal(compatibility.length,167);
    const historicalItems=[];
    for(const entry of compatibility) historicalItems.push({ ...entry, id:(await client.query("INSERT INTO recon.difference_items(reconciliation_id,category,invoice_no,invoice_date,difference_amount,verification_status,created_by_account_id,data_source) VALUES($1,$2,$3,$4,$5,'matched','REGION_SUZHOU','region_account_manual') RETURNING id",[parents[1],entry.category,entry.invoice_no,entry.invoice_date,entry.difference_amount])).rows[0].id });
    await client.query("SELECT set_config('recon.actor_account_id','ADMIN',false)");
    const ledgerFingerprint=async()=>(await client.query("SELECT count(*)::int AS n,sum(invoice_amount)::text AS amount,md5(string_agg(row_to_json(e)::text,'' ORDER BY id)) AS content FROM recon.ledger_verification_entries e")).rows[0];
    const before=await ledgerFingerprint();
    const state=await mkdtemp(path.join(os.tmpdir(),'v3-identity-worker-'));
    const port=27163,origin=`http://127.0.0.1:${port}`;
    server=spawn(process.execPath,['node_modules/wrangler/bin/wrangler.js','dev','--config','dist/server/wrangler.json','--ip','127.0.0.1','--port',String(port),'--persist-to',state,'--var',`DATABASE_URL:${database}`],{cwd:root,stdio:['ignore','pipe','pipe']});
    let log='';server.stdout.on('data',value=>{log+=value;});server.stderr.on('data',value=>{log+=value;});
    const deadline=Date.now()+90_000;
    while(!log.includes('Ready on') || !await fetch(`${origin}/api/version`).then(r=>r.ok).catch(()=>false)) {
      if(server.exitCode!==null || Date.now()>deadline) throw new Error(`Worker readiness failed: ${log}`);
      await pause(250);
    }
    browser=await chromium.launch({headless:true,...(process.platform==='linux'?{args:['--no-sandbox']}: {})});
    const context=await browser.newContext();
    const login=await context.request.post(`${origin}/api/auth/login`,{headers:{Origin:origin},data:{accountId:'ADMIN',password}});
    assert.equal(login.status(),200,await login.text());
    const post=async(endpoint,data,status=200)=>{
      const response=await context.request.post(`${origin}/api/quarter/2026-Q2/ledger/${endpoint}`,{headers:{Origin:origin},data});
      assert.equal(response.status(),status,await response.text());return response.json();
    };
    const results=[];
    for(const [no,total,count] of [[invoice,1800,2],['INDEPENDENT',3600,3],['COMBINATION',90,2],['EQUAL',600,2],['THREE',3800,3],['FOUR',400,4],['REUSED',1800,2],['INTERSECTION',50,1]]) {
      const resolved=await post('resolve',{invoiceNumbers:[no]});
      assert.equal(Number(resolved.results[0].invoiceAmount),total,JSON.stringify(resolved));
      const verified=await post('verify',{invoiceNo:no,invoiceDate:'2025-02-10',amount:total});
      assert.equal(verified.matched,true);assert.equal(verified.matchCount,count);
      assert.equal((await post('verify',{invoiceNo:no,invoiceDate:'2025-02-10',amount:total+1})).matched,false);
      results.push({invoice:no,total,count});
    }
    assert.equal((await post('verify',{invoiceNo:invoice,invoiceDate:'2025-02-10',amount:3600})).matched,false);
    const ambiguous=await post('resolve',{invoiceNumbers:['MULTIDATE']});assert.equal(ambiguous.results[0].status,'ambiguous');assert.equal(ambiguous.results[0].invoiceDate,null);
    const missing=await post('resolve',{invoiceNumbers:['DOES-NOT-EXIST']});assert.equal(missing.results[0].status,'not_found');
    assert.equal((await post('resolve',{invoiceNumbers:['SUMMARY-ONLY']},409)).code,'LEDGER_SOURCE_AMBIGUOUS');
    assert.equal((await post('resolve',{invoiceNumbers:['CROSS-FORMAT']},409)).code,'LEDGER_SOURCE_AMBIGUOUS');
    for(const entry of historicalItems) {
      const response=await context.request.patch(`${origin}/api/quarter/2026-Q2/reconciliations/${parents[1]}/difference-items/${entry.id}`,{headers:{Origin:origin},data:{category:entry.category,invoiceNo:entry.invoice_no,invoiceDate:entry.invoice_date,differenceAmount:entry.difference_amount,verificationStatus:'pending',differenceDescription:'隔离兼容复核'}});
      assert.equal(response.status(),200,await response.text());assert.equal((await response.json()).item.verificationStatus,'matched');
    }
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.difference_items WHERE reconciliation_id=$1 AND verification_status='matched'",[parents[1]])).rows[0].n,167);
    await writeFile(path.join(evidence,'progress.json'),JSON.stringify({stage:'API and 167 compatibility passed',actual:!!actual}));
    await context.close();
    for(const width of [1440,390,320]) {
      await client.query("UPDATE recon.difference_items SET invoice_no='LEGACY',invoice_date='2025-01-01',difference_amount=100,verification_status='matched' WHERE id=$1",[item]);
      const mobile=width<761;
      const pageContext=await browser.newContext({viewport:{width,height:1000},isMobile:mobile,hasTouch:mobile});
      const auth=await pageContext.request.post(`${origin}/api/auth/login`,{headers:{Origin:origin},data:{accountId:'ADMIN',password}});assert.equal(auth.status(),200);
      const page=await pageContext.newPage();await page.goto(origin,{waitUntil:'domcontentloaded',timeout:60_000});
      await page.locator('.current-year-linked-summary:not([aria-busy]) .summary-metric').first().waitFor({timeout:60_000});
      await page.locator(mobile?'.mobile-bottom-nav':'.side-nav nav').getByRole('button',{name:/本季度/}).first().click();
      const targetRow=page.locator(mobile?'.mobile-reconciliation-card':'.local-table tbody tr').filter({hasText:'金额重复累计验收客户'}).first();
      await targetRow.waitFor({state:'visible'});
      // Initial quarter selection triggers a second read; finish both reads
      // before opening a form whose loaded item identities must stay stable.
      await page.waitForLoadState('networkidle',{timeout:60_000});
      const detailReady=page.waitForResponse(response=>response.request().method()==='GET' && response.url().includes(`/reconciliations/${parents[0]}/difference-items`) && response.status()===200);
      await targetRow.locator(mobile?'button':'.fill-button').first().click();
      await detailReady;
      await page.locator('.difference-summary-row').first().locator('button').click();
      await page.waitForFunction(()=>document.querySelector('.difference-detail-drawer input[placeholder="填写发票号码"]')?.value==='LEGACY');
      const input=page.locator('input[placeholder="填写发票号码"]').first();await input.fill(invoice);await input.press('Tab');
      await page.waitForFunction(()=>Number(document.querySelector('.difference-detail-drawer input[type="number"]')?.value)===1800,null,{timeout:30_000});
      await page.waitForFunction(()=>document.querySelector('.difference-detail-drawer')?.innerText.includes('往来明细核验：正确'),null,{timeout:30_000});
      await page.screenshot({path:path.join(evidence,`invoice-${width}.png`),fullPage:true});
      await page.locator('.difference-detail-drawer textarea').first().fill(`来源身份修复验收${width}`);
      if(!mobile){
        const accepted=page.waitForResponse(response=>response.request().method()==='PATCH' && response.url().includes(`/difference-items/${item}`));
        await page.locator('.pc-difference-save').click();
        const response=await accepted.catch(async error=>{await page.screenshot({path:path.join(evidence,`category-save-failed-${width}.png`),fullPage:true});throw new Error(`${error.message}\n${await page.locator('body').innerText()}`);});assert.equal(response.status(),200,await response.text());assert.equal((await response.json()).item.invoiceNo,invoice);
        await page.waitForFunction(()=>!document.querySelector('.pc-difference-save').disabled);
      }
      await page.getByRole('button',{name:'关闭差额明细',exact:true}).click();
      if(!mobile) {
        await page.locator('.sales-modal').getByRole('button',{name:/关闭/}).first().click();
        const loaded=page.waitForResponse(response=>response.request().method()==='GET' && response.url().includes(`/reconciliations/${parents[0]}/difference-items`) && response.status()===200);
        await targetRow.locator('.fill-button').first().click();
        await loaded;
        await page.waitForFunction(()=>document.querySelector('.difference-summary-row')?.innerText.includes('1 笔'));
      }
      await page.locator('.top-save-button').click();await page.locator('.sales-modal').waitFor({state:'detached',timeout:15_000}).catch(async error=>{await page.screenshot({path:path.join(evidence,`save-failed-${width}.png`),fullPage:true});throw new Error(`${error.message}\n${await page.locator('body').innerText()}`);});
      const saved=(await client.query('SELECT invoice_no,difference_amount,verification_status FROM recon.difference_items WHERE id=$1',[item])).rows[0];
      assert.equal(saved.invoice_no,invoice);assert.equal(Number(saved.difference_amount),1800);assert.equal(saved.verification_status,'matched');
      await writeFile(path.join(evidence,'progress.json'),JSON.stringify({stage:'browser saved',width}));
      await pageContext.close();
    }
    assert.deepEqual(await ledgerFingerprint(),before,'all raw ledger rows and amounts must remain byte-for-byte unchanged');
    assert.equal((await client.query('SELECT count(*)::int AS n FROM recon.ledger_verification_entries WHERE dataset_id=$1 AND invoice_no_normalized=$2',[historical,invoice])).rows[0].n,3);
    const preserved = await ledgerFingerprint();
    await client.query('UPDATE recon.ledger_datasets SET is_active=false WHERE id=$1',[current]);
    const summaryReference=await dataset('CURRENT_YEAR_QUARTER',q2,true,legacyMetadata);
    await add(summaryReference,invoice,1800,`${invoice}|20250210|1800.00`);
    const summaryBefore=await ledgerFingerprint();
    const repeatContext=await browser.newContext();
    assert.equal((await repeatContext.request.post(`${origin}/api/auth/login`,{headers:{Origin:origin},data:{accountId:'ADMIN',password}})).status(),200);
    const repeatVerify=await repeatContext.request.post(`${origin}/api/quarter/2026-Q2/ledger/verify`,{data:{invoiceNo:invoice,invoiceDate:'2025-02-10',amount:1800}});
    assert.equal(repeatVerify.status(),200,await repeatVerify.text());assert.equal((await repeatVerify.json()).matchCount,2);
    assert.deepEqual(await ledgerFingerprint(),summaryBefore);
    await client.query('UPDATE recon.ledger_datasets SET is_active=false WHERE id=ANY($1::uuid[])',[[historical,summaryReference]]);
    await client.query('UPDATE recon.ledger_datasets SET is_active=true WHERE id=$1',[current]);
    const newHistorical=await dataset('HISTORICAL_BASE',null,true);
    await add(newHistorical,'REUSED',300,'same-source-reference',knownSource(3));
    await add(newHistorical,'UNKNOWN-CROSS',10,'unknown-1');await add(current,'UNKNOWN-CROSS',20,'unknown-2');
    await add(newHistorical,'CONFLICT',100,'conflict-1',knownSource(10));await add(current,'CONFLICT',101,'conflict-2',knownSource(10));
    const reusedBefore=await ledgerFingerprint();
    const reused=await repeatContext.request.post(`${origin}/api/quarter/2026-Q2/ledger/verify`,{data:{invoiceNo:'REUSED',invoiceDate:'2025-02-10',amount:1800}});
    assert.equal(reused.status(),200,await reused.text());assert.equal((await reused.json()).matchCount,2);
    for(const no of ['UNKNOWN-CROSS','CONFLICT']) {
      const unsafe=await repeatContext.request.post(`${origin}/api/quarter/2026-Q2/ledger/resolve`,{data:{invoiceNumbers:[no]}});
      assert.equal(unsafe.status(),409,await unsafe.text());assert.equal((await unsafe.json()).code,'LEDGER_SOURCE_AMBIGUOUS');
    }
    assert.deepEqual(await ledgerFingerprint(),reusedBefore);
    let formalSnapshotVerified=false;
    if(process.env.V3_FORMAL_INVOICE_SNAPSHOT) {
      const snapshot=JSON.parse(await readFile(process.env.V3_FORMAL_INVOICE_SNAPSHOT,'utf8'));
      assert.equal(snapshot.invoice,invoice);assert.equal(snapshot.all_matching_records.length,3);
      await client.query('UPDATE recon.ledger_datasets SET is_active=false WHERE id=ANY($1::uuid[])',[[newHistorical,current]]);
      const actualDataset=await dataset('HISTORICAL_BASE',null,true,snapshot.all_matching_records[0].dataset_source_payload);
      for(const entry of snapshot.all_matching_records) await add(actualDataset,entry.invoice_no,entry.invoice_amount,entry.source_row_key,entry.source_payload,entry.invoice_date);
      const actualBefore=await ledgerFingerprint();
      const actualResolve=await repeatContext.request.post(`${origin}/api/quarter/2026-Q2/ledger/resolve`,{data:{invoiceNumbers:[invoice]}});
      assert.equal(actualResolve.status(),200,await actualResolve.text());assert.equal(Number((await actualResolve.json()).results[0].invoiceAmount),1800);
      const actualVerify=await repeatContext.request.post(`${origin}/api/quarter/2026-Q2/ledger/verify`,{data:{invoiceNo:invoice,invoiceDate:'2025-02-10',amount:1800}});
      assert.equal(actualVerify.status(),200,await actualVerify.text());assert.equal((await actualVerify.json()).matchCount,2);
      assert.deepEqual(await ledgerFingerprint(),actualBefore);
      formalSnapshotVerified=true;
    }
    await repeatContext.close();
    await writeFile(path.join(evidence,'results.json'),JSON.stringify({results,formalSnapshotVerified,matched167:actual?'actual-private-snapshot':'synthetic-ci',before,after:preserved,summaryReferencePreserved:true,crossDatasetReferencePreserved:true,widths:[1440,390,320]},null,2));
    t.diagnostic(`PG16 + HTTP + browser evidence: ${evidence}`);
  } finally {
    await browser?.close();
    if(server && server.exitCode===null) {
      if(process.platform==='win32'){const killer=spawn('taskkill',['/PID',String(server.pid),'/T','/F'],{stdio:'ignore'});await once(killer,'exit');}else{server.kill();await once(server,'exit');}
    }
    if(owned){await client.query('ROLLBACK');await client.query('DROP SCHEMA IF EXISTS recon CASCADE');}
    await client.end();
  }
});
