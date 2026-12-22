import { createHash } from 'node:crypto';
import { ApiError } from '../recon/errors';

export type LegacyProvenance = {
  format: string; keysSha256: string; lookupSha256: string;
  packedRows: string;
};
type ProvenanceSources = LegacyProvenance | LegacyProvenance[] | null;
declare const __V3_LEDGER_LEGACY_PROVENANCE__: ProvenanceSources;
const bundled = typeof __V3_LEDGER_LEGACY_PROVENANCE__ === 'undefined' ? null : __V3_LEDGER_LEGACY_PROVENANCE__;

export type LedgerRecord = {
  entry_id: string; dataset_id: string; dataset_type: 'HISTORICAL_BASE' | 'CURRENT_YEAR_QUARTER';
  dataset_source_payload: Record<string, unknown>;
  source_row_key: string; source_payload: Record<string, unknown>;
  invoice_no_normalized: string; invoice_date: string | null; invoice_amount: string;
};
const fail = (reason: string): never => { throw new ApiError(409, 'LEDGER_SOURCE_AMBIGUOUS', `底账来源身份无法可靠确认（${reason}），请核查来源，未执行金额核验。`); };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const indices = new WeakMap<LegacyProvenance, Buffer>();
function sourceRole(provenance: LegacyProvenance, digest: string) {
  let packed = indices.get(provenance);
  if (!packed) { packed = Buffer.from(provenance.packedRows, 'base64'); indices.set(provenance, packed); }
  if (packed.length % 33) return fail('来源索引损坏');
  const target = Buffer.from(digest,'hex');
  let left = 0, right = packed.length / 33 - 1;
  while (left <= right) {
    const mid = Math.floor((left + right) / 2), offset = mid * 33;
    const comparison = Buffer.compare(target, packed.subarray(offset,offset + 32));
    if (comparison === 0) return String.fromCharCode(packed[offset + 32]);
    if (comparison < 0) right = mid - 1; else left = mid + 1;
  }
}
const cents = (value: string) => {
  if (!/^-?\d+(\.\d{1,2})?$/.test(value)) return fail('金额格式');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  return (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))) * (value.startsWith('-') ? -1n : 1n);
};
const money = (value: bigint) => `${value < 0n ? '-' : ''}${(value < 0n ? -value : value) / 100n}.${String((value < 0n ? -value : value) % 100n).padStart(2,'0')}`;

// This is source membership, not financial-content DISTINCT. In the historical
// union, a B key is one persisted keyset source record; an A-only key is a
// derived lookup answer. These roles are usable only with both exact source
// fingerprints registered by that dataset. No amount-sum heuristic is used.
function identity(row: LedgerRecord, sources: ProvenanceSources) {
  const metadata = row.dataset_source_payload ?? {};
  const payload = row.source_payload ?? {};
  const legacy = metadata.legacy_sha256_keys || metadata.legacy_sha256_lookup || metadata.canonical_surface;
  if (legacy) {
    if (metadata.canonical_surface !== 'union(pathA lookup YYYY-MM-DD, pathB keyset)') return fail('未知历史来源格式');
    const provenance = (Array.isArray(sources) ? sources : sources ? [sources] : []).find(source => source.keysSha256 === metadata.legacy_sha256_keys && source.lookupSha256 === metadata.legacy_sha256_lookup);
    if (!provenance || provenance.format !== 'legacy-verification-union-v1' || metadata.legacy_sha256_keys !== provenance.keysSha256 || metadata.legacy_sha256_lookup !== provenance.lookupSha256) return fail('历史来源指纹未验证');
    const canonical = `${row.invoice_no_normalized}|${row.invoice_date?.replaceAll('-', '')}|${money(cents(row.invoice_amount))}`;
    if (row.source_row_key !== canonical) return fail('历史来源键不一致');
    const digest = hash(canonical), role = sourceRole(provenance, digest);
    if (role === 'S') return { summary: true, id: `lookup:${provenance.lookupSha256}:${digest}`, reliable: true, domain: 'legacy' };
    if (role !== 'B') return fail('历史来源键缺失或行数不明');
    return { summary: false, id: `keyset:${provenance.keysSha256}:${digest}`, reliable: true, domain: 'legacy' };
  }
  // Existing Excel imports establish distinct rows inside their dataset. A
  // file/sheet/physical-row identity additionally establishes cross-dataset reuse.
  if (payload.recordType && payload.recordType !== 'business_detail') return fail('未知记录类型');
  if (typeof payload.sourceFileSha256 === 'string' && /^[a-f0-9]{64}$/.test(payload.sourceFileSha256) && typeof payload.sourceSheet === 'string' && Number.isSafeInteger(payload.sourceRowNumber) && Number(payload.sourceRowNumber) > 0) {
    return { summary: false, id: hash(JSON.stringify([payload.sourceFileSha256, payload.sourceSheet, payload.sourceRowNumber])), reliable: true, domain: 'workbook' };
  }
  return { summary: false, id: `${row.dataset_id}:${row.entry_id}`, reliable: false, domain: 'dataset' };
}

