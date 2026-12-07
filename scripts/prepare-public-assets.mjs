// Raw legacy sources remain intact locally; only public presentation assets
// enter Vite's publicDir. The generated directory is not a data source.
import { readdirSync, lstatSync, mkdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const privateLedgerFiles = new Set(['ledger_keys.json', 'ledger_invoice_lookup.json']);
export function preparePublicAssets(root = process.cwd()) {
  const source = path.resolve(root, 'public');
  const output = path.resolve(root, '.cache', 'public-assets');
  const allowed = new Set();
  function walk(directory, relative = '', copying = false) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      const absolute = path.join(directory, entry.name);
      if (lstatSync(absolute).isSymbolicLink()) throw new Error('Public asset symlinks are not permitted');
      if (entry.isDirectory()) walk(absolute, name, copying);
      else if (entry.isFile()) {
        const forbidden = [...privateLedgerFiles].some((file) => entry.name === file || entry.name.startsWith(`${file}.`));
        if (copying) {
          if (forbidden || !allowed.has(name)) throw new Error('Unexpected/stale asset in generated public directory');
        } else if (!forbidden) allowed.add(name);
      }
    }
  }
  walk(source);
  mkdirSync(output, { recursive: true });
  walk(output, '', true);
  for (const name of allowed) {
    const target = path.join(output, name);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(source, name), target);
  }
  return { publicDir: output, publicAssetCount: allowed.size };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(preparePublicAssets()));
}
