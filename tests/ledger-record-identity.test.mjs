import './fixtures/register-runtime.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as XLSX from 'xlsx';
import { buildLedgerProvenance } from '../scripts/ledger-provenance.mjs';
const { aggregateLedgerRecords } = await import('../lib/server/ledger/record-identity.ts');

const index = buildLedgerProvenance({V3_LEGACY_LEDGER_KEYS:'tests/fixtures/ledger-source-keys.fixture.json',V3_LEGACY_LEDGER_LOOKUP:'tests/fixtures/ledger-source-lookup.fixture.json'});
const metadata = {canonical_surface:'union(pathA lookup YYYY-MM-DD, pathB keyset)',legacy_sha256_keys:index.keysSha256,legacy_sha256_lookup:index.lookupSha256};
const row = (id, amount, extra={}) => ({entry_id:String(id),dataset_id:'h',dataset_type:'HISTORICAL_BASE',dataset_source_payload:{},source_row_key:`source-${id}`,source_payload:{sourceOrdinal:id},invoice_no_normalized:'INDEPENDENT',invoice_date:'2025-02-10',invoice_amount:String(amount),...extra});
const legacy = (id, amount, invoice='25322000000066038610', dataset='h') => row(id,amount,{dataset_id:dataset,invoice_no_normalized:invoice,source_row_key:`${invoice}|20250210|${Number(amount).toFixed(2)}`,dataset_source_payload:metadata,source_payload:{}});
test('source roles distinguish the legacy answer from three independent business rows',()=>{
  const records=[legacy(1,300),legacy(2,1500),legacy(3,1800)];
  const before=JSON.stringify(records);
  const [total]=aggregateLedgerRecords(records,index);
  assert.equal(total.invoice_amount,'1800.00');assert.equal(total.match_count,2);assert.equal(total.summary_count,1);
  assert.equal(JSON.stringify(records),before,'source rows remain unchanged');
  assert.equal(aggregateLedgerRecords([row(1,300),row(2,1500),row(3,1800)],index)[0].invoice_amount,'3600.00');
  assert.equal(aggregateLedgerRecords([...records,legacy(4,1800,undefined,'q')],index)[0].invoice_amount,'1800.00');
  assert.equal(aggregateLedgerRecords([legacy(1,20,'COMBINATION'),legacy(2,70,'COMBINATION'),legacy(3,90,'COMBINATION')],index)[0].invoice_amount,'90.00');
});
test('same financial values with independent source identities remain independent; reused row counts once',()=>{
  const sourceFileSha256=createHash('sha256').update('synthetic workbook').digest('hex');
  const a=row(1,300,{source_payload:{sourceFileSha256,sourceSheet:'sheet',sourceRowNumber:2}});
  const b=row(2,300,{source_payload:{sourceFileSha256,sourceSheet:'sheet',sourceRowNumber:3}});
  assert.equal(aggregateLedgerRecords([a,b,{...a,dataset_id:'q',entry_id:'3'}],index)[0].invoice_amount,'600.00');
  assert.equal(aggregateLedgerRecords([row(1,'90071992547409.91'),row(2,'0.01')],index)[0].invoice_amount,'90071992547409.92');
  assert.equal(aggregateLedgerRecords([row(1,'100.00'),row(2,'-20.01')],index)[0].invoice_amount,'79.99');
  assert.throws(()=>aggregateLedgerRecords([a,{...a,invoice_amount:'301'}],index),/同源行内容冲突/);
  assert.throws(()=>aggregateLedgerRecords([row(1,300),row(2,1500,{dataset_id:'q'})],index),/跨数据集/);
});
test('unknown source, summary-only and fingerprint mismatch fail explicitly',()=>{
  assert.throws(()=>aggregateLedgerRecords([legacy(1,300)],null),/历史来源指纹未验证/);
  assert.throws(()=>aggregateLedgerRecords([legacy(1,1)],index),/历史来源键缺失/);
  assert.throws(()=>aggregateLedgerRecords([legacy(1,999,'SUMMARY-ONLY')],index),/仅有历史汇总/);
  assert.equal(aggregateLedgerRecords([legacy(1,50,'INTERSECTION')],index)[0].invoice_amount,'50.00');
  assert.throws(()=>aggregateLedgerRecords([legacy(1,50,'CROSS-FORMAT'),row(2,50,{dataset_id:'q',invoice_no_normalized:'CROSS-FORMAT',source_payload:{sourceFileSha256:'a'.repeat(64),sourceSheet:'s',sourceRowNumber:1}})],index),/跨来源格式/);
});

test('actual browser XLSX reader preserves physical row identities and the existing header contract',async()=>{
  const source=readFileSync('app/QuarterlyReconciliation.tsx','utf8');
  const ast=ts.createSourceFile('reader.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const functions=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='readLedgerSourceFiles' || ts.isVariableStatement(node)&&node.declarationList.declarations.some(declaration=>declaration.name.getText(ast)==='headerIndex'));
  assert.equal(functions.length,2);
  const output=ts.transpileModule(functions.map(node=>node.getText(ast)).join('\n')+'\nexport {readLedgerSourceFiles};',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const compiled={exports:{}};
  new Function('XLSX','module','exports',output)(XLSX,compiled,compiled.exports);
  const sheet=XLSX.utils.sheet_add_aoa({},[['发票号','开票日期','本期应收'],['EQUAL','2025-02-10',300],[],['EQUAL','2025-02-10',300]],{origin:'C8'});
  sheet['!ref']='C8:E11';
  const workbook=XLSX.utils.book_new();XLSX.utils.book_append_sheet(workbook,sheet,'原始工作表');
  const bytes=XLSX.write(workbook,{type:'buffer',bookType:'xlsx'});
  const [file]=await compiled.exports.readLedgerSourceFiles([new File([bytes],'isolated.xlsx')]);
  assert.deepEqual(file.headers,['发票号','开票日期','本期应收']);assert.equal(file.rows.length,2);
  assert.deepEqual(file.sourceRowNumbers,[9,11]);assert.equal(file.sourceSheet,'原始工作表');
  assert.equal(file.sourceFileSha256,createHash('sha256').update(bytes).digest('hex'));
  const {parseLedgerSourceFile,sourceRowProvenance}=await import('../lib/server/ledger/ledger.ts');
  const parsed=parseLedgerSourceFile(file);assert.equal(parsed.rows.length,2);
  assert.deepEqual(parsed.rows.map(row=>sourceRowProvenance(file,row.sourceIndex).sourceRowNumber),[9,11]);
});
