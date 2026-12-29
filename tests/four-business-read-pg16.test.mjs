import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";
import pg from "pg";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const path = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      if (existsSync(path + ".ts")) return { url: pathToFileURL(path + ".ts").href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".ts")) return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
    return next(url, context);
  },
});

const url = process.env.V3_BUSINESS_READ_TEST_DATABASE_URL;
test("PG16 missing status uses original balance rule, keeps Q1, isolates regions and feeds Q2 cockpit", { skip: !url }, async () => {
  assert.match(new URL(url).pathname, /test/i, "requires explicitly isolated test database");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  let created = false;
  try {
    assert.equal((await client.query("SELECT to_regnamespace('recon') AS schema")).rows[0].schema, null);
    await client.query("CREATE SCHEMA recon"); created = true;
    await client.query(`
      CREATE TABLE recon.quarters(id text, code text);
      CREATE TABLE recon.account_sets(id text, name text);
      CREATE TABLE recon.regions(id text, name text);
      CREATE TABLE recon.customers(id text, name text, region_id text);
      CREATE TABLE recon.reconciliations(
        id text, source_row_key text, source_payload jsonb, created_at timestamptz,
        quarter_id text, account_set_id text, customer_id text,
        company_receivable numeric, customer_book_amount numeric, reconciliation_difference numeric,
        reconciliation_status text, bad_debt_amount numeric, bad_debt_reason text,
        adjustment_amount numeric, adjustment_reason text, solution text, solution_date date,
        owner_id text, owner_name text, manual_resolution_status text, financial_attention text);
      CREATE TABLE recon.material_status(reconciliation_id text, deleted_at timestamptz, material_type text, raw_value text, provided boolean);
      CREATE TABLE recon.followup_items(id text, reconciliation_id text, deleted_at timestamptz);
      CREATE TABLE recon.followup_events(followup_item_id text, occurred_at timestamptz);
      CREATE TABLE recon.difference_items(reconciliation_id text, category text, invoice_no text, difference_amount numeric, deleted_at timestamptz);
      INSERT INTO recon.quarters VALUES('q1','2026-Q1'),('q2','2026-Q2');
      INSERT INTO recon.account_sets VALUES('a','账套');
      INSERT INTO recon.regions VALUES('sz','苏州'),('nj','南京');
      INSERT INTO recon.customers VALUES('c1','客户甲','sz'),('c2','客户乙','nj');
    `);
    const fixtures = [
      ["legacy","q1","c1","100","10","已对清"],
      ["blank","q2","c1","100",null,null],
      ["zero","q2","c1","0","0",null],
      ["partial","q2","c1","100","50",null],
      ["explained","q2","c1","100","50",null],
      ["other-region","q2","c2","100","100",null],
    ];
    for (const [id, quarter, customer, company, book, status] of fixtures) await client.query(
      "INSERT INTO recon.reconciliations(id,quarter_id,customer_id,account_set_id,company_receivable,customer_book_amount,reconciliation_difference,reconciliation_status,source_payload,created_at) VALUES($1,$2,$3,'a',$4,$5,$4::numeric-$5::numeric,$6,'{}',now())",
      [id, quarter, customer, company, book, status],
    );
    await client.query(`INSERT INTO recon.difference_items VALUES
      ('explained','transit','I1',30,null),
      ('explained','other_without_invoice',null,20,null),
      ('partial','transit','',50,null),
      ('partial','transit','deleted',50,now())`);
    await client.query(`
      CREATE TABLE recon.ledger_datasets(id text, dataset_type text, quarter_id text, is_active boolean, source_payload jsonb DEFAULT '{}', source_file_name text, imported_at timestamptz DEFAULT now());
      CREATE TABLE recon.ledger_verification_entries(id uuid DEFAULT gen_random_uuid(), source_row_key text, dataset_id text, invoice_no_normalized text, invoice_date date, invoice_amount numeric, source_payload jsonb DEFAULT '{}');
      INSERT INTO recon.ledger_datasets(id,dataset_type,quarter_id,is_active) VALUES('h','HISTORICAL_BASE',null,true),('q2','CURRENT_YEAR_QUARTER','q2',true),('q1','CURRENT_YEAR_QUARTER','q1',true),('old','HISTORICAL_BASE',null,false);
      INSERT INTO recon.ledger_verification_entries(dataset_id,invoice_no_normalized,invoice_date,invoice_amount,source_payload) VALUES
        ('h','A','2026-04-02',100,'{"sourceOrdinal":0}'),('h','A','2026-04-01',50,'{"sourceOrdinal":1}'),
        ('q2','A','2026-04-02',100,'{"sourceOrdinal":0}'),
        ('q1','A','2026-01-01',900,'{"sourceOrdinal":0}'),('old','A','2020-01-01',999,'{"sourceOrdinal":0}'),
        ('q2','SINGLE','2026-05-01',12.34,'{"sourceOrdinal":1}'),
        ('q2','SIGNED','2026-05-01',100,'{"sourceOrdinal":2}'),('q2','SIGNED','2026-05-02',-20,'{"sourceOrdinal":3}');
    `);
    const { resolveLedgerInvoices, verifyLedgerInvoice } = await import("../lib/server/ledger/ledger.ts");
    const cases = [
      { no: "001", amounts: [1000, 2000], total: 3000 },
      { no: "002", amounts: [500, 800, 700], total: 2000 },
      { no: "003", amounts: [100, 200, 300, 400], total: 1000 },
      { no: "IDENTICAL", amounts: [100, 100, 100, 100], total: 400 },
      { no: "MIXED", amounts: [100, -20, 30, 40], total: 150 },
    ];
    for (const entry of cases) {
      for (const [index, amount] of entry.amounts.entries()) {
        const day = entry.no === "MIXED" && index > 0 ? "2026-05-01" : "2026-05-10";
        await client.query("INSERT INTO recon.ledger_verification_entries(dataset_id,invoice_no_normalized,invoice_date,invoice_amount,source_payload) VALUES('q2',$1,$2,$3,$4)", [entry.no, day, amount, {sourceOrdinal:index}]);
      }
      const [resolvedInvoice] = await resolveLedgerInvoices(client,"2026-Q2",[entry.no]);
      assert.equal(resolvedInvoice.invoiceDate,null);
      assert.equal(resolvedInvoice.candidates.length,entry.amounts.length);
      assert.equal(resolvedInvoice.invoiceAmount,null);
      const selectedRecordIds=resolvedInvoice.candidates.map(row=>row.id);
      const verification = await verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:entry.no,invoiceDate:"2026-05-10",amount:entry.total,selectedRecordIds});
      assert.equal(verification.matched,true);
      assert.equal(verification.matchCount,entry.amounts.length);
      await assert.rejects(verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:entry.no,invoiceDate:"2026-05-10",amount:entry.total+1,selectedRecordIds}),error=>error.status===409);
    }
    assert.equal((await verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:"MISSING",invoiceDate:"2026-05-10",amount:1})).matched,false);
    await assert.rejects(verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:"MIXED",invoiceDate:"2026-05-01",amount:150}),error=>error.status===409);
    await client.query("INSERT INTO recon.ledger_verification_entries(dataset_id,invoice_no_normalized,invoice_date,invoice_amount) VALUES('h','NO-ORDER','2026-05-10',100),('h','NO-ORDER','2026-05-01',200)");
    const [unknownOrder] = await resolveLedgerInvoices(client,"2026-Q2",["NO-ORDER"]);
    assert.equal(unknownOrder.status,"ambiguous");
    assert.equal(unknownOrder.invoiceDate,null,"legacy source order cannot be invented");
    assert.equal(unknownOrder.invoiceAmount,null);
    await client.query("INSERT INTO recon.ledger_verification_entries(dataset_id,invoice_no_normalized,invoice_date,invoice_amount,source_payload) VALUES('h','CROSS-ORDER','2026-05-10',100,'{\"sourceOrdinal\":0}'),('q2','CROSS-ORDER','2026-05-01',200,'{\"sourceOrdinal\":0}')");
    await client.query("UPDATE recon.ledger_verification_entries SET source_payload=source_payload || jsonb_build_object('sourceFileSha256',repeat('a',64),'sourceSheet',dataset_id,'sourceRowNumber',id) WHERE invoice_no_normalized='CROSS-ORDER'");
    const [crossOrder] = await resolveLedgerInvoices(client,"2026-Q2",["CROSS-ORDER"]);
    assert.equal(crossOrder.status,"ambiguous","dataset import time is not original source order");
    assert.equal(crossOrder.invoiceAmount,null);
    await client.query("DELETE FROM recon.ledger_verification_entries WHERE invoice_no_normalized=ANY($1::text[])", [[...cases.map(row=>row.no),"NO-ORDER","CROSS-ORDER"]]);
    await client.query("UPDATE recon.ledger_verification_entries SET source_payload=source_payload || jsonb_build_object('sourceFileSha256',repeat('a',64),'sourceSheet',dataset_id,'sourceRowNumber',id) WHERE invoice_no_normalized IN ('A','CROSS-ORDER')");
    const resolved = await resolveLedgerInvoices(client, "2026-Q2", ["A","SINGLE","SIGNED","MISSING"]);
    assert.deepEqual(resolved.map(row => [row.status,row.invoiceDate,Number(row.invoiceAmount)]), [
      ["ambiguous",null,0],["resolved","2026-05-01",12.34],
      ["ambiguous",null,0],["not_found",null,0],
    ]);
    assert.equal((await verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:"A",invoiceDate:"2026-04-02",amount:"250",selectedRecordIds:resolved[0].candidates.map(row=>row.id)})).matched,true);
    assert.equal((await verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:"SINGLE",invoiceDate:"2026-05-01",amount:"12.34"})).matched,true);
    await assert.rejects(verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:"A",invoiceDate:"2026-04-02",amount:"100"}),error=>error.status===409);
    await assert.rejects(verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:"A",invoiceDate:"2026-04-02",amount:"150"}),error=>error.status===409);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.ledger_verification_entries")).rows[0].n,8);

    await client.query(`
      CREATE TABLE recon.auth_accounts(account_id text,account_type text,region_name text,active boolean);
      CREATE TABLE recon.auth_sessions(id text,account_id text,revoked_at timestamptz,expires_at timestamptz);
      INSERT INTO recon.auth_accounts VALUES('REGION_SUZHOU','REGION_ACCOUNT','苏州',true);
      INSERT INTO recon.auth_sessions VALUES('session','REGION_SUZHOU',null,now()+interval '1 day');
      ALTER TABLE recon.difference_items
        ADD id text DEFAULT gen_random_uuid()::text,
        ADD invoice_date date,
        ADD difference_description text,
        ADD verification_status text,
        ADD attachment_keys jsonb DEFAULT '[]',
        ADD created_by_account_id text,
        ADD data_source text,
        ADD source_payload jsonb DEFAULT '{}',
        ADD updated_at timestamptz,
        ADD version int DEFAULT 1;
    `);
    const { updateDifferenceItem, createDifferenceItem } = await import("../lib/server/recon/write.ts");
    const auth={accountId:"REGION_SUZHOU",accountType:"REGION_ACCOUNT",regionScope:{kind:"SELECTED",regions:["苏州"]},sessionId:"session"};
    for(let index=0;index<20;index++){
      await client.query("INSERT INTO recon.difference_items(id,reconciliation_id,category,invoice_no,invoice_date,difference_amount,verification_status) VALUES($1,'explained','transit','A','2026-04-02',100,'matched')",["legacy-"+index]);
      const result=await updateDifferenceItem(auth,"2026-Q2","explained","legacy-"+index,{
        invoiceNo:"A",invoiceDate:"2026-04-02",differenceAmount:100,verificationStatus:"matched",differenceDescription:"compatibility-"+index,
      });
      assert.equal(result.verificationStatus,"matched");
      for(const patch of [{invoiceNo:"MISSING"},{invoiceDate:"2026-04-03"},{differenceAmount:"101.00"}]){
        await assert.rejects(updateDifferenceItem(auth,"2026-Q2","explained","legacy-"+index,patch),error=>error.status===409);
      }
    }
    const createBody={category:"transit",invoiceNo:"A",invoiceDate:"2026-04-02",differenceAmount:"100.00"};
    await assert.rejects(createDifferenceItem(auth,"2026-Q2","explained",createBody),error=>error.status===409);
    assert.equal((await createDifferenceItem(auth,"2026-Q2","explained",{...createBody,invoiceDate:"2026-04-02",differenceAmount:"250.00",selectedRecordIds:resolved[0].candidates.map(row=>row.id)})).verificationStatus,"matched");
    await client.query("INSERT INTO recon.difference_items(id,reconciliation_id,category,invoice_no,invoice_date,difference_amount,verification_status) VALUES('pending','explained','transit','A','2026-04-02',100,'pending')");
    await assert.rejects(updateDifferenceItem(auth,"2026-Q2","explained","pending",{verificationStatus:"matched"}),error=>error.status===409);
    assert.equal((await updateDifferenceItem(auth,"2026-Q2","explained","legacy-0",{invoiceDate:"2026-04-02",differenceAmount:"250.00",selectedRecordIds:resolved[0].candidates.map(row=>row.id)})).verificationStatus,"matched");
    await assert.rejects(updateDifferenceItem(auth,"2026-Q2","explained","legacy-0",{invoiceDate:"2026-04-02",differenceAmount:"100.00"}),error=>error.status===409);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.difference_items WHERE id LIKE 'legacy-%' AND verification_status='matched'")).rows[0].n,20);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.ledger_verification_entries")).rows[0].n,8);
    // Restore only this isolated test's settlement fixtures after the write-path assertions.
    await client.query("DELETE FROM recon.difference_items WHERE id LIKE 'legacy-%' OR id='pending' OR difference_amount=250");

    const { getReconciliations } = await import("../lib/server/recon/recon.ts");
    const q1 = await getReconciliations("2026-Q1", { kind: "ALL" }, auth, client);
    assert.equal(q1[0].reconciliationStatus, "已对清");
    const q2 = await getReconciliations("2026-Q2", { kind: "ALL" }, auth, client);
    assert.deepEqual(Object.fromEntries(q2.map(r => [r.id,r.reconciliationStatus])), {
      blank:"未对账",zero:"已对清",partial:"未对清",explained:"已对清","other-region":"已对清",
    });
    const own = await getReconciliations("2026-Q2", { kind:"SELECTED", regions:["苏州"] }, auth, client);
    assert.equal(own.length,4);
    assert.ok(own.every(row => row.region === "苏州"));
    const { aggregateCockpit } = await import("../lib/cockpit-global-aggregate.mjs");
    const summary = aggregateCockpit({ reconciliations:q2, differences:[], followups:[], materials:[], regionNames:[], filters:{region:"全部",accountSet:"全部",owner:"全部",customer:"",cleared:"全部",follow:"全部"} });
    const { getRegionSummary } = await import("../lib/server/recon/dashboard-summary.ts");
    const regions = await getRegionSummary("2026-Q2");
    const sz = regions.find(row => row.region === "苏州");
    assert.equal(sz.settledCount,2);
    assert.equal(sz.unsettledCount,1);
    assert.equal(sz.unreconciledCount,1);
    assert.equal(sz.companyReceivable,"200");
    assert.equal(summary.metrics.allCustomerCount,5);
    assert.equal(summary.metrics.unaccounted,1);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.reconciliations WHERE reconciliation_status IS NULL")).rows[0].n,5);
    const overdueCount = async () => (await getRegionSummary("2026-Q2")).reduce((sum,row)=>sum+row.overdueCustomerCount,0);
    await client.query("UPDATE recon.reconciliations SET solution_date=CURRENT_DATE-112 WHERE quarter_id='q2'");
    assert.equal(await overdueCount(),4,"without followups the original solution date is the deadline");
    await client.query("INSERT INTO recon.followup_items(id,reconciliation_id) VALUES('f-zero','zero')");
    await client.query("INSERT INTO recon.followup_events(followup_item_id,occurred_at) VALUES('f-zero',CURRENT_DATE-1)");
    assert.equal(await overdueCount(),4,"one day after a subsequent followup is already overdue");
    await client.query("INSERT INTO recon.followup_events(followup_item_id,occurred_at) VALUES('f-zero',CURRENT_DATE)");
    assert.equal(await overdueCount(),3,"another followup resets the clock immediately");
    await client.query("UPDATE recon.reconciliations SET solution_date=null WHERE id='partial'");
    assert.equal(await overdueCount(),2,"no solution date is excluded from the pending overdue set");
    await client.query("UPDATE recon.reconciliations SET manual_resolution_status='resolved' WHERE id='explained'");
    assert.equal(await overdueCount(),1,"manual completion remains respected");
  } finally {
    if (created) await client.query("DROP SCHEMA recon CASCADE");
    await client.end();
    if(previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL=previousDatabaseUrl;
  }
});
