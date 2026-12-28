"use client";
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LedgerCandidate } from '../lib/api/reconciliation-api';
import './invoice-record-picker.css';

export function selectedInvoiceTotal(records: LedgerCandidate[]) {
  const cents=records.reduce((sum,row)=>{
    const [whole,fraction='']=row.invoiceAmount.replace(/^-/,'').split('.');
    return sum+(BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0')))*(row.invoiceAmount.startsWith('-')?-1n:1n);
  },0n),abs=cents<0n?-cents:cents;
  return `${cents<0n?'-':''}${abs/100n}.${String(abs%100n).padStart(2,'0')}`;
}
// Display order only: retain row objects and IDs, including equal-value rows.
export function sortInvoiceCandidates(candidates: LedgerCandidate[]) {
  const cents=(value:string)=>{const [whole,fraction='']=value.replace(/^-/,'').split('.');return (BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0')))*(value.startsWith('-')?-1n:1n);};
  return candidates.map((row,index)=>({row,index,amount:cents(row.invoiceAmount)}))
    .sort((a,b)=>a.amount===b.amount?a.index-b.index:a.amount>b.amount?-1:1).map(item=>item.row);
}
export function InvoiceRecordPicker({invoice,candidates,initialIds,onConfirm,onClose}:{
  invoice:string;candidates:LedgerCandidate[];initialIds?:string[];
  onConfirm:(records:LedgerCandidate[],date:string)=>void;onClose:()=>void;
}) {
  const [ids,setIds]=useState(initialIds??[]),[date,setDate]=useState('');
  const dialog=useRef<HTMLElement>(null);
  const displayCandidates=sortInvoiceCandidates(candidates);
  const selected=candidates.filter(row=>ids.includes(row.id)),dates=[...new Set(selected.map(row=>row.invoiceDate))];
  const effectiveDate=dates.length===1?dates[0]:dates.includes(date)?date:'';
  useEffect(()=>{const prior=document.activeElement as HTMLElement|null;dialog.current?.focus();return()=>prior?.focus();},[]);
  return createPortal(<div className="invoice-picker-backdrop" onMouseDown={event=>event.stopPropagation()} onKeyDown={event=>{
    if(event.key==='Escape')onClose();
    if(event.key==='Tab') {const nodes=dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input,select');if(!nodes?.length)return;
      if(event.shiftKey&&(document.activeElement===nodes[0]||document.activeElement===dialog.current)){event.preventDefault();nodes[nodes.length-1].focus();}
      else if(!event.shiftKey&&(document.activeElement===nodes[nodes.length-1]||document.activeElement===dialog.current)){event.preventDefault();nodes[0].focus();}}
  }}><section className="invoice-record-picker" ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label="选择发票记录">
    <header><h2>选择发票记录</h2><button type="button" aria-label="关闭选择窗口" onClick={onClose}>×</button></header>
    <p>发票号：{invoice} · 共 {candidates.length} 条，请自主选择。</p>
    <div className="invoice-picker-tools"><button type="button" onClick={()=>setIds(candidates.map(row=>row.id))}>全选</button><button type="button" onClick={()=>setIds([])}>取消全选</button></div>
    <div className="invoice-picker-records">{displayCandidates.map((row,index)=><label className="invoice-picker-record" key={row.id}>
      <input type="checkbox" aria-label={`选择记录 ${index+1}`} checked={ids.includes(row.id)} onChange={event=>setIds(event.target.checked?[...ids,row.id]:ids.filter(id=>id!==row.id))}/>
      <span><span className="invoice-picker-index">记录 {index+1}</span><strong className="invoice-picker-amount">{row.invoiceAmount} 元</strong><span>发票号码：{row.invoiceNumber}</span><span>开票日期：{row.invoiceDate}</span></span>
    </label>)}</div>
    {dates.length>1&&<label>所选明细有多个日期，请选择填报日期<select aria-label="选择填报日期" value={effectiveDate} onChange={event=>setDate(event.target.value)}><option value="">请选择日期</option>{dates.map(day=><option key={day}>{day}</option>)}</select></label>}
    <footer><strong role="status">已选 {selected.length} 条，合计 {selectedInvoiceTotal(selected)} 元</strong><div><button type="button" onClick={onClose}>取消</button><button type="button" disabled={!selected.length||!effectiveDate} onClick={()=>onConfirm(selected,effectiveDate)}>确认选择</button></div></footer>
  </section></div>,document.body);
}
