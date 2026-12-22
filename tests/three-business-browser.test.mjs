import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import pg from "pg";
import { chromium } from "playwright";

const database = process.env.V3_THREE_BROWSER_DATABASE_URL;
const root = new URL("..", import.meta.url);
const password = "V3-test-only-2026!";
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test("three business fixes use real PG16 and real HTTP on PC and phones", {skip:!database, timeout:600_000}, async t => {
  const target = new URL(database);
  assert.equal(target.hostname,"127.0.0.1");
  assert.equal(target.pathname,"/v3_three_browser_test");
  assert.notEqual(target.port,"5432");
  const client = new pg.Client({connectionString:database});
  await client.connect();
  const servers = [];
  let browser;
  let seeded = false;
  const evidence = process.env.V3_THREE_EVIDENCE_DIR || path.join(os.tmpdir(),"v3-three-business-evidence");
  await mkdir(evidence,{recursive:true});
  try {
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.reconciliations")).rows[0].n,0,"dedicated empty browser database required");
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.auth_accounts")).rows[0].n,0,"no existing accounts may be touched");
    assert.ok(Number((await client.query("SHOW server_version_num")).rows[0].server_version_num)>=160000);
    await client.query("SELECT set_config('recon.actor_account_id','ADMIN',false)");
    seeded = true;
    const salt = randomBytes(16);
    const hash = `scrypt$16384$8$1$${salt.toString('base64url')}$${scryptSync(password,salt,64).toString('base64url')}`;
    await client.query("INSERT INTO recon.auth_accounts(account_id,account_name,account_type,region_name,password_hash) VALUES('ADMIN','合成管理员','ADMIN_ACCOUNT',null,$1),('REGION_SUZHOU','苏州','REGION_ACCOUNT','苏州',$1)",[hash]);
    const quarters = (await client.query("INSERT INTO recon.quarters(code,year,quarter,cutoff_date) VALUES('2026-Q1',2026,1,'2026-03-31'),('2026-Q2',2026,2,'2026-06-30') RETURNING id,code")).rows;
    const regions = (await client.query("INSERT INTO recon.regions(code,name) VALUES('TEST_SZ','苏州'),('TEST_NJ','南京') RETURNING id,name")).rows;
    const sets = (await client.query("INSERT INTO recon.account_sets(code,name) VALUES('TEST_A','测试账套甲'),('TEST_B','测试账套乙') RETURNING id,name")).rows;
    const q2 = quarters.find(q=>q.code==='2026-Q2').id;
    const ids = [];
    for(let index=0;index<6;index++) {
      const customer = (await client.query("INSERT INTO recon.customers(name,region_id) VALUES($1,$2) RETURNING id",[`隔离客户${index+1}`,regions[index<2?0:1].id])).rows[0].id;
      const row = (await client.query(`INSERT INTO recon.reconciliations(quarter_id,account_set_id,customer_id,company_receivable,customer_book_amount,reconciliation_difference,reconciliation_status,solution,solution_date,owner_name,financial_attention)
        VALUES($1,$2,$3,$4,0,$4,'未对清','等待医院处理',CASE WHEN $5::int=4 THEN null ELSE CURRENT_DATE-112 END,'测试销售',CASE WHEN $5::int=3 THEN '需财务复核' ELSE 'none' END) RETURNING id`,[q2,sets[index%2].id,customer,[100,200,-300,100000,500,600][index],index])).rows[0].id;
      ids.push(row);
      const followup = (await client.query("INSERT INTO recon.followup_items(reconciliation_id,process_stage,risk_level,expected_complete_at) VALUES($1,'待销售去医院处理','low',null) RETURNING id",[row])).rows[0].id;
      await client.query("INSERT INTO recon.followup_events(followup_item_id,event_type,content,occurred_at) VALUES($1,'follow_up','隔离跟进',CURRENT_DATE-$2::int)",[followup,index===5?0:1]);
    }
    const dataset = (await client.query("INSERT INTO recon.ledger_datasets(dataset_type,version,is_active,source_sha256,row_count) VALUES('HISTORICAL_BASE',1,true,'isolated-test',4) RETURNING id")).rows[0].id;
    for(let index=0;index<4;index++) await client.query("INSERT INTO recon.ledger_verification_entries(dataset_id,source_row_key,invoice_no_raw,invoice_no_normalized,invoice_date_raw,invoice_date,invoice_amount,source_payload) VALUES($1,$2,'IDENTICAL','IDENTICAL','20260510','2026-05-10',100,$3)",[dataset,`source-${index}`,{sourceOrdinal:index}]);
    await client.query("SELECT set_config('recon.actor_account_id','REGION_SUZHOU',false)");
    await client.query("INSERT INTO recon.difference_items(reconciliation_id,category,invoice_no,invoice_date,difference_amount,verification_status,created_by_account_id,data_source) VALUES($1,'transit','LEGACY','2026-04-01',100,'matched','REGION_SUZHOU','region_account_manual')",[ids[0]]);
    await client.query("SELECT set_config('recon.actor_account_id','ADMIN',false)");
    browser = await chromium.launch({headless:true,...(process.platform==='linux'?{args:['--no-sandbox']}: {})});
    const summaries = [];
    const builds = process.env.V3_THREE_BASELINE_ROOT ? [['before',process.env.V3_THREE_BASELINE_ROOT],['after',root]] : [['after',root]];
    for(const [phase,build] of builds) {
      const port = phase==='before'?27161:27162;
      const state = await mkdtemp(path.join(os.tmpdir(),'v3-three-browser-'));
      const server = spawn(process.execPath,["node_modules/wrangler/bin/wrangler.js","dev","--config","dist/server/wrangler.json","--ip","127.0.0.1","--port",String(port),"--persist-to",state,"--var",`DATABASE_URL:${database}`],{cwd:build,stdio:['ignore','pipe','pipe']});
      servers.push(server);
      let log='';server.stdout.on('data',c=>{log+=c;});server.stderr.on('data',c=>{log+=c;});
      const origin = `http://127.0.0.1:${port}`;
      const deadline=Date.now()+90_000;
      while(true) {
        if(server.exitCode!==null) throw new Error(log);
        if(log.includes('Ready on') && await fetch(origin).then(r=>r.ok).catch(()=>false)) break;
        if(Date.now()>deadline) throw new Error(log);
        await pause(250);
      }
      for(const width of [1440,390,320]) {
        const mobile=width<761;
        const context=await browser.newContext({viewport:{width,height:1000},isMobile:mobile,hasTouch:mobile});
        const login=await context.request.post(`${origin}/api/auth/login`,{headers:{Origin:origin},data:{accountId:'ADMIN',password}});
        assert.equal(login.status(),200,await login.text());
        if(phase==='after' && width===1440) {
          const imported=await context.request.post(`${origin}/api/quarter/2026-Q1/ledger/import`,{headers:{Origin:origin},data:{sourceFiles:[{sourceFileName:'isolated-only.xlsx',headers:['发票号','开票日期','本期应收'],rows:[['IMPORTED','2026-03-10',100],['IMPORTED','2026-03-10',100],['IMPORTED','2026-03-01',200]]}]}});
          assert.equal(imported.status(),201,await imported.text());
          assert.equal((await imported.json()).insertedRows,3);
          const importedRows=(await client.query("SELECT count(*)::int AS n,sum(invoice_amount)::text AS amount FROM recon.ledger_verification_entries WHERE invoice_no_normalized='IMPORTED'")).rows[0];
          assert.equal(importedRows.n,3);assert.equal(Number(importedRows.amount),400);
          const resolved=await context.request.post(`${origin}/api/quarter/2026-Q1/ledger/resolve`,{headers:{Origin:origin},data:{invoiceNumbers:['IMPORTED']}});
          assert.equal(resolved.status(),200,await resolved.text());
          assert.equal((await resolved.json()).results[0].invoiceDate,'2026-03-10');
        }
        const page=await context.newPage();
        const errors=[];page.on('pageerror',e=>errors.push(e.message));
        const writes=[];
        page.on('request',request=>{if(['POST','PATCH','DELETE'].includes(request.method()) && request.url().includes('/reconciliations/')) writes.push({method:request.method(),url:request.url(),body:request.postData()});});
        await page.goto(origin,{waitUntil:'domcontentloaded',timeout:60_000});
        await page.locator('.current-year-linked-summary:not([aria-busy]) .summary-metric').first().waitFor({timeout:60_000});
        const nav=async title=>{await page.locator(mobile?'.mobile-bottom-nav':'.side-nav nav').getByRole('button',{name:new RegExp(title)}).first().click();await pause(1200);};
        await nav('未解决客户跟进');
        await page.locator('.uf-region-metrics').waitFor({state:phase==='before'?'attached':'visible'});
        const metrics=await page.locator('.uf-region-metrics').innerText();
        await page.screenshot({path:path.join(evidence,`${phase}-${width}-followup.png`),fullPage:true});
        if(phase==='after') {
          assert.match(metrics,/超期客户数\s*4\b/);
          assert.match(metrics,/100,600/);
          assert.match(metrics,/平均超期天数\s*1/);
          assert.match(metrics,/高风险客户数\s*1/);
          const regionButtons=page.locator('.uf-region-body aside');
          await regionButtons.getByRole('button',{name:/^苏州/}).click();
          assert.match(await page.locator('.uf-region-metrics').innerText(),/超期客户数\s*2\b/);
          assert.match(await page.locator('.uf-region-metrics').innerText(),/高风险客户数\s*0/);
          await regionButtons.getByRole('button',{name:/^全部区域/}).click();
          await page.getByRole('tab',{name:/已解决档案/}).click();
          assert.ok((await page.locator(mobile?'.uf-mobile-list':'.uf-table-wrap').innerText()).includes('隔离客户5'));
          await page.getByRole('tab',{name:/待解决清单/}).click();
          await page.getByLabel('筛选看板季度',{exact:true}).selectOption('2026-Q1');
          await page.waitForFunction(()=>/超期客户数\s*0\b/.test(document.querySelector('.uf-region-metrics')?.innerText??''));
          await page.getByLabel('筛选看板季度',{exact:true}).selectOption('2026-Q2');
          await page.waitForFunction(()=>/超期客户数\s*4\b/.test(document.querySelector('.uf-region-metrics')?.innerText??''));
          const today=(await client.query("SELECT CURRENT_DATE::text AS day")).rows[0].day;
          const follow=await context.request.post(`${origin}/api/quarter/2026-Q2/reconciliations/${ids[0]}/followups/events`,{headers:{Origin:origin},data:{eventType:'follow_up',content:'再次跟进隔离验证',occurredAt:today}});
          assert.equal(follow.status(),201,await follow.text());
          await page.reload({waitUntil:'domcontentloaded'});await nav('未解决客户跟进');
          await page.waitForFunction(()=>/超期客户数\s*3\b/.test(document.querySelector('.uf-region-metrics')?.innerText??''));
          await client.query("UPDATE recon.followup_events e SET occurred_at=CURRENT_DATE-1 FROM recon.followup_items f WHERE e.followup_item_id=f.id AND f.reconciliation_id=$1",[ids[0]]);
          await page.reload({waitUntil:'domcontentloaded'});await nav('未解决客户跟进');
          await page.waitForFunction(()=>/超期客户数\s*4\b/.test(document.querySelector('.uf-region-metrics')?.innerText??''));
        }
        await nav('管理层驾驶舱');
        await page.getByText('未解决差额',{exact:true}).first().click();
        await page.locator('.cockpit-detail-table').first().waitFor();
        const cockpit=await page.locator('.cockpit-detail-table').first().innerText();
        const expectedDate=(await client.query("SELECT to_char(solution_date,'YYYY-MM-DD') AS day FROM recon.reconciliations WHERE id=$1",[ids[0]])).rows[0].day;
        if(phase==='after') assert.ok(cockpit.includes(expectedDate),cockpit);
        await page.screenshot({path:path.join(evidence,`${phase}-${width}-cockpit.png`),fullPage:true});
        await page.getByRole('button',{name:/关闭/}).first().click();
        await nav('本季度');
        await page.locator(mobile?'.mobile-reconciliation-card button':'.local-table .fill-button').first().click();
        await page.locator('.difference-summary-row').first().locator('button').click();
        const invoice=page.locator('input[placeholder="填写发票号码"]').first();
        // The form appears before its real detail GET completes. Wait for the
        // persisted invoice, including its id, before editing that record.
        await page.waitForFunction(()=>Boolean(document.querySelector('.difference-detail-drawer input[placeholder="填写发票号码"]')?.value));
        if(phase==='after') {
          let resolutions=0;
          const countResolution=request=>{if(request.url().endsWith('/ledger/resolve')) resolutions++;};
          page.on('request',countResolution);
          const originalDate=await page.locator('.difference-detail-drawer input[type="date"]').first().inputValue();
          await invoice.focus();await invoice.press('Tab');await pause(150);
          assert.equal(resolutions,0,"unchanged matched invoice blur preserves its stored key without aggregate backfill");
          assert.equal(await page.locator('.difference-detail-drawer input[type="date"]').first().inputValue(),originalDate);
          page.off('request',countResolution);
        }
        await invoice.fill('IDENTICAL');await invoice.press('Tab');
        const amount=page.locator('.difference-detail-drawer input[type="number"]').first();
        await page.waitForFunction(expected=>Number(document.querySelector('.difference-detail-drawer input[type="number"]')?.value)===expected,phase==='after'?400:100,{timeout:15_000}).catch(async error=>{
          await page.screenshot({path:path.join(evidence,`${phase}-${width}-invoice-failed.png`),fullPage:true});
          throw new Error(`${error.message}\n${await page.locator('.difference-detail-drawer').innerText()}\n${JSON.stringify(await page.locator('.difference-detail-drawer input').evaluateAll(inputs=>inputs.map(input=>({type:input.type,value:input.value}))))}`);
        });
        await page.screenshot({path:path.join(evidence,`${phase}-${width}-invoice.png`),fullPage:true});
        const invoiceAmount=await amount.inputValue();
        if(phase==='after') {
          await page.locator('.difference-detail-drawer textarea').first().fill(`隔离保存${width}`);
          if(!mobile) {
            await page.locator('.pc-difference-save').click();
            await page.waitForFunction(()=>!document.querySelector('.pc-difference-save').disabled);
          }
          await page.getByRole('button',{name:'关闭差额明细',exact:true}).click();
          if(!mobile) {
            await page.locator('.sales-modal').getByRole('button',{name:/关闭/}).first().click();
            await page.locator('.local-table .fill-button').first().click();
            await page.waitForFunction(()=>document.querySelector('.difference-summary-row')?.innerText.includes('1 笔'));
          }
          const solutionInput=page.locator('.sales-modal label').filter({hasText:'解决时间'}).locator('input');
          await solutionInput.fill('2026-09-02');
          await page.locator('.top-save-button').click();
          await page.locator('.sales-modal').waitFor({state:'detached',timeout:8_000}).catch(async error=>{
            await page.screenshot({path:path.join(evidence,`${phase}-${width}-save-failed.png`),fullPage:true});
            throw new Error(`${error.message}\n${await page.locator('.global-save-error-notification').innerText().catch(()=>page.locator('body').innerText())}\n${JSON.stringify(writes)}`);
          });
          const persisted=(await client.query("SELECT invoice_amount,verification_status FROM (SELECT difference_amount AS invoice_amount,verification_status FROM recon.difference_items WHERE reconciliation_id=$1 AND deleted_at IS NULL) x",[ids[0]])).rows[0];
          assert.equal(Number(persisted.invoice_amount),400);
          assert.equal(persisted.verification_status,'matched');
          await nav('管理层驾驶舱');
          await page.getByRole('button',{name:'刷新数据',exact:true}).click();
          await pause(1200);
          await page.getByText('未解决差额',{exact:true}).first().click();
          await page.waitForFunction(()=>document.querySelector('.cockpit-detail-table')?.innerText.includes('2026-09-02'));
          await page.screenshot({path:path.join(evidence,`${phase}-${width}-cockpit-after-save.png`),fullPage:true});
          await page.getByRole('button',{name:/关闭/}).first().click();
          await page.locator('.cockpit-filter label').filter({hasText:'区域'}).locator('select').selectOption('苏州');
          await page.locator('.cockpit-filter label').filter({hasText:'账套'}).locator('select').selectOption('测试账套甲');
          await pause(1000);
          await page.getByText('未解决差额',{exact:true}).first().click();
          const filtered=await page.locator('.cockpit-detail-table').first().innerText();
          assert.ok(filtered.includes('隔离客户1'));
          assert.ok(!filtered.includes('隔离客户2') && !filtered.includes('隔离客户3'),filtered);
          assert.ok(!writes.some(request=>request.method==='DELETE'),"editing and saving must preserve persisted item identities");
        }
        summaries.push({phase,width,metrics,invoiceAmount,cockpitSolutionDateShown:cockpit.includes(expectedDate),errors});
        assert.deepEqual(errors,[]);
        await context.close();
      }
    }
    await writeFile(path.join(evidence,'results.json'),JSON.stringify(summaries,null,2));
    t.diagnostic(`Real PG16/HTTP evidence: ${evidence}`);
  } finally {
    await browser?.close();
    for(const server of servers) {
      if(server.exitCode!==null) continue;
      if(process.platform==='win32') {const killer=spawn('taskkill',['/PID',String(server.pid),'/T','/F'],{stdio:'ignore'});await once(killer,'exit');}
      else {server.kill();await once(server,'exit');}
    }
    if(seeded) await client.query("TRUNCATE recon.auth_accounts,recon.reconciliations,recon.customers,recon.regions,recon.account_sets,recon.quarters,recon.ledger_datasets CASCADE");
    await client.end();
  }
});
