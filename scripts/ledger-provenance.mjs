// Build-only reader. Originals are never copied, uploaded or changed here.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const sha = value => createHash('sha256').update(value).digest('hex');
function key(invoice, date, amount) {
  const no = String(invoice).trim();
  const money = String(amount);
  if (!no || (no.includes('|') || [...no].some(char => char.charCodeAt(0) < 32)) || !/^\d{8}$/.test(date) || !/^-?\d+(\.\d{1,2})?$/.test(money)) throw new Error('Invalid legacy source record');
  const iso = `${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6)}`;
  if (new Date(iso).toISOString().slice(0,10) !== iso) throw new Error('Invalid legacy source date');
  const negative = money.startsWith('-');
  const [whole, fraction = ''] = money.replace(/^-/, '').split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  const normalized = `${negative && cents ? '-' : ''}${cents / 100n}.${String(cents % 100n).padStart(2,'0')}`;
  return `${no}|${date}|${normalized}`;
}

export function buildLedgerProvenance(env = process.env) {
  const keysPath = env.V3_LEGACY_LEDGER_KEYS;
  const lookupPath = env.V3_LEGACY_LEDGER_LOOKUP;
  if (!keysPath && !lookupPath) {
    const privateIndex = env.V3_LEDGER_PROVENANCE_FILE || '.release/ledger-provenance.json';
    if (!existsSync(privateIndex)) {
      if (env.V3_LEDGER_PROVENANCE_FILE) throw new Error('Private ledger provenance file missing');
      return null;
    }
    const index = JSON.parse(readFileSync(privateIndex, 'utf8'));
    if (index.format !== 'legacy-verification-union-v1' || !/^[a-f0-9]{64}$/.test(index.keysSha256) || !/^[a-f0-9]{64}$/.test(index.lookupSha256) || typeof index.packedRows !== 'string') throw new Error('Invalid private ledger provenance');
    return index;
  }
  if (!keysPath || !lookupPath) throw new Error('Both private legacy source paths are required');
  const keysBytes = readFileSync(keysPath), lookupBytes = readFileSync(lookupPath);
  const keys = JSON.parse(keysBytes.toString('utf8')), lookup = JSON.parse(lookupBytes.toString('utf8'));
  if (!Array.isArray(keys) || !lookup || Array.isArray(lookup) || typeof lookup !== 'object') throw new Error('Invalid legacy source shape');
  const roles = new Map();
  for (const raw of keys) {
    if (typeof raw !== 'string' || raw.split('|').length !== 3) throw new Error('Invalid legacy key');
    const canonical = key(...raw.split('|'));
    const hash = sha(canonical);
    // The old keyset was a set of verification answers. If input occurrences
    // have already collapsed, it cannot establish independent row cardinality.
    roles.set(hash, roles.has(hash) ? 'U' : 'B');
  }
  for (const [invoice, value] of Object.entries(lookup)) {
    if (!value || !Array.isArray(value.dates)) throw new Error('Invalid legacy lookup');
    for (const date of value.dates) {
      // Reproduce Path A eligibility, including its literal ISO-date requirement.
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const hash = sha(key(invoice, date.replaceAll('-', ''), value.amount));
      if (!roles.has(hash)) roles.set(hash, 'S');
    }
  }
  // Sorted fixed-width hashes avoid shipping invoice values or allocating a
  // large object graph in the Worker. Each entry is SHA256 (32 bytes) + role.
  const packedRows = Buffer.concat([...roles].sort(([a],[b]) => a < b ? -1 : 1).map(([digest, role]) => Buffer.concat([Buffer.from(digest,'hex'),Buffer.from(role)]))).toString('base64');
  return { format: 'legacy-verification-union-v1', keysSha256: sha(keysBytes), lookupSha256: sha(lookupBytes), packedRows };
}

export function buildLedgerProvenanceBundle(env = process.env) {
  const primary = buildLedgerProvenance(env);
  const sources = primary ? [primary] : [];
  if (env.V3_LEGACY_LEDGER_KEYS && env.V3_LEDGER_PROVENANCE_FILE) {
    const additional = buildLedgerProvenance({ V3_LEDGER_PROVENANCE_FILE: env.V3_LEDGER_PROVENANCE_FILE });
    if (additional && !sources.some(source => source.keysSha256 === additional.keysSha256 && source.lookupSha256 === additional.lookupSha256)) sources.push(additional);
  }
  return sources;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [keys, lookup, output] = process.argv.slice(2);
  if (!keys || !lookup || !output) throw new Error('Usage: node scripts/ledger-provenance.mjs <keys input> <lookup input> <private output>');
  if (existsSync(output)) throw new Error('Refusing to overwrite an existing provenance file');
  const index = buildLedgerProvenance({ V3_LEGACY_LEDGER_KEYS: keys, V3_LEGACY_LEDGER_LOOKUP: lookup });
  writeFileSync(output, JSON.stringify(index), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ format: index.format, keysSha256: index.keysSha256, lookupSha256: index.lookupSha256, indexSha256: sha(readFileSync(output)), rows: Buffer.from(index.packedRows, 'base64').length / 33 }));
}
