import { readdirSync, readFileSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateLedgerFiles } from './prepare-public-assets.mjs';

const privateHashes = new Set([
  '02684e895398c0c57a04b051285d9c584212097a8b981340f187e894028e638d',
  'c976856e8aeb75df594e5ac3b04232012da2f50fce03c9d6e7ca34267c70d688',
]);
export function assertNoPrivateLedger(directory) {
  let files = 0;
  function walk(root) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const target = path.join(root, entry.name);
      if (lstatSync(target).isSymbolicLink()) throw new Error('Artifact symlink requires explicit review');
      if (entry.isDirectory()) walk(target);
      else {
        files++;
        if ([...privateLedgerFiles].some((name) => entry.name === name || entry.name.startsWith(`${name}.`)) ||
            privateHashes.has(createHash('sha256').update(readFileSync(target)).digest('hex'))) {
          throw new Error('Private historical ledger found in artifact');
        }
      }
    }
  }
  walk(path.resolve(directory));
  return { status: 'PASS', scannedFiles: files };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(assertNoPrivateLedger(process.argv[2] || 'dist')));
}
