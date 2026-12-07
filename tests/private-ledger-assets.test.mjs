import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { preparePublicAssets } from '../scripts/prepare-public-assets.mjs';
import { assertNoPrivateLedger } from '../scripts/assert-no-private-ledger.mjs';

test('public projection preserves ordinary assets and original private inputs, excludes private runtime serving', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ledger-public-test-'));
  mkdirSync(path.join(root, 'public'));
  writeFileSync(path.join(root, 'public', 'logo.svg'), '<svg/>');
  writeFileSync(path.join(root, 'public', 'ledger_keys.json'), '["synthetic"]');
  const prepared = preparePublicAssets(root);
  assert.equal(prepared.publicAssetCount, 1);
  assert.equal(readFileSync(path.join(prepared.publicDir, 'logo.svg'), 'utf8'), '<svg/>');
  assert.ok(existsSync(path.join(root, 'public', 'ledger_keys.json')));
  assert.equal(existsSync(path.join(prepared.publicDir, 'ledger_keys.json')), false);
  assert.equal(assertNoPrivateLedger(prepared.publicDir).status, 'PASS');
  writeFileSync(path.join(prepared.publicDir, 'ledger_keys.json.gz'), 'synthetic');
  assert.throws(() => assertNoPrivateLedger(prepared.publicDir));
  assert.throws(() => preparePublicAssets(root));
});
