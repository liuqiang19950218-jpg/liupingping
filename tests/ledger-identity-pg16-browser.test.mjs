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

test('PG16 explicit invoice selection, actual HTTP save/verify and PC/phone acceptance', {skip:!database,timeout:600_000},async t=>{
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
    let before=await ledgerFingerprint();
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
    const resolve=async no=>(await post('resolve',{invoiceNumbers:[no]})).results[0];
    const verify=async(no,ids,amount,status=200,date='2025-02-10')=>post('verify',{invoiceNo:no,invoiceDate:date,amount,selectedRecordIds:ids},status);
    const legacy=await resolve(invoice);assert.equal(legacy.candidates.length,3);assert.equal(legacy.invoiceAmount,null);
    const all=legacy.candidates.map(row=>row.id),partial=legacy.candidates.filter(row=>row.invoiceAmount!=='1800.00').map(row=>row.id);
    assert.equal((await verify(invoice,all,'3600.00')).matchCount,3);results.push({case:'A',total:3600});
    assert.equal((await verify(invoice,partial,'1800.00')).matchCount,2);results.push({case:'B',total:1800});
    await verify(invoice,undefined,'3600.00',409);
    await add(historical,'LEGACY-EQUAL',900,'legacy-equal-1');await add(historical,'LEGACY-EQUAL',900,'legacy-equal-2');
    const equal=await resolve('LEGACY-EQUAL');assert.equal(equal.candidates.length,2);assert.notEqual(equal.candidates[0].id,equal.candidates[1].id);
    assert.equal((await verify('LEGACY-EQUAL',equal.candidates.map(row=>row.id),'1800.00')).matchCount,2);
    assert.equal((await verify('LEGACY-EQUAL',[equal.candidates[0].id],'900.00')).matchCount,1);results.push({case:'C/G',totals:[1800,900]});
    const four=await resolve('FOUR');assert.equal(four.candidates.length,4);
    for(let mask=1;mask<16;mask++){const chosen=four.candidates.filter((_,i)=>mask&(1<<i));assert.equal((await verify('FOUR',chosen.map(row=>row.id),String(chosen.length*100))).matchCount,chosen.length);}results.push({case:'D',combinations:15});
    await verify(invoice,[],'0.00',400);results.push({case:'E',rejected:true});
    await verify(invoice,all,'3599.00',409);
    await verify(invoice,['00000000-0000-4000-8000-000000000000'],'3600.00',409);
    await verify(invoice,[all[0],all[0]],'600.00',400);
    await verify(invoice,[four.candidates[0].id],'100.00',409);results.push({case:'F',rejected:true});
    const wrong=(await client.query('SELECT id::text FROM recon.ledger_verification_entries WHERE dataset_id=$1 LIMIT 1',[inactive])).rows[0].id;
    await verify('INDEPENDENT',[wrong],'999.00',409);
    const cross=await resolve('CROSS-FORMAT');assert.equal(cross.candidates.length,2);assert.equal((await verify('CROSS-FORMAT',cross.candidates.map(row=>row.id),'100.00')).matchCount,2);
    const ambiguous=await resolve('MULTIDATE');assert.equal(ambiguous.status,'ambiguous');assert.ok(ambiguous.candidates.length>1);
    const ambiguousIds=ambiguous.candidates.map(row=>row.id),ambiguousTotal=String(ambiguous.candidates.reduce((sum,row)=>sum+Number(row.invoiceAmount),0));
    assert.equal((await verify('MULTIDATE',ambiguousIds,ambiguousTotal,200,ambiguous.candidates[0].invoiceDate)).matched,true);
    assert.equal((await resolve('DOES-NOT-EXIST')).status,'not_found');
    assert.equal((await resolve('SUMMARY-ONLY')).candidates.length,1);
    const createBody={category:'transit',invoiceNo:invoice,invoiceDate:'2025-02-10',differenceAmount:'1800.00',differenceDescription:'选择保存测试',attachmentKeys:[],selectedRecordIds:partial};
    const saveURL=`${origin}/api/quarter/2026-Q2/reconciliations/${parents[0]}/difference-items`;
    const savedResponse=await context.request.post(saveURL,{headers:{Origin:origin},data:createBody});assert.equal(savedResponse.status(),201,await savedResponse.text());
    const savedItem=(await savedResponse.json()).item;assert.deepEqual(savedItem.ledgerSelection.recordIds,partial);
    const sameAmountOtherChoice=legacy.candidates.filter(row=>row.invoiceAmount==='1800.00').map(row=>row.id);
    const changed=await context.request.patch(`${saveURL}/${savedItem.id}`,{headers:{Origin:origin},data:{selectedRecordIds:sameAmountOtherChoice}});assert.equal(changed.status(),200,await changed.text());assert.deepEqual((await changed.json()).item.ledgerSelection.recordIds,sameAmountOtherChoice);
    const forged=await context.request.patch(`${saveURL}/${savedItem.id}`,{headers:{Origin:origin},data:{selectedRecordIds:[four.candidates[0].id]}});assert.equal(forged.status(),409,await forged.text());
    results.push({case:'H',crossDataset:true,inactiveRejected:true,ambiguousExplicitDate:true,savedSelectionReloaded:true});
    const getSaved=await context.request.get(saveURL);assert.deepEqual((await getSaved.json()).items.find(row=>row.id===savedItem.id).ledgerSelection.recordIds,sameAmountOtherChoice);
    await client.query('UPDATE recon.difference_items SET deleted_at=now() WHERE id=$1',[savedItem.id]);
    for(const entry of historicalItems) {
      const response=await context.request.patch(`${origin}/api/quarter/2026-Q2/reconciliations/${parents[1]}/difference-items/${entry.id}`,{headers:{Origin:origin},data:{category:entry.category,invoiceNo:entry.invoice_no,invoiceDate:entry.invoice_date,differenceAmount:entry.difference_amount,verificationStatus:'pending',differenceDescription:'隔离兼容复核'}});
      assert.equal(response.status(),200,await response.text());assert.equal((await response.json()).item.verificationStatus,'matched');
    }
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.difference_items WHERE reconciliation_id=$1 AND verification_status='matched'",[parents[1]])).rows[0].n,167);
    await writeFile(path.join(evidence,'progress.json'),JSON.stringify({stage:'API and 167 compatibility passed',actual:!!actual}));
    before=await ledgerFingerprint();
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
      const input=page.locator('input[placeholder="填写发票号码"]').first();
      await input.fill('LEGACY-EQUAL');await input.press('Tab');
      const equalPicker=page.getByRole('dialog',{name:'选择发票记录',exact:true});await equalPicker.waitFor();assert.equal(await equalPicker.getByRole('checkbox').count(),2);
      await equalPicker.getByRole('button',{name:'全选',exact:true}).click();await equalPicker.getByRole('status').filter({hasText:'1800.00'}).waitFor();await equalPicker.getByRole('button',{name:'确认选择',exact:true}).click();
      await page.locator('.difference-detail-drawer').getByRole('button',{name:'选择记录',exact:true}).first().click();
      await equalPicker.getByRole('checkbox').nth(1).uncheck();await equalPicker.getByRole('status').filter({hasText:'900.00'}).waitFor();await equalPicker.getByRole('button',{name:'确认选择',exact:true}).click();
      await page.waitForFunction(()=>Number(document.querySelector('.difference-detail-drawer input[type="number"]')?.value)===900);
      await input.evaluate((element,value)=>{const data=new DataTransfer();data.setData('text/plain',value);element.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));},invoice);
      const picker=page.getByRole('dialog',{name:'选择发票记录',exact:true});await picker.waitFor();
      assert.equal(await picker.getByRole('checkbox').count(),3);assert.equal(await picker.getByRole('button',{name:'确认选择',exact:true}).isDisabled(),true);
      assert.deepEqual(await picker.locator('.invoice-picker-amount').allTextContents(),['1800.00 元','1500.00 元','300.00 元']);
      await picker.getByRole('checkbox').nth(0).check();
      const chosenRequest=page.waitForRequest(request=>request.url().endsWith('/ledger/verify')&&request.method()==='POST'&&request.postDataJSON().invoiceNo===invoice&&request.postDataJSON().amount==='1800.00');
      await picker.getByRole('button',{name:'确认选择',exact:true}).click();
      assert.deepEqual((await chosenRequest).postDataJSON().selectedRecordIds,legacy.candidates.filter(row=>row.invoiceAmount==='1800.00').map(row=>row.id));
      await page.locator('.difference-detail-drawer').getByRole('button',{name:'选择记录',exact:true}).first().click();await picker.waitFor();
      assert.equal(await picker.getByRole('checkbox').nth(0).isChecked(),true);

      await picker.getByRole('button',{name:'全选',exact:true}).click();await picker.getByRole('status').filter({hasText:'3600.00'}).waitFor();
      await picker.getByRole('button',{name:'取消全选',exact:true}).click();assert.equal(await picker.getByRole('button',{name:'确认选择',exact:true}).isDisabled(),true);
      await picker.getByRole('button',{name:'全选',exact:true}).click();
      assert.ok(await picker.evaluate(el=>el.scrollWidth<=el.clientWidth));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:path.join(evidence,`picker-${width}.png`),fullPage:true});
      await picker.getByRole('button',{name:'确认选择',exact:true}).click();await picker.waitFor({state:'detached'});
      await page.waitForFunction(()=>Number(document.querySelector('.difference-detail-drawer input[type="number"]')?.value)===3600,null,{timeout:30_000});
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
      assert.equal(saved.invoice_no,invoice);assert.equal(Number(saved.difference_amount),3600);assert.equal(saved.verification_status,'matched');
      await writeFile(path.join(evidence,'progress.json'),JSON.stringify({stage:'browser saved',width}));
      await pageContext.close();
    }
    assert.deepEqual(await ledgerFingerprint(),before,'all raw ledger rows and amounts must remain byte-for-byte unchanged');
    assert.equal((await client.query('SELECT count(*)::int AS n FROM recon.ledger_verification_entries WHERE dataset_id=$1 AND invoice_no_normalized=$2',[historical,invoice])).rows[0].n,3);
    const preserved=await ledgerFingerprint();
    await writeFile(path.join(evidence,'results.json'),JSON.stringify({results,matched167:actual?'actual-private-snapshot':'synthetic-ci',before,after:preserved,widths:[1440,390,320]},null,2));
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
