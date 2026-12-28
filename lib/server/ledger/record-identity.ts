// Existing PostgreSQL row IDs distinguish candidates even when all business fields match.
// Only explicitly selected IDs contribute; single-candidate lookup remains automatic.
import { conflict, invalidInput } from '../recon/errors';
export type LedgerCandidate = {
  id: string; invoiceNumber: string; invoiceDate: string; invoiceAmount: string;
  datasetId: string; datasetType: 'HISTORICAL_BASE' | 'CURRENT_YEAR_QUARTER';
  datasetName: string | null; sourceRowKey: string; customerName: string | null;
  sourceFileSha256: string | null; sourceSheet: string | null; sourceRowNumber: string | null;
};
export function sumLedgerAmounts(rows: Pick<LedgerCandidate,'invoiceAmount'>[]) {
  const total=rows.reduce((sum,row)=>{
    if(!/^-?\d+(\.\d{1,2})?$/.test(row.invoiceAmount))throw invalidInput('发票金额格式无效');
    const [whole,fraction='']=row.invoiceAmount.replace(/^-/,'').split('.');
    return sum+(BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0')))*(row.invoiceAmount.startsWith('-')?-1n:1n);
  },0n),absolute=total<0n?-total:total;
  return `${total<0n?'-':''}${absolute/100n}.${String(absolute%100n).padStart(2,'0')}`;
}
export function selectLedgerRecords(candidates: LedgerCandidate[],ids: unknown) {
  if(ids===undefined){
    if(candidates.length>1)throw conflict('存在多条发票记录，请先选择需要核验的原始记录');
    return {records:candidates,amount:sumLedgerAmounts(candidates)};
  }
  if(!Array.isArray(ids)||!ids.length||ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))||new Set(ids).size!==ids.length)throw invalidInput('必须选择至少一条记录，且记录ID必须有效、不得重复');
  const byId=new Map(candidates.map(row=>[row.id,row])),records=ids.map(id=>byId.get(id));
  if(records.some(row=>!row))throw conflict('所选记录不属于当前发票的有效查询结果，请重新查询');
  return {records:records as LedgerCandidate[],amount:sumLedgerAmounts(records as LedgerCandidate[])};
}
