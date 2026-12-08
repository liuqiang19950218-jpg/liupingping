import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sql = readFileSync(new URL('../infra/postgres/017_rollback_empty_candidate.sql', import.meta.url), 'utf8');

test('017 empty rollback is atomic and refuses populated provenance', () => {
  assert.match(sql, /\nBEGIN;[\s\S]*COMMIT;\s*$/);
  assert.match(sql, /EXISTS \(SELECT 1 FROM recon\.ledger_import_batches LIMIT 1\)/);
  assert.match(sql, /EXISTS \(SELECT 1 FROM recon\.ledger_import_source_keys LIMIT 1\)/);
  assert.match(sql, /RAISE EXCEPTION '017 contains import provenance/);
  assert.match(sql, /DROP TABLE recon\.ledger_import_source_keys;[\s\S]*DROP TABLE recon\.ledger_import_batches;/);
  assert.doesNotMatch(sql, /CASCADE|TRUNCATE/i);
});
