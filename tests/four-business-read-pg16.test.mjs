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
      CREATE TABLE recon.ledger_datasets(id text, dataset_type text, quarter_id text, is_active boolean);
      CREATE TABLE recon.ledger_verification_entries(dataset_id text, invoice_no_normalized text, invoice_date date, invoice_amount numeric);
      INSERT INTO recon.ledger_datasets VALUES('h','HISTORICAL_BASE',null,true),('q2','CURRENT_YEAR_QUARTER','q2',true),('q1','CURRENT_YEAR_QUARTER','q1',true),('old','HISTORICAL_BASE',null,false);
      INSERT INTO recon.ledger_verification_entries VALUES
        ('h','A','2026-04-02',100),('h','A','2026-04-01',50),
        ('q2','A','2026-04-02',100),
        ('q1','A','2026-01-01',900),('old','A','2020-01-01',999),
        ('q2','SINGLE','2026-05-01',12.34),
        ('q2','SIGNED','2026-05-01',100),('q2','SIGNED','2026-05-02',-20);
    `);
    const { resolveLedgerInvoices, verifyLedgerInvoice } = await import("../lib/server/ledger/ledger.ts");
    const resolved = await resolveLedgerInvoices(client, "2026-Q2", ["A","SINGLE","SIGNED","MISSING"]);
    assert.deepEqual(resolved.map(row => [row.status,row.invoiceDate,Number(row.invoiceAmount)]), [
      ["resolved","2026-04-01",150],["resolved","2026-05-01",12.34],
      ["resolved","2026-05-01",80],["not_found",null,0],
    ]);
    assert.equal((await verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:"A",invoiceDate:"2026-04-01",amount:"150"})).matched,true);
    assert.equal((await verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:"SINGLE",invoiceDate:"2026-05-01",amount:"12.34"})).matched,true);
    assert.equal((await verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:"A",invoiceDate:"2026-04-02",amount:"100"})).matched,false);
    assert.equal((await verifyLedgerInvoice(client,"2026-Q2",{invoiceNo:"A",invoiceDate:"2026-04-02",amount:"150"})).matched,false);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM recon.ledger_verification_entries")).rows[0].n,8);
    const { getReconciliations } = await import("../lib/server/recon/recon.ts");
    const q1 = await getReconciliations("2026-Q1", { kind: "ALL" }, client);
    assert.equal(q1[0].reconciliationStatus, "已对清");
    const q2 = await getReconciliations("2026-Q2", { kind: "ALL" }, client);
    assert.deepEqual(Object.fromEntries(q2.map(r => [r.id,r.reconciliationStatus])), {
      blank:"未对账",zero:"已对清",partial:"未对清",explained:"已对清","other-region":"已对清",
    });
    const own = await getReconciliations("2026-Q2", { kind:"SELECTED", regions:["苏州"] }, client);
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
  } finally {
    if (created) await client.query("DROP SCHEMA recon CASCADE");
    await client.end();
    if(previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL=previousDatabaseUrl;
  }
});
