import { readFileSync, writeFileSync } from 'node:fs';

// The pinned Vite plugin still emits legacy_env=true. Wrangler 4.151 no
// longer accepts this obsolete field; its only supported behavior is already
// the former true default. Fail rather than reinterpret legacy_env=false.
const target = new URL('../dist/server/wrangler.json', import.meta.url);
const config = JSON.parse(readFileSync(target, 'utf8'));
if (config.legacy_env === false) {
  throw new Error('Service environments are unsupported by the production Wrangler runtime');
}
if (config.legacy_env === true) {
  delete config.legacy_env;
  writeFileSync(target, `${JSON.stringify(config)}\n`);
}
