import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../app/api/imports/history/route.ts", import.meta.url), "utf8");
const sql = source.match(/client\.query\(\s*`([\s\S]*?)`\s*,?\s*\)/)?.[1];

test("history query preserves batches and does not require legacy users SELECT", () => {
  assert.ok(sql);
  assert.match(sql, /FROM recon\.import_batches b/);
  assert.match(sql, /ORDER BY b\.imported_at DESC NULLS LAST, b\.created_at DESC/);
  assert.doesNotMatch(sql, /recon\.users/);
  assert.match(sql, /NULL::text AS "operator"/);
});

test("quarterly_recon_v3_app can read history without users SELECT on isolated clone", { skip: !process.env.V3_CLONE_APP_DATABASE_URL }, async () => {
  const { Client } = await import("pg");
  const client = new Client({ connectionString: process.env.V3_CLONE_APP_DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const role = await client.query("SELECT current_user AS role, has_table_privilege(current_user, 'recon.users', 'SELECT') AS users_select");
    assert.equal(role.rows[0].role, "quarterly_recon_v3_app");
    assert.equal(role.rows[0].users_select, false);
    const result = await client.query(sql);
    assert.ok(Array.isArray(result.rows));
    await client.query("ROLLBACK");
  } finally { await client.end(); }
});
