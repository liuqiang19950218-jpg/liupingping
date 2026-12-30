import { readFileSync, writeFileSync } from 'node:fs';

const packageUrl = new URL('../node_modules/wrangler/package.json', import.meta.url);
const { version } = JSON.parse(readFileSync(packageUrl, 'utf8'));
if (version !== '4.151.2') throw new Error(`Review the Origin preservation patch before using Wrangler ${version}`);
const target = new URL('../node_modules/wrangler/wrangler-dist/ProxyWorker.js', import.meta.url);
const source = readFileSync(target, 'utf8');
const marker = 'headers.forEach((value, key) => {';
const replacement = `${marker}\n    // Preserve the browser's security origin across the local runtime proxy.\n    if (key.toLowerCase() === "origin") return;`;
if (!source.includes(replacement)) {
  if (source.split(marker).length !== 2 || !source.includes('function rewriteUrlRelatedHeaders(headers, from, to)')) {
    throw new Error('Pinned Wrangler proxy implementation changed; refusing an unverified patch');
  }
  writeFileSync(target, source.replace(marker, replacement));
}