export function aggregateLedgerRecords(records: LedgerRecord[], provenance = bundled) {
  const invoices = new Map<string, LedgerRecord[]>();
  for (const row of records) {
    const group = invoices.get(row.invoice_no_normalized) ?? [];
    group.push(row); invoices.set(row.invoice_no_normalized, group);
  }
  return [...invoices].map(([invoice, rows]) => {
    const classified = rows.map(row => ({ row, identity: identity(row, provenance) }));
    const details = classified.filter(item => !item.identity.summary);
    if (!details.length) return fail('仅有历史汇总，缺少独立明细');
    if (new Set(details.map(item => item.row.dataset_id)).size > 1 && details.some(item => !item.identity.reliable)) return fail('跨数据集缺少可靠行身份');
    if (details.some(item => item.identity.domain === 'legacy') && details.some(item => item.identity.domain !== 'legacy')) return fail('跨来源格式无法确认行身份');
    const unique = new Map<string, LedgerRecord>();
    for (const item of details) {
      const previous = unique.get(item.identity.id);
      if (previous && (previous.invoice_no_normalized !== item.row.invoice_no_normalized || previous.invoice_date !== item.row.invoice_date || cents(previous.invoice_amount) !== cents(item.row.invoice_amount))) return fail('同源行内容冲突');
      unique.set(item.identity.id, previous ?? item.row);
    }
    const validDates = [...new Set(details.map(item => item.row.invoice_date).filter((day): day is string => !!day))].sort();
    const datasets = new Map<string, LedgerRecord[]>();
    for (const { row } of details) { const group = datasets.get(row.dataset_id) ?? []; group.push(row); datasets.set(row.dataset_id, group); }
    const heads = [...datasets.values()].map(group => {
      const ordinal = (row: LedgerRecord) => String(row.source_payload?.sourceOrdinal ?? '');
      if (group.some(row => !/^\d+$/.test(ordinal(row))) || new Set(group.map(ordinal)).size !== group.length) return null;
      return [...group].sort((a,b) => BigInt(ordinal(a)) < BigInt(ordinal(b)) ? -1 : 1).find(row => row.invoice_date)?.invoice_date ?? null;
    });
    const firstDate = validDates.length === 1 ? validDates[0] : heads.every(Boolean) && new Set(heads).size === 1 ? heads[0] : null;
    const selected = [...unique.values()];
    return { invoice_no_normalized: invoice, invoice_date: firstDate, candidate_dates: validDates,
      invoice_amount: money(selected.reduce((sum,row) => sum + cents(row.invoice_amount), 0n)),
      match_count: selected.length, summary_count: classified.length - details.length,
      dataset_id: selected[0].dataset_id, dataset_type: selected[0].dataset_type };
  });
}
