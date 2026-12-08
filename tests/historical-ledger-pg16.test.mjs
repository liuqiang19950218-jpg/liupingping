import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import pg from 'pg';

const root = fileURLToPath(new URL('..', import.meta.url)).replaceAll('\\', '/');
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const target = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      if (existsSync(`${target}.ts`)) return { url: pathToFileURL(`${target}.ts`).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const name = url.startsWith('file:') ? fileURLToPath(url).replaceAll('\\', '/') : '';
    if (name.startsWith(root) && name.endsWith('.ts')) return { format: 'module', shortCircuit: true,
      source: ts.transpileModule(readFileSync(name, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText };
    return next(url, context);
  },
});

test('PG16 actual historical resolve/verify and exact current-quarter isolation', {
  skip: !process.env.LEDGER_TEST_DATABASE_URL && 'NOT_RUN: explicit isolated PG16 URL is required',
}, async () => {
  const target = new URL(process.env.LEDGER_TEST_DATABASE_URL);
  assert.equal(target.hostname, '127.0.0.1');
  assert.match(target.pathname, /^\/quarterly_recon_ledger_test_[a-z0-9_]+$/);
  assert.ok(Number(target.port) >= 1024 && target.port !== '5432');
  const client = new pg.Client({ connectionString: target.href });
  await client.connect();
  try {
    const identity = await client.query("SELECT current_setting('server_version_num')::int AS version");
    assert.ok(identity.rows[0].version >= 160000 && identity.rows[0].version < 170000);
    await client.query('BEGIN');
    await client.query("SELECT set_config('recon.actor_account_id','ADMIN',true)");
    const { verifyLedgerInvoice, resolveLedgerInvoices } = await import('../lib/server/ledger/ledger.ts');
    const quarters = await client.query("INSERT INTO recon.quarters(code,year,quarter,cutoff_date) VALUES ('2098-Q1',2098,1,'2098-03-31'),('2098-Q2',2098,2,'2098-06-30') RETURNING id,code");
    const historical = await client.query("SELECT e.invoice_no_normalized AS invoice, e.invoice_date::text AS day, e.invoice_amount::text AS amount FROM recon.ledger_verification_entries e JOIN recon.ledger_datasets d ON d.id=e.dataset_id WHERE d.dataset_type='HISTORICAL_BASE' AND d.is_active LIMIT 1");
    assert.equal(historical.rowCount, 1);
    const h = historical.rows[0];
    for (const quarter of ['2098-Q1', '2098-Q2']) {
      const verified = await verifyLedgerInvoice(client, quarter, { invoiceNo: h.invoice, invoiceDate: h.day, amount: h.amount });
      assert.equal(verified.matched, true);
      const resolved = await resolveLedgerInvoices(client, quarter, [h.invoice]);
      assert.ok(['resolved', 'ambiguous'].includes(resolved[0].status));
    }
    const q1 = quarters.rows.find((q) => q.code === '2098-Q1').id;
    const dataset = await client.query("INSERT INTO recon.ledger_datasets(dataset_type,quarter_id,version,is_active,source_sha256,row_count) VALUES ('CURRENT_YEAR_QUARTER',$1,1,true,$2,1) RETURNING id", [q1, 'a'.repeat(64)]);
    await client.query("INSERT INTO recon.ledger_verification_entries(dataset_id,source_row_key,invoice_no_raw,invoice_no_normalized,invoice_date_raw,invoice_date,invoice_amount) VALUES ($1,'00000000000000000001|20980101|-12.34','00000000000000000001','00000000000000000001','20980101','2098-01-01',-12.34)", [dataset.rows[0].id]);
    const probe = { invoiceNo: '00000000000000000001', invoiceDate: '2098-01-01', amount: '-12.34' };
    assert.equal((await verifyLedgerInvoice(client, '2098-Q1', probe)).matched, true);
    assert.equal((await verifyLedgerInvoice(client, '2098-Q2', probe)).matched, false);
    assert.equal((await resolveLedgerInvoices(client, '2098-Q2', [probe.invoiceNo]))[0].status, 'not_found');
    assert.equal((await verifyLedgerInvoice(client, '2098-Q1', { ...probe, amount: '-12.33' })).matched, false);
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});
