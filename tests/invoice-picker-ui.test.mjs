import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp,readFile,mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright';

test('actual picker: compact fields, numeric stable sort, ID-bound selection and responsive reopening', {timeout:120000},async()=>{
  const root=process.cwd(),temp=await mkdtemp(path.join(os.tmpdir(),'invoice-picker-ui-'));
  const evidence=process.env.V3_PICKER_UI_EVIDENCE_DIR;
  if(evidence)await mkdir(evidence,{recursive:true});
  await build({stdin:{contents:`import React,{useState} from 'react';import{createRoot}from'react-dom/client';
    import{InvoiceRecordPicker}from'./app/InvoiceRecordPicker';
    const candidates=Object.freeze([900,9,900,1000,-2].map((amount,index)=>Object.freeze({id:'00000000-0000-4000-8000-'+String(index+1).padStart(12,'0'),invoiceNumber:'12345678901234567890',invoiceDate:'2026-02-10',invoiceAmount:amount.toFixed(2),customerName:'HIDDEN_CUSTOMER',datasetName:'HIDDEN_DATASET',datasetId:'HIDDEN_DATASET_ID',sourceRowKey:'HIDDEN_ROW_KEY',sourceSheet:'HIDDEN_SHEET',sourceFileSha256:'HIDDEN_FILE',sourceRowNumber:'777'})));
    window.originalIds=candidates.map(row=>row.id);
    function App(){const[open,setOpen]=useState(true),[ids,setIds]=useState([]);return <><button onClick={()=>setOpen(true)}>重新选择</button>{open&&<InvoiceRecordPicker invoice="12345678901234567890" candidates={candidates} initialIds={ids} onClose={()=>setOpen(false)} onConfirm={(records,date)=>{window.confirmed={ids:records.map(row=>row.id),amounts:records.map(row=>row.invoiceAmount),date};setIds(records.map(row=>row.id));setOpen(false);}}/>}</>}
    createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:root,loader:'tsx'},outfile:path.join(temp,'bundle.js'),bundle:true,jsx:'automatic',platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'}});
  const js=await readFile(path.join(temp,'bundle.js')),css=await readFile(path.join(temp,'bundle.css'));
  const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/bundle.js'?'text/javascript':req.url==='/bundle.css'?'text/css':'text/html');res.end(req.url==='/bundle.js'?js:req.url==='/bundle.css'?css:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script src="/bundle.js"></script>');});
  server.listen(0,'127.0.0.1');await once(server,'listening');let browser;
  try{
    browser=await chromium.launch({headless:true,...(process.platform==='linux'?{args:['--no-sandbox']}:{})});
    for(const width of[1440,390,320]){
      const page=await browser.newPage({viewport:{width,height:900},isMobile:width<761,hasTouch:width<761});
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      const picker=page.getByRole('dialog',{name:'选择发票记录',exact:true}),boxes=picker.getByRole('checkbox');await picker.waitFor();
      assert.deepEqual(await picker.locator('.invoice-picker-amount').allTextContents(),['1000.00 元','900.00 元','900.00 元','9.00 元','-2.00 元']);
      assert.equal(await boxes.count(),5);assert.equal(await picker.getByRole('button',{name:'确认选择',exact:true}).isDisabled(),true);
      const text=await picker.innerText();for(const hidden of['HIDDEN_','客户','数据集','原始','来源','00000000-'])assert.ok(!text.includes(hidden),hidden);
      assert.ok(await picker.locator('.invoice-picker-record').first().evaluate(el=>{const amount=parseFloat(getComputedStyle(el.querySelector('.invoice-picker-amount')).fontSize);return [...el.querySelectorAll('span:not(:has(*))')].every(span=>parseFloat(getComputedStyle(span).fontSize)<amount);}));
      await picker.getByRole('button',{name:'全选',exact:true}).click();await picker.getByRole('status').filter({hasText:'2807.00'}).waitFor();
      await picker.getByRole('button',{name:'取消全选',exact:true}).click();assert.equal(await picker.getByRole('button',{name:'确认选择',exact:true}).isDisabled(),true);
      await boxes.nth(1).check();await boxes.nth(2).check();await picker.getByRole('status').filter({hasText:'1800.00'}).waitFor();
      assert.ok(await picker.evaluate(el=>el.scrollWidth<=el.clientWidth));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if(evidence)await page.screenshot({path:path.join(evidence,`picker-${width}.png`),fullPage:true});
      await picker.getByRole('button',{name:'确认选择',exact:true}).click();
      const original=await page.evaluate(()=>window.originalIds);assert.deepEqual(await page.evaluate(()=>window.confirmed.ids),[original[0],original[2]]);
      await page.getByRole('button',{name:'重新选择',exact:true}).click();assert.equal(await boxes.nth(1).isChecked(),true);assert.equal(await boxes.nth(2).isChecked(),true);assert.equal(await boxes.nth(0).isChecked(),false);
      await boxes.nth(1).uncheck();await boxes.nth(4).check();await picker.getByRole('status').filter({hasText:'898.00'}).waitFor();await picker.getByRole('button',{name:'确认选择',exact:true}).click();
      assert.deepEqual(await page.evaluate(()=>window.confirmed.ids),[original[2],original[4]]);
      await page.getByRole('button',{name:'重新选择',exact:true}).click();await picker.getByRole('button',{name:'取消全选',exact:true}).click();await picker.getByRole('button',{name:'取消',exact:true}).click();
      assert.deepEqual(await page.evaluate(()=>window.confirmed.ids),[original[2],original[4]]);assert.deepEqual(await page.evaluate(()=>window.originalIds),original);
      await page.close();
    }
  }finally{await browser?.close();server.close();await once(server,'close');}
});
